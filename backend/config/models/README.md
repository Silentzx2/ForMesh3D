# Per-Model Parameter YAML Guide

Each model in `backend/config/models.yaml` references one isolated schema at `backend/config/models/<model_id>.yaml` through `parameter_file: "models/<model_id>.yaml"`.

## File contract

~~~yaml
schema_version: 1
upstream_revision: "<commit-sha>"        # optional audit metadata
audit_status: "adapter_boundary_reviewed" # optional audit metadata
parameters: {}
~~~

Every model must declare a parameter file. Models without user-configurable parameters use `parameters: {}`. The path must be a relative `models/<name>.yaml` path under this directory. Absolute paths, traversal, symlinks, invalid schema versions, and duplicate YAML keys are rejected.

## Parameter fields

| Field | Required | Rules |
|---|---|---|
| `type` | Yes | `integer`, `number`, `boolean`, or `string`. Types are strict; coercion and non-finite numbers are rejected. |
| `default` | Yes | Must match the type, satisfy bounds, and appear in `options` when defined. |
| `owner` | Yes | `model`, `platform`, `post_processing`, or `adapter_internal`. |
| `widget` | No | Defaults to `hidden`. Supported visible widgets: `slider`, `number`, `toggle`, `select`, `pills`, and `text`. |
| `visibility` | No | `visible` or `hidden`. Hidden fields require `widget: hidden`. |
| `min` / `max` / `step` | Optional | Numeric types only. Bounds must be finite, minimum cannot exceed maximum, and step must be positive. Sliders require both bounds. |
| `options` | Optional | Non-empty list whose values match the declared type. Required for select and pills widgets. |
| `description` | Optional | Help text shown with the control. |
| `adapter_path` | Optional | Dotted input path consumed by the adapter. Defaults to the parameter key. Conflicting or overlapping paths are rejected. |

## Aliases and explicit values

- A model with `alias_of` inherits its target's parameter file unless it declares another `parameter_file`.
- Explicit `false`, `0`, and empty strings are preserved.
- Explicit `null` is invalid. An omitted key may receive its YAML default.

## Upstream verification

Before adding or changing a parameter:

1. Inspect the pinned upstream implementation and record its submodule revision.
2. Verify that the selected adapter reads and forwards the parameter.
3. Classify its owner and confirm the adapter input path.
4. Add contract tests for defaults, validation, and adapter forwarding.
5. Run:

~~~bash
PYTHONPATH=backend pytest -q backend/tests/test_model_parameters.py backend/tests/test_model_manifest_contract.py
~~~

See `example.yaml` for a minimal template.