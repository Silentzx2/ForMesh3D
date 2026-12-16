"""FastMCP server construction and Streamable HTTP entry point."""

from __future__ import annotations

import asyncio
import logging
import socket
from contextlib import asynccontextmanager
from typing import Any

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response, StreamingResponse
import uvicorn

from version import __version__
from auth import PersonalTokenVerifier
from backend.client import BackendClient
from backend.errors import BackendError
from config import MCPConfig
from tools.assets import MAX_IMAGE_UPLOAD_BYTES, MAX_MESH_UPLOAD_BYTES, _detect_upload_endpoint
from tools.common import validate_id
from tools.mesh_postprocess import validate_engine_export_query
from tools.register import register_tools

logger = logging.getLogger("formesh_mcp")


def _raise_tool_error(error: BackendError) -> None:
    raise ToolError(error.message) from error


class HideMCPAuthFailuresMiddleware(BaseHTTPMiddleware):
    """Return an indistinguishable 404 for unauthenticated MCP transport requests."""

    async def dispatch(self, request: Request, call_next):
        response = await call_next(request)
        if request.url.path.rstrip("/") == "/mcp" and response.status_code in {401, 403, 405, 421}:
            return JSONResponse(
                {"detail": "Not Found"},
                status_code=404,
                headers={"Cache-Control": "no-store"},
            )
        return response


