# Final review and ready-to-use acceptance

Run after M0-M8. Review every changed file and direct caller.

## End-to-end source review

Inspect:
- navigation/panel registration and selected source identity;
- capability/schema fetch, query/cache invalidation and preset state;
- Advanced draft lifecycle, field dependencies and validation;
- request/response types on frontend/backend;
- auth, Workspace ownership and canonical path resolution;
- route registration in both runtime entrypoints;
- scheduler, adapter, resource plan, job/operation IDs, dedupe, cancel and retry;
- source scene/transform handling and native algorithm version;
- geometry QA, source digest and serialization;
- staging, atomic/versioned publish, DB record and recovery;
- asset normalization, reload, viewer overlay and export categories;
- errors, logs, keyboard/focus, responsive layout and accessibility;
- every legacy collision flag/consumer before cleanup.

Search for duplicates, unused state, ignored promise, empty catch, fabricated progress, unsupported fields, hardcoded defaults, hidden fallbacks, path traversal and duplicate export controls.

## Required AGENTS.md 10-check audit

Run all ten in order:
1. Requirement completeness end-to-end.
2. Code quality, reuse and single source of truth.
3. New bug/regression check.
4. Implicit state-machine audit.
5. Scope control and diff review.
6. Cross-layer backend/frontend/DB impact.
7. Error handling, security and validation.
8. Testing and proof of working.
9. Performance, concurrency and resource safety.
10. Production readiness and documentation sync.

Keep an issue log: check number, root cause, file/path, exact fix and re-review evidence. Fix all in-scope gaps, then rerun affected checks. Do not broaden scope.

## Ready-to-use checklist

### Product and controls
- [ ] Collision Generator appears in current Workspace navigation.
- [ ] Source eligibility and supported formats are accurate.
- [ ] Convex Decomposition works with stable pinned CoACD.
- [ ] Single Convex Hull works.
- [ ] Primitive Proxy works for every exposed primitive.
- [ ] Fast/Balanced/Precise profiles are benchmark-backed where meaningful.
- [ ] Advanced includes every supported meaningful parameter; no fake/no-op controls.
- [ ] Edit → Custom, preset select and Reset work.
- [ ] Source switching does not leak state/results.
- [ ] No Physics simulation scope has leaked.

### Geometry and operations
- [ ] All output geometry passes structural QA.
- [ ] Coverage/overfill/complexity thresholds have evidence.
- [ ] Multi-node transforms and component identity are correct.
- [ ] Source digest is unchanged.
- [ ] Invalid output never becomes Ready.
- [ ] Existing scheduler/SQLite states are authoritative.
- [ ] Duplicate submission, cancel, timeout, retry and worker crash are verified.
- [ ] Failed regeneration preserves previous good artifact.

### Persistence and UI
- [ ] Artifact paths/DB records/metadata/hashes agree.
- [ ] Workspace reload discovers collision.
- [ ] Viewer overlay does not replace visual source.
- [ ] Existing export works without duplicate download surface.
- [ ] Empty/loading/unsupported/ready/queued/processing/warning/failed/cancelled states work.
- [ ] Keyboard/focus/tooltips/theme/reduced motion and responsive behavior pass.

### Operational
- [ ] Pinned dependency installs in actual target image/host.
- [ ] CPU path works without GPU.
- [ ] CuACD stays disabled unless fully validated.
- [ ] CPU/GPU/memory/concurrency limits are measured and bounded.
- [ ] Existing CI/static checks pass.
- [ ] No new test/spec files, test directories or test-only CI jobs.
- [ ] Docs state only verified shipped behavior.

## Final report

Provide branch and before/after SHA, exact changed files, dependency/wheel, commands and exit codes, environment/fixture, job/operation/asset IDs, artifacts and hashes, QA metrics, actual resource measurements, each E2E PASS/FAIL/BLOCKED/NOT RUN, 10-check results and remaining limitations.

Do not say “ready to use” unless real Generate → QA → Persist → Reload → Viewer → Export was exercised. Missing environment evidence is BLOCKED, not PASS.
