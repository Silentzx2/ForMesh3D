"""Spawn, monitor, and terminate the native llama.cpp server process."""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import socket
import subprocess
import time
from pathlib import Path
from typing import Optional

from .schemas import RuntimeConfig, ModelConfig
from .exceptions import RuntimeStartError, ConfigurationError

logger = logging.getLogger(__name__)


class RuntimeProcess:
    """Manages a single llama.cpp server process with exact PID ownership."""

    def __init__(
        self,
        runtime_config: RuntimeConfig,
        model_config: ModelConfig,
        runtime_root: Path,
        project_root: Path,
        gpu_id: Optional[int] = None,
    ):
        self.runtime_config = runtime_config
        self.model_config = model_config
        self.runtime_root = runtime_root
        self.project_root = project_root
        self.gpu_id = gpu_id

        self._process: Optional[subprocess.Popen] = None
        self._pid: Optional[int] = None
        self._start_time: Optional[float] = None
        self._socket_path: Optional[Path] = None
        self._port: Optional[int] = None

    @property
    def pid(self) -> Optional[int]:
        return self._pid

    @property
    def is_running(self) -> bool:
        if self._process is None or self._pid is None:
            return False
        # Check if process is still alive
        return self._process.poll() is None

    @property
    def socket_path(self) -> Optional[Path]:
        return self._socket_path

    @property
    def port(self) -> Optional[int]:
        return self._port

    @property
    def uptime_seconds(self) -> Optional[float]:
        if self._start_time is None:
            return None
        return time.monotonic() - self._start_time

    def _resolve_binary(self) -> Path:
        """Resolve the llama-server binary path."""
        if self.runtime_config.binary_path:
            bin_path = Path(self.runtime_config.binary_path)
            if bin_path.is_absolute():
                return bin_path
            return (self.project_root / bin_path).resolve()

        # Default: <runtime_root>/bin/llama-server
        return (self.runtime_root / "bin" / "llama-server").resolve()

    def _resolve_model(self) -> Path:
        """Resolve the GGUF model file path."""
        if self.runtime_config.model_path:
            model_path = Path(self.runtime_config.model_path)
            if model_path.is_absolute():
                return model_path
            return (self.project_root / model_path).resolve()

        # Default: <runtime_root>/models/<model_file>
        return (self.runtime_root / "models" / self.model_config.file).resolve()

    def _build_command(self) -> list[str]:
        """Build the llama-server command line."""
        binary = self._resolve_binary()
        model = self._resolve_model()

        if not binary.exists():
            raise RuntimeStartError(f"llama-server binary not found: {binary}")
        if not model.exists():
            raise RuntimeStartError(f"Model file not found: {model}")

        # Determine transport
        if self.runtime_config.socket_path:
            self._socket_path = Path(self.runtime_config.socket_path).expanduser().resolve()
            self._socket_path.parent.mkdir(parents=True, exist_ok=True)
            transport_args = ["--host", str(self._socket_path)]
        else:
            # Allocate a free port if not specified
            self._port = self.runtime_config.port or self._find_free_port()
            transport_args = ["--host", self.runtime_config.host, "--port", str(self._port)]

        cpu_threads = str(os.cpu_count() or 1)
        cmd = [
            str(binary),
            "-m",
            str(model),
            *transport_args,
            "--ctx-size",
            str(self.model_config.context_size),
            "--n-gpu-layers",
            str(self.model_config.gpu_layers),
            "--threads",
            cpu_threads,
            "--threads-batch",
            cpu_threads,
        ]

        # Add extra args from config, but let model_config.thinking own --reasoning flags
        thinking = getattr(self.model_config, "thinking", "off") or "off"
        if self.runtime_config.extra_args:
            skip_next = False
            for arg in self.runtime_config.extra_args:
                if skip_next:
                    skip_next = False
                    continue
                if arg in ("--reasoning", "--reasoning-budget"):
                    skip_next = True
                    continue
                if arg.startswith("--reasoning=") or arg.startswith("--reasoning-budget="):
                    continue
                cmd.append(arg)

        cmd.extend(["--reasoning", thinking])
        if thinking == "off":
            cmd.extend(["--reasoning-budget", "0"])

        # Disable chat template special parsing for cleaner tool calls
        if "--no-chat-input-special" not in cmd:
            cmd.append("--no-chat-input-special")

        # Logging
        log_dir = self.runtime_root / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = log_dir / "inference.log"
        cmd.extend(["--log-file", str(log_file)])

        return cmd

    def _find_free_port(self) -> int:
        """Find a free port on loopback."""
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]

    def _prepare_env(self) -> dict[str, str]:
        """Prepare environment for the subprocess."""
        env = os.environ.copy()
        if self.gpu_id is not None:
            env["CUDA_VISIBLE_DEVICES"] = str(self.gpu_id)
        # Ensure the runtime can find its libraries
        lib_dir = self.runtime_root / "lib"
        if lib_dir.exists():
            env["LD_LIBRARY_PATH"] = (
                f"{lib_dir}:{env.get('LD_LIBRARY_PATH', '')}"
            )
        return env

    async def start(self) -> None:
        """Start the llama.cpp server process."""
        if self.is_running:
            logger.info("Runtime process already running (PID: %d)", self._pid)
            return

        # Clean up any stale Unix socket file from previous crash
        if self._socket_path and self._socket_path.exists():
            try:
                self._socket_path.unlink()
                logger.info("Removed stale socket file: %s", self._socket_path)
            except Exception as exc:
                logger.warning("Failed to remove stale socket file: %s", exc)

        cmd = self._build_command()
        env = self._prepare_env()

        logger.info("Starting llama.cpp server: %s", " ".join(cmd))
        logger.debug("Working directory: %s", self.runtime_root)
        logger.debug("Environment: LD_LIBRARY_PATH=%s", env.get("LD_LIBRARY_PATH", ""))

        try:
            # Start process in a new process group for clean termination
            self._process = subprocess.Popen(
                cmd,
                cwd=str(self.runtime_root),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                start_new_session=True,  # Creates new process group
            )
            self._pid = self._process.pid
            self._start_time = time.monotonic()

            logger.info("llama.cpp server started (PID: %d)", self._pid)

            # Wait for server to be ready
            await self._wait_ready()

        except FileNotFoundError as exc:
            raise RuntimeStartError(f"llama-server binary not executable: {exc}") from exc
        except PermissionError as exc:
            raise RuntimeStartError(f"Permission denied starting llama-server: {exc}") from exc
        except Exception as exc:
            await self._cleanup_failed_start()
            raise RuntimeStartError(f"Failed to start llama.cpp server: {exc}") from exc

    async def _wait_ready(self) -> None:
        """Wait for the server to respond to health checks."""
        timeout = self.runtime_config.startup_timeout_seconds
        start = time.monotonic()

        # Determine health check endpoint
        if self._socket_path:
            health_url = f"http://unix{self._socket_path.as_posix()}/health"
            # For Unix socket, we need a custom transport - use a simple curl-like check via netcat
            # For simplicity, we'll use a socket connection test
            await self._wait_socket_ready(timeout)
        else:
            health_url = f"http://{self.runtime_config.host}:{self._port}/health"
            await self._wait_http_ready(health_url, timeout)

        elapsed = time.monotonic() - start
        logger.info("llama.cpp server ready in %.1fs", elapsed)

    async def _wait_socket_ready(self, timeout: int) -> None:
        """Wait for Unix socket to be available."""
        start = time.monotonic()
        while time.monotonic() - start < timeout:
            if self._process and self._process.poll() is not None:
                # Process exited
                stdout, _ = self._process.communicate()
                raise RuntimeStartError(
                    f"llama.cpp server exited during startup (code {self._process.returncode}): "
                    f"{stdout.decode('utf-8', errors='replace')[:500] if stdout else 'no output'}"
                )

            try:
                # Try connecting to the Unix socket
                sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                sock.settimeout(1)
                sock.connect(str(self._socket_path))
                sock.close()
                return
            except (ConnectionRefusedError, FileNotFoundError, socket.timeout):
                await asyncio.sleep(0.5)
                continue

        raise RuntimeStartError(f"llama.cpp server Unix socket not ready after {timeout}s")

    async def _wait_http_ready(self, health_url: str, timeout: int) -> None:
        """Wait for HTTP health endpoint to respond."""
        import httpx

        start = time.monotonic()
        client = httpx.Client(timeout=2.0)

        try:
            while time.monotonic() - start < timeout:
                if self._process and self._process.poll() is not None:
                    stdout, _ = self._process.communicate()
                    raise RuntimeStartError(
                        f"llama.cpp server exited during startup (code {self._process.returncode}): "
                        f"{stdout.decode('utf-8', errors='replace')[:500] if stdout else 'no output'}"
                    )

                try:
                    resp = client.get(health_url)
                    if resp.status_code == 200:
                        return
                except httpx.RequestError:
                    pass

                await asyncio.sleep(0.5)

            raise RuntimeStartError(f"llama.cpp server health check failed after {timeout}s")
        finally:
            client.close()

    async def stop(self, graceful: bool = True) -> None:
        """Stop the llama.cpp server process."""
        if not self.is_running:
            logger.info("Runtime process already stopped")
            return

        pid = self._pid
        logger.info("Stopping llama.cpp server (PID: %d, graceful=%s)", pid, graceful)

        try:
            if graceful:
                # Send SIGTERM to the process group
                if pid:
                    os.killpg(os.getpgid(pid), signal.SIGTERM)

                # Wait for graceful shutdown
                timeout = self.runtime_config.shutdown_timeout_seconds
                start = time.monotonic()
                while self.is_running and time.monotonic() - start < timeout:
                    await asyncio.sleep(0.2)

            # Force kill if still running
            if self.is_running:
                logger.warning("Force killing llama.cpp server (PID: %d)", pid)
                if pid:
                    os.killpg(os.getpgid(pid), signal.SIGKILL)
                await asyncio.sleep(0.5)

            # Wait for process to be reaped
            if self._process:
                try:
                    self._process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass

        except ProcessLookupError:
            # Process already gone
            pass
        except Exception as exc:
            logger.error("Error stopping runtime process: %s", exc)
        finally:
            self._process = None
            self._pid = None
            self._start_time = None

            # Clean up socket file if we created it
            if self._socket_path and self._socket_path.exists():
                try:
                    self._socket_path.unlink()
                except Exception:
                    pass

            logger.info("llama.cpp server stopped")

    async def _cleanup_failed_start(self) -> None:
        """Clean up after a failed start attempt."""
        if self._process and self._process.poll() is None:
            try:
                os.killpg(os.getpgid(self._pid), signal.SIGKILL)
            except Exception:
                pass
            await asyncio.sleep(0.2)

        if self._socket_path and self._socket_path.exists():
            try:
                self._socket_path.unlink()
            except Exception:
                pass

        self._process = None
        self._pid = None
        self._start_time = None

    def get_logs(self, lines: int = 100) -> str:
        """Get recent logs from the inference log file."""
        log_file = self.runtime_root / "logs" / "inference.log"
        if not log_file.exists():
            return "No log file found"

        try:
            with open(log_file, "r", encoding="utf-8", errors="replace") as f:
                all_lines = f.readlines()
            return "".join(all_lines[-lines:])
        except Exception as exc:
            return f"Failed to read logs: {exc}"