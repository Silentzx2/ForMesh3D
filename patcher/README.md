# GPU Doctor and Model Patchers

## Purpose

The patcher package contains shared GPU diagnostics/planning helpers and model-scoped compatibility patches. It is not a general-purpose global monkey-patching layer.

- patcher/doctor.py contains GPU inspection, precision/attention selection helpers, resource-plan support, cache cleanup, and stage/error utilities.
- patcher/<model-name>/ contains compatibility code owned by one model adapter.
- Each model patch must be applied inside that model's worker and must not modify sibling pipelines.

## Execution boundary

~~~mermaid
flowchart TD
    WORKER["Model worker"] --> ADAPTER["Model adapter"]
    ADAPTER --> CHECK{"Model-specific patch required?"}
    CHECK -->|No| PIPELINE["Upstream model pipeline"]
    CHECK -->|Yes| PATCH["Import/apply local patcher"]
    PATCH --> PIPELINE
    PIPELINE --> RESULT["Model output"]
~~~

## GPU compatibility rules

1. Keep supported native behavior on modern GPUs (sm >= 80).
2. Gate hardware-specific fallbacks behind explicit capability checks.
3. Do not globally replace PyTorch, attention, or third-party framework functions.
4. Restore temporary function overrides/context changes after inference.
5. Keep the patch limited to the model that requires it.

## Directory ownership

The exact active patcher inventory is the source tree under patcher/. Do not copy an old hardcoded inventory into this guide; update this document when adding or removing a patcher.

## Adding a patcher

1. Confirm the root cause cannot be fixed in the model adapter or upstream source.
2. Create patcher/<model-name>/.
3. Apply the patch only from that model's adapter/worker.
4. Add tests for the affected behavior and for isolation from sibling models.
5. Verify that modern-GPU behavior remains unchanged.
6. Document the patch's scope and removal condition.

A patcher must not override scheduler resource placement or silently downgrade a valid GPU plan to CPU-only execution.
