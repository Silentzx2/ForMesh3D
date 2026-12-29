"""FastAPI application main entry point - Single Worker Mode

This is the standard deployment mode with scheduler embedded in FastAPI.
For multi-worker deployments, use api/main_multiworker.py with scheduler_service.py

Deployment:
    Single worker (recommended for simple deployments):
        uvicorn api.main:app --workers 1
"""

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
from core.scheduler import GPUMonitor
from core.scheduler.scheduler_factory import (
    create_development_scheduler,
    create_production_scheduler,
)
from core.file_store import FileStore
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
scheduler = None


# Configure CORS
def configure_cors(app: FastAPI, settings):
    """Configure CORS middleware"""
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.security.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )


# Configure security middleware
def configure_security(app: FastAPI, settings):
    """Configure security middleware"""
    if settings.environment == "production":
        app.add_middleware(
            TrustedHostMiddleware,
            allowed_hosts=["*"],
            # allowed_hosts=["localhost", "127.0.0.1", settings.server.host]
        )


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan manager"""
    global scheduler, _mcp_app, _mcp_config

    # Startup
    logger.info("Starting 3D Generative Models Backend (Single Worker Mode)...")

    try:
        # Load configuration
        settings = get_settings()

        # Setup logging
        setup_logging(settings.logging)
        logging.getLogger("uvicorn.access").addFilter(PollingEndpointFilter())

        # Create necessary directories
        # create_directories(settings.storage)

        # Initialize GPU monitor and scheduler
        gpu_monitor = GPUMonitor(memory_buffer=1024)  # Keep 1GB free

        # Use factory to create appropriate scheduler based on environment
        logger.info(f"Environment: {settings.environment}")
        if settings.environment == "production":
            logger.info("Creating production scheduler (multiprocess)")
            scheduler = create_production_scheduler(
                gpu_monitor=gpu_monitor,
                models_config=settings.models,
            )
        else:
            logger.info("Creating development scheduler (async)")
            scheduler = create_development_scheduler(
                gpu_monitor=gpu_monitor,
                models_config=settings.models,
            )

        # Note: The factory functions handle model registration automatically
        # when auto_register_models=True (which is the default)
        logger.info("Scheduler created with automatic model registration")

        # Start the scheduler
        await scheduler.start()

        # Store scheduler in app state for dependency injection
        app.state.scheduler = scheduler
        # Agent orchestrator will be initialized lazily on first request
        app.state.agent_orchestrator = None

        # Recover any workflow runs left active across process restart
        try:
            from core.scheduler.database_manager import DatabaseManager
            recovered_wf = DatabaseManager().recover_orphaned_workflow_runs()
            if recovered_wf:
                logger.warning("Recovered %d orphaned workflow run(s) on startup", recovered_wf)
        except Exception as wf_rec_err:
            logger.warning("Workflow startup recovery skipped: %s", wf_rec_err)

        # Initialize in-memory file store for single-worker mode
        from core.file_store import FileStore
        from core.file_store import FileInfo
        class InMemoryFileStore:
            """In-memory file store for single-worker mode"""
            def __init__(self):
                self._storage = {}
            
            async def store_file_metadata(self, file_id: str, file_info: dict) -> bool:
                self._storage[file_id] = file_info
                return True
            
            async def get_file_metadata(self, file_id: str):
                return self._storage.get(file_id)
            
            async def delete_file_metadata(self, file_id: str) -> bool:
                if file_id in self._storage:
                    self._storage[file_id]["is_available"] = False
                    return True
                return False
            
            async def list_file_metadata(self, file_type: str = None, limit: int = 100):
                files = []
                for metadata in self._storage.values():
                    if file_type and metadata.get("file_type") != file_type:
                        continue
                    if len(files) >= limit:
                        break
                    files.append(metadata)
                return files
            
            async def count_files(self, file_type: str = None):
                if file_type:
                    return sum(1 for m in self._storage.values() if m.get("file_type") == file_type)
                return len(self._storage)
        
        file_store = InMemoryFileStore()
        app.state.file_store = file_store
        logger.info("✓ In-memory file store initialized for single-worker mode")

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

        logger.info("Application startup completed successfully")

        yield

    except Exception as e:
        logger.error(f"Failed to start application: {str(e)}")
        raise

    finally:
        # Shutdown
        logger.info("Shutting down 3D Generative Models Backend...")

        # Cleanup MCP lifespan
        if hasattr(app.state, '_mcp_lifespan_cm'):
            try:
                await app.state._mcp_lifespan_cm.__aexit__(None, None, None)
            except Exception as mcp_err:
                logger.warning("MCP lifespan cleanup failed: %s", mcp_err)

        # Cleanup Agent runtime HTTP clients
        if getattr(app.state, "agent_orchestrator", None) is not None and hasattr(app.state.agent_orchestrator, "aclose"):
            try:
                await app.state.agent_orchestrator.aclose()
            except Exception as agent_err:
                logger.warning("Agent runtime cleanup failed: %s", agent_err)

        # Cleanup resources
        if scheduler:
            await scheduler.stop()

        logger.info("Application shutdown completed")


# Create FastAPI application
app = FastAPI(
    title="ForMesh 3D API",
    description="ForMesh 3D — Generative 3D Asset Creation, Optimization & Game-Ready Pipeline",
    version=__version__,
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# Configure CORS, GZip, and security middleware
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
        "description": "Scalable 3D AI model inference server",
        "docs_url": "/docs",
        "health_url": "/health",
    }
