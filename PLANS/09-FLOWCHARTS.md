# LOD flowcharts

These diagrams describe intended behavior. M0 must map every box to current code and identify the smallest extension point. Diagrams are not proof of current implementation.

## End-to-end service flow

~~~mermaid
flowchart TD
    A[User selects persisted mesh] --> B[LOD panel loads asset capability]
    B --> C{Supported static mesh?}
    C -- No --> X[Show unsupported reason]
    C -- Yes --> D[Load backend-supported preset and limits]
    D --> E[Configure lower LOD count]
    E --> F[Submit through existing API]
    F --> G[Authenticate and validate workspace asset]
    G --> H[Create existing operation and job]
    H --> I[Existing scheduler admits worker]
    I --> J[Resolve source from canonical workspace record]
    J --> K[Create operation-owned staging]
    K --> L[Generate requested levels]
    L --> M[Validate file, geometry, attributes, quality]
    M --> N{All required checks pass?}
    N -- No --> R[Fail or mark invalid; clean staging]
    N -- Yes --> O[Atomically publish artifacts]
    O --> P[Commit SQLite asset and operation records]
    P --> Q[Update manifest projection]
    Q --> S[Return real artifact references and metrics]
    S --> T[Panel displays persisted results]
    T --> U[Inspect via existing viewer selection]
    U --> V[Export through existing Mesh Viewer Export]
    R --> W[Return truthful failure or partial result]
~~~

## Operation state flow

~~~mermaid
stateDiagram-v2
    [*] --> idle
    idle --> validating: submit
    validating --> unsupported: invalid or unsupported source
    validating --> submitting: backend validation passed
    submitting --> queued: server accepted
    submitting --> failed: request rejected
    queued --> processing: worker starts
    queued --> cancelling: cancel requested
    processing --> cancelling: cancel requested
    processing --> validatingOutput: generation finished
    validatingOutput --> completed: QA and publication passed
    validatingOutput --> completedWarning: allowed non-blocking warning
    validatingOutput --> failed: blocking validation/publication failure
    cancelling --> cancelled: backend confirms cleanup
    processing --> failed: worker/runtime error
    completed --> [*]
    completedWarning --> [*]
    failed --> [*]
    cancelled --> [*]
    unsupported --> [*]
~~~

Map these display states onto existing canonical job/operation enums; do not create a parallel backend state machine.

## UI composition

~~~mermaid
flowchart TD
    A[Existing Workspace shell] --> B[New LOD Generation panel]
    B --> C[Selected source summary]
    B --> D[Preset dropdown]
    B --> E[Lower LOD count selector]
    B --> F[Required preservation indicator]
    B --> G[Advanced flyout]
    G --> H[Verified per-level target inputs]
    G --> I[Optional algorithm quality controls]
    B --> J[Generate action]
    J --> K[Existing operation status]
    K --> L[Dynamic state and result summary]
    L --> M[Existing viewer selection]
    M --> N[Existing bottom-dock Export]
~~~

## M0 tracing map

~~~mermaid
flowchart LR
    A[Panel registry] --> B[Existing panel examples]
    C[Selected asset state] --> D[API request builder]
    D --> E[Existing route and schema]
    E --> F[Scheduler dispatch]
    F --> G[Worker and processing utility]
    G --> H[Workspace persistence]
    H --> I[Artifact resolver]
    I --> J[Workspace reload and viewer]
    K[Shared UI primitives] --> B
    L[Installed dependencies] --> G
~~~

Do not implement a new route, state store, persistence layer, or export surface until this trace proves the existing contract cannot represent the requirement and the owner approves the gap.