def build_server(config: MCPConfig) -> FastMCP:
    backend = BackendClient(
        base_url=config.backend_url,
        api_key=config.backend_api_key,
    )

    @asynccontextmanager
    async def lifespan(_server: FastMCP):
        try:
            yield {}
        finally:
            await backend.close()

    server = FastMCP(
        name="ForMesh3D",
        instructions=(
            "Operate the user's ForMesh3D instance only through the registered MCP tools and "
            "the existing FastAPI backend. Use canonical IDs returned by tools; never invent IDs, "
            "model names, parameters, or endpoint aliases.\n\n"
            "Tool orchestration: independent read-only calls such as list_features, list_models, "
            "get_model_parameters, get_resource_status, backend_health, workflow_catalog, "
            "list_workflows, get_workflow, list_workflow_runs, get_workspace, and status/asset "
            "reads may be issued in parallel in one turn when the client supports multiple tool "
            "calls. Batch independent discovery together instead of one call at a time. Keep "
            "dependent operations sequential: upload, submit, poll, resolve output, then download. "
            "Never run competing mutations against the same workspace or asset concurrently, and "
            "never repeat an identical poll or replay an ambiguous mutation before checking state.\n\n"
            "First-attempt arguments: use these exact names so the first call succeeds. Asset "
            "tools take file_id, never asset_id: get_asset_metadata(file_id), "
            "get_asset_thumbnail(file_id), download_asset(file_id), which returns the existing relative backend download route for any file size. The local bridge resolves it against the configured HTTPS origin and streams it to disk. upload(file_path, workspace_id?) "
            "reads the local file_path, auto-detects image vs mesh from the extension, and calls /api/v1/file-upload/image or /api/v1/file-upload/mesh directly. "
            "get_job_status(job_id) and get_operation_status(operation_id). list_models(feature?), "
            "get_model_parameters(model_id), create_workspace(workspace_id, name?), "
            "get_workspace(workspace_id). validate_workflow(definition, workspace_id?, "
            "runtime_inputs?, require_model_weights?). run_workflow(workspace_id, idempotency_key, "
            "exactly one of workflow_id or definition, runtime_inputs?, require_model_weights?) "
            "where idempotency_key is 8-128 safe characters. get_workflow_run(run_id), "
            "cancel_workflow_run(run_id). Composite tools take workspace_id plus image_file_id or "
            "mesh_file_id; refine_mesh_tool also requires image_file_id; generate_motion_tool takes "
            "workspace_id and prompt. Workflow nodes use type + parameters.model_id and bind file "
            "inputs by node id: runtime_inputs {\"<node_id>\": {\"file_id\": \"<file_id>\"}}. Read "
            "node types and ports from workflow_catalog and model_id values from list_models; "
            "never guess them.\n\n"
            "Model selection: use list_features and list_models. Read list_models().model_details[model_id] "
            "(not a top-level 'models' list); a model is selectable only when "
            "enabled=true, status='ready', and weights_available=true. Prefer the unique model marked "
            "default_for_feature. If several models are ready without one unique default, ask for "
            "an explicit model_id. Use get_model_parameters before supplying model parameters; "
            "omit unspecified values so the backend YAML defaults remain authoritative. "
            "Before image-to-3D submission, ask only for genuinely missing choices such as "
            "whether retopology, PBR texturing, rigging, or image-conditioned refinement is wanted; "
            "do not silently enable optional stages.\n\n"
            "Resources: get_resource_status reports the REMOTE server scheduler's GPU capacity. "
            "available_mb includes the GPU monitor's memory buffer and tracked allocations, but is "
            "only a snapshot, not a reservation. Never compare the MCP client's local GPU/VRAM to "
            "the remote server and never pass client VRAM to a tool. The backend scheduler owns "
            "admission, GPU placement, offload, and multi-GPU decisions.\n\n"
            "Workflow lifecycle: composite mesh tools validate and enqueue workflows, then return "
            "a Workflow Run ID immediately. They do not wait for inference or return a completed "
            "file. Poll get_workflow_run with that run_id. When complete, take output_asset_id from "
            "the relevant attempt and resolve it through get_workspace to obtain the canonical "
            "file_id before metadata/download calls. Motion submission and the direct tools "
            "generate_lods, generate_collision, and bake_textures return a scheduler Job ID and "
            "Operation ID; use get_job_status and get_operation_status, not get_workflow_run. "
            "Discover valid LOD, collision, bake, and engine export settings and readiness with "
            "get_lod_profiles/check_lod_capability, get_collision_profiles/"
            "check_collision_capability, get_bake_profiles/list_bake_candidates/"
            "check_bake_capability, and get_engine_export_profiles/get_engine_export_inventory "
            "instead of guessing presets or parameters. list_lod_operations, "
            "list_collision_operations, and list_bake_operations read persisted history. "
            "get_baked_map_route and export_engine_package return authenticated relative "
            "streaming routes for PNG maps and engine .zip packages; transfer bytes are never "
            "returned in MCP JSON.\n\n"
            "Identity and retry rules: keep Workspace IDs, File IDs, Asset IDs, Workflow Run IDs, "
            "Job IDs, and Operation IDs distinct. A queued or transport-success response is not "
            "completion. Workflow retries must reuse the same idempotency key; after an ambiguous "
            "mutation timeout, inspect backend state before retrying. Do not expose credentials or "
            "filesystem paths."
        ),
        version=__version__,
        auth=PersonalTokenVerifier(config.token, config.enabled, config.env_file),
        lifespan=lifespan,
        mask_error_details=True,
    )

    @server.tool()
    async def backend_health() -> dict:
        """Check whether the existing ForMesh3D FastAPI backend is reachable."""
        try:
            return await backend.request_json("GET", "/api/v1/system/health")
        except BackendError as exc:
            _raise_tool_error(exc)

    @server.custom_route("/health", methods=["GET"], include_in_schema=False)
    async def process_health(_request: Request) -> JSONResponse:
        # Deliberately returns no configuration, host, token, or backend details.
        return JSONResponse({"status": "ok", "service": "formesh-mcp", "version": __version__})

    @server.custom_route("/upload", methods=["POST"], include_in_schema=False)
    async def stream_upload(request: Request) -> JSONResponse:
        auth_header = request.headers.get("Authorization", "")
        token = auth_header[7:].strip() if auth_header.startswith("Bearer ") else ""
        if not token or await PersonalTokenVerifier(config.token, config.enabled, config.env_file).verify_token(token) is None:
            logger.warning("Unauthorized /upload request")
            return JSONResponse({"detail": "Unauthorized"}, status_code=401)
        try:
            form = await request.form()
            upload_file = form.get("file")
            if upload_file is None or not getattr(upload_file, "filename", None):
                logger.warning("/upload missing multipart 'file'")
                return JSONResponse({"detail": "Missing multipart 'file'"}, status_code=400)
            endpoint, content_type = _detect_upload_endpoint(upload_file.filename)
            payload = await upload_file.read()
            if not payload:
                logger.warning("/upload empty file: %s", upload_file.filename)
                return JSONResponse({"detail": "File is empty"}, status_code=400)
            limit = MAX_IMAGE_UPLOAD_BYTES if endpoint.endswith("/image") else MAX_MESH_UPLOAD_BYTES
            if len(payload) > limit:
                logger.warning("/upload file too large (%d bytes): %s", len(payload), upload_file.filename)
                return JSONResponse({"detail": "File exceeds upload size limit"}, status_code=413)
            data: dict[str, Any] = {}
            workspace_id = form.get("workspace_id")
            if isinstance(workspace_id, str) and workspace_id:
                data["workspace_id"] = validate_id(workspace_id, "workspace_id")
            result = await backend.request_json(
                "POST", endpoint, files={"file": (upload_file.filename, payload, content_type)}, data=data
            )
            logger.info("/upload succeeded: %s -> %s (%d bytes)", upload_file.filename, endpoint, len(payload))
            return JSONResponse(result)
        except ToolError as exc:
            logger.warning("/upload validation error: %s", exc)
            return JSONResponse({"detail": str(exc)}, status_code=400)
        except BackendError as exc:
            logger.warning("/upload backend error (%s): %s", exc.status_code, exc.message)
            return JSONResponse({"detail": exc.message}, status_code=502)
        except Exception as exc:
            logger.exception("Unexpected error in /upload")
            return JSONResponse({"detail": f"{type(exc).__name__}: {exc}"}, status_code=500)

    @server.custom_route("/api/v1/file-upload/download/{file_id}", methods=["GET"], include_in_schema=False)
    async def proxy_download(request: Request) -> Response:
        auth_header = request.headers.get("Authorization", "")
        token = auth_header[7:].strip() if auth_header.startswith("Bearer ") else ""
        if not token or await PersonalTokenVerifier(config.token, config.enabled, config.env_file).verify_token(token) is None:
            logger.warning("Unauthorized /download request")
            return JSONResponse({"detail": "Unauthorized"}, status_code=401)
        file_id = validate_id(request.path_params["file_id"], "file_id")
        query = f"?{request.url.query}" if request.url.query else ""
        try:
            req = backend._client.build_request(
                "GET",
                f"/api/v1/file-upload/download/{file_id}{query}",
                headers={"X-API-Key": config.backend_api_key} if config.backend_api_key else {},
            )
            resp = await backend._client.send(req, stream=True)
            if resp.status_code >= 400:
                await resp.aclose()
                return JSONResponse({"detail": f"Backend returned {resp.status_code}"}, status_code=resp.status_code)
            headers = {}
            if cd := resp.headers.get("content-disposition"):
                headers["Content-Disposition"] = cd
            if cl := resp.headers.get("content-length"):
                headers["Content-Length"] = cl

            async def _iter_bytes():
                try:
                    async for chunk in resp.aiter_bytes(chunk_size=65536):
                        yield chunk
                finally:
                    await resp.aclose()

            return StreamingResponse(
                _iter_bytes(),
                status_code=resp.status_code,
                media_type=resp.headers.get("content-type", "application/octet-stream"),
                headers=headers,
            )
        except Exception as exc:
            logger.exception("Unexpected error in /download")
            return JSONResponse({"detail": f"{type(exc).__name__}: {exc}"}, status_code=500)

    async def _is_authorized(request: Request) -> bool:
        auth_header = request.headers.get("Authorization", "")
        token = auth_header[7:].strip() if auth_header.startswith("Bearer ") else ""
        return bool(token) and await PersonalTokenVerifier(
            config.token, config.enabled, config.env_file
        ).verify_token(token) is not None

    async def _stream_backend(
        method: str,
        path: str,
        *,
        event: str,
        payload: dict[str, Any] | None = None,
    ) -> Response:
        try:
            req = backend._client.build_request(method, path, json=payload)
            resp = await backend._client.send(req, stream=True)
            if resp.status_code >= 400:
                await resp.aclose()
                return JSONResponse(
                    {"detail": f"Backend returned {resp.status_code}"},
                    status_code=resp.status_code,
                )
            headers = {}
            if cd := resp.headers.get("content-disposition"):
                headers["Content-Disposition"] = cd
            if cl := resp.headers.get("content-length"):
                headers["Content-Length"] = cl

            async def _iter_bytes():
                try:
                    async for chunk in resp.aiter_bytes(chunk_size=65536):
                        yield chunk
                finally:
                    await resp.aclose()

            return StreamingResponse(
                _iter_bytes(),
                status_code=resp.status_code,
                media_type=resp.headers.get("content-type", "application/octet-stream"),
                headers=headers,
            )
        except Exception:
            logger.exception("Unexpected error in %s", event)
            return JSONResponse({"detail": "Transfer failed"}, status_code=500)

    @server.custom_route(
        "/api/v1/bake/workspace/{workspace_id}/operations/{operation_id}/map/{map_name}",
        methods=["GET"],
        include_in_schema=False,
    )
    async def proxy_baked_map(request: Request) -> Response:
        if not await _is_authorized(request):
            logger.warning("Unauthorized /baked-map request")
            return JSONResponse({"detail": "Unauthorized"}, status_code=401)
        try:
            workspace_id = validate_id(request.path_params["workspace_id"], "workspace_id")
            operation_id = validate_id(request.path_params["operation_id"], "operation_id")
            map_name = request.path_params["map_name"].strip().lower()
            if map_name not in {"normal", "ao", "curvature", "orm", "base_color", "thumb"}:
                raise ToolError("Unknown baked map channel")
        except ToolError as exc:
            return JSONResponse({"detail": str(exc)}, status_code=400)
        return await _stream_backend(
            "GET",
            f"/api/v1/bake/workspace/{workspace_id}/operations/{operation_id}/map/{map_name}",
            event="/baked-map",
        )

    @server.custom_route(
        "/api/v1/system/workspaces/{workspace_id}/export-package",
        methods=["GET"],
        include_in_schema=False,
    )
    async def proxy_export_package(request: Request) -> Response:
        if not await _is_authorized(request):
            logger.warning("Unauthorized /export-package request")
            return JSONResponse({"detail": "Unauthorized"}, status_code=401)
        try:
            workspace_id, payload = validate_engine_export_query(
                request.path_params["workspace_id"], list(request.query_params.items())
            )
        except ToolError as exc:
            return JSONResponse({"detail": str(exc)}, status_code=400)
        return await _stream_backend(
            "POST",
            f"/api/v1/system/workspaces/{workspace_id}/export-package",
            event="/export-package",
            payload=payload,
        )

    register_tools(server, backend)
    return server


