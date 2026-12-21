"""Agent Runtime Manager - lifecycle state machine and resource coordination."""

from __future__ import annotations

import asyncio
import fcntl
import json
import logging
import os
import signal
import subprocess
import threading
import time
from enum import Enum
from pathlib import Path
from typing import Optional

import httpx

from .config_loader import load_agent_config
from .runtime_process import RuntimeProcess
from .schemas import AgentConfig, LifecycleConfig, ResourcesConfig
from .exceptions import (
    RuntimeNotReadyError,
    RuntimeStartError,
    RuntimeUnavailableError,
    SchedulerAdmissionDeniedError,
    ConfigurationError,
)

logger = logging.getLogger(__name__)


class RuntimeState(str, Enum):
    UNLOADED = "unloaded"
    STARTING = "starting"
    READY = "ready"
    BUSY = "busy"
    STOPPING = "stopping"
    FAILED = "failed"


class RuntimeManager:
    """Manages the agent inference runtime lifecycle with thread-safe state machine.

    State machine:
        UNLOADED -> STARTING -> READY <-> BUSY -> STOPPING -> UNLOADED
                            |                    ^
                            v                    |
                         FAILED -----------------
    """

    def __init__(
        self,
        config: Optional[AgentConfig] = None,
        config_path: Optional[str] = None,
        project_root: Optional[Path] = None,
    ):
        self._config = config or load_agent_config(config_path)
        self._project_root = project_root or Path(__file__).resolve().parents[3]
        self._runtime_root = self._resolve_runtime_root()

        self._state = RuntimeState.UNLOADED
        self._state_lock = threading.RLock()
        self._lifecycle_lock = asyncio.Lock()
        self._runtime_process: Optional[RuntimeProcess] = None
        self._external_port: Optional[int] = None
        self._active_requests = 0
        self._active_requests_lock = threading.Lock()
        self._idle_timer_task: Optional[asyncio.Task] = None
        self._epoch = 0  # Generation token to prevent stale idle tasks
        self._last_activity = time.monotonic()
        self._scheduler = None  # Set via set_scheduler()
        self._reserved_gpu_id: Optional[int] = None
        self._reserved_vram_mb: int = 0
        self._requested_gpu_layers = self._config.model.gpu_layers
        self._requested_device = self._config.resources.device

        # Callbacks for lifecycle events
        self._on_state_change_callbacks: list[callable] = []

    def _resolve_runtime_root(self) -> Path:
        """Resolve the runtime root directory."""
        if self._config.runtime_root:
            root = Path(self._config.runtime_root).expanduser()
            if not root.is_absolute():
                root = (self._project_root / root).resolve()
        else:
            root = (self._project_root / ".agent-runtime").resolve()
        return root

    def set_scheduler(self, scheduler) -> None:
        """Set scheduler reference for GPU admission."""
        self._scheduler = scheduler

    @property
    def state(self) -> RuntimeState:
        with self._state_lock:
            return self._state

    @property
    def port(self) -> Optional[int]:
        if self._runtime_process and self._runtime_process.is_running:
            return self._runtime_process.port
        return self._external_port

    def _state_dir(self) -> Path:
        d = self._runtime_root / "state"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _shared_state_path(self) -> Path:
        return self._state_dir() / "runtime.json"

    def _shared_lock_path(self) -> Path:
        return self._state_dir() / "runtime.lock"

    @staticmethod
    def _is_pid_alive(pid: int) -> bool:
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False

    def _read_shared_state(self) -> Optional[dict]:
        path = self._shared_state_path()
        if not path.exists():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return None

    def _write_shared_state(self, pid: int, port: int) -> None:
        path = self._shared_state_path()
        tmp = path.with_suffix(".tmp")
        tmp.write_text(
            json.dumps({
                "pid": pid,
                "port": port,
                "thinking": self._config.model.thinking,
                "model_id": self._config.model.id,
                "model_file": self._config.model.file,
                "model_path": self._config.runtime.model_path,
                "requested_gpu_layers": self._requested_gpu_layers,
                "device": self._requested_device,
            }),
            encoding="utf-8",
        )
        tmp.replace(path)

    def _clear_shared_state(self) -> None:
        try:
            self._shared_state_path().unlink(missing_ok=True)
        except Exception:
            pass

    async def _probe_shared_runtime(self) -> Optional[int]:
        data = self._read_shared_state()
        if not data:
            return None
        pid = data.get("pid")
        port = data.get("port")
        if not isinstance(pid, int) or not isinstance(port, int) or not self._is_pid_alive(pid):
            return None
        if (
            data.get("thinking") != self._config.model.thinking
            or data.get("model_id") != self._config.model.id
            or data.get("model_file") != self._config.model.file
            or data.get("model_path") != self._config.runtime.model_path
            or data.get("requested_gpu_layers") != self._requested_gpu_layers
            or data.get("device") != self._requested_device
        ):
            return None
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(2.0)) as client:
                resp = await client.get(f"http://{self._config.runtime.host}:{port}/health")
                if resp.status_code == 200:
                    return port
        except Exception:
            return None
        return None

    @property
    def is_ready(self) -> bool:
        return self.state == RuntimeState.READY

    @property
    def is_busy(self) -> bool:
        return self.state == RuntimeState.BUSY

    @property
    def active_requests(self) -> int:
        with self._active_requests_lock:
            return self._active_requests

    @property
    def uptime_seconds(self) -> Optional[float]:
        if self._runtime_process:
            return self._runtime_process.uptime_seconds
        return None

    @property
    def idle_seconds(self) -> float:
        return time.monotonic() - self._last_activity

    def add_state_change_callback(self, callback: callable) -> None:
        """Register a callback for state changes."""
        self._on_state_change_callbacks.append(callback)

    def _transition_to(self, new_state: RuntimeState) -> None:
        """Validate and apply an explicit runtime lifecycle transition."""
        allowed = {
            RuntimeState.UNLOADED: {RuntimeState.STARTING, RuntimeState.READY, RuntimeState.BUSY},
            RuntimeState.STARTING: {RuntimeState.READY, RuntimeState.BUSY, RuntimeState.FAILED, RuntimeState.STOPPING},
            RuntimeState.READY: {RuntimeState.BUSY, RuntimeState.UNLOADED, RuntimeState.STOPPING, RuntimeState.FAILED},
            RuntimeState.BUSY: {RuntimeState.READY, RuntimeState.UNLOADED, RuntimeState.STOPPING, RuntimeState.FAILED},
            RuntimeState.STOPPING: {RuntimeState.UNLOADED, RuntimeState.FAILED},
            RuntimeState.FAILED: {RuntimeState.STARTING, RuntimeState.READY, RuntimeState.BUSY, RuntimeState.STOPPING, RuntimeState.UNLOADED},
        }
        with self._state_lock:
            old_state = self._state
            if old_state == new_state:
                return
            if new_state not in allowed.get(old_state, set()):
                raise RuntimeError(f"Invalid Agent runtime transition: {old_state.value} -> {new_state.value}")
            self._state = new_state
            logger.info("Agent runtime state: %s -> %s", old_state, new_state)

        # Fire callbacks outside the lock
        for callback in self._on_state_change_callbacks:
            try:
                callback(old_state, new_state)
            except Exception as exc:
                logger.warning("State change callback failed: %s", exc)

    def _increment_epoch(self) -> int:
        """Increment and return the epoch token."""
        with self._active_requests_lock:
            self._epoch += 1
            return self._epoch

    async def ensure_ready(self) -> None:
        """Serialize runtime startup and recovery within this API process."""
        async with self._lifecycle_lock:
            await self._ensure_ready_locked()

    async def _ensure_ready_locked(self) -> None:
        """Ensure a single shared runtime is ready across all workers."""
        if self.state in (RuntimeState.READY, RuntimeState.BUSY):
            if self._runtime_process and self._runtime_process.is_running:
                return
            if self._external_port:
                shared_port = await self._probe_shared_runtime()
                if shared_port:
                    self._external_port = shared_port
                    target = RuntimeState.BUSY if self.active_requests > 0 else RuntimeState.READY
                    if self.state != target:
                        self._transition_to(target)
                    return
            with self._state_lock:
                self._runtime_process = None
                self._external_port = None
                if self._state in (RuntimeState.READY, RuntimeState.BUSY):
                    self._transition_to(RuntimeState.UNLOADED)

        if self.state == RuntimeState.STARTING:
            await self._wait_for_ready()
            return

        # Fast check: another worker may already have started llama-server
        shared_port = await self._probe_shared_runtime()
        if shared_port:
            self._external_port = shared_port
            target = RuntimeState.BUSY if self.active_requests > 0 else RuntimeState.READY
            self._transition_to(target)
            self._last_activity = time.monotonic()
            return

        # Serialize startup across uvicorn workers with flock
        lock_file = open(self._shared_lock_path(), "w", encoding="utf-8")
        try:
            await asyncio.to_thread(fcntl.flock, lock_file.fileno(), fcntl.LOCK_EX)
            shared_port = await self._probe_shared_runtime()
            if shared_port:
                self._external_port = shared_port
                target = RuntimeState.BUSY if self.active_requests > 0 else RuntimeState.READY
                self._transition_to(target)
                self._last_activity = time.monotonic()
                return

            # Clean up any stale shared process with mismatched thinking mode
            stale = self._read_shared_state()
            if stale and isinstance(stale.get("pid"), int) and self._is_pid_alive(stale["pid"]):
                try:
                    os.kill(stale["pid"], signal.SIGTERM)
                except OSError:
                    pass
                self._clear_shared_state()

            await self._start_runtime()
            if self._runtime_process and self._runtime_process.pid and self._runtime_process.port:
                self._write_shared_state(self._runtime_process.pid, self._runtime_process.port)
        finally:
            try:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            lock_file.close()

    async def _start_runtime(self) -> None:
        """Start the runtime with proper state transitions."""
        # Atomic check-and-set for STARTING state
        with self._state_lock:
            if self._state in (RuntimeState.STARTING, RuntimeState.READY, RuntimeState.BUSY):
                return  # Another task beat us to it
            self._transition_to(RuntimeState.STARTING)

        try:
            # Prefer GPU when requested/available, but keep placement under scheduler control.
            if await self._needs_gpu_admission():
                await self._request_scheduler_admission()
            elif self._config.resources.device == "cpu":
                self._config.model.gpu_layers = 0
            elif self._config.resources.device == "cuda" or (
                self._config.resources.device == "auto"
                and (self._gpu_available() or self._config.model.gpu_layers > 0)
            ):
                if self._config.model.gpu_layers <= 0:
                    self._config.model.gpu_layers = -1
            else:
                self._config.model.gpu_layers = 0

            gpu_attempt = self._config.model.gpu_layers != 0
            try:
                await self._start_runtime_process()
            except Exception as exc:
                await self._release_scheduler_admission()
                if gpu_attempt and self._config.resources.cpu_fallback:
                    logger.warning("GPU runtime start failed, retrying on CPU: %s", exc)
                    self._config.model.gpu_layers = 0
                    self._runtime_process = None
                    await self._start_runtime_process()
                else:
                    raise

            target = RuntimeState.BUSY if self.active_requests > 0 else RuntimeState.READY
            self._transition_to(target)
            self._last_activity = time.monotonic()

        except Exception as exc:
            self._transition_to(RuntimeState.FAILED)
            logger.error("Runtime startup failed: %s", exc)
            raise RuntimeStartError(f"Failed to start agent runtime: {exc}") from exc

    async def _start_runtime_process(self) -> None:
        self._runtime_process = RuntimeProcess(
            runtime_config=self._config.runtime,
            model_config=self._config.model,
            runtime_root=self._runtime_root,
            project_root=self._project_root,
            gpu_id=self._reserved_gpu_id,
        )
        await self._runtime_process.start()
        await self._verify_runtime_ready()

    def _gpu_available(self) -> bool:
        try:
            import torch
            if torch.cuda.is_available():
                return True
        except Exception:
            pass
        try:
            result = subprocess.run(
                ["nvidia-smi", "-L"],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            return result.returncode == 0 and "GPU" in result.stdout
        except Exception:
            return False

    async def _needs_gpu_admission(self) -> bool:
        """Check if GPU admission from scheduler is needed."""
        if not self._config.resources.require_scheduler_admission:
            return False

        device = self._config.resources.device
        if device == "cpu":
            return False
        if device == "cuda":
            return True

        # Check if model config requests GPU layers
        if self._config.model.gpu_layers > 0:
            return True

        # Auto mode: request admission when a CUDA runtime is present.
        if device == "auto":
            return self._gpu_available()

        return False

    async def _request_scheduler_admission(self) -> None:
        """Request GPU admission from the scheduler with actual VRAM reservation."""
        if not self._scheduler:
            logger.warning("Scheduler admission required but no scheduler available")
            if not self._config.resources.cpu_fallback:
                raise SchedulerAdmissionDeniedError(
                    "No scheduler available for GPU admission and CPU fallback disabled"
                )
            logger.info("Falling back to CPU mode")
            self._config.model.gpu_layers = 0
            return

        try:
            required_mb = 2048  # 2 GB
            reserved_gpu_id = None

            gpu_monitor = getattr(self._scheduler, "gpu_monitor", None)
            if gpu_monitor:
                gpus = gpu_monitor.get_gpu_status()
                if not gpus:
                    raise SchedulerAdmissionDeniedError("No GPUs available")

                # Try to reserve on any GPU with enough free VRAM
                for gpu in gpus:
                    gpu_id = int(gpu["id"])
                    available = gpu_monitor.get_gpu_available_vram(gpu_id)
                    if available >= required_mb:
                        if gpu_monitor.allocate_vram(gpu_id, required_mb):
                            reserved_gpu_id = gpu_id
                            self._reserved_vram_mb = required_mb
                            logger.info(
                                "Reserved %dMB VRAM on GPU %d for Agent runtime",
                                required_mb, gpu_id,
                            )
                            break
            else:
                # Multi-worker API process uses a queue-only SchedulerAdapter without an
                # in-process GPUMonitor; check physical free VRAM directly via nvidia-smi.
                reserved_gpu_id = self._find_free_gpu_via_nvidia_smi(required_mb + 1024)
                if reserved_gpu_id is not None:
                    self._reserved_vram_mb = 0
                    logger.info(
                        "Selected GPU %d for Agent runtime (multi-worker physical VRAM check)",
                        reserved_gpu_id,
                    )

            if reserved_gpu_id is None:
                raise SchedulerAdmissionDeniedError(
                    f"No GPU has sufficient VRAM (need {required_mb}MB)"
                )

            # Store reserved GPU for later release and enable full GPU offload
            self._reserved_gpu_id = reserved_gpu_id
            if self._config.model.gpu_layers <= 0:
                self._config.model.gpu_layers = -1

        except SchedulerAdmissionDeniedError as exc:
            if not self._config.resources.cpu_fallback:
                raise
            logger.warning("GPU admission denied (%s), falling back to CPU", exc)
            self._config.model.gpu_layers = 0

    def _find_free_gpu_via_nvidia_smi(self, min_free_mb: int) -> Optional[int]:
        try:
            result = subprocess.run(
                [
                    "nvidia-smi",
                    "--query-gpu=index,memory.free",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            if result.returncode != 0:
                return None
            for line in result.stdout.splitlines():
                parts = [p.strip() for p in line.split(",")]
                if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                    if int(parts[1]) >= min_free_mb:
                        return int(parts[0])
        except Exception:
            pass
        return None

    async def _release_scheduler_admission(self) -> None:
        """Release VRAM reservation from scheduler."""
        if self._reserved_gpu_id is not None and self._reserved_vram_mb > 0:
            gpu_monitor = getattr(self._scheduler, "gpu_monitor", None)
            if gpu_monitor:
                gpu_monitor.deallocate_vram(self._reserved_gpu_id, self._reserved_vram_mb)
                logger.info(
                    "Released %dMB VRAM reservation on GPU %d",
                    self._reserved_vram_mb, self._reserved_gpu_id
                )
            self._reserved_gpu_id = None
            self._reserved_vram_mb = 0

    async def _verify_runtime_ready(self) -> None:
        """Verify the runtime responds to requests."""
        # The RuntimeProcess.start() already waits for health check
        # This is an additional sanity check
        if not self._runtime_process or not self._runtime_process.is_running:
            raise RuntimeStartError("Runtime process died after startup")

    async def _wait_for_ready(self, timeout: float = 120.0) -> None:
        """Wait for runtime to become ready."""
        start = time.monotonic()
        while time.monotonic() - start < timeout:
            if self.state in (RuntimeState.READY, RuntimeState.BUSY):
                return
            if self.state in (RuntimeState.FAILED, RuntimeState.UNLOADED):
                raise RuntimeUnavailableError(
                    f"Runtime failed to start (state: {self.state})"
                )
            await asyncio.sleep(0.2)
        raise RuntimeStartError("Timeout waiting for runtime to become ready")

    def mark_activity(self) -> int:
        """Mark activity and cancel idle timer. Returns current epoch."""
        self._last_activity = time.monotonic()
        self._cancel_idle_timer()
        return self._increment_epoch()

    def increment_active_requests(self) -> int:
        """Increment active request counter and cancel idle timer."""
        with self._active_requests_lock:
            self._active_requests += 1
            count = self._active_requests
        self._last_activity = time.monotonic()
        self._cancel_idle_timer()

        if self.state == RuntimeState.READY:
            self._transition_to(RuntimeState.BUSY)

        return count

    def decrement_active_requests(self) -> int:
        """Decrement active request counter and maybe start idle timer."""
        with self._active_requests_lock:
            self._active_requests = max(0, self._active_requests - 1)
            count = self._active_requests

        if count == 0:
            self._last_activity = time.monotonic()
            self._schedule_idle_unload()

        if count == 0 and self.state == RuntimeState.BUSY:
            self._transition_to(RuntimeState.READY)

        return count

    def _schedule_idle_unload(self) -> None:
        """Schedule the idle unload task."""
        if self._config.lifecycle.idle_unload_seconds <= 0:
            return

        self._cancel_idle_timer()

        epoch = self._increment_epoch()
        idle_seconds = self._config.lifecycle.idle_unload_seconds

        async def _idle_task():
            await asyncio.sleep(idle_seconds)
            await self._check_idle_unload(epoch)

        self._idle_timer_task = asyncio.create_task(_idle_task())

    def _cancel_idle_timer(self) -> None:
        """Cancel the pending idle unload task without blocking the running event loop."""
        task = self._idle_timer_task
        self._idle_timer_task = None
        if task and not task.done():
            task.cancel()

    async def _check_idle_unload(self, epoch: int) -> None:
        """Check if we should unload due to idle timeout.

        Only unloads if:
        - The epoch matches (no new activity since task was scheduled)
        - Active requests is zero
        - State is READY (not BUSY)
        """
        with self._active_requests_lock:
            current_epoch = self._epoch
            active = self._active_requests

        if epoch != current_epoch:
            logger.debug("Idle unload cancelled: epoch changed (%d != %d)", epoch, current_epoch)
            return

        if active > 0:
            logger.debug("Idle unload cancelled: active requests = %d", active)
            return

        if self.state != RuntimeState.READY:
            logger.debug("Idle unload cancelled: state = %s", self.state)
            return

        logger.info("Idle timeout reached (%ds), unloading runtime", self._config.lifecycle.idle_unload_seconds)
        try:
            await self.stop()
        except RuntimeUnavailableError:
            logger.debug("Idle unload skipped because a request became active")

    async def stop(self, graceful: bool = True) -> None:
        """Serialize runtime shutdown and refuse to stop during active requests."""
        async with self._lifecycle_lock:
            if self.active_requests > 0:
                raise RuntimeUnavailableError("Cannot stop the Agent runtime while requests are active")
            await self._stop_locked(graceful)

    async def _stop_locked(self, graceful: bool = True) -> None:
        """Stop the runtime gracefully while holding the lifecycle lock."""
        with self._state_lock:
            if self._state in (RuntimeState.UNLOADED, RuntimeState.STOPPING):
                return
            self._transition_to(RuntimeState.STOPPING)

        self._cancel_idle_timer()

        if self._runtime_process:
            await self._runtime_process.stop(graceful=graceful)
            self._runtime_process = None
        else:
            stale = self._read_shared_state()
            if stale and isinstance(stale.get("pid"), int) and self._is_pid_alive(stale["pid"]):
                try:
                    os.kill(stale["pid"], signal.SIGTERM if graceful else signal.SIGKILL)
                except OSError:
                    pass
        self._external_port = None
        self._clear_shared_state()

        await self._release_scheduler_admission()

        self._transition_to(RuntimeState.UNLOADED)

    async def get_health(self) -> dict:
        """Get runtime health status."""
        runtime_loaded = self._runtime_process is not None and self._runtime_process.is_running
        if not runtime_loaded:
            shared_port = await self._probe_shared_runtime()
            if shared_port:
                self._external_port = shared_port
                runtime_loaded = True
                if self.state == RuntimeState.UNLOADED:
                    target = RuntimeState.BUSY if self.active_requests > 0 else RuntimeState.READY
                    self._transition_to(target)
        model_loaded = runtime_loaded and self.state in (RuntimeState.READY, RuntimeState.BUSY)

        return {
            "status": self.state.value,
            "runtime_loaded": runtime_loaded,
            "model_loaded": model_loaded,
            "uptime_seconds": self.uptime_seconds,
            "idle_seconds": self.idle_seconds if self.state != RuntimeState.UNLOADED else None,
            "active_requests": self.active_requests,
            "config": {
                "model": self._config.model.id,
                "context_size": self._config.model.context_size,
                "gpu_layers": self._config.model.gpu_layers,
                "idle_unload_seconds": self._config.lifecycle.idle_unload_seconds,
                "device": self._config.resources.device,
            },
        }