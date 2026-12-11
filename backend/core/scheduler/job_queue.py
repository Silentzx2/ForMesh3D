import asyncio
import copy
import hashlib
import logging
import re
import shutil
import time
import uuid
from collections import deque
from datetime import datetime
from enum import Enum
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .database_manager import DatabaseManager
from .database_models import (
    JobModel,
    OperationModel,
    ExecutionStatus,
)
from core.utils.file_utils import get_storage_base_dir, get_workspace_storage_manager
from .database_models import JobStatus as DBJobStatus

logger = logging.getLogger(__name__)

def cleanup_canonical_asset_workspace(
    result: Optional[Dict[str, Any]],
    expected_workspace_ids: Optional[set[str]] = None,
) -> Optional[str]:
    """Remove legacy job-owned artifacts; canonical workspace data is user-persisted."""
    asset_root = (result or {}).get("asset_root")
    if not asset_root:
        return None
    allowed_ids = {
        value for value in (expected_workspace_ids or set()) if isinstance(value, str)
    }
    for key in ("job_id", "workspace_id"):
        value = (result or {}).get(key)
        if isinstance(value, str):
            allowed_ids.add(value)

    try:
        storage_root = get_storage_base_dir().resolve()
        raw_root = Path(asset_root)
        relative = raw_root.relative_to(storage_root)
        if not raw_root.is_absolute() or raw_root.is_symlink():
            raise ValueError("asset_root must be absolute and non-symlink")
        preserve_workspace = False
        if len(relative.parts) == 1 and relative.name in allowed_ids:
            canonical_root = get_workspace_storage_manager().get_workspace_dir(relative.name)
            preserve_workspace = True
        elif len(relative.parts) == 2 and relative.parts[0] == "meshes" and relative.name in allowed_ids:
            legacy_parent = storage_root / "meshes"
            if legacy_parent.is_symlink() or legacy_parent.resolve() != legacy_parent:
                raise ValueError("legacy asset root parent is not canonical")
            canonical_root = raw_root
        else:
            raise ValueError("asset_root is not an owned workspace")

        current = storage_root
        for part in relative.parts:
            current = current / part
            if current.is_symlink():
                raise ValueError("asset_root contains a symlink")
        if raw_root != canonical_root or canonical_root.resolve() != canonical_root:
            raise ValueError("asset_root is not canonical")
        if canonical_root.exists() and not canonical_root.is_dir():
            raise ValueError("asset_root is not a directory")
    except (OSError, RuntimeError, TypeError, ValueError) as exc:
        logger.warning("Skipping retention cleanup for invalid asset workspace %s: %s", asset_root, exc)
        return "invalid_asset_workspace"

    if preserve_workspace or not canonical_root.exists():
        return None
    try:
        shutil.rmtree(canonical_root)
    except FileNotFoundError:
        return None
    except OSError as exc:
        logger.warning("Failed to remove retained asset workspace %s: %s", canonical_root, exc)
        return str(exc)
    return None


def classify_job_error(error: str) -> str:
    message = (error or "").lower()
    if "cuda out of memory" in message or "out of memory" in message:
        return "CUDA_OOM"
    if "insufficient vram" in message or ("vram" in message and "requirement" in message):
        return "INSUFFICIENT_VRAM"
    if "weights" in message or "checkpoint" in message or "model load" in message:
        return "MODEL_NOT_READY"
    if "input" in message and "not found" in message:
        return "INPUT_NOT_FOUND"
    if "timeout" in message:
        return "JOB_TIMEOUT"
    if "cancel" in message:
        return "JOB_CANCELLED"
    return "JOB_FAILED"