def build_http_app(server: FastMCP, config: MCPConfig, path: str = "/mcp"):
    """Build the private MCP HTTP app; Bearer-token authentication stays mandatory."""
    public_transport = "*" in config.allowed_hosts or "*" in config.allowed_origins
    middleware = [Middleware(HideMCPAuthFailuresMiddleware)]
    if config.allowed_origins:
        middleware.append(
            Middleware(
                CORSMiddleware,
                allow_origins=["*"] if "*" in config.allowed_origins else list(config.allowed_origins),
                allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
                allow_headers=[
                    "Accept",
                    "Authorization",
                    "Content-Type",
                    "Mcp-Protocol-Version",
                    "Mcp-Session-Id",
                    "Last-Event-ID",
                ],
                expose_headers=["Mcp-Session-Id"],
                allow_credentials=False,
                max_age=600,
            )
        )
    return server.http_app(
        path=path,
        middleware=middleware,
        stateless_http=True,
        # Wildcard public mode deliberately accepts public Host/Origin values;
        # PersonalTokenVerifier remains mandatory for every /mcp protocol request.
        host_origin_protection=not public_transport,
        allowed_hosts=list(config.allowed_hosts),
        allowed_origins=list(config.allowed_origins),
    )


async def _proxy_stream(
    source: asyncio.StreamReader,
    destination: asyncio.StreamWriter,
) -> None:
    while chunk := await source.read(64 * 1024):
        destination.write(chunk)
        await destination.drain()
    if destination.can_write_eof():
        destination.write_eof()
        await destination.drain()


