# Change Log

**2026-11-29 (Rigging and animation completion state)** – Fixed Workspace polling to update tasks by their local task ID rather than the backend job ID, allowing completed rigging and animation jobs to leave the 100% busy state and transition to success.

**2026-11-28 (Workspace Logs; Admin and telemetry removal)** – Removed the Admin dashboard, its dedicated database/queue/legacy storage administration surface, and the hidden System Telemetry & VRAM page opened by the FastAPI status pill. The FastAPI pill is now read-only live status. Moved the existing live Logs viewer into Workspace navigation without changing its SSE/tail polling, refresh, pause, or clear behavior. Kept shared Workspace APIs, live backend status monitoring, log functionality, and the legacy job-level cancellation API intact.

**2026-11-28 (Workspace mesh selector identity)** – Prevented operation IDs and unsaved operation previews from entering the Assets panel or viewport Mesh Version selector. Only retained workspace asset IDs are selectable as saved mesh versions.


