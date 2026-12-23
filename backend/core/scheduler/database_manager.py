"""
Database manager for job queue persistence using SQLAlchemy.
Handles connection management, transactions, and CRUD operations.
"""

import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
from pathlib import Path
from contextlib import contextmanager
from datetime import datetime, timedelta
from typing import Any, Callable, Dict, List, Optional, Tuple

from sqlalchemy import and_, asc, create_engine, desc, event, func, text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from .database_models import (
    Base,
    AgentConversationModel,
    AgentSettingsModel,
    AgentToolApprovalModel,
    AgentConversationLeaseModel,
    AgentConversationRevisionModel,
    AgentToolInvocationModel,
    JobModel,
    JobStatus,
    ExecutionStatus,
    PersistenceStatus,
    WorkspaceModel,
    AssetModel,
    OperationModel,
    WorkflowDefinitionModel,
    WorkflowRevisionModel,
    WorkflowRunModel,
    WorkflowNodeAttemptModel,
    generate_workspace_id,
    generate_asset_id,
    generate_operation_id,
    generate_workflow_id,
    generate_workflow_revision_id,
    generate_workflow_run_id,
    generate_workflow_attempt_id,
    compute_dedupe_fingerprint,
    classify_operation_error,
)

logger = logging.getLogger(__name__)


class WorkflowRunIdempotencyConflict(ValueError):
    """Raised when an idempotency key is reused for a different workflow request."""


# DB paths already backed up / initialized in this process. The hot backup is
# meant for schema-migration safety; SQLAlchemy create_all is idempotent, so
# re-instantiating DatabaseManager per request must not re-copy the DB or
# re-log initialization every time.
_BACKED_UP_DBS: set = set()
_INITIALIZED_DBS: set = set()


class ProcessFileLock:
    """Cross-process file lock using fcntl.flock for atomic operation claiming."""

    def __init__(self, lock_path: Optional[Path] = None):
        if lock_path is None:
            data_dir = os.environ.get(
                "DATA_DIR",
                str(Path(__file__).resolve().parents[2] / "storage"),
            )
            lock_path = Path(data_dir) / ".worker_claim.lock"
        self.lock_path = Path(lock_path)
        self.lock_file = None

    def __enter__(self):
        try:
            self.lock_path.parent.mkdir(parents=True, exist_ok=True)
            self.lock_file = open(self.lock_path, "w+")
            import fcntl
            fcntl.flock(self.lock_file.fileno(), fcntl.LOCK_EX)
        except Exception as e:
            if self.lock_file:
                self.lock_file.close()
                self.lock_file = None
            raise RuntimeError(f"Unable to acquire process lock at {self.lock_path}") from e
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        if self.lock_file:
            try:
                import fcntl
                fcntl.flock(self.lock_file.fileno(), fcntl.LOCK_UN)
                self.lock_file.close()
            except Exception:
                pass


