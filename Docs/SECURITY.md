# Security Policy

ForMesh3D is primarily a personal, self-hosted application. Its default configuration is intended for local development, not direct public exposure.

## Deployment boundary

- Keep the Studio (:3000) and API (:7842) private unless remote access is deliberately configured.
- The default setup does not require user authentication or API-key protection. For remote use, place the application behind an authenticated reverse proxy and firewall.
- Review CORS, API-key, optional user-authentication, and rate-limit settings in backend/config/system.yaml and runtime environment variables before deployment.
- Do not assume that a hidden UI control is an authorization boundary.

## Input and filesystem safety

- Treat uploaded images, meshes, archives, checkpoints, and third-party model source as untrusted.
- Resolve client-supplied IDs and file references through backend-owned lookup and canonical path checks.
- Never join a client-controlled filename or path directly to a storage root.
- Do not expose absolute filesystem paths in API responses, logs, or error messages.
- The workspace archive endpoint validates `workspace_id` against a strict allowlist (alphanumeric, underscore, hyphen only), rejects path traversal, allowlists archive categories, and never returns or constructs client-controlled filesystem paths.
- The source-scoped operation-output route verifies workspace/source ownership, allowlists categories, follows SQLite operation lineage, and returns only retained files resolved inside that workspace; it never exposes filesystem paths.
- Derived mesh thumbnails resolve beside the individual asset or use a placeholder; never reuse a workspace-level primary-mesh thumbnail for a derived output.
- Do not commit credentials, access tokens, private URLs, model checkpoints, or generated secrets.

## Motion archive handling

- Motion NPZ uploads are parsed by the bounded parser in backend/services/motion_clips.py; do not replace it with unrestricted numpy.load or pickle-enabled loading.
- Preserve limits on compressed size, uncompressed size, archive entry count, array size, frames, and joints.
- Reject path traversal, absolute paths, symlinks, duplicate entries, encrypted archives, unsupported compression, and object/pickle arrays.
- Preview uploads are non-persistent. User preset writes use server-generated IDs and the backend preset storage directory.
- Bundled presets are read-only.

## Third-party models

- Preserve upstream licenses and attribution.
- Review new dependencies, model code, checkpoint download sources, and model license terms before enabling a model.
- Keep model-specific patches scoped to the relevant worker.

## Reporting

Do not post exploit details or sensitive vulnerability information in a public issue. Use GitHub private vulnerability reporting if enabled; otherwise contact the maintainer privately.
