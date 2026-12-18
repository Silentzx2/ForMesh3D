"""Agent Runtime Manager - lifecycle state machine and resource coordination."""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from enum import Enum
from pathlib import Path
from typing import Optional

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
        self._runtime_process: Optional[RuntimeProcess] = None
        self._active_requests = 0
        self._active_requests_lock = threading.Lock()
        self._idle_timer_task: Optional[asyncio.Task] = None
        self._epoch = 0  # Generation token to prevent stale idle tasks
        self._last_activity = time.monotonic()
        self._scheduler = None  # Set via set_scheduler()
        self._reserved_gpu_id: Optional[int] = None
        self._reserved_vram_mb: int = 0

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
        """Transition to a new state with logging and callbacks."""
        with self._state_lock:
            old_state = self._state
            if old_state == new_state:
                return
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
        """Ensure the runtime is ready, starting it if necessary.

        This is the main entry point for chat requests. It handles:
        - Lazy startup on first request
        - Duplicate start protection
        - Scheduler GPU admission (if configured)
        """
        # Fast path: already ready
        if self.state == RuntimeState.READY:
            return

        # Fast path: already starting, wait for it
        if self.state == RuntimeState.STARTING:
            await self._wait_for_ready()
            return

        # Need to start
        await self._start_runtime()

    async def _start_runtime(self) -> None:
        """Start the runtime with proper state transitions."""
        # Atomic check-and-set for STARTING state
        with self._state_lock:
            if self._state in (RuntimeState.STARTING, RuntimeState.READY, RuntimeState.BUSY):
                return  # Another task beat us to it
            self._transition_to(RuntimeState.STARTING)

        try:
            # Request scheduler admission if GPU mode and admission required
            if await self._needs_gpu_admission():
                await self._request_scheduler_admission()

            # Create and start the runtime process
            self._runtime_process = RuntimeProcess(
                runtime_config=self._config.runtime,
                model_config=self._config.model,
                runtime_root=self._runtime_root,
                project_root=self._project_root,
            )
            await self._runtime_process.start()

            # Release scheduler admission on failure
            try:
                # Verify the runtime is actually responsive
                await self._verify_runtime_ready()
            except Exception:
                await self._release_scheduler_admission()
                raise

            self._transition_to(RuntimeState.READY)
            self._last_activity = time.monotonic()

        except Exception as exc:
            self._transition_to(RuntimeState.FAILED)
            logger.error("Runtime startup failed: %s", exc)
            raise RuntimeStartError(f"Failed to start agent runtime: {exc}") from exc

    async def _needs_gpu_admission(self) -> bool:
        """Check if GPU admission from scheduler is needed."""
        if not self._config.resources.require_scheduler_admission:
            return False

        device = self._config.resources.device
        if device == "cpu":
            return False

        # Check if model config requests GPU layers
        if self._config.model.gpu_layers > 0:
            return True

        # Auto mode: check if GPU is available
        if device == "auto":
            try:
                import torch
                if torch.cuda.is_available():
                    return True
            except Exception:
                pass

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
            gpu_monitor = getattr(self._scheduler, "gpu_monitor", None)
            if not gpu_monitor:
                raise SchedulerAdmissionDeniedError("No GPU monitor available")

            gpus = gpu_monitor.get_gpu_status()
            if not gpus:
                raise SchedulerAdmissionDeniedError("No GPUs available")

            # Estimate VRAM needed for Qwen3-0.6B Q8_0
            # ~0.6B params * 1 byte/param (Q8) = ~600MB + KV cache overhead (~800MB)
            # Use conservative estimate with headroom
            required_mb = 2048  # 2 GB

            # Try to reserve on any GPU with enough free VRAM
            reserved_gpu_id = None
            for gpu in gpus:
                gpu_id = int(gpu["id"])
                available = gpu_monitor.get_gpu_available_vram(gpu_id)
                if available >= required_mb:
                    # Actually reserve the VRAM in the scheduler's tracking
                    if gpu_monitor.allocate_vram(gpu_id, required_mb):
                        reserved_gpu_id = gpu_id
                        logger.info(
                            "Reserved %dMB VRAM on GPU %d for Agent runtime",
                            required_mb, gpu_id
                        )
                        break

            if reserved_gpu_id is None:
                raise SchedulerAdmissionDeniedError(
                    f"No GPU has sufficient VRAM (need {required_mb}MB)"
                )

            # Store reserved GPU for later release
            self._reserved_gpu_id = reserved_gpu_id
            self._reserved_vram_mb = required_mb

        except SchedulerAdmissionDeniedError:
            if not self._config.resources.cpu_fallback:
                raise
            logger.warning("GPU admission denied, falling back to CPU")
            self._config.model.gpu_layers = 0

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
            if self.state == RuntimeState.READY:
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
        """Cancel the pending idle unload task."""
        if self._idle_timer_task and not self._idle_timer_task.done():
            self._idle_timer_task.cancel()
            # Await the cancelled task to avoid "Task was destroyed but it is pending" warning
            try:
                asyncio.get_event_loop().run_until_complete(self._idle_timer_task)
            except asyncio.CancelledError:
                pass
            except RuntimeError:
                # No event loop running
                pass
            self._idle_timer_task = None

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
        await self.stop()

    async def stop(self, graceful: bool = True) -> None:
        """Stop the runtime gracefully."""
        with self._state_lock:
            if self._state in (RuntimeState.UNLOADED, RuntimeState.STOPPING):
                return
            self._transition_to(RuntimeState.STOPPING)

        self._cancel_idle_timer()

        if self._runtime_process:
            await self._runtime_process.stop(graceful=graceful)
            self._runtime_process = None

        await self._release_scheduler_admission()

        self._transition_to(RuntimeState.UNLOADED)

    async def get_health(self) -> dict:
        """Get runtime health status."""
        runtime_loaded = self._runtime_process is not None and self._runtime_process.is_running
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