# Bundled Motion Presets

This directory is the read-only, version-controlled library of reviewed premade motion clips.

- Add only approved NPZ presets.
- An optional thumbnail may use the same basename with a `.png` or `.webp` extension.
- The API exposes bundled presets through `GET /api/v1/motion/presets`.
- User uploads and generated user clips belong under `backend/storage/presets/<preset_id>/`.
- Do not add synthetic or example clips and label them as real ARDY output.

The directory is intentionally empty until reviewed premade clips are supplied.
