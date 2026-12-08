# Per-Model Parameter YAML Authoring Guide

Each model registered in `backend/config/models.yaml` owns exactly one isolated parameter schema at `backend/config/models/<model_id>.yaml`, referenced via `parameter_file: "models/<model_id>.yaml"`.

## File Layout & Contract

```yaml
schema_version: 1
upstream_revision: "<commit-sha>"   # optional audit metadata
audit_status: "adapter_boundary_reviewed"  # optional audit metadata
parameters: {}                      # single top-level parameters mapping
```

- **One schema only:** Runtime validation, defaults, and UI widget metadata live together inside each entry under `parameters`. Never add separate `ui_parameters` or `backend_parameters` sections, and never duplicate defaults or `parameter_ui` in `models.yaml`, Python, or TypeScript.
- **Empty schemas:** Models with no user-configurable parameters must declare `parameters: {}`.
- **Path safety:** `parameter_file` must be a relative `models/<name>.yaml` path inside `backend/config/models/`; absolute paths, `..` traversal, and symlinks are rejected at startup.

## Parameter Entry Fields

| Field | Required | Allowed values / rules |
|---|---|---|
| `type` | Yes | `integer`, `number`, `boolean`, `string` (strict — no implicit coercion, `NaN`/`Infinity` rejected) |
| `default` | Yes | Must match `type`, fall within `[min, max]`, and appear in `options` if defined |
| `widget` | No (default `hidden`) | `slider`, `number`, `toggle`, `select`, `pills`, `text`, `hidden` |
| `visibility` | No (default `visible`) | `visible` or `hidden` (`visible` cannot pair with `widget: hidden`; `hidden` requires `widget: hidden`) |
| `owner` | Yes | `model`, `platform`, `post_processing`, `adapter_internal` |
| `min` / `max` / `step` | Optional (`integer`/`number`) | Finite numbers; `min <= max`, `step > 0`; required (`min` & `max`) for `slider` |
| `options` | Optional | Non-empty typed list; required for `select` and `pills` |
| `description` | Optional | String shown as control help/tooltip |
| `adapter_path` | Optional | Dotted path in `JobRequest.inputs` (defaults to the parameter key); collisions and prefix overlaps are rejected |

## Aliases & Compatibility

- An entry in `backend/config/models.yaml` with `alias_of: <target_id>` inherits the target's `parameter_file` unless it explicitly declares its own `parameter_file`.
- Explicit `false`, `0`, and `""` are preserved as valid values; explicit `null` is rejected.

## Upstream Verification Procedure

Before adding or changing a parameter:
1. Check the pinned upstream implementation in `backend/thirdparty/` (commit recorded by `git submodule status`).
2. Confirm the model adapter (`backend/adapters/<model>/`) actually reads and forwards that parameter (or add explicit conditional forwarding + contract tests when approved).
3. Classify `owner` accurately (`model` vs `platform` vs `post_processing` vs `adapter_internal`).
4. Run `PYTHONPATH=backend pytest -q backend/tests/test_model_parameters.py backend/tests/test_model_manifest_contract.py` to verify all 1-to-1 references and schema rules.

See [`example.yaml`](example.yaml) for an illustrative template.
