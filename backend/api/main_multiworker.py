"""
FastAPI application main entry point - Multi-Worker Configuration

This version is designed for multi-worker deployment with a separate scheduler service.

Architecture:
    - Multiple FastAPI workers handle HTTP requests
    - Jobs are submitted to Redis queue
    - Separate scheduler service (scheduler_service.py) processes jobs
    
Deployment:
    1. Start Redis: docker run -d -p 6379:6379 redis:latest
    2. Start scheduler: python scripts/scheduler_service.py
    3. Start API: uvicorn api.main_multiworker:app --workers 4

Key Differences from main.py:
    - No scheduler creation (connects to external scheduler via Redis)
    - Redis-based job queue for cross-worker communication
    - Can safely run with multiple uvicorn workers
"""

import asyncio
import logging
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse

from core import __version__
from core.config import get_settings, setup_logging #, create_directories
from core.file_store import FileStore
from core.scheduler.redis_job_queue import RedisJobQueue
from core.utils.exceptions import BaseAPIException

from .routers import (
    agent,
    auto_rigging,
    file_upload,
    mesh_bake,
    mesh_collision,
    mesh_generation,
    mesh_lod,
    mesh_refinement,
    mesh_retopology,
    mesh_segmentation,
    mesh_uv_unwrapping,
    motion_generation,
    system,
    workflows,
)

logger = logging.getLogger(__name__)

# Record process start time for accurate uptime reporting
_PROCESS_START = time.time()

# MCP server instance (lazy-initialized)
_mcp_app = None
_mcp_config = None


class PollingEndpointFilter(logging.Filter):
    """Filter out routine successful polling requests from access logs"""
    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        return not (
            (
                "GET /api/v1/system/jobs" in msg
                or "GET /health" in msg
                or "GET /api/v1/system/status" in msg
                or "/api/v1/system/logs" in msg
            )
            and (" 200" in msg or " 304" in msg)
        )

# Global variables for shared resources
redis_job_queue = None
file_store = None


# Configure CORS
def configure_cors(app: FastAPI, settings):
    """Configure CORS middleware. No origins allowed by default; operator must
    explicitly list allowed origins in backend/config/system.yaml."""
    origins = list(settings.security.cors_origins)
    if origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
            allow_headers=["*"],
        )