class DatabaseManager:
    """
    Manages database connections and operations for job queue persistence.
    Provides thread-safe operations with proper transaction handling.
    """

    def __init__(
        self,
        database_url: Optional[str] = None,
        echo: bool = False,
        pool_size: int = 10,
        max_overflow: int = 20,
        pool_pre_ping: bool = True,
    ):
        """
        Initialize database manager.

        Args:
            database_url: Database connection URL. If None, uses SQLite with file storage.
            echo: Whether to echo SQL statements (for debugging)
            pool_size: Number of connections to maintain in the pool
            max_overflow: Maximum number of connections to create beyond pool_size
            pool_pre_ping: Whether to validate connections before use
        """
        self.database_url = database_url or self._get_default_database_url()
        self.echo = echo
        self.pool_size = pool_size
        self.max_overflow = max_overflow
        self.pool_pre_ping = pool_pre_ping

        # Initialize engine and session factory
        self.engine = None
        self.SessionLocal = None
        self._initialized = False

        # Initialize the database
        self._initialize_database()

    def _get_default_database_url(self) -> str:
        """Get default database URL for SQLite."""
        # Create data directory if it doesn't exist
        data_dir = os.environ.get(
            "DATA_DIR",
            str(Path(__file__).resolve().parents[2] / "storage"),
        )
        os.makedirs(data_dir, exist_ok=True)

        # Keep the default SQLite location independent of the process working directory.
        db_path = os.path.join(data_dir, "job_queue.db")
        return f"sqlite:///{db_path}"

    def _initialize_database(self):
        """Initialize database engine and create tables if necessary."""
        try:
            # Create engine based on database type
            if self.database_url.startswith("sqlite"):
                # SQLite specific configuration
                self.engine = create_engine(
                    self.database_url,
                    echo=self.echo,
                    poolclass=StaticPool,
                    connect_args={
                        "check_same_thread": False,
                        "timeout": 30,
                    },
                )

                # API, scheduler and worker processes all write this file.
                # WAL keeps readers unblocked during writes and survives restarts.
                @event.listens_for(self.engine, "connect")
                def _sqlite_pragmas(dbapi_conn, _rec):  # pragma: no cover - driver hook
                    cursor = dbapi_conn.cursor()
                    try:
                        cursor.execute("PRAGMA journal_mode=WAL")
                        cursor.execute("PRAGMA busy_timeout=30000")
                        cursor.execute("PRAGMA synchronous=NORMAL")
                    finally:
                        cursor.close()

            else:
                # PostgreSQL/MySQL configuration
                self.engine = create_engine(
                    self.database_url,
                    echo=self.echo,
                    pool_size=self.pool_size,
                    max_overflow=self.max_overflow,
                    pool_pre_ping=self.pool_pre_ping,
                    pool_recycle=3600,  # Recycle connections after 1 hour
                )

            # Create session factory
            self.SessionLocal = sessionmaker(
                bind=self.engine,
                autocommit=False,
                autoflush=False,
            )
            self._initialized = True

            # Idempotent migration with automated hot backup
            self._init_db()

            if self.database_url not in _INITIALIZED_DBS:
                _INITIALIZED_DBS.add(self.database_url)
                logger.info(f"Database initialized successfully: {self.database_url}")

        except Exception as e:
            self._initialized = False
            logger.error(f"Failed to initialize database: {e}")
            raise

    def _backup_database_if_exists(self):
        """Create an automated hot backup before schema alteration."""
        if not self.database_url or not self.database_url.startswith("sqlite:///"):
            return
        if self.database_url in _BACKED_UP_DBS:
            return
        db_path_str = self.database_url.replace("sqlite:///", "")
        db_path = Path(db_path_str)
        if db_path.is_file() and db_path.stat().st_size > 0:
            backup_path = db_path.with_name(f"{db_path.name}.bak")
            try:
                src = sqlite3.connect(str(db_path))
                dst = sqlite3.connect(str(backup_path))
                with dst:
                    src.backup(dst)
                dst.close()
                src.close()
                _BACKED_UP_DBS.add(self.database_url)
                logger.info(f"Automated SQLite hot backup created at {backup_path}")
            except Exception as e:
                try:
                    shutil.copy2(str(db_path), str(backup_path))
                    _BACKED_UP_DBS.add(self.database_url)
                    logger.info(f"Automated hot backup created via copy at {backup_path}")
                except Exception as copy_err:
                    logger.warning(f"Failed to create hot backup for {db_path}: {copy_err}")

    def _init_db(self):
        """
        Idempotent schema migration:
        Automated hot backup, table creation, and index verification.
        """
        self._backup_database_if_exists()
        Base.metadata.create_all(bind=self.engine)
        # Idempotent column additions for existing databases (create_all won't
        # alter tables). SQLite returns "duplicate column name" if already present.
        with self.engine.begin() as conn:
            for column_def in (
                "ALTER TABLE assets ADD COLUMN operation_type VARCHAR(32)",
                "ALTER TABLE assets ADD COLUMN asset_type VARCHAR(32)",
                "ALTER TABLE assets ADD COLUMN source_asset_id VARCHAR(64)",
                "ALTER TABLE assets ADD COLUMN motion_clip_id VARCHAR(128)",
                "ALTER TABLE operations ADD COLUMN progress_logs_json TEXT",
                "ALTER TABLE workflow_runs ADD COLUMN heartbeat_at TIMESTAMP",
            ):
                try:
                    conn.execute(text(column_def))
                except Exception:
                    pass

            # Canonicalize persisted image-to-3D records in place. The workspace,
            # operation, job, and asset identities remain unchanged.
            conn.execute(text(
                "UPDATE operations SET operation_type = 'generate' "
                "WHERE operation_type IN ('generate_raw_mesh', 'generate_textured_mesh')"
            ))
            conn.execute(text(
                "UPDATE assets SET operation_type = 'generate' "
                "WHERE operation_type IN ('generate_raw_mesh', 'generate_textured_mesh')"
            ))
            conn.execute(text(
                "UPDATE jobs SET feature = 'image_to_3d' "
                "WHERE feature IN ('image_to_raw_mesh', 'image_to_textured_mesh')"
            ))
            legacy_json_values = (
                ("image_to_raw_mesh", "image_to_3d"),
                ("image_to_textured_mesh", "image_to_3d"),
                ("generate_raw_mesh", "generate"),
                ("generate_textured_mesh", "generate"),
            )
            for old_value, new_value in legacy_json_values:
                for table, column in (
                    ("jobs", "inputs"),
                    ("jobs", "job_metadata"),
                    ("jobs", "result"),
                    ("operations", "settings_snapshot"),
                    ("operations", "result_json"),
                    ("workspaces", "settings_json"),
                ):
                    conn.execute(
                        text(
                            f"UPDATE {table} SET {column} = REPLACE({column}, :old, :new) "
                            f"WHERE {column} LIKE :pattern"
                        ),
                        {"old": old_value, "new": new_value, "pattern": f"%{old_value}%"},
                    )
            model_id_map = {
                "hunyuan3d_shape_v21_image_to_raw_mesh": "hunyuan3d_shape_v21_image_to_3d",
                "hunyuan3d_shape_v21_image_to_textured_mesh": "hunyuan3d_shape_v21_image_to_3d",
                "hunyuan3dv21_image_to_raw_mesh": "hunyuan3d_shape_v21_image_to_3d",
                "hunyuan3dv21_image_to_textured_mesh": "hunyuan3d_shape_v21_image_to_3d",
                "hunyuan3dv21_image_to_3d": "hunyuan3d_shape_v21_image_to_3d",
                "hunyuan3dv21_image_mesh_painting": "hunyuan3d_paint_v21_image_mesh_painting",
                "trellis2_paint": "trellis2_image_mesh_painting",
                "hunyuan3d_dit_v2_mini_turbo_image_to_raw_mesh": "hunyuan3d_dit_v2_mini_turbo_image_to_3d",
                "triposr_image_to_raw_mesh": "triposr_image_to_3d",
                "triposg_image_to_raw_mesh": "triposg_image_to_3d",
                "trellis_image_to_raw_mesh": "trellis_image_to_3d",
                "trellis_image_to_textured_mesh": "trellis_image_to_3d",
                "direct3d_s2_image_to_raw_mesh": "direct3d_s2_image_to_3d",
                "pixal3d_image_to_raw_mesh": "pixal3d_image_to_3d",
                "taoflowforge_image_to_raw_mesh": "taoflowforge_image_to_3d",
                "trellis2_image_to_raw_mesh": "trellis2_image_to_3d",
                "trellis2_image_to_textured_mesh": "trellis2_image_to_3d",
                "stable_fast_3d_image_to_textured_mesh": "stable_fast_3d_image_to_3d",
            }
            for old_model_id, canonical_model_id in model_id_map.items():
                conn.execute(
                    text("UPDATE jobs SET model_preference = :new WHERE model_preference = :old"),
                    {"new": canonical_model_id, "old": old_model_id},
                )
                conn.execute(
                    text("UPDATE jobs SET assigned_model = :new WHERE assigned_model = :old"),
                    {"new": canonical_model_id, "old": old_model_id},
                )
                for table, column in (
                    ("jobs", "inputs"),
                    ("jobs", "job_metadata"),
                    ("jobs", "result"),
                    ("operations", "settings_snapshot"),
                    ("operations", "result_json"),
                    ("workspaces", "settings_json"),
                ):
                    conn.execute(
                        text(
                            f"UPDATE {table} SET {column} = REPLACE({column}, :old, :new) "
                            f"WHERE {column} LIKE :pattern"
                        ),
                        {"new": canonical_model_id, "old": old_model_id, "pattern": f"%{old_model_id}%"},
                    )
            for old_endpoint in (
                "/api/v1/mesh-generation/image-to-raw-mesh",
                "/api/v1/mesh-generation/image-to-textured-mesh",
            ):
                for table, column in (
                    ("jobs", "inputs"),
                    ("jobs", "job_metadata"),
                    ("jobs", "result"),
                    ("operations", "settings_snapshot"),
                    ("operations", "result_json"),
                    ("workspaces", "settings_json"),
                ):
                    conn.execute(
                        text(
                            f"UPDATE {table} SET {column} = REPLACE({column}, :old, :new) "
                            f"WHERE {column} LIKE :pattern"
                        ),
                        {"old": old_endpoint, "new": "/api/v1/generate", "pattern": f"%{old_endpoint}%"},
                    )

    @contextmanager
    def get_session(self):
        """
        Context manager for database sessions with automatic cleanup.

        Usage:
            with db_manager.get_session() as session:
                # Use session for database operations
                pass
        """
        if not self._initialized:
            raise RuntimeError("Database not initialized")

        session = self.SessionLocal()
        try:
            yield session
        except Exception as e:
            session.rollback()
            logger.error(f"Database session error: {e}")
            raise
        finally:
            session.close()

    def save_job(self, job_request: "JobRequest") -> bool:
        """
        Save or update a job in the database.

        Args:
            job_request: JobRequest instance to save

        Returns:
            True if successful, False otherwise
        """
        try:
            with self.get_session() as session:
                # Check if job already exists
                existing_job = (
                    session.query(JobModel).filter_by(job_id=job_request.job_id).first()
                )

                if existing_job:
                    # Update existing job
                    existing_job.update_from_job_request(job_request)
                    logger.debug(f"Updated job {job_request.job_id} in database")
                else:
                    # Create new job
                    new_job = JobModel.from_job_request(job_request)
                    session.add(new_job)
                    logger.debug(f"Created new job {job_request.job_id} in database")

                session.commit()
                return True

        except SQLAlchemyError as e:
            logger.error(f"Database error saving job {job_request.job_id}: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected error saving job {job_request.job_id}: {e}")
            return False

    def find_job_by_source(
        self,
        feature: str,
        image_file_id: str,
        model_preference: Optional[str] = None,
    ) -> Optional[JobModel]:
        """
        Find the most recent job for a given source (image + feature + model).

        Used for idempotent job-id reuse: a failed/interrupted generation for the
        same image+model should resume under its existing job id, while a
        previously completed generation gets a fresh id. image_file_id lives
        inside the inputs JSON column, so candidates are matched in Python for
        DB portability.

        Returns the most recent failed/cancelled job if one exists, else None.
        QUEUED/PROCESSING (in-flight) and COMPLETED jobs are not reused.
        """
        if not image_file_id:
            return None
        try:
            with self.get_session() as session:
                rows = (
                    session.query(JobModel)
                    .filter_by(feature=feature)
                    .order_by(JobModel.created_at.desc())
                    .all()
                )
                for row in rows:
                    inputs = row.inputs
                    if isinstance(inputs, str):
                        try:
                            inputs = json.loads(inputs or "{}")
                        except Exception:
                            inputs = {}
                    if not isinstance(inputs, dict) or inputs.get("image_file_id") != image_file_id:
                        continue
                    if model_preference is not None and row.model_preference != model_preference:
                        continue
                    # Only reuse terminal failure/cancellation states so a retry
                    # after failure resumes the same id; never reuse in-flight or
                    # completed jobs.
                    if row.status not in (JobStatus.FAILED.value, JobStatus.CANCELLED.value):
                        continue
                    return row
                return None
        except SQLAlchemyError as e:
            logger.warning(f"find_job_by_source failed for feature={feature}: {e}")
            return None

    def get_job(self, job_id: str) -> Optional[JobModel]:
        """
        Get a job from the database by ID.

        Args:
            job_id: Job ID to retrieve

        Returns:
            JobModel instance or None if not found
        """
        try:
            with self.get_session() as session:
                job = session.query(JobModel).filter_by(job_id=job_id).first()
                if job:
                    # Detach from session to avoid lazy loading issues
                    session.expunge(job)
                return job

        except SQLAlchemyError as e:
            logger.error(f"Database error getting job {job_id}: {e}")
            return None
        except Exception as e:
            logger.error(f"Unexpected error getting job {job_id}: {e}")
            return None

    def get_jobs_by_status(self, status: JobStatus) -> List[JobModel]:
        """
        Get all jobs with a specific status.

        Args:
            status: Job status to filter by

        Returns:
            List of JobModel instances
        """
        try:
            with self.get_session() as session:
                jobs = session.query(JobModel).filter_by(status=status.value).all()
                # Detach from session
                for job in jobs:
                    session.expunge(job)
                return jobs

        except SQLAlchemyError as e:
            logger.error(f"Database error getting jobs by status {status}: {e}")
            return []
        except Exception as e:
            logger.error(f"Unexpected error getting jobs by status {status}: {e}")
            return []

    def get_queued_jobs_ordered(self) -> List[JobModel]:
        """
        Get all queued jobs ordered by priority and creation time (FIFO).

        Returns:
            List of JobModel instances ordered for FIFO processing
        """
        try:
            with self.get_session() as session:
                jobs = (
                    session.query(JobModel)
                    .filter_by(status=JobStatus.QUEUED.value)
                    .order_by(desc(JobModel.priority), asc(JobModel.created_at))
                    .all()
                )
                # Detach from session
                for job in jobs:
                    session.expunge(job)
                return jobs

        except SQLAlchemyError as e:
            logger.error(f"Database error getting queued jobs: {e}")
            return []
        except Exception as e:
            logger.error(f"Unexpected error getting queued jobs: {e}")
            return []

    def get_jobs_page(
        self,
        *,
        status: Optional[str] = None,
        feature: Optional[str] = None,
        user_id: Optional[str] = None,
        start_date: Optional[datetime] = None,
        end_date: Optional[datetime] = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[List[JobModel], int]:
        """Fetch filtered history directly from storage."""
        with self.get_session() as session:
            query = session.query(JobModel)
            if status:
                query = query.filter(JobModel.status == status)
            if feature:
                query = query.filter(JobModel.feature == feature)
            if user_id:
                query = query.filter(JobModel.user_id == user_id)
            if start_date:
                query = query.filter(JobModel.created_at >= start_date)
            if end_date:
                query = query.filter(JobModel.created_at <= end_date)
            total = query.with_entities(func.count(JobModel.job_id)).scalar() or 0
            jobs = query.order_by(desc(JobModel.created_at)).offset(offset).limit(limit).all()
            for job in jobs:
                session.expunge(job)
            return jobs, total

    def delete_job(self, job_id: str) -> bool:
        """
        Delete a job from the database.

        Args:
            job_id: Job ID to delete

        Returns:
            True if successful, False otherwise
        """
        try:
            with self.get_session() as session:
                job = session.query(JobModel).filter_by(job_id=job_id).first()
                if job:
                    session.delete(job)
                    session.commit()
                    logger.debug(f"Deleted job {job_id} from database")
                    return True
                return False

        except SQLAlchemyError as e:
            logger.error(f"Database error deleting job {job_id}: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected error deleting job {job_id}: {e}")
            return False

    def mark_jobs_failed(self, job_ids: List[str], error_message: str) -> int:
        """Mark transient (queued/processing) jobs as failed in one transaction.

        Used at scheduler startup to reconcile rows orphaned by a restart or
        by deletion from the live Redis queue.
        """
        if not job_ids:
            return 0
        try:
            with self.get_session() as session:
                jobs = (
                    session.query(JobModel)
                    .filter(JobModel.job_id.in_(job_ids))
                    .filter(JobModel.status.in_(["queued", "processing"]))
                    .all()
                )
                for job in jobs:
                    job.status = "failed"
                    job.error = error_message
                    job.completed_at = datetime.utcnow()
                session.commit()
                if jobs:
                    logger.info(
                        f"Marked {len(jobs)} orphaned transient jobs as failed"
                    )
                return len(jobs)
        except SQLAlchemyError as e:
            logger.error(f"Database error marking jobs failed: {e}")
            return 0
        except Exception as e:
            logger.error(f"Unexpected error marking jobs failed: {e}")
            return 0

    def cleanup_old_jobs(self, max_completed_jobs: int = 1000) -> int:
        """
        Clean up old completed jobs to prevent database bloat.

        Args:
            max_completed_jobs: Maximum number of completed jobs to keep

        Returns:
            Number of jobs cleaned up
        """
        try:
            with self.get_session() as session:
                # Get count of completed jobs
                completed_statuses = [
                    JobStatus.COMPLETED.value,
                    JobStatus.FAILED.value,
                    JobStatus.CANCELLED.value,
                ]

                total_completed = (
                    session.query(func.count(JobModel.job_id))
                    .filter(JobModel.status.in_(completed_statuses))
                    .scalar()
                )

                if total_completed <= max_completed_jobs:
                    return 0  # No cleanup needed

                # Get IDs of jobs to delete (keep most recent)
                jobs_to_delete = (
                    session.query(JobModel.job_id)
                    .filter(JobModel.status.in_(completed_statuses))
                    .order_by(desc(JobModel.completed_at))
                    .offset(max_completed_jobs)
                    .all()
                )

                job_ids_to_delete = [job.job_id for job in jobs_to_delete]

                # Delete old jobs
                if job_ids_to_delete:
                    deleted_count = (
                        session.query(JobModel)
                        .filter(JobModel.job_id.in_(job_ids_to_delete))
                        .delete(synchronize_session=False)
                    )
                    session.commit()
                    logger.info(f"Cleaned up {deleted_count} old completed jobs")
                    return deleted_count

                return 0

        except SQLAlchemyError as e:
            logger.error(f"Database error cleaning up old jobs: {e}")
            return 0
        except Exception as e:
            logger.error(f"Unexpected error cleaning up old jobs: {e}")
            return 0

    def delete_all_jobs(self) -> int:
        """
        Delete every job row. Used by the database admin clear-all endpoint.

        Returns:
            Number of job rows deleted
        """
        try:
            with self.get_session() as session:
                deleted_count = (
                    session.query(JobModel).delete(synchronize_session=False)
                )
                session.commit()
                if deleted_count:
                    logger.info(f"Deleted all {deleted_count} jobs from the database")
                return deleted_count

        except SQLAlchemyError as e:
            logger.error(f"Database error deleting all jobs: {e}")
            return 0
        except Exception as e:
            logger.error(f"Unexpected error deleting all jobs: {e}")
            return 0

    def get_database_size_bytes(self) -> int:
        """Size of the SQLite database file including WAL sidecars (0 if unknown)."""
        url = getattr(self, "database_url", "") or ""
        if not url.startswith("sqlite:///"):
            return 0
        db_path = Path(url[len("sqlite:///"):])
        total = 0
        for candidate in (db_path, Path(f"{db_path}-wal"), Path(f"{db_path}-shm")):
            try:
                total += candidate.stat().st_size
            except OSError:
                continue
        return total

    def get_queue_statistics(self) -> Dict[str, Any]:
        """
        Get queue statistics from the database.

        Returns:
            Dictionary containing queue statistics
        """
        try:
            with self.get_session() as session:
                # Count jobs by status
                status_counts = {}
                for status in JobStatus:
                    count = (
                        session.query(func.count(JobModel.job_id))
                        .filter_by(status=status.value)
                        .scalar()
                    )
                    status_counts[status.value] = count or 0

                # Get oldest queued job
                oldest_queued = (
                    session.query(JobModel.created_at)
                    .filter_by(status=JobStatus.QUEUED.value)
                    .order_by(asc(JobModel.created_at))
                    .first()
                )

                oldest_queued_time = oldest_queued[0] if oldest_queued else None

                # Calculate queue wait time
                max_wait_time = 0
                if oldest_queued_time:
                    max_wait_time = (
                        datetime.utcnow() - oldest_queued_time
                    ).total_seconds()

                return {
                    "queued_jobs": status_counts.get("queued", 0),
                    "processing_jobs": status_counts.get("processing", 0),
                    "completed_jobs": status_counts.get("completed", 0),
                    "failed_jobs": status_counts.get("failed", 0),
                    "cancelled_jobs": status_counts.get("cancelled", 0),
                    "total_jobs": sum(status_counts.values()),
                    "max_wait_time_seconds": max_wait_time,
                    "oldest_queued_time": oldest_queued_time.isoformat()
                    if oldest_queued_time
                    else None,
                }

        except SQLAlchemyError as e:
            logger.error(f"Database error getting queue statistics: {e}")
            return {}
        except Exception as e:
            logger.error(f"Unexpected error getting queue statistics: {e}")
            return {}

    def get_expired_jobs(self) -> List[JobModel]:
        """
        Get jobs that have exceeded their timeout while processing.

        Returns:
            List of expired JobModel instances
        """
        try:
            with self.get_session() as session:
                current_time = datetime.utcnow()

                # Find processing jobs that have exceeded their timeout
                expired_jobs = (
                    session.query(JobModel)
                    .filter(
                        and_(
                            JobModel.status == JobStatus.PROCESSING.value,
                            JobModel.started_at.isnot(None),
                            func.julianday(current_time)
                            - func.julianday(JobModel.started_at)
                            > JobModel.timeout_seconds
                            / 86400.0,  # Convert seconds to days
                        )
                    )
                    .all()
                )

                # Detach from session
                for job in expired_jobs:
                    session.expunge(job)

                return expired_jobs

        except SQLAlchemyError as e:
            logger.error(f"Database error getting expired jobs: {e}")
            return []
        except Exception as e:
            logger.error(f"Unexpected error getting expired jobs: {e}")
            return []

    def bulk_save_jobs(self, job_requests: List["JobRequest"]) -> bool:
        """
        Save multiple jobs in a single transaction.

        Args:
            job_requests: List of JobRequest instances to save

        Returns:
            True if all jobs saved successfully, False otherwise
        """
        if not job_requests:
            return True

        try:
            with self.get_session() as session:
                job_models = []
                for job_request in job_requests:
                    # Check if job already exists
                    existing_job = (
                        session.query(JobModel)
                        .filter_by(job_id=job_request.job_id)
                        .first()
                    )

                    if existing_job:
                        existing_job.update_from_job_request(job_request)
                    else:
                        new_job = JobModel.from_job_request(job_request)
                        session.add(new_job)

                session.commit()
                logger.debug(f"Bulk saved {len(job_requests)} jobs to database")
                return True

        except SQLAlchemyError as e:
            logger.error(f"Database error bulk saving jobs: {e}")
            return False
        except Exception as e:
            logger.error(f"Unexpected error bulk saving jobs: {e}")
            return False

    def health_check(self) -> bool:
        """
        Check if database connection is healthy.

        Returns:
            True if database is accessible, False otherwise
        """
        try:
            with self.get_session() as session:
                # Simple query to test connection
                session.execute(text("SELECT 1"))
                return True

        except Exception as e:
            logger.error(f"Database health check failed: {e}")
            return False

    def close(self):
        """Close database connections and cleanup resources."""
        try:
            if self.engine:
                self.engine.dispose()
                logger.info("Database connections closed")
        except Exception as e:
            logger.error(f"Error closing database: {e}")

    # ==========================================================================
    # Workspace & Asset Helper Methods (Milestone 2: B2-T1)
    # ==========================================================================

    def create_workspace(
        self,
        workspace_id: str,
        name: str,
        active_mesh_asset_id: Optional[str] = None,
        source_asset_id: Optional[str] = None,
        settings_json: Optional[str] = None,
    ) -> WorkspaceModel:
        """Create or update a workspace record idempotently."""
        with self.get_session() as session:
            ws = session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first()
            now = datetime.utcnow()
            if ws:
                ws.name = name
                if active_mesh_asset_id is not None:
                    ws.active_mesh_asset_id = active_mesh_asset_id
                if source_asset_id is not None:
                    ws.source_asset_id = source_asset_id
                if settings_json is not None:
                    ws.settings_json = settings_json
                ws.updated_at = now
            else:
                ws = WorkspaceModel(
                    workspace_id=workspace_id,
                    name=name,
                    active_mesh_asset_id=active_mesh_asset_id,
                    source_asset_id=source_asset_id,
                    status="active",
                    settings_json=settings_json,
                    created_at=now,
                    updated_at=now,
                )
                session.add(ws)
            session.commit()
            session.refresh(ws)
            session.expunge(ws)
            return ws

    def get_workspace(self, workspace_id: str) -> Optional[WorkspaceModel]:
        """Fetch a workspace record by workspace_id."""
        with self.get_session() as session:
            ws = session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first()
            if ws:
                session.expunge(ws)
            return ws

    def update_workspace_active_mesh(self, workspace_id: str, active_mesh_asset_id: str) -> bool:
        """Update active_mesh_asset_id for a workspace."""
        with self.get_session() as session:
            ws = session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first()
            if not ws:
                return False
            ws.active_mesh_asset_id = active_mesh_asset_id
            ws.updated_at = datetime.utcnow()
            session.commit()
            return True

    def update_workspace_settings(self, workspace_id: str, settings_json: str) -> bool:
        """Update settings_json for a workspace."""
        with self.get_session() as session:
            ws = session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first()
            if not ws:
                return False
            ws.settings_json = settings_json
            ws.updated_at = datetime.utcnow()
            session.commit()
            return True

    def list_workspaces_by_asset_and_model(
        self, source_asset_id: str, model_preference: str
    ) -> List[WorkspaceModel]:
        """Find workspaces for an image asset using the same model (identity match).

        Part II §13.1: same source image + same model reuses the workspace.
        Settings changes alone do not create a new route.
        """
        with self.get_session() as session:
            rows = (
                session.query(WorkspaceModel)
                .filter_by(source_asset_id=source_asset_id)
                .order_by(WorkspaceModel.created_at.desc())
                .all()
            )
            matches: List[WorkspaceModel] = []
            for ws in rows:
                settings = {}
                if ws.settings_json:
                    try:
                        settings = json.loads(ws.settings_json)
                    except (TypeError, ValueError):
                        settings = {}
                if settings.get("model_preference") == model_preference:
                    matches.append(ws)
            return matches

    def add_asset(
        self,
        asset_id: str,
        workspace_id: str,
        file_type: str,
        relative_path: str,
        original_filename: str,
        byte_size: int,
        sha256: str,
        thumbnail_path: Optional[str] = None,
        operation_id: Optional[str] = None,
        operation_type: Optional[str] = None,
        is_retained: bool = True,
        status: str = "available",
        asset_type: Optional[str] = None,
        source_asset_id: Optional[str] = None,
        motion_clip_id: Optional[str] = None,
    ) -> AssetModel:
        """Add or update an asset record."""
        with self.get_session() as session:
            asset = session.query(AssetModel).filter_by(asset_id=asset_id).first()
            now = datetime.utcnow()
            if asset:
                asset.workspace_id = workspace_id
                asset.operation_id = operation_id
                if operation_type is not None:
                    asset.operation_type = operation_type
                if asset_type is not None:
                    asset.asset_type = asset_type
                if source_asset_id is not None:
                    asset.source_asset_id = source_asset_id
                if motion_clip_id is not None:
                    asset.motion_clip_id = motion_clip_id
                asset.file_type = file_type
                asset.relative_path = relative_path
                asset.original_filename = original_filename
                asset.byte_size = byte_size
                asset.sha256 = sha256
                if thumbnail_path is not None:
                    asset.thumbnail_path = thumbnail_path
                asset.is_retained = 1 if is_retained else 0
                asset.status = status
            else:
                asset = AssetModel(
                    asset_id=asset_id,
                    workspace_id=workspace_id,
                    operation_id=operation_id,
                    operation_type=operation_type,
                    asset_type=asset_type,
                    source_asset_id=source_asset_id,
                    motion_clip_id=motion_clip_id,
                    file_type=file_type,
                    relative_path=relative_path,
                    original_filename=original_filename,
                    byte_size=byte_size,
                    sha256=sha256,
                    thumbnail_path=thumbnail_path,
                    is_retained=1 if is_retained else 0,
                    status=status,
                    created_at=now,
                )
                session.add(asset)
            session.commit()
            session.refresh(asset)
            session.expunge(asset)
            return asset

    def get_asset(self, asset_id: str) -> Optional[AssetModel]:
        """Fetch an asset record by asset_id."""
        with self.get_session() as session:
            asset = session.query(AssetModel).filter_by(asset_id=asset_id).first()
            if asset:
                session.expunge(asset)
            return asset

    def delete_asset(self, asset_id: str) -> bool:
        """Delete an asset record and return True if a row was removed."""
        with self.get_session() as session:
            asset = session.query(AssetModel).filter_by(asset_id=asset_id).first()
            if not asset:
                return False
            session.delete(asset)
            session.commit()
            return True

    def clear_workspace_asset_references(self, asset_id: str) -> int:
        """Null out active_mesh_asset_id and source_asset_id on workspaces
        that reference the deleted asset, returning the count of rows touched."""
        with self.get_session() as session:
            rows = (
                session.query(WorkspaceModel)
                .filter(
                    (WorkspaceModel.active_mesh_asset_id == asset_id)
                    | (WorkspaceModel.source_asset_id == asset_id)
                )
                .all()
            )
            for ws in rows:
                if ws.active_mesh_asset_id == asset_id:
                    ws.active_mesh_asset_id = None
                if ws.source_asset_id == asset_id:
                    ws.source_asset_id = None
                ws.updated_at = datetime.utcnow()
            session.commit()
            return len(rows)

    def clear_operation_input_asset_references(self, asset_id: str) -> int:
        """Null out input_asset_id on operations referencing the deleted asset,
        returning the count of rows touched."""
        with self.get_session() as session:
            rows = (
                session.query(OperationModel)
                .filter(OperationModel.input_asset_id == asset_id)
                .all()
            )
            for op in rows:
                op.input_asset_id = None
            session.commit()
            return len(rows)

    def resolve_workspace_input_asset(
        self, workspace_id: Optional[str], asset_ref: Optional[str] = None
    ) -> Optional[AssetModel]:
        """Resolve an operation's input mesh asset from asset_id or workspace active/retained mesh."""
        if asset_ref:
            direct = self.get_asset(asset_ref)
            if direct and (not workspace_id or direct.workspace_id == workspace_id):
                return direct
        if not workspace_id:
            return None
        ws = self.get_workspace(workspace_id)
        if ws and ws.active_mesh_asset_id:
            active = self.get_asset(ws.active_mesh_asset_id)
            if active and active.workspace_id == workspace_id and active.file_type == "mesh":
                return active
        candidates = [
            a
            for a in self.list_workspace_assets(workspace_id, file_type="mesh")
            if a.is_retained and a.status in (None, "available")
        ]
        return candidates[-1] if candidates else None

    def list_workspace_assets(self, workspace_id: str, file_type: Optional[str] = None) -> List[AssetModel]:
        """List all assets belonging to a workspace, optionally filtered by file_type."""
        with self.get_session() as session:
            query = session.query(AssetModel).filter_by(workspace_id=workspace_id)
            if file_type:
                query = query.filter_by(file_type=file_type)
            assets = query.order_by(asc(AssetModel.created_at)).all()
            for a in assets:
                session.expunge(a)
            return assets

    # ==========================================================================
    # Operation Lifecycle & Dual State Machine Methods (Milestone 3: Batch 3)
    # ==========================================================================

    def count_queued_operations(self) -> int:
        """Count active operations in queued status."""
        with self.get_session() as session:
            return (
                session.query(OperationModel)
                .filter_by(execution_status=ExecutionStatus.QUEUED)
                .count()
            )

    def find_active_operation(
        self,
        workspace_id: str,
        input_asset_id: Optional[str],
        operation_type: str,
        settings: Optional[Dict[str, Any]] = None,
    ) -> Optional[OperationModel]:
        """Find an in-flight operation (queued or processing) matching deduplication fingerprint."""
        target_fp = compute_dedupe_fingerprint(workspace_id, input_asset_id, operation_type, settings)
        with self.get_session() as session:
            candidates = (
                session.query(OperationModel)
                .filter(
                    OperationModel.workspace_id == workspace_id,
                    OperationModel.operation_type == operation_type,
                    OperationModel.execution_status.in_(
                        [ExecutionStatus.QUEUED, ExecutionStatus.PROCESSING]
                    ),
                )
                .all()
            )
            for op in candidates:
                op_input = op.input_asset_id or None
                target_input = input_asset_id or None
                if op_input != target_input:
                    continue
                op_settings = {}
                if op.settings_snapshot:
                    try:
                        op_settings = json.loads(op.settings_snapshot)
                    except Exception:
                        op_settings = {}
                op_fp = compute_dedupe_fingerprint(op.workspace_id, op.input_asset_id, op.operation_type, op_settings)
                if op_fp == target_fp:
                    session.expunge(op)
                    return op
        return None

    def create_persistence_operation(
        self,
        operation_id: str,
        workspace_id: str,
        operation_type: str,
        input_asset_id: Optional[str] = None,
        settings: Optional[Dict[str, Any]] = None,
    ) -> OperationModel:
        """Register a synchronous persistence action without exposing it to worker queue claims."""
        now = datetime.utcnow()
        with ProcessFileLock():
            with self.get_session() as session:
                if session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first() is None:
                    raise ValueError(f"Workspace not found: {workspace_id}")
                if session.query(OperationModel).filter_by(operation_id=operation_id).first():
                    raise ValueError("Operation ID already exists")
                operation = OperationModel(
                    operation_id=operation_id,
                    workspace_id=workspace_id,
                    input_asset_id=input_asset_id,
                    parent_operation_id=None,
                    operation_type=operation_type,
                    execution_status=ExecutionStatus.PROCESSING,
                    persistence_status=PersistenceStatus.SAVING,
                    progress=0.05,
                    worker_lease=None,
                    lease_heartbeat=None,
                    settings_snapshot=json.dumps(settings or {}),
                    result_json=None,
                    error_json=None,
                    created_at=now,
                    completed_at=None,
                )
                session.add(operation)
                session.commit()
                session.refresh(operation)
                session.expunge(operation)
                return operation

    def enqueue_operation(
        self,
        operation_id: str,
        workspace_id: str,
        operation_type: str,
        input_asset_id: Optional[str] = None,
        parent_operation_id: Optional[str] = None,
        settings: Optional[Dict[str, Any]] = None,
        queue_cap: int = 10,
        regenerate: bool = False,
    ) -> Tuple[OperationModel, bool]:
        """
        Enqueue an operation into SQLite FIFO queue:
        - Deduplication: returns existing in-flight operation if identical and not regenerating.
        - Queue cap: rejects with RuntimeError("QUEUE_FULL") if queued count >= queue_cap.
        - Immutable snapshot: settings_snapshot frozen at queue time.
        Returns: (OperationModel, is_new: bool)
        """
        if not regenerate and not parent_operation_id:
            active_op = self.find_active_operation(workspace_id, input_asset_id, operation_type, settings)
            if active_op:
                logger.info(
                    "Deduplication matched existing active operation %s for workspace %s",
                    active_op.operation_id,
                    workspace_id,
                )
                return active_op, False

        with ProcessFileLock():
            queued_count = self.count_queued_operations()
            if queued_count >= queue_cap:
                raise RuntimeError(f"QUEUE_FULL: Queue capacity limit ({queue_cap}) reached")

            settings_json = json.dumps(settings or {})
            now = datetime.utcnow()
            op = OperationModel(
                operation_id=operation_id,
                workspace_id=workspace_id,
                input_asset_id=input_asset_id,
                parent_operation_id=parent_operation_id,
                operation_type=operation_type,
                execution_status=ExecutionStatus.QUEUED,
                persistence_status=PersistenceStatus.NOT_SAVED,
                progress=0.0,
                worker_lease=None,
                lease_heartbeat=None,
                settings_snapshot=settings_json,
                result_json=None,
                error_json=None,
                created_at=now,
                completed_at=None,
            )
            with self.get_session() as session:
                if session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first() is None:
                    raise ValueError(f"Workspace not found: {workspace_id}")
                session.add(op)
                session.commit()
                session.refresh(op)
                session.expunge(op)
                logger.info(
                    "Enqueued operation %s for workspace %s (%s)",
                    operation_id,
                    workspace_id,
                    operation_type,
                )
                return op, True

    def get_operation(self, operation_id: str) -> Optional[OperationModel]:
        """Fetch an operation by operation_id."""
        with self.get_session() as session:
            op = session.query(OperationModel).filter_by(operation_id=operation_id).first()
            if op:
                session.expunge(op)
            return op

    def list_workspace_operations(self, workspace_id: str) -> List[OperationModel]:
        """List all operations for a given workspace ordered by creation time."""
        with self.get_session() as session:
            ops = (
                session.query(OperationModel)
                .filter_by(workspace_id=workspace_id)
                .order_by(asc(OperationModel.created_at))
                .all()
            )
            for op in ops:
                session.expunge(op)
            return ops

    def get_operations_page(
        self,
        status: Optional[str] = None,
        operation_type: Optional[str] = None,
        limit: int = 100,
        offset: int = 0,
    ) -> Tuple[List[OperationModel], int]:
        """Return a newest-first page of durable workspace operations."""
        with self.get_session() as session:
            query = session.query(OperationModel)
            if status:
                query = query.filter(OperationModel.execution_status == status)
            if operation_type:
                query = query.filter(OperationModel.operation_type == operation_type)
            total = query.count()
            rows = (
                query.order_by(desc(OperationModel.created_at))
                .offset(max(0, offset))
                .limit(max(1, min(500, limit)))
                .all()
            )
            for row in rows:
                session.expunge(row)
            return rows, total

    def append_operation_log(
        self,
        operation_id: str,
        message: str,
        level: str = "INFO",
        stage: Optional[str] = None,
        progress: Optional[float] = None,
        kind: str = "event",
        elapsed_ms: Optional[int] = None,
    ) -> bool:
        """Append a bounded, structured execution event to the operation record."""
        with self.get_session() as session:
            op = session.query(OperationModel).filter_by(operation_id=operation_id).first()
            if not op:
                return False
            try:
                logs = json.loads(op.progress_logs_json or "[]")
            except (TypeError, ValueError):
                logs = []
            event_data = {
                "timestamp": datetime.utcnow().isoformat(timespec="milliseconds") + "Z",
                "level": str(level or "INFO").upper(),
                "stage": stage or op.operation_type,
                "message": str(message)[:4000],
                "progress": float(progress) if progress is not None else None,
                "kind": kind,
                "elapsed_ms": max(0, int(elapsed_ms)) if elapsed_ms is not None else None,
            }
            logs.append(event_data)
            op.progress_logs_json = json.dumps(logs[-300:], ensure_ascii=False)
            session.commit()
            return True

    def claim_next_operation(self, worker_lease: str) -> Optional[OperationModel]:
        """
        Atomically claim the oldest queued operation using process lock and conditional update.
        """
        with ProcessFileLock():
            with self.get_session() as session:
                op = (
                    session.query(OperationModel)
                    .filter_by(execution_status=ExecutionStatus.QUEUED)
                    .order_by(asc(OperationModel.created_at))
                    .first()
                )
                if not op:
                    return None
                now = datetime.utcnow()
                rows_updated = (
                    session.query(OperationModel)
                    .filter_by(
                        operation_id=op.operation_id,
                        execution_status=ExecutionStatus.QUEUED,
                    )
                    .update(
                        {
                            "execution_status": ExecutionStatus.PROCESSING,
                            "worker_lease": worker_lease,
                            "lease_heartbeat": now,
                        }
                    )
                )
                session.commit()
                if rows_updated == 1:
                    session.refresh(op)
                    session.expunge(op)
                    logger.info("Worker %s claimed operation %s", worker_lease, op.operation_id)
                    return op
                return None

    def update_operation_execution_status(
        self,
        operation_id: str,
        new_status: str,
        worker_lease: Optional[str] = None,
        progress: Optional[float] = None,
        result: Optional[Any] = None,
        error: Optional[Any] = None,
    ) -> bool:
        """
        Update execution status with strict state machine validation and terminal immutability.
        """
        with self.get_session() as session:
            op = session.query(OperationModel).filter_by(operation_id=operation_id).first()
            if not op:
                return False

            current = op.execution_status
            if new_status != current:
                allowed = ExecutionStatus.ALLOWED_TRANSITIONS.get(current, set())
                if new_status not in allowed:
                    raise ValueError(
                        f"Illegal execution state transition: {current} -> {new_status}"
                    )
                op.execution_status = new_status

            now = datetime.utcnow()
            if worker_lease is not None:
                op.worker_lease = worker_lease
                op.lease_heartbeat = now
            elif new_status == ExecutionStatus.PROCESSING:
                op.lease_heartbeat = now

            if progress is not None:
                op.progress = float(progress)

            if new_status == ExecutionStatus.COMPLETED:
                op.progress = 1.0
                op.completed_at = now
                if result is not None:
                    op.result_json = json.dumps(result)
            elif new_status in (
                ExecutionStatus.FAILED,
                ExecutionStatus.INTERRUPTED,
                ExecutionStatus.CANCELLED,
            ):
                op.completed_at = now
                if error is not None:
                    structured = classify_operation_error(error)
                    op.error_json = json.dumps(structured)

            session.commit()
            return True

    def update_operation_persistence_status(
        self,
        operation_id: str,
        new_status: str,
    ) -> bool:
        """
        Update persistence status with strict state machine validation and terminal immutability.
        """
        with self.get_session() as session:
            op = session.query(OperationModel).filter_by(operation_id=operation_id).first()
            if not op:
                return False

            current = op.persistence_status
            if new_status != current:
                allowed = PersistenceStatus.ALLOWED_TRANSITIONS.get(current, set())
                if new_status not in allowed:
                    raise ValueError(
                        f"Illegal persistence state transition: {current} -> {new_status}"
                    )
                op.persistence_status = new_status

            session.commit()
            return True

    def recover_orphaned_operations(
        self,
        is_pid_alive_fn: Optional[Any] = None,
    ) -> int:
        """
        Startup recovery: check active worker lease before marking operations interrupted.
        If worker lease PID is alive, leaves it in processing.
        If dead or missing, marks INTERRUPTED with structured WORKER_CRASHED error.
        """
        def _default_pid_alive(lease: Optional[str]) -> bool:
            if not lease:
                return False
            pid_digits = re.sub(r"[^\d]", "", lease)
            if not pid_digits:
                return False
            try:
                pid = int(pid_digits)
                os.kill(pid, 0)
                return True
            except ProcessLookupError:
                return False
            except PermissionError:
                return True
            except OSError:
                return False

        check_fn = is_pid_alive_fn or _default_pid_alive
        interrupted_count = 0

        with self.get_session() as session:
            processing_ops = (
                session.query(OperationModel)
                .filter_by(execution_status=ExecutionStatus.PROCESSING)
                .all()
            )
            for op in processing_ops:
                if not op.worker_lease or not check_fn(op.worker_lease):
                    op.execution_status = ExecutionStatus.INTERRUPTED
                    op.completed_at = datetime.utcnow()
                    op.error_json = json.dumps(
                        classify_operation_error(
                            "WORKER_CRASHED: Worker process stopped unexpectedly"
                        )
                    )
                    interrupted_count += 1
                    logger.warning(
                        "Orphaned operation %s (lease: %s) marked INTERRUPTED on startup recovery",
                        op.operation_id,
                        op.worker_lease,
                    )
            session.commit()
        return interrupted_count

    # ==========================================================================
    # Workflow Persistence & Run Repository (Phase 2)
    # ==========================================================================

    def create_workflow_definition(
        self,
        name: str,
        definition: Dict[str, Any],
        workspace_id: Optional[str] = None,
        description: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Create a workflow definition and its initial revision 1 snapshot."""
        now = datetime.utcnow()
        workflow_id = generate_workflow_id()
        revision_id = generate_workflow_revision_id()
        with self.get_session() as session:
            wf = WorkflowDefinitionModel(
                workflow_id=workflow_id,
                name=name,
                description=description,
                workspace_id=workspace_id,
                current_revision=1,
                definition_json=definition,
                created_at=now,
                updated_at=now,
            )
            rev = WorkflowRevisionModel(
                revision_id=revision_id,
                workflow_id=workflow_id,
                revision_number=1,
                definition_json=definition,
                created_at=now,
            )
            session.add(wf)
            session.add(rev)
            session.commit()
            return wf.to_dict()

    def list_workflow_definitions(
        self,
        workspace_id: Optional[str] = None,
        limit: int = 50,
    ) -> List[Dict[str, Any]]:
        """List non-deleted workflow definitions ordered by updated_at desc."""
        with self.get_session() as session:
            q = session.query(WorkflowDefinitionModel).filter(
                WorkflowDefinitionModel.deleted_at.is_(None)
            )
            if workspace_id is not None:
                q = q.filter(WorkflowDefinitionModel.workspace_id == workspace_id)
            rows = (
                q.order_by(desc(WorkflowDefinitionModel.updated_at))
                .limit(max(1, min(limit, 200)))
                .all()
            )
            return [r.to_dict() for r in rows]

    def get_workflow_definition(self, workflow_id: str) -> Optional[Dict[str, Any]]:
        """Get a non-deleted workflow definition by ID."""
        with self.get_session() as session:
            row = (
                session.query(WorkflowDefinitionModel)
                .filter(
                    WorkflowDefinitionModel.workflow_id == workflow_id,
                    WorkflowDefinitionModel.deleted_at.is_(None),
                )
                .first()
            )
            return row.to_dict() if row else None

    def update_workflow_definition(
        self,
        workflow_id: str,
        name: Optional[str],
        definition: Dict[str, Any],
        expected_revision: int,
        description: Optional[str] = None,
    ) -> Tuple[Optional[Dict[str, Any]], bool]:
        """
        Update workflow definition with optimistic revision check.
        Returns (updated_dict, conflict_flag). Returns (None, False) if not found.
        """
        now = datetime.utcnow()
        with self.get_session() as session:
            row = (
                session.query(WorkflowDefinitionModel)
                .filter(
                    WorkflowDefinitionModel.workflow_id == workflow_id,
                    WorkflowDefinitionModel.deleted_at.is_(None),
                )
                .first()
            )
            if not row:
                return None, False
            if row.current_revision != expected_revision:
                return row.to_dict(), True

            next_rev = row.current_revision + 1
            if name is not None:
                row.name = name
            if description is not None:
                row.description = description
            row.current_revision = next_rev
            row.definition_json = definition
            row.updated_at = now

            rev = WorkflowRevisionModel(
                revision_id=generate_workflow_revision_id(),
                workflow_id=workflow_id,
                revision_number=next_rev,
                definition_json=definition,
                created_at=now,
            )
            session.add(rev)
            session.commit()
            return row.to_dict(), False

    def delete_workflow_definition(self, workflow_id: str) -> bool:
        """Soft-delete a workflow definition (preserves historical runs/assets)."""
        with self.get_session() as session:
            row = (
                session.query(WorkflowDefinitionModel)
                .filter(
                    WorkflowDefinitionModel.workflow_id == workflow_id,
                    WorkflowDefinitionModel.deleted_at.is_(None),
                )
                .first()
            )
            if not row:
                return False
            row.deleted_at = datetime.utcnow()
            session.commit()
            return True

    def list_workflow_revisions(self, workflow_id: str) -> List[Dict[str, Any]]:
        """List immutable revisions for a workflow definition."""
        with self.get_session() as session:
            rows = (
                session.query(WorkflowRevisionModel)
                .filter(WorkflowRevisionModel.workflow_id == workflow_id)
                .order_by(desc(WorkflowRevisionModel.revision_number))
                .all()
            )
            return [r.to_dict() for r in rows]

    def create_workflow_run(
        self,
        workspace_id: str,
        snapshot: Dict[str, Any],
        node_specs: List[Tuple[str, str]],
        workflow_id: Optional[str] = None,
        revision_number: Optional[int] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[Dict[str, Any], List[Dict[str, Any]], bool]:
        with ProcessFileLock():
            return self._create_workflow_run_locked(
                workspace_id,
                snapshot,
                node_specs,
                workflow_id,
                revision_number,
                idempotency_key,
            )

    def _create_workflow_run_locked(
        self,
        workspace_id: str,
        snapshot: Dict[str, Any],
        node_specs: List[Tuple[str, str]],
        workflow_id: Optional[str] = None,
        revision_number: Optional[int] = None,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[Dict[str, Any], List[Dict[str, Any]], bool]:
        """
        Create an immutable workflow run + initial pending node attempts.
        Returns (run_dict, attempt_dicts, is_new).
        """
        with self.get_session() as session:
            if session.query(WorkspaceModel).filter_by(workspace_id=workspace_id).first() is None:
                raise ValueError(f"Workspace not found: {workspace_id}")

            def _existing_result(existing: WorkflowRunModel):
                if (
                    existing.workflow_id != workflow_id
                    or existing.revision_number != revision_number
                    or existing.snapshot_json != snapshot
                ):
                    raise WorkflowRunIdempotencyConflict(
                        "Idempotency key was already used for a different workflow request"
                    )
                attempts = (
                    session.query(WorkflowNodeAttemptModel)
                    .filter(WorkflowNodeAttemptModel.run_id == existing.run_id)
                    .order_by(asc(WorkflowNodeAttemptModel.created_at))
                    .all()
                )
                return existing.to_dict(), [a.to_dict() for a in attempts], False

            if idempotency_key:
                existing = (
                    session.query(WorkflowRunModel)
                    .filter(
                        WorkflowRunModel.workspace_id == workspace_id,
                        WorkflowRunModel.idempotency_key == idempotency_key,
                    )
                    .first()
                )
                if existing:
                    return _existing_result(existing)

            now = datetime.utcnow()
            run_id = generate_workflow_run_id()
            run_row = WorkflowRunModel(
                run_id=run_id,
                workflow_id=workflow_id,
                revision_number=revision_number,
                workspace_id=workspace_id,
                status="queued",
                idempotency_key=idempotency_key,
                snapshot_json=snapshot,
                created_at=now,
                heartbeat_at=now,
            )
            session.add(run_row)

            attempt_rows: List[WorkflowNodeAttemptModel] = []
            for node_id, node_type in node_specs:
                att = WorkflowNodeAttemptModel(
                    attempt_id=generate_workflow_attempt_id(),
                    run_id=run_id,
                    node_id=node_id,
                    node_type=node_type,
                    attempt_number=1,
                    status="pending",
                    created_at=now,
                )
                session.add(att)
                attempt_rows.append(att)

            try:
                session.commit()
            except IntegrityError:
                session.rollback()
                if idempotency_key:
                    existing = (
                        session.query(WorkflowRunModel)
                        .filter(
                            WorkflowRunModel.workspace_id == workspace_id,
                            WorkflowRunModel.idempotency_key == idempotency_key,
                        )
                        .first()
                    )
                    if existing:
                        return _existing_result(existing)
                raise
            return run_row.to_dict(), [a.to_dict() for a in attempt_rows], True

    def get_workflow_run(self, run_id: str) -> Optional[Tuple[Dict[str, Any], List[Dict[str, Any]]]]:
        """Get a workflow run and its node attempts."""
        with self.get_session() as session:
            run_row = session.query(WorkflowRunModel).filter_by(run_id=run_id).first()
            if not run_row:
                return None
            attempts = (
                session.query(WorkflowNodeAttemptModel)
                .filter_by(run_id=run_id)
                .order_by(asc(WorkflowNodeAttemptModel.created_at))
                .all()
            )
            return run_row.to_dict(), [a.to_dict() for a in attempts]

    def list_workflow_runs(
        self,
        workspace_id: Optional[str] = None,
        workflow_id: Optional[str] = None,
        limit: int = 50,
    ) -> List[Dict[str, Any]]:
        """List workflow runs ordered by created_at desc."""
        with self.get_session() as session:
            q = session.query(WorkflowRunModel)
            if workspace_id is not None:
                q = q.filter(WorkflowRunModel.workspace_id == workspace_id)
            if workflow_id is not None:
                q = q.filter(WorkflowRunModel.workflow_id == workflow_id)
            rows = (
                q.order_by(desc(WorkflowRunModel.created_at))
                .limit(max(1, min(limit, 200)))
                .all()
            )
            return [r.to_dict() for r in rows]

    def update_workflow_run_status(
        self,
        run_id: str,
        status: str,
        error: Optional[Dict[str, Any]] = None,
        started_at: Optional[datetime] = None,
        completed_at: Optional[datetime] = None,
    ) -> Optional[Dict[str, Any]]:
        """Update workflow run status and timestamps."""
        with self.get_session() as session:
            row = session.query(WorkflowRunModel).filter_by(run_id=run_id).first()
            if not row:
                return None
            if row.status in ("completed", "failed", "cancelled", "interrupted") and row.status != status:
                return row.to_dict()
            row.status = status
            row.heartbeat_at = datetime.utcnow()
            if error is not None:
                row.error_json = error
            if started_at is not None and row.started_at is None:
                row.started_at = started_at
            if completed_at is not None:
                row.completed_at = completed_at
            session.commit()
            return row.to_dict()

    def update_workflow_node_attempt(
        self,
        attempt_id: str,
        status: str,
        operation_id: Optional[str] = None,
        job_id: Optional[str] = None,
        input_asset_ids: Optional[Dict[str, str]] = None,
        output_asset_id: Optional[str] = None,
        error: Optional[Dict[str, Any]] = None,
        started_at: Optional[datetime] = None,
        completed_at: Optional[datetime] = None,
    ) -> Optional[Dict[str, Any]]:
        """Update a workflow node attempt record."""
        with self.get_session() as session:
            row = session.query(WorkflowNodeAttemptModel).filter_by(attempt_id=attempt_id).first()
            if not row:
                return None
            row.status = status
            if operation_id is not None:
                row.operation_id = operation_id
            if job_id is not None:
                row.job_id = job_id
            if input_asset_ids is not None:
                row.input_asset_ids_json = input_asset_ids
            if output_asset_id is not None:
                row.output_asset_id = output_asset_id
            if error is not None:
                row.error_json = error
            if started_at is not None and row.started_at is None:
                row.started_at = started_at
            if completed_at is not None:
                row.completed_at = completed_at
            session.commit()
            return row.to_dict()

    def heartbeat_workflow_run(self, run_id: str) -> bool:
        """Refresh the orchestration lease for an active workflow run."""
        with self.get_session() as session:
            updated = (
                session.query(WorkflowRunModel)
                .filter(
                    WorkflowRunModel.run_id == run_id,
                    WorkflowRunModel.status.in_(["queued", "running"]),
                )
                .update({"heartbeat_at": datetime.utcnow()}, synchronize_session=False)
            )
            session.commit()
            return bool(updated)

    def acquire_agent_conversation_lease(
        self,
        conversation_id: str,
        owner_token: str,
        ttl_seconds: int = 300,
    ) -> bool:
        """Acquire a cross-process conversation lease using one atomic SQLite update."""
        if not self.database_url.startswith("sqlite"):
            raise RuntimeError("Agent conversation leases require the configured SQLite authority")
        now = datetime.utcnow()
        expires = now + timedelta(seconds=max(30, min(ttl_seconds, 1800)))
        now_value = now.isoformat(sep=" ")
        expires_value = expires.isoformat(sep=" ")
        with self.get_session() as session:
            session.execute(
                text(
                    "INSERT OR IGNORE INTO agent_conversation_leases "
                    "(conversation_id, owner_token, expires_at) VALUES (:conversation_id, NULL, :expires_at)"
                ),
                {"conversation_id": conversation_id, "expires_at": now_value},
            )
            changed = session.execute(
                text(
                    "UPDATE agent_conversation_leases SET owner_token = :owner_token, expires_at = :expires_at "
                    "WHERE conversation_id = :conversation_id "
                    "AND (owner_token IS NULL OR expires_at <= :now OR owner_token = :owner_token)"
                ),
                {
                    "conversation_id": conversation_id,
                    "owner_token": owner_token,
                    "expires_at": expires_value,
                    "now": now_value,
                },
            ).rowcount
            session.commit()
            return changed == 1

    def release_agent_conversation_lease(self, conversation_id: str, owner_token: str) -> bool:
        """Release only the lease owned by this exact request."""
        with self.get_session() as session:
            changed = session.execute(
                text(
                    "UPDATE agent_conversation_leases SET owner_token = NULL, expires_at = :now "
                    "WHERE conversation_id = :conversation_id AND owner_token = :owner_token"
                ),
                {
                    "conversation_id": conversation_id,
                    "owner_token": owner_token,
                    "now": datetime.utcnow().isoformat(sep=" "),
                },
            ).rowcount
            session.commit()
            return changed == 1

    def upsert_agent_conversation(
        self,
        conversation_id: str,
        title: str,
        messages: list,
        workspace_id: Optional[str] = None,
        expected_version: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Create or update a persisted Agent thread with optimistic concurrency."""
        now = datetime.utcnow()
        with self.get_session() as session:
            session.execute(
                text(
                    "INSERT OR IGNORE INTO agent_conversation_revisions "
                    "(conversation_id, version) VALUES (:conversation_id, 0)"
                ),
                {"conversation_id": conversation_id},
            )
            revision = session.query(AgentConversationRevisionModel).filter_by(
                conversation_id=conversation_id
            ).first()
            if revision is None:
                raise RuntimeError("Conversation revision record could not be initialized")
            current_version = int(revision.version)
            if expected_version is not None and expected_version != current_version:
                session.rollback()
                raise ValueError(
                    f"Conversation version conflict: expected {expected_version}, current {current_version}"
                )
            changed = (
                session.query(AgentConversationRevisionModel)
                .filter_by(conversation_id=conversation_id, version=current_version)
                .update({"version": current_version + 1}, synchronize_session=False)
            )
            if changed != 1:
                session.rollback()
                raise ValueError("Conversation changed during save; reload before retrying")
            row = session.query(AgentConversationModel).filter_by(
                conversation_id=conversation_id
            ).first()
            if row is None:
                row = AgentConversationModel(
                    conversation_id=conversation_id,
                    title=(title or "New chat")[:255],
                    workspace_id=workspace_id,
                    messages_json=messages or [],
                    created_at=now,
                    updated_at=now,
                )
                session.add(row)
            else:
                row.title = (title or "New chat")[:255]
                row.workspace_id = workspace_id or row.workspace_id
                row.messages_json = messages or []
                row.updated_at = now
            session.commit()
            session.refresh(row)
            result = row.to_dict(include_messages=False)
            result["version"] = current_version + 1
            session.expunge(row)
            return result

    def get_agent_conversation(self, conversation_id: str) -> Optional[Dict[str, Any]]:
        with self.get_session() as session:
            row = session.query(AgentConversationModel).filter_by(
                conversation_id=conversation_id
            ).first()
            if row is None:
                return None
            result = row.to_dict(include_messages=True)
            revision = session.query(AgentConversationRevisionModel).filter_by(
                conversation_id=conversation_id
            ).first()
            result["version"] = int(revision.version) if revision else 0
            session.expunge(row)
            return result

    def list_agent_conversations(self) -> List[Dict[str, Any]]:
        with self.get_session() as session:
            rows = (
                session.query(AgentConversationModel)
                .order_by(AgentConversationModel.updated_at.desc())
                .all()
            )
            revisions = {
                item.conversation_id: int(item.version)
                for item in session.query(AgentConversationRevisionModel).all()
            }
            result = [row.to_dict(include_messages=False) for row in rows]
            for item in result:
                item["version"] = revisions.get(item["conversation_id"], 0)
            for row in rows:
                session.expunge(row)
            return result

    def delete_agent_conversation(self, conversation_id: str) -> bool:
        with self.get_session() as session:
            row = session.query(AgentConversationModel).filter_by(
                conversation_id=conversation_id
            ).first()
            if row is None:
                return False
            session.query(AgentToolApprovalModel).filter_by(
                conversation_id=conversation_id
            ).delete(synchronize_session=False)
            session.query(AgentToolInvocationModel).filter_by(
                conversation_id=conversation_id
            ).delete(synchronize_session=False)
            session.query(AgentConversationRevisionModel).filter_by(
                conversation_id=conversation_id
            ).delete(synchronize_session=False)
            session.delete(row)
            session.commit()
            return True

    def create_agent_tool_approval(
        self,
        conversation_id: str,
        request_id: str,
        call_id: str,
        workspace_id: Optional[str],
        tool_name: str,
        arguments: Dict[str, Any],
        ttl_seconds: int = 180,
    ) -> Dict[str, Any]:
        """Persist a short-lived approval bound to one exact destructive invocation."""
        import uuid

        now = datetime.utcnow()
        encoded = json.dumps(arguments, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        row = AgentToolApprovalModel(
            approval_id=f"ap_{uuid.uuid4().hex}",
            conversation_id=conversation_id,
            request_id=request_id,
            call_id=call_id,
            workspace_id=workspace_id,
            tool_name=tool_name,
            arguments_json=arguments,
            arguments_hash=hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
            status="pending",
            created_at=now,
            expires_at=now + timedelta(seconds=max(30, min(ttl_seconds, 600))),
        )
        with self.get_session() as session:
            session.add(row)
            session.commit()
            session.refresh(row)
            result = row.to_dict()
            session.expunge(row)
            return result

    def begin_agent_tool_invocation(
        self,
        conversation_id: str,
        request_id: str,
        tool_name: str,
        arguments_hash: str,
    ) -> Dict[str, Any]:
        """Claim one mutating tool invocation; retries return its durable prior state."""
        key_source = f"{conversation_id}:{request_id}:{tool_name}:{arguments_hash}"
        invocation_key = hashlib.sha256(key_source.encode("utf-8")).hexdigest()
        now = datetime.utcnow()
        with self.get_session() as session:
            inserted = session.execute(
                text(
                    "INSERT OR IGNORE INTO agent_tool_invocations "
                    "(invocation_key, conversation_id, request_id, tool_name, arguments_hash, status, "
                    "result_json, error, created_at, updated_at) "
                    "VALUES (:key, :conversation_id, :request_id, :tool_name, :arguments_hash, "
                    "'running', NULL, NULL, :now, :now)"
                ),
                {
                    "key": invocation_key,
                    "conversation_id": conversation_id,
                    "request_id": request_id,
                    "tool_name": tool_name,
                    "arguments_hash": arguments_hash,
                    "now": now.isoformat(sep=" "),
                },
            ).rowcount
            session.commit()
            if inserted == 1:
                return {"key": invocation_key, "status": "started"}
            row = session.query(AgentToolInvocationModel).filter_by(
                invocation_key=invocation_key
            ).first()
            if not row:
                raise RuntimeError("Could not read durable Agent invocation state")
            return {
                "key": invocation_key,
                "status": row.status,
                "result": row.result_json,
                "error": row.error,
            }

    def finish_agent_tool_invocation(
        self,
        invocation_key: str,
        status: str,
        result: Optional[Dict[str, Any]] = None,
        error: Optional[str] = None,
    ) -> bool:
        if status not in {"completed", "failed"}:
            raise ValueError("Invalid Agent invocation terminal status")
        with self.get_session() as session:
            changed = (
                session.query(AgentToolInvocationModel)
                .filter_by(invocation_key=invocation_key, status="running")
                .update(
                    {
                        "status": status,
                        "result_json": result,
                        "error": error,
                        "updated_at": datetime.utcnow(),
                    },
                    synchronize_session=False,
                )
            )
            session.commit()
            return bool(changed)

    def get_agent_tool_approval(self, approval_id: str) -> Optional[Dict[str, Any]]:
        with self.get_session() as session:
            row = session.query(AgentToolApprovalModel).filter_by(
                approval_id=approval_id
            ).first()
            return row.to_dict() if row else None

    def get_agent_tool_invocation(
        self,
        conversation_id: str,
        request_id: str,
        tool_name: str,
        arguments_hash: str,
    ) -> Optional[Dict[str, Any]]:
        """Read the durable result for one exact Agent invocation."""
        key_source = f"{conversation_id}:{request_id}:{tool_name}:{arguments_hash}"
        invocation_key = hashlib.sha256(key_source.encode("utf-8")).hexdigest()
        with self.get_session() as session:
            row = session.query(AgentToolInvocationModel).filter_by(
                invocation_key=invocation_key
            ).first()
            if row is None:
                return None
            return {
                "status": row.status,
                "result": row.result_json,
                "error": row.error,
                "updated_at": row.updated_at.isoformat() if row.updated_at else None,
            }

    def consume_agent_tool_approval(
        self,
        approval_id: str,
        conversation_id: str,
        tool_name: str,
        workspace_id: Optional[str],
        arguments_hash: str,
    ) -> Optional[Dict[str, Any]]:
        """Atomically consume a matching, unexpired approval exactly once."""
        now = datetime.utcnow()
        with self.get_session() as session:
            changed = (
                session.query(AgentToolApprovalModel)
                .filter(
                    AgentToolApprovalModel.approval_id == approval_id,
                    AgentToolApprovalModel.conversation_id == conversation_id,
                    AgentToolApprovalModel.tool_name == tool_name,
                    AgentToolApprovalModel.workspace_id == workspace_id,
                    AgentToolApprovalModel.arguments_hash == arguments_hash,
                    AgentToolApprovalModel.status == "pending",
                    AgentToolApprovalModel.expires_at > now,
                )
                .update(
                    {"status": "consumed", "consumed_at": now},
                    synchronize_session=False,
                )
            )
            if changed != 1:
                session.rollback()
                return None
            session.commit()
            row = session.query(AgentToolApprovalModel).filter_by(
                approval_id=approval_id
            ).first()
            return row.to_dict() if row else None

    def deny_agent_tool_approval(self, approval_id: str, conversation_id: str) -> bool:
        with self.get_session() as session:
            changed = (
                session.query(AgentToolApprovalModel)
                .filter(
                    AgentToolApprovalModel.approval_id == approval_id,
                    AgentToolApprovalModel.conversation_id == conversation_id,
                    AgentToolApprovalModel.status == "pending",
                    AgentToolApprovalModel.expires_at > datetime.utcnow(),
                )
                .update({"status": "denied"}, synchronize_session=False)
            )
            session.commit()
            return bool(changed)

    def get_agent_settings(self) -> Dict[str, Any]:
        with self.get_session() as session:
            row = session.query(AgentSettingsModel).filter_by(id="default").first()
            if row is None:
                return {}
            data = dict(row.settings_json or {})
            session.expunge(row)
            return data

    def upsert_agent_settings(self, settings: Dict[str, Any]) -> Dict[str, Any]:
        now = datetime.utcnow()
        with self.get_session() as session:
            row = session.query(AgentSettingsModel).filter_by(id="default").first()
            if row is None:
                row = AgentSettingsModel(id="default", settings_json=dict(settings), updated_at=now)
                session.add(row)
            else:
                row.settings_json = dict(settings)
                row.updated_at = now
            session.commit()
            session.refresh(row)
            data = dict(row.settings_json or {})
            session.expunge(row)
            return data

    def recover_orphaned_workflow_runs(self, stale_after_seconds: Optional[int] = None) -> int:
        """Interrupt orphaned runs; multi-worker callers recover only expired leases."""
        now = datetime.utcnow()
        cutoff = now - timedelta(seconds=max(1, stale_after_seconds)) if stale_after_seconds is not None else None
        count = 0
        with self.get_session() as session:
            active_runs = (
                session.query(WorkflowRunModel)
                .filter(WorkflowRunModel.status.in_(["queued", "running"]))
                .all()
            )
            for run in active_runs:
                last_heartbeat = run.heartbeat_at or run.started_at or run.created_at
                if cutoff is not None and last_heartbeat and last_heartbeat >= cutoff:
                    continue
                claim = session.query(WorkflowRunModel).filter(
                    WorkflowRunModel.run_id == run.run_id,
                    WorkflowRunModel.status.in_(["queued", "running"]),
                    WorkflowRunModel.heartbeat_at == run.heartbeat_at,
                )
                updated = claim.update(
                    {
                        "status": "interrupted",
                        "completed_at": now,
                        "heartbeat_at": now,
                        "error_json": {
                            "code": "WORKER_CRASHED",
                            "message": "Workflow orchestration heartbeat expired; the run can be retried.",
                            "retryable": True,
                        },
                    },
                    synchronize_session=False,
                )
                if not updated:
                    continue
                attempts = (
                    session.query(WorkflowNodeAttemptModel)
                    .filter(
                        WorkflowNodeAttemptModel.run_id == run.run_id,
                        WorkflowNodeAttemptModel.status.in_(["pending", "queued", "running"]),
                    )
                    .all()
                )
                for att in attempts:
                    att.status = "cancelled" if att.status == "pending" else "failed"
                    att.completed_at = now
                count += 1
            session.commit()
        return count




