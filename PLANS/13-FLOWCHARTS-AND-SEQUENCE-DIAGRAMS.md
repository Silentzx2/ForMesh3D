# Flowcharts and sequence diagrams

These diagrams describe intended behavior, not current implementation. M0 maps every node to live source.

## System flow

~~~mermaid
flowchart TD
    U[Workspace user] --> P[Collision panel]
    P --> C[Capability and method schema]
    P --> API[Existing typed API client]
    API --> R[FastAPI collision route]
    R --> AUTH[Authenticate and verify workspace]
    AUTH --> SRC[Resolve persisted source from SQLite]
    SRC --> OP[Create/reuse canonical operation and job]
    OP --> SCH[Existing scheduler/resource planner]
    SCH --> AD[Collision adapter]
    AD --> SV[Collision service]
    SV --> M{Method}
    M --> CO[CoACD decomposition]
    M --> H[Single convex hull]
    M --> PR[Primitive proxy]
    CO --> QA[Structural + approximation QA]
    H --> QA
    PR --> QA
    QA --> ST[Operation-owned staging]
    ST --> PUB[Validate serialization and publish]
    PUB --> DB[SQLite asset and operation reference]
    DB --> UI[Workspace refresh]
    UI --> VIEW[Mesh Viewer collision overlay]
    VIEW --> EXP[Existing export controls]
~~~

## Operation state

~~~mermaid
stateDiagram-v2
    [*] --> idle
    idle --> validating: Generate
    validating --> rejected: Source/config invalid
    validating --> submitting: Valid
    submitting --> queued: Scheduler accepted
    submitting --> failed: Request rejected
    queued --> processing: Worker starts
    queued --> cancellation_requested: Cancel
    processing --> cancellation_requested: Cancel
    processing --> validating_output: Algorithm returns
    validating_output --> publishing: QA passes
    validating_output --> failed: QA fails
    publishing --> completed: Files and DB commit
    publishing --> failed: Publish failure
    cancellation_requested --> cancelled: Confirmed stop and cleanup
    cancellation_requested --> processing: Native call not yet stopped
    processing --> failed: Runtime/native failure
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
    rejected --> [*]
~~~

Transient QA/publish states are progress stages mapped to canonical processing status, not a new persisted terminal enum.

## Artifact publication

~~~mermaid
flowchart TD
    A[Previous good artifact or none] --> B[Operation-owned staging]
    B --> C[Write compound collision GLB]
    C --> D[Write collision metadata and QA]
    D --> E[Re-open and validate serialization]
    E --> F{Blocking checks pass?}
    F -- No --> G[Fail and clean staging only]
    G --> A
    F -- Yes --> H[Publish immutable version]
    H --> I[Commit SQLite asset/operation reference]
    I --> J[Activate new asset]
    J --> K[Refresh viewer and Workspace]
    K --> L[Retain old artifact under existing retention rules]
~~~

## Main panel

~~~mermaid
flowchart TD
    W[Existing Workspace] --> P[Collision panel]
    P --> S[Persisted source and capability]
    P --> M[Method]
    M --> Q[Method-specific quality profile]
    Q --> A[Advanced flyout]
    P --> G[Generate / Regenerate]
    G --> O[Canonical operation state]
    O --> R[QA and result]
    R --> V[Viewer collision overlay]
    V --> E[Existing bottom-dock Export]
~~~

## Advanced settings

~~~mermaid
flowchart TD
    A[Fetch backend schema] --> B[Resolve selected preset]
    B --> C[Render valid controls]
    C --> D{User changes setting?}
    D -- No --> E[Keep named preset]
    D -- Yes --> F[Validate draft]
    F --> G{Valid?}
    G -- No --> H[Field error; block apply]
    G -- Yes --> I[Mark Custom]
    E --> J[Commit full config]
    I --> J
    B --> K[Reset selected preset]
    K --> C
    J --> L[Submit normalized settings]
~~~

## Source switch / stale response

~~~mermaid
sequenceDiagram
    participant UI as Collision panel
    participant API as FastAPI
    participant DB as SQLite
    participant W as Existing worker
    UI->>API: Capability(workspace, source A)
    API->>DB: Validate workspace + source A
    DB-->>API: Canonical asset A
    API-->>UI: Capability/schema A
    UI->>API: Generate(source A, settings snapshot)
    API->>DB: Create operation/job pinned to A
    API-->>UI: job_id + operation_id
    W->>DB: Resolve operation/source A
    W->>W: Generate, QA and stage
    Note over UI: User selects source B
    UI->>API: Capability(workspace, source B)
    API-->>UI: Capability/schema B
    W->>DB: Publish result linked to A
    UI->>API: Refresh result for B
    Note over UI: A result is never rendered as B output
~~~

## Legacy separation

~~~mermaid
flowchart LR
    A[generateCollision preference] --> B[Generation parameter builder]
    B --> C[physics_enabled / physics_config]
    C --> D[Legacy generation schema]
    D --> E[Scheduler postprocess handling]
    E --> F[Old postprocess branch]
    G[Dedicated Collision API] --> H[Collision job]
    H --> I[Collision service + QA]
    I --> J[Workspace collision artifact]
    J --> K[Viewer and export]
    F -. remove collision-only remnants after full caller audit .-> X[Safe compatibility cleanup]
~~~

## Workspace layout

~~~text
Existing Workspace
├── Navigation
│   └── Collision Generator (new panel)
├── Main panel
│   ├── Source and eligibility
│   ├── Method / Quality
│   ├── Advanced
│   ├── Generate / Cancel / Regenerate
│   └── Operation / QA / result
├── Mesh Viewer
│   ├── visual mesh (unchanged)
│   └── collision overlay (separate visibility)
└── Bottom-dock Export (existing)
    ├── Single Mesh GLB
    └── Workspace Archive
~~~

Dynamic Physics panel is not part of this diagram or milestone.
