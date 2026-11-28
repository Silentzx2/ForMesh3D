# Change Log

**2026-11-28 (Workspace Logs; Admin and telemetry removal)** – Removed the Admin dashboard, its dedicated database/queue/legacy storage administration surface, and the hidden System Telemetry & VRAM page opened by the FastAPI status pill. The FastAPI pill is now read-only live status. Moved the existing live Logs viewer into Workspace navigation without changing its SSE/tail polling, refresh, pause, or clear behavior. Kept shared Workspace APIs, live backend status monitoring, log functionality, and the legacy job-level cancellation API intact.

**2026-11-28 (Workspace mesh selector identity)** – Prevented operation IDs and unsaved operation previews from entering the Assets panel or viewport Mesh Version selector. Only retained workspace asset IDs are selectable as saved mesh versions.

**2026-11-28 (Independent XYZ mesh orientation control)** – Decoupled the fixed XYZ triad from camera-orientation events. Axis clicks now rotate only the active mesh group toward the current view; free viewer orbit/pan/zoom never changes the triad or gets changed by triad interaction. Added quaternion orientation coverage for all six axis directions.


