# Change Log

**2026-11-29 (Export pipeline and state machine)** – Fixed mismatched ZIP/source/LOD fallbacks, stopped silent LOD simplification failures and lossy rigged-mesh fallbacks, aligned export labels/capability notes with actual output, removed unused collision/PBR controls, guarded concurrent exports, and made export transitions explicit. Added skeleton-safe export snapshots that preserve skin bindings, restore transient materials/transforms, and strip viewport overlays; rigging now downloads the actual rigged artifact and exposes a real bone selector. Segmentation ZIP export now includes hidden parts at their original positions, filters overlays, sanitizes/deduplicates entry names, documents the geometry-only fallback, and labels triangle share accurately. The preview now highlights the selected part. Added export state-transition and skeleton-clone regression tests.

**2026-11-29 (Rigging and animation completion state)** – Fixed Workspace polling to update tasks by their local task ID rather than the backend job ID, allowing completed rigging and animation jobs to leave the 100% busy state and transition to success.

**2026-11-28 (Workspace Logs; Admin and telemetry removal)** – Removed the Admin dashboard, its dedicated database/queue/legacy storage administration surface, and the hidden System Telemetry & VRAM page opened by the FastAPI status pill. The FastAPI pill is now read-only live status. Moved the existing live Logs viewer into Workspace navigation without changing its SSE/tail polling, refresh, pause, or clear behavior. Kept shared Workspace APIs, live backend status monitoring, log functionality, and the legacy job-level cancellation API intact.