class JobStatus(Enum):
    QUEUED = "queued"
    PROCESSING = "processing"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class JobRequest:
    """Represents a job request in the system"""

    def __init__(
        self,
        feature: str,
        inputs: Dict[str, Any],
        model_preference: Optional[str] = None,
        priority: int = 1,
        timeout_seconds: int = 3600,
        metadata: Optional[Dict[str, Any]] = None,
        user_id: Optional[str] = None,
        explicit_job_id: Optional[str] = None,
    ):
        # Idempotent job id reuse: if an explicit id is supplied (retry of a
        # failed generation for the same image+model) it is used as-is so the
        # caller can resume the same job instead of spinning up a duplicate.
        if explicit_job_id:
            self.job_id = explicit_job_id
        else:
            # Build a human-readable job_id: <name>_<6-char-hash>
            raw_name = (
                inputs.get("asset_name")
                or inputs.get("image_name")
                or inputs.get("name")
                or feature
                or "job"
            )
            # Clean: strip extension, special chars, limit length
            clean_name = str(raw_name).rsplit(".", 1)[0]
            clean_name = re.sub(r"[^a-zA-Z0-9_-]", "_", clean_name).strip("_")[:40] or "job"
            # Stable hash from name + timestamp + random for uniqueness
            hash_input = f"{clean_name}:{time.time_ns()}:{uuid.uuid4().hex}"
            short_hash = hashlib.sha256(hash_input.encode()).hexdigest()[:6]
            self.job_id = f"{clean_name}_{short_hash}"
        self.feature = feature
        self.inputs = inputs
        self.model_preference = model_preference
        self.priority = priority
        self.timeout_seconds = timeout_seconds
        self.metadata = metadata or {}
        self.user_id = user_id  # User who submitted the job

        # Status tracking
        self.status = JobStatus.QUEUED
        self.created_at = datetime.utcnow()
        self.started_at: Optional[datetime] = None
        self.completed_at: Optional[datetime] = None
        self.result: Optional[Dict[str, Any]] = None
        self.error: Optional[str] = None
        self.progress: float = 0.0
        self.assigned_model: Optional[str] = None

        # Retry tracking (0 = fail immediately without auto-retry loops)
        self.retry_count: int = 0
        self.max_retries: int = 0  # 0: no automatic retry loop; user decides when to retry
        self.last_retry_at: Optional[datetime] = None
        self.retry_reason: Optional[str] = None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "JobRequest":
        """Create JobRequest from dictionary representation"""
        job = cls(
            feature=data["feature"],
            inputs=data["inputs"],
            model_preference=data.get("model_preference"),
            priority=data.get("priority", 1),
            timeout_seconds=data.get("timeout_seconds", 3600),
            metadata=data.get("metadata", {}),
            user_id=data.get("user_id"),
        )

        # Restore additional fields
        job.job_id = data["job_id"]
        job.status = JobStatus(data["status"])
        job.progress = data.get("progress", 0.0)
        job.assigned_model = data.get("assigned_model")

        # Parse datetime fields
        job.created_at = datetime.fromisoformat(data["created_at"])
        if data.get("started_at"):
            job.started_at = datetime.fromisoformat(data["started_at"])
        if data.get("completed_at"):
            job.completed_at = datetime.fromisoformat(data["completed_at"])

        job.result = data.get("result")
        job.error = data.get("error")

        # Restore retry tracking
        job.retry_count = data.get("retry_count", 0)
        job.max_retries = data.get("max_retries", 4)
        if data.get("last_retry_at"):
            job.last_retry_at = datetime.fromisoformat(data["last_retry_at"])
        job.retry_reason = data.get("retry_reason")

        return job

    @classmethod
    def from_job_model(cls, job_model: "JobModel") -> "JobRequest":
        """Create JobRequest from JobModel database object"""
        job = cls(
            feature=job_model.feature,  # type: ignore
            inputs=job_model.inputs,  # type: ignore
            model_preference=job_model.model_preference,  # type: ignore
            priority=job_model.priority,  # type: ignore
            timeout_seconds=job_model.timeout_seconds,  # type: ignore
            metadata=job_model.job_metadata or {},  # type: ignore
            user_id=getattr(job_model, 'user_id', None),  # type: ignore
        )

        # Restore additional fields
        job.job_id = job_model.job_id  # type: ignore
        job.status = JobStatus(job_model.status)  # type: ignore
        job.progress = job_model.progress  # type: ignore
        job.assigned_model = job_model.assigned_model  # type: ignore

        # Restore datetime fields
        job.created_at = job_model.created_at  # type: ignore
        job.started_at = job_model.started_at  # type: ignore
        job.completed_at = job_model.completed_at  # type: ignore

        job.result = job_model.result  # type: ignore
        job.error = job_model.error  # type: ignore

        # Restore retry tracking
        job.retry_count = job_model.retry_count  # type: ignore
        job.max_retries = job_model.max_retries  # type: ignore
        job.last_retry_at = job_model.last_retry_at  # type: ignore
        job.retry_reason = job_model.retry_reason  # type: ignore

        return job

    def _append_log(self, stage: str, message: str, level: str = "info") -> None:
        logs = self.metadata.setdefault("logs", [])
        logs.append(
            {
                "stage": stage,
                "progress": round(self.progress * 100, 2),
                "message": message,
                "level": level,
                "timestamp": datetime.utcnow().isoformat(),
            }
        )
        self.metadata["logs"] = logs[-100:]

    def to_dict(self) -> Dict[str, Any]:
        """Convert job to dictionary representation"""
        return {
            "job_id": self.job_id,
            "feature": self.feature,
            "inputs": self.inputs,
            "model_preference": self.model_preference,
            "priority": self.priority,
            "timeout_seconds": self.timeout_seconds,
            "user_id": self.user_id,
            "status": self.status.value,
            "progress": self.progress,
            "stage": self.metadata.get("stage"),
            "message": self.metadata.get("message"),
            "logs": self.metadata.get("logs", []),
            "assigned_model": self.assigned_model,
            "created_at": self.created_at.isoformat(),
            "started_at": self.started_at.isoformat() if self.started_at else None,
            "completed_at": self.completed_at.isoformat()
            if self.completed_at
            else None,
            "result": self.result,
            "error": self.error,
            "error_code": self.metadata.get("error_code"),
            "metadata": self.metadata,
            "retry_count": self.retry_count,
            "max_retries": self.max_retries,
            "last_retry_at": self.last_retry_at.isoformat()
            if self.last_retry_at
            else None,
            "retry_reason": self.retry_reason,
        }

    def is_expired(self) -> bool:
        """Check if job has exceeded timeout"""
        if self.started_at and self.status == JobStatus.PROCESSING:
            elapsed = datetime.utcnow() - self.started_at
            return elapsed.total_seconds() > self.timeout_seconds
        return False

    def is_waiting_too_long(self) -> bool:
        """Check if job has been waiting in queue for more than 1 hour (impossible job detection)"""
        elapsed = datetime.utcnow() - self.created_at
        return elapsed.total_seconds() > 3600  # 1 hour in seconds

    def mark_started(self, model_id: str):
        """Mark job as started"""
        if self.status not in (JobStatus.QUEUED, JobStatus.PROCESSING):
            return
        self.status = JobStatus.PROCESSING
        self.started_at = datetime.utcnow()
        self.assigned_model = model_id
        self.progress = 0.25
        self.metadata["stage"] = "loading_model"
        self.metadata["message"] = "Loading model on GPU..."
        self._append_log("loading_model", "Loading model on GPU...")

    def mark_completed(self, result: Dict[str, Any]):
        """Mark job as completed"""
        if self.status in (JobStatus.CANCELLED, JobStatus.FAILED):
            return
        self.status = JobStatus.COMPLETED
        self.completed_at = datetime.utcnow()
        self.result = result
        self.progress = 1.0
        self.metadata["stage"] = "completed"
        self.metadata["message"] = "Production asset is ready."
        self._append_log("completed", "Production asset is ready.")

    def mark_failed(self, error: str):
        """Mark job as failed"""
        if self.status in (JobStatus.CANCELLED, JobStatus.COMPLETED):
            return
        self.status = JobStatus.FAILED
        self.completed_at = datetime.utcnow()
        self.error = error
        self.metadata["stage"] = "failed"
        self.metadata["message"] = error
        self._append_log("failed", error, "error")

    def mark_cancelled(self):
        """Mark job as cancelled"""
        if self.status in (JobStatus.COMPLETED, JobStatus.FAILED, JobStatus.CANCELLED):
            return
        self.status = JobStatus.CANCELLED
        self.completed_at = datetime.utcnow()
        self.metadata["error_code"] = "JOB_CANCELLED"


class JobQueue:
    """Database-backed job queue with timeout handling and persistence"""

    def __init__(
        self,
        max_size: int = 10,
        database_url: Optional[str] = None,
        max_completed_jobs: int = 1000,
        # Legacy parameters for backward compatibility
        persistence_file: Optional[str] = None,
        persistence_interval: int = 30,
    ):
        self.max_size = max_size
        self.max_completed_jobs = max_completed_jobs

        # Initialize database manager
        self.db_manager = DatabaseManager(database_url=database_url)

        # In-memory caches for performance (synchronized with database)
        self._queue_cache = deque()
        self._processing_cache: Dict[str, JobRequest] = {}
        self._completed_cache: Dict[str, JobRequest] = {}
        self._last_progress_persist: Dict[str, float] = {}
        self._progress_persist_interval = 0.75

        # Thread-safe lock for cache operations
        self._cache_lock = asyncio.Lock()

        # Background task management
        self._running = False
        self._cleanup_task: Optional[asyncio.Task] = None

        # Load existing jobs from database on initialization
        self._load_from_database()

    def _load_from_database(self):
        """Load existing jobs from database into memory caches"""
        try:
            # Load queued jobs
            queued_jobs = self.db_manager.get_queued_jobs_ordered()
            for job_model in queued_jobs:
                job_request = JobRequest.from_job_model(job_model)
                self._queue_cache.append(job_request)

            # Load processing jobs
            processing_jobs = self.db_manager.get_jobs_by_status(DBJobStatus.PROCESSING)
            for job_model in processing_jobs:
                job_request = JobRequest.from_job_model(job_model)
                self._processing_cache[job_request.job_id] = job_request

            # Load recent completed jobs
            completed_jobs = self.db_manager.get_jobs_by_status(DBJobStatus.COMPLETED)
            failed_jobs = self.db_manager.get_jobs_by_status(DBJobStatus.FAILED)
            cancelled_jobs = self.db_manager.get_jobs_by_status(DBJobStatus.CANCELLED)

            all_completed = completed_jobs + failed_jobs + cancelled_jobs

            # Sort by completion time and keep only the most recent
            all_completed.sort(
                key=lambda x: x.completed_at or datetime.min,  # type: ignore
                reverse=True,
            )

            for job_model in all_completed[: self.max_completed_jobs]:
                job_request = JobRequest.from_job_model(job_model)
                self._completed_cache[job_request.job_id] = job_request

            logger.info(
                f"Loaded {len(self._queue_cache)} queued, {len(self._processing_cache)} processing, "
                f"and {len(self._completed_cache)} completed jobs from database"
            )

        except Exception as e:
            logger.error(f"Failed to load jobs from database: {e}")
            # Initialize empty caches on error
            self._queue_cache.clear()
            self._processing_cache.clear()
            self._completed_cache.clear()

    async def start_persistence(self):
        """Start background tasks for database synchronization"""
        if not self._running:
            self._running = True
            self._cleanup_task = asyncio.create_task(self._periodic_cleanup())
            logger.info("Started database-backed job queue")

    async def recover_processing_jobs(self, is_pid_alive_fn=None) -> int:
        """Recover processing jobs and operations left behind by a backend restart."""
        recovered = 0
        if hasattr(self.db_manager, "recover_orphaned_operations"):
            recovered += await asyncio.to_thread(
                self.db_manager.recover_orphaned_operations, is_pid_alive_fn
            )

        async with self._cache_lock:
            for job_id, job in list(self._processing_cache.items()):
                job.status = JobStatus.QUEUED
                job.started_at = None
                job.assigned_model = None
                job.progress = 0.0
                job.metadata["stage"] = "recovering"
                job.metadata["message"] = "Recovered after backend restart; waiting for GPU worker."
                job._append_log("recovering", job.metadata["message"])
                if not await asyncio.to_thread(self.db_manager.save_job, job):
                    continue
                del self._processing_cache[job_id]
                self._queue_cache.append(job)
                recovered += 1
            if recovered:
                self._sort_queue_cache()
        return recovered


    async def stop_persistence(self):
        """Stop background tasks"""
        self._running = False
        if self._cleanup_task:
            self._cleanup_task.cancel()
            try:
                await self._cleanup_task
            except asyncio.CancelledError:
                pass
            self._cleanup_task = None

        # Close database connections
        await asyncio.to_thread(self.db_manager.close)
        logger.info("Stopped database-backed job queue")

    async def _periodic_cleanup(self):
        """Periodically clean up old jobs and sync with database"""
        while self._running:
            try:
                # Clean up old completed jobs in database
                cleaned_count = await asyncio.to_thread(
                    self.db_manager.cleanup_old_jobs,
                    self.max_completed_jobs,
                )

                # Sync completed cache with database if needed
                async with self._cache_lock:
                    if len(self._completed_cache) > self.max_completed_jobs:
                        # Keep only the most recent completed jobs in cache
                        sorted_completed = sorted(
                            self._completed_cache.values(),
                            key=lambda job: job.completed_at or datetime.min,
                            reverse=True,
                        )

                        jobs_to_keep = sorted_completed[: self.max_completed_jobs]
                        evicted_jobs = sorted_completed[self.max_completed_jobs :]
                        for evicted_job in evicted_jobs:
                            cleanup_canonical_asset_workspace(
                                evicted_job.result,
                                {
                                    evicted_job.job_id,
                                    (evicted_job.inputs or {}).get("workspace_id"),
                                    (evicted_job.metadata or {}).get("workspace_id"),
                                },
                            )
                        self._completed_cache = {
                            job.job_id: job for job in jobs_to_keep
                        }

                await asyncio.sleep(60)  # Run cleanup every minute

            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Error in periodic cleanup: {e}")
                await asyncio.sleep(60)

    async def enqueue(self, job: JobRequest) -> str:
        """Add job to queue"""
        async with self._cache_lock:
            if len(self._queue_cache) >= self.max_size:
                raise RuntimeError("QUEUE_FULL: Job queue is full")

            # Save to database first
            if not await asyncio.to_thread(self.db_manager.save_job, job):
                raise Exception("Failed to save job to database")

            # Add to cache
            self._queue_cache.append(job)
            self._sort_queue_cache()

            logger.info(f"Enqueued job {job.job_id} for feature {job.feature}")
            return job.job_id

    async def enqueue_front(self, job: JobRequest):
        """Add job to front of queue (for jobs that couldn't be processed due to resources)"""
        async with self._cache_lock:
            if len(self._queue_cache) >= self.max_size:
                raise RuntimeError("QUEUE_FULL: Job queue is full")

            # Save to database first
            if not await asyncio.to_thread(self.db_manager.save_job, job):
                raise Exception("Failed to save job to database")

            # Add to front of cache
            self._queue_cache.appendleft(job)
            logger.info(
                f"Re-enqueued job {job.job_id} to front of queue for feature {job.feature}"
            )

    async def enqueue_operation(
        self,
        operation_id: str,
        workspace_id: str,
        operation_type: str,
        input_asset_id: Optional[str] = None,
        parent_operation_id: Optional[str] = None,
        settings: Optional[Dict[str, Any]] = None,
        temp_dir: Optional[str] = None,
        regenerate: bool = False,
    ) -> Tuple[OperationModel, bool]:
        """Enqueue an operation record with queue cap (10), deduplication, and snapshot immutability."""
        async with self._cache_lock:
            return await asyncio.to_thread(
                self.db_manager.enqueue_operation,
                operation_id=operation_id,
                workspace_id=workspace_id,
                operation_type=operation_type,
                input_asset_id=input_asset_id,
                parent_operation_id=parent_operation_id,
                settings=settings,
                temp_dir=temp_dir,
                queue_cap=self.max_size,
                regenerate=regenerate,
            )

    async def dequeue_operation(self, worker_lease: str) -> Optional[OperationModel]:
        """Atomically claim the next queued operation from SQLite."""
        async with self._cache_lock:
            return await asyncio.to_thread(
                self.db_manager.claim_next_operation, worker_lease
            )

    async def existing_job_for_source(
        self,
        feature: str,
        image_file_id: Optional[str],
        model_preference: Optional[str] = None,
    ) -> Optional[str]:
        """
        Return an existing job id for idempotent reuse.

        Reuses the most recent terminal failure/cancellation job for the
        requested (feature, image_file_id, model_preference) so that a retry
        after failure resumes the same job id instead of creating a duplicate.
        QUEUED/PROCESSING jobs are not reused (an in-flight generation must not
        be duplicated under the same id), and a previously completed generation
        is not reused either — a fresh job is created instead. Returns None when
        there is nothing to reuse.
        """
        if not image_file_id:
            return None
        async with self._cache_lock:
            # Check in-memory caches first, most recent first.
            candidates = [
                *(reversed(list(self._queue_cache))),
                *(reversed(list(self._processing_cache.values()))),
                *(reversed(list(self._completed_cache.values()))),
            ]
            for job in candidates:
                if job.feature != feature:
                    continue
                if job.inputs.get("image_file_id") != image_file_id:
                    continue
                if model_preference is not None and job.model_preference != model_preference:
                    continue
                # Only reuse terminal failure/cancellation states: retry-after-failure
                # semantics. Never reuse QUEUED/PROCESSING (in-flight) or COMPLETED.
                if job.status not in (JobStatus.FAILED, JobStatus.CANCELLED):
                    continue
                return job.job_id

        # Fall back to the database for jobs not resident in memory.
        if self.db_manager:
            row = await asyncio.to_thread(
                self.db_manager.find_job_by_source, feature, image_file_id, model_preference
            )
            if row:
                return row.job_id
        return None

    async def requeue_job(self, job_id: str, front: bool = True):
        """Move a job from processing back to the queue."""
        async with self._cache_lock:
            if job_id in self._processing_cache:
                job = self._processing_cache[job_id]

                # Snapshot pre-requeue state so a failed persist leaves the job
                # untouched in the processing cache (status and residency stay
                # consistent with the database).
                previous = (
                    job.status,
                    job.started_at,
                    job.assigned_model,
                    job.progress,
                )

                # Reset job status
                job.status = JobStatus.QUEUED
                job.started_at = None
                job.assigned_model = None
                job.progress = 0.0

                # Save updated job to database
                if not await asyncio.to_thread(self.db_manager.save_job, job):
                    # Roll back: nothing moved, so restore in-memory state too.
                    job.status, job.started_at, job.assigned_model, job.progress = previous
                    logger.error(f"Failed to save requeued job {job_id} to database")
                    return False

                del self._processing_cache[job_id]
                if front:
                    self._queue_cache.appendleft(job)
                else:
                    self._queue_cache.append(job)
                logger.info("Requeued job %s to %s of queue", job_id, "front" if front else "back")
                return True
            return False

    async def reorder_queued_jobs(self, ordered_job_ids: List[str]) -> bool:
        """Manually reorder pending queued jobs. Active processing job remains untouched."""
        async with self._cache_lock:
            job_map = {job.job_id: job for job in self._queue_cache}
            new_queue = deque()
            seen = set()

            total = len(ordered_job_ids)
            for idx, jid in enumerate(ordered_job_ids):
                if jid in job_map and jid not in seen:
                    job = job_map[jid]
                    job.priority = 1000 + (total - idx)
                    new_queue.append(job)
                    seen.add(jid)
                    if hasattr(self, "db_manager") and self.db_manager:
                        try:
                            await asyncio.to_thread(self.db_manager.save_job, job)
                        except Exception as e:
                            logger.debug("Failed to persist updated priority for %s: %s", jid, e)

            for job in self._queue_cache:
                if job.job_id not in seen:
                    new_queue.append(job)

            self._queue_cache = new_queue
            logger.info("Reordered queue cache to %s jobs", len(self._queue_cache))
            return True

    async def dequeue(self) -> Optional[JobRequest]:
        """Get next job from queue"""
        async with self._cache_lock:
            if not self._queue_cache:
                return None

            job = self._queue_cache.popleft()

            # Transition status and container together: persist PROCESSING before
            # exposing the job in the processing cache so status and residency
            # can never drift (queued status while living in processing cache).
            job.status = JobStatus.PROCESSING
            if not await asyncio.to_thread(self.db_manager.save_job, job):
                # Roll back the in-memory move if persistence failed
                self._queue_cache.appendleft(job)
                logger.error(
                    "Failed to persist dequeued job %s to database", job.job_id
                )
                return None

            # Move to processing cache
            self._processing_cache[job.job_id] = job

            return job

    async def mark_job_started(self, job_id: str, model_id: str):
        """Mark job as started processing"""
        async with self._cache_lock:
            if job_id in self._processing_cache:
                job = self._processing_cache[job_id]
                job.mark_started(model_id)

                # Save to database
                if not await asyncio.to_thread(self.db_manager.save_job, job):
                    logger.error(f"Failed to save started job {job_id} to database")
                else:
                    logger.info(
                        f"Job {job_id} started processing with model {model_id}"
                    )

    async def complete_job(self, job_id: str, result: Dict[str, Any]):
        """Mark job as completed"""
        async with self._cache_lock:
            if job_id in self._processing_cache:
                job = self._processing_cache[job_id]
                job.mark_completed(result)

                # Persist before moving containers so a failed save leaves the
                # job in the processing cache instead of drifting into the
                # completed cache with no durable record.
                if not await asyncio.to_thread(self.db_manager.save_job, job):
                    logger.error(f"Failed to save completed job {job_id} to database")
                    return

                # Move from processing to completed
                del self._processing_cache[job_id]
                self._completed_cache[job_id] = job

                logger.info(f"Completed job {job_id}")

    async def fail_job(self, job_id: str, error: str):
        """Mark job as failed, re-queueing while retries remain (retry_count < max_retries)."""
        async with self._cache_lock:
            job = self._processing_cache.get(job_id)
            queue_index: Optional[int] = None
            if job is None:
                for i, q_job in enumerate(self._queue_cache):
                    if q_job.job_id == job_id:
                        job = q_job
                        queue_index = i
                        break

            if job is None:
                return

            job.mark_failed(error)
            job.metadata["error_code"] = classify_job_error(error)

            # Persist once with complete state before moving containers so a
            # failed save leaves every container unchanged (no drift).
            if not await asyncio.to_thread(self.db_manager.save_job, job):
                logger.error(f"Failed to save failed job {job_id} to database")
                return

            if queue_index is not None:
                del self._queue_cache[queue_index]
            else:
                self._processing_cache.pop(job_id, None)
            self._completed_cache[job_id] = job
            logger.error(f"Failed job {job_id}: {error}")

    async def cancel_job(self, job_id: str, force: bool = False) -> bool:
        """Cancel a queued job, or a force-stopped processing job."""
        async with self._cache_lock:
            # Check if job is in queue
            for i, job in enumerate(self._queue_cache):
                if job.job_id == job_id:
                    cancelled_job = copy.deepcopy(job)
                    cancelled_job.mark_cancelled()

                    # Save to database
                    if not await asyncio.to_thread(
                        self.db_manager.save_job, cancelled_job
                    ):
                        logger.error(
                            f"Failed to save cancelled job {job_id} to database"
                        )
                        return False

                    # Move from queue to completed
                    job.status = cancelled_job.status
                    job.completed_at = cancelled_job.completed_at
                    job.metadata = cancelled_job.metadata
                    del self._queue_cache[i]
                    self._completed_cache[job_id] = job

                    logger.info(f"Cancelled job {job_id}")
                    return True

            if job_id in self._processing_cache:
                if not force:
                    logger.warning("Cannot cancel job %s: already processing", job_id)
                    return False
                job = self._processing_cache[job_id]
                cancelled_job = copy.deepcopy(job)
                cancelled_job.mark_cancelled()
                # Persist before moving containers so a failed save leaves the
                # job in the processing cache rather than losing it.
                if not await asyncio.to_thread(
                    self.db_manager.save_job, cancelled_job
                ):
                    logger.error("Failed to save cancelled job %s", job_id)
                    return False
                job.status = cancelled_job.status
                job.completed_at = cancelled_job.completed_at
                job.metadata = cancelled_job.metadata
                del self._processing_cache[job_id]
                self._completed_cache[job_id] = job
                return True

            return False

    async def get_job(self, job_id: str) -> Optional[JobRequest]:
        """Get job by ID without mutating state or blocking the event loop."""
        async with self._cache_lock:
            if job_id in self._processing_cache:
                return self._processing_cache[job_id]
            if job_id in self._completed_cache:
                return self._completed_cache[job_id]
            for job in self._queue_cache:
                if job.job_id == job_id:
                    return job

        job_model = await asyncio.to_thread(self.db_manager.get_job, job_id)
        return JobRequest.from_job_model(job_model) if job_model else None

    async def update_job_progress(
        self,
        job_id: str,
        progress: float,
        stage: Optional[str] = None,
        message: Optional[str] = None,
    ):
        """Persist live progress without blocking the scheduler event loop."""
        snapshot: Optional[JobRequest] = None
        async with self._cache_lock:
            job = self._processing_cache.get(job_id)
            completed_job = self._completed_cache.get(job_id)

            if job is not None:
                previous_stage = job.metadata.get("stage")
                job.progress = min(1.0, max(0.0, progress))
                if stage:
                    job.metadata["stage"] = stage
                if message:
                    job.metadata["message"] = message
                if stage or message:
                    job._append_log(
                        stage or job.metadata.get("stage") or "processing",
                        message or job.metadata.get("message") or "Processing",
                    )
                pct = int(job.progress * 100)
                logger.info(
                    f"[JOB PROGRESS] job_id={job_id} progress={pct}% stage={job.metadata.get('stage')} message='{job.metadata.get('message')}'"
                )

                now = time.monotonic()
                last = self._last_progress_persist.get(job_id, 0.0)
                should_persist = (
                    job.progress >= 1.0
                    or bool(stage and stage != previous_stage)
                    or (now - last) >= self._progress_persist_interval
                )
                if should_persist:
                    self._last_progress_persist[job_id] = now
                    snapshot = copy.deepcopy(job)

            elif completed_job is not None:
                # A completed inference job owns its 100% execution progress. Background
                # production work has a separate result-level progress contract.
                current = dict(completed_job.result or {})
                current["postprocess_progress"] = min(1.0, max(0.0, progress))
                if stage:
                    current["postprocess_stage"] = stage
                    completed_job.metadata["stage"] = stage
                if message:
                    current["postprocess_message"] = message
                    completed_job.metadata["message"] = message
                if stage or message:
                    completed_job._append_log(
                        stage or "postprocess",
                        message or "Post-processing",
                    )
                now = time.monotonic()
                last = self._last_progress_persist.get(job_id, 0.0)
                if (
                    current["postprocess_progress"] >= 1.0
                    or bool(stage and stage != self._last_progress_persist.get(f"{job_id}:stage"))
                    or (now - last) >= self._progress_persist_interval
                ):
                    completed_job.result = current
                    self._last_progress_persist[job_id] = now
                    self._last_progress_persist[f"{job_id}:stage"] = stage or ""
                    snapshot = copy.deepcopy(completed_job)
                else:
                    completed_job.result = current
            else:
                return

        if snapshot is not None and not await asyncio.to_thread(self.db_manager.save_job, snapshot):
            logger.error(f"Failed to persist job progress for {job_id}")

    async def update_completed_result(self, job_id: str, result: Dict[str, Any]) -> bool:
        """Merge background post-processing results into a completed job."""
        async with self._cache_lock:
            job = self._completed_cache.get(job_id)
            if job is None:
                job_model = await asyncio.to_thread(self.db_manager.get_job, job_id)
                if not job_model:
                    return False
                job = JobRequest.from_job_model(job_model)
            current = dict(job.result or {})
            current.update(result)
            job.result = current
            if not await asyncio.to_thread(self.db_manager.save_job, job):
                return False
            self._completed_cache[job_id] = job
            return True

    async def prepare_postprocess_retry(self, job_id: str) -> Optional[JobRequest]:
        """Move a failed/completed job back to processing for deterministic postprocess retry."""
        async with self._cache_lock:
            job = self._completed_cache.get(job_id)
            if job is None:
                job_model = await asyncio.to_thread(self.db_manager.get_job, job_id)
                job = JobRequest.from_job_model(job_model) if job_model else None
            if job is None or not (job.result or {}).get("asset_root"):
                return None
            # Only terminal jobs may be retried: a QUEUED/PROCESSING job may
            # have an active worker whose derived artifacts we would clobber.
            if job.status not in (JobStatus.COMPLETED, JobStatus.FAILED):
                return None
            job.status = JobStatus.PROCESSING
            job.progress = 0.0
            job.error = None
            job.metadata["stage"] = "postprocess"
            job.metadata["message"] = "Retrying production post-processing."
            self._completed_cache.pop(job_id, None)
            self._processing_cache[job_id] = job
            if not await asyncio.to_thread(self.db_manager.save_job, job):
                self._processing_cache.pop(job_id, None)
                self._completed_cache[job_id] = job
                return None
            return job

    async def update_job_result(self, job_id: str, result: Dict[str, Any]) -> bool:
        """Merge result metadata into an in-flight job and persist it durably."""
        async with self._cache_lock:
            job = self._processing_cache.get(job_id) or self._completed_cache.get(job_id)
            if job is None:
                job_model = await asyncio.to_thread(self.db_manager.get_job, job_id)
                if not job_model:
                    return False
                job = JobRequest.from_job_model(job_model)
            current = dict(job.result or {})
            current.update(result)
            job.result = current
            if not await asyncio.to_thread(self.db_manager.save_job, job):
                return False
            if job.status == JobStatus.PROCESSING:
                self._processing_cache[job_id] = job
            else:
                self._completed_cache[job_id] = job
            return True

    async def get_queue_status(self) -> Dict[str, Any]:
        """Get queue statistics"""
        async with self._cache_lock:
            completed = sum(1 for job in self._completed_cache.values() if job.status == JobStatus.COMPLETED)
            failed = sum(1 for job in self._completed_cache.values() if job.status == JobStatus.FAILED)
            cancelled = sum(1 for job in self._completed_cache.values() if job.status == JobStatus.CANCELLED)
            return {
                "queued_jobs": len(self._queue_cache),
                "processing_jobs": len(self._processing_cache),
                "completed_jobs": completed,
                "failed_jobs": failed,
                "cancelled_jobs": cancelled,
                "max_queue_size": self.max_size,
                "queue_utilization": len(self._queue_cache) / self.max_size,
            }

    async def get_jobs_by_status(self, status: JobStatus) -> List[JobRequest]:
        """Get all jobs with specified status"""
        async with self._cache_lock:
            jobs = []

            if status == JobStatus.QUEUED:
                jobs.extend(self._queue_cache)
            elif status == JobStatus.PROCESSING:
                jobs.extend(self._processing_cache.values())
            elif status in [JobStatus.COMPLETED, JobStatus.FAILED, JobStatus.CANCELLED]:
                jobs.extend(
                    [
                        job
                        for job in self._completed_cache.values()
                        if job.status == status
                    ]
                )

            return jobs

    async def delete_job(self, job_id: str) -> bool:
        """
        Delete a job from the queue system and database.
        
        Args:
            job_id: The job ID to delete
            
        Returns:
            True if job was found and deleted, False otherwise
        """
        async with self._cache_lock:
            # Check and remove from queue cache
            for i, job in enumerate(self._queue_cache):
                if job.job_id == job_id:
                    del self._queue_cache[i]
                    # Delete from database
                    if await asyncio.to_thread(self.db_manager.delete_job, job_id):
                        logger.info(f"Deleted job {job_id} from queue")
                        return True
                    else:
                        logger.error(f"Failed to delete job {job_id} from database")
                        # Re-add to queue if database deletion failed
                        self._queue_cache.insert(i, job)
                        return False
            
            # Check and remove from processing cache
            if job_id in self._processing_cache:
                del self._processing_cache[job_id]
                # Delete from database
                if await asyncio.to_thread(self.db_manager.delete_job, job_id):
                    logger.info(f"Deleted job {job_id} from processing")
                    return True
                else:
                    logger.error(f"Failed to delete job {job_id} from database")
                    return False
            
            # Check and remove from completed cache
            if job_id in self._completed_cache:
                del self._completed_cache[job_id]
                # Delete from database
                if await asyncio.to_thread(self.db_manager.delete_job, job_id):
                    logger.info(f"Deleted job {job_id} from completed")
                    return True
                else:
                    logger.error(f"Failed to delete job {job_id} from database")
                    return False
            
            # Job not in any cache, try database directly
            if await asyncio.to_thread(self.db_manager.delete_job, job_id):
                logger.info(f"Deleted job {job_id} from database (not in cache)")
                return True
            
            logger.warning(f"Job {job_id} not found in queue or database")
            return False

    async def cleanup_expired_jobs(self) -> List[str]:
        """Return timed-out job IDs without finalizing them."""
        async with self._cache_lock:
            return [job_id for job_id, job in self._processing_cache.items() if job.is_expired()]

    def _sort_queue_cache(self):
        """Sort queue cache by priority (higher priority first)"""
        self._queue_cache = deque(
            sorted(self._queue_cache, key=lambda job: (-job.priority, job.created_at))
        )

    # Legacy methods for backward compatibility
    async def _cleanup_completed_jobs(self):
        """Legacy method - now handled by periodic cleanup"""
        pass