# Configure security middleware
def configure_security(app: FastAPI, settings):
    """Configure security middleware. TrustedHost validation only when explicit
    origins are configured; never allows all hosts by default."""
    if settings.environment == "production" and settings.security.cors_origins:
        app.add_middleware(
            TrustedHostMiddleware,
            allowed_hosts=list(settings.security.cors_origins),
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan manager"""
    global redis_job_queue, file_store, _mcp_app, _mcp_config
    workflow_recovery_task = None

    # Startup
    logger.info("Starting 3D Generative Models Backend (Multi-Worker Mode)...")

    try:
        # Load configuration
        settings = get_settings()

        # Setup logging
        setup_logging(settings.logging)
        logging.getLogger("uvicorn.access").addFilter(PollingEndpointFilter())

        # Create necessary directories
        # create_directories(settings.storage)

        # Connect to Redis job queue (shared with scheduler service)
        redis_url = getattr(settings, "redis_url", "redis://localhost:6379")
        logger.info(f"Connecting to Redis at {redis_url}")

        redis_job_queue = RedisJobQueue(
            redis_url=redis_url,
            queue_prefix="3daigc",
            max_job_age_hours=24,
        )
        await redis_job_queue.connect()

        # Store job queue in app state for dependency injection
        app.state.job_queue = redis_job_queue
        # Agent orchestrator will be initialized lazily on first request
        app.state.agent_orchestrator = None

        # Initialize file store for cross-worker file metadata sharing
        from redis.asyncio import Redis as AsyncRedis
        
        logger.info("Initializing Redis-based file store...")
        file_store_redis = AsyncRedis.from_url(
            redis_url,
            decode_responses=False,
            max_connections=20,
        )
        await file_store_redis.ping()
        file_store = FileStore(
            redis_client=file_store_redis,
            key_prefix="3daigc",
            default_ttl_seconds=86400,  # 24 h; bounds Redis metadata growth
        )
        app.state.file_store = file_store

        async def _recover_stale_workflow_runs():
            from core.scheduler.database_manager import DatabaseManager

            recovery_db = DatabaseManager()
            while True:
                try:
                    recovered = recovery_db.recover_orphaned_workflow_runs(stale_after_seconds=60)
                    if recovered:
                        logger.warning("Recovered %d stale workflow run(s) after orchestrator lease expiry", recovered)
                except Exception:
                    logger.exception("Multi-worker workflow recovery check failed")
                await asyncio.sleep(30)

        workflow_recovery_task = asyncio.create_task(_recover_stale_workflow_runs())
        logger.info("✓ File store initialized")

        # Initialize MCP server if enabled
        try:
            import sys
            mcp_src = Path(__file__).resolve().parents[2] / "mcp" / "formesh-mcp" / "src"
            if mcp_src.exists():
                sys.path.insert(0, str(mcp_src))
                from config import MCPConfig
                from server import build_server, build_http_app
                
                _mcp_config = MCPConfig.from_env()
                if _mcp_config.enabled:
                    mcp_server = build_server(_mcp_config)
                    _mcp_app = build_http_app(mcp_server, _mcp_config, path="/")
                    # Mount the MCP app at /mcp
                    app.mount("/mcp", _mcp_app)
                    logger.info("✓ MCP server mounted at /mcp")
                    
                    # Enter FastMCP lifespan manually since we're mounting inside FastAPI
                    # The FastMCP http_app has its own lifespan that initializes the session manager
                    _mcp_lifespan_cm = _mcp_app.router.lifespan_context(app)
                    _mcp_lifespan = await _mcp_lifespan_cm.__aenter__()
                    app.state._mcp_lifespan_cm = _mcp_lifespan_cm
                    app.state._mcp_lifespan = _mcp_lifespan
                else:
                    logger.info("MCP listener is locked; /mcp returns 404 until a token is generated")
            else:
                logger.warning("MCP source not found at %s, skipping MCP integration", mcp_src)
        except Exception as mcp_err:
            logger.warning("MCP server initialization failed: %s", mcp_err)

        logger.info("=" * 60)
        logger.info("✓ FastAPI worker startup completed successfully")
        logger.info("=" * 60)
        logger.info("This worker submits jobs to Redis queue")
        logger.info("Scheduler service processes jobs independently")
        logger.info(f"Debug mode: {'ENABLED' if settings.debug else 'DISABLED'}")
        logger.info("=" * 60)

        yield

    except Exception as e:
        logger.error(f"Failed to start application: {str(e)}")
        raise

    finally:
        # Shutdown
        logger.info("Shutting down 3D Generative Models Backend...")

        # Stop the stale-workflow recovery monitor before closing shared resources.
        if workflow_recovery_task is not None:
            workflow_recovery_task.cancel()
            try:
                await workflow_recovery_task
            except asyncio.CancelledError:
                pass

        # Cleanup MCP lifespan
        if hasattr(app.state, '_mcp_lifespan_cm'):
            try:
                await app.state._mcp_lifespan_cm.__aexit__(None, None, None)
            except Exception as mcp_err:
                logger.warning("MCP lifespan cleanup failed: %s", mcp_err)

        # Cleanup resources
        if redis_job_queue:
            try:
                await redis_job_queue.disconnect()
            except Exception as e:
                logger.warning(f"Error disconnecting Redis job queue: {e}")
            finally:
                redis_job_queue = None
        
        if file_store:
            try:
                await file_store.close()
            except Exception as e:
                logger.warning(f"Error disconnecting file store: {e}")
            finally:
                file_store = None

        # Cleanup Agent runtime HTTP clients
        if getattr(app.state, "agent_orchestrator", None) is not None and hasattr(app.state.agent_orchestrator, "aclose"):
            try:
                await app.state.agent_orchestrator.aclose()
            except Exception as agent_err:
                logger.warning("Agent runtime cleanup failed: %s", agent_err)

        logger.info("Application shutdown completed")


# Create FastAPI application
app = FastAPI(
    title="ForMesh 3D API",
    description="ForMesh 3D — Generative 3D Asset Creation, Optimization & Game-Ready Pipeline (Multi-Worker Mode)",
    version=__version__,
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# Configure CORS, GZip and security middleware
settings = get_settings()
configure_cors(app, settings)
configure_security(app, settings)
app.add_middleware(GZipMiddleware, minimum_size=1000)


# Add middleware (single BaseHTTPMiddleware avoids Starlette's stacked-middleware
# "No response returned." crash when a client disconnects mid-stream).
@app.middleware("http")
async def process_and_log_requests(request: Request, call_next):
    """Apply rate limit, add X-Process-Time header, and log requests."""
    start_time = time.time()
    path = request.url.path
    is_poll = path.startswith((
        "/health",
        "/api/v1/system/jobs",
        "/api/v1/system/status",
        "/api/v1/system/logs",
    ))

    if not is_poll:
        logger.info(f"Request: {request.method} {request.url}")

    if path.startswith("/api/"):
        from api.dependencies import apply_rate_limit
        limited_response = await apply_rate_limit(request, get_settings())
        if limited_response is not None:
            limited_response.headers["X-Process-Time"] = str(time.time() - start_time)
            return limited_response

    try:
        response = await call_next(request)
    except RuntimeError as exc:
        if "No response returned" in str(exc) and await request.is_disconnected():
            logger.debug(f"Client disconnected: {request.method} {path}")
            return JSONResponse(status_code=499, content={"detail": "Client closed request"})
        raise

    process_time = time.time() - start_time
    response.headers["X-Process-Time"] = str(process_time)
    if is_poll:
        if response.status_code >= 400:
            logger.warning(
                f"Polling issue: {response.status_code} - "
                f"{request.method} {path} - "
                f"Time: {process_time:.3f}s"
            )
        else:
            logger.debug(
                f"Response: {response.status_code} - "
                f"{request.method} {path} - "
                f"Time: {process_time:.3f}s"
            )
    else:
        logger.info(
            f"Response: {response.status_code} - "
            f"{request.method} {request.url} - "
            f"Time: {process_time:.3f}s"
        )

    return response


# Exception handlers
@app.exception_handler(BaseAPIException)
async def base_api_exception_handler(request: Request, exc: BaseAPIException):
    """Handle custom API exceptions"""
    return JSONResponse(
        status_code=400,
        content={
            "error": exc.error_code or "API_ERROR",
            "message": exc.message,
            "detail": str(exc),
        },
    )


@app.exception_handler(ValueError)
async def value_error_handler(request: Request, exc: ValueError):
    """Handle value errors"""
    return JSONResponse(
        status_code=400,
        content={
            "error": "INVALID_VALUE",
            "message": "Invalid input value",
            "detail": str(exc),
        },
    )


@app.exception_handler(404)
async def not_found_handler(request: Request, exc: HTTPException):
    """Handle 404 errors"""
    return JSONResponse(
        status_code=404,
        content={
            "error": "NOT_FOUND",
            "message": "Resource not found",
            "detail": str(exc.detail)
            if hasattr(exc, "detail")
            else "The requested resource was not found",
        },
    )


@app.exception_handler(500)
async def internal_error_handler(request: Request, exc: Exception):
    """Handle internal server errors"""
    logger.error(f"Internal server error: {str(exc)}", exc_info=True)
    return JSONResponse(
        status_code=500,
        content={
            "error": "INTERNAL_ERROR",
            "message": "An internal server error occurred",
            "detail": "Please try again later or contact support",
        },
    )


# Include routers
app.include_router(system.router, prefix="/api/v1/system", tags=["System"])
app.include_router(system.router, prefix="/api/v1", tags=["System-Direct"])

app.include_router(file_upload.router, prefix="/api/v1", tags=["File Upload"])

app.include_router(mesh_generation.router, prefix="/api/v1", tags=["Mesh Generation"])

app.include_router(auto_rigging.router, prefix="/api/v1", tags=["Auto Rigging"])

app.include_router(
    mesh_segmentation.router, prefix="/api/v1", tags=["Mesh Segmentation"]
)

app.include_router(mesh_retopology.router, prefix="/api/v1", tags=["Mesh Retopology"])

app.include_router(mesh_lod.router, prefix="/api/v1", tags=["Mesh LOD"])

app.include_router(mesh_collision.router, prefix="/api/v1", tags=["Mesh Collision"])

app.include_router(mesh_bake.router, prefix="/api/v1", tags=["Mesh Bake"])

app.include_router(mesh_refinement.router, prefix="/api/v1", tags=["Mesh Refinement"])

app.include_router(
    mesh_uv_unwrapping.router, prefix="/api/v1", tags=["Mesh UV Unwrapping"]
)

app.include_router(
    motion_generation.router, prefix="/api/v1", tags=["Motion Generation"]
)

app.include_router(
    workflows.router, prefix="/api/v1", tags=["Workflows"]
)

app.include_router(agent.router, prefix="/api/v1", tags=["Agent"])

# Canonical storage static files mount (models, uploads, textures, previews)
try:
    from core.utils.file_utils import get_storage_base_dir
    _storage_mount_dir = get_storage_base_dir()
except Exception:
    _storage_mount_dir = Path(__file__).resolve().parents[1] / "storage"
_storage_mount_dir.mkdir(parents=True, exist_ok=True)


# Health check endpoint
@app.get("/health", tags=["Health"])
async def health_check():
    """Health check endpoint"""
    return {"status": "healthy", "timestamp": time.time(), "uptime": time.time() - _PROCESS_START, "version": __version__}


# Root endpoint
@app.get("/", tags=["Root"])
async def root():
    """Root endpoint with API information"""
    return {
        "name": "3D Generative Models API",
        "version": __version__,
        "description": "Scalable 3D AI model inference server (Multi-Worker Mode)",
        "docs_url": "/docs",
        "health_url": "/health",
        "deployment_mode": "multi_worker",
        "note": "Jobs are processed by external scheduler service",
    }