async def _proxy_connection(
    client_reader: asyncio.StreamReader,
    client_writer: asyncio.StreamWriter,
    backend_host: str,
    backend_port: int,
) -> None:
    backend_writer: asyncio.StreamWriter | None = None
    tasks: tuple[asyncio.Task[None], ...] = ()
    try:
        backend_reader, backend_writer = await asyncio.open_connection(
            backend_host, backend_port
        )
        tasks = (
            asyncio.create_task(_proxy_stream(client_reader, backend_writer)),
            asyncio.create_task(_proxy_stream(backend_reader, client_writer)),
        )
        await asyncio.gather(*tasks)
    except (ConnectionError, OSError) as exc:
        logger.debug("MCP proxy connection closed (%s)", type(exc).__name__)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for writer in (backend_writer, client_writer):
            if writer is None:
                continue
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass


async def _serve_proxy(app: Any, config: MCPConfig) -> None:
    """Expose a TCP proxy while keeping the FastMCP HTTP listener loopback-only."""
    backend_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    backend_server: uvicorn.Server | None = None
    backend_task: asyncio.Task[None] | None = None
    proxy_server: asyncio.Server | None = None
    proxy_task: asyncio.Task[None] | None = None
    try:
        backend_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        backend_socket.bind(("127.0.0.1", 0))
        backend_socket.listen(2048)
        backend_socket.setblocking(False)
        backend_host, backend_port = backend_socket.getsockname()[:2]

        backend_server = uvicorn.Server(
            uvicorn.Config(
                app,
                host=backend_host,
                port=backend_port,
                log_level="info",
                access_log=False,
                proxy_headers=False,
            )
        )
        backend_task = asyncio.create_task(backend_server.serve(sockets=[backend_socket]))
        while not backend_server.started:
            if backend_task.done():
                await backend_task
                raise RuntimeError("Private MCP listener stopped before startup")
            await asyncio.sleep(0.01)

        proxy_server = await asyncio.start_server(
            lambda reader, writer: _proxy_connection(
                reader, writer, backend_host, backend_port
            ),
            host=config.host,
            port=config.port,
            backlog=2048,
        )
        logger.info(
            "ForMesh3D MCP proxy listening on %s:%s; HTTP listener is loopback-only",
            config.host,
            config.port,
        )
        proxy_task = asyncio.create_task(proxy_server.serve_forever())
        done, _pending = await asyncio.wait(
            (proxy_task, backend_task),
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in done:
            await task
        if backend_task in done:
            raise RuntimeError("Private MCP listener stopped unexpectedly")
    finally:
        if proxy_server is not None:
            proxy_server.close()
            await proxy_server.wait_closed()
        if proxy_task is not None and not proxy_task.done():
            proxy_task.cancel()
        if proxy_task is not None:
            await asyncio.gather(proxy_task, return_exceptions=True)
        if backend_server is not None:
            backend_server.should_exit = True
        if backend_task is not None and not backend_task.done():
            await backend_task
        backend_socket.close()


def main() -> int:
    config = MCPConfig.from_env()
    if not config.enabled:
        logger.info("MCP listener is locked; /mcp returns 404 until a token is generated")

    server = build_server(config)
    asyncio.run(_serve_proxy(build_http_app(server, config), config))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
