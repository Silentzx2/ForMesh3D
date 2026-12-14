# Agent runbook — continue until ready to use

This guides the implementation agent with no prior conversation context. It supplements, never overrides, root `AGENTS.md` and `Docs/MISTAKES.md`.

## Start protocol

1. Discover relevant skills, agents, tools and MCP capabilities. Read directly relevant skill instructions.
2. Read complete `AGENTS.md`.
3. Read complete `Docs/MISTAKES.md`.
4. Read every file in this plan in the README order.
5. Confirm exact repo, branch `dev`, HEAD and current tree.
6. Record `git status --short`; report remote-only if no local checkout.
7. State current milestone and exact in-scope files.
8. Re-fetch live code because this plan baseline may have changed.
9. Research official sources for the current phase; full docs/API are required, not search snippets.
10. Record current findings and decisions before implementation.

## Work loop

~~~text
READ PHASE CONTRACT
      ↓
RESEARCH OFFICIAL SOURCES
      ↓
AUDIT LIVE CODE + CALLERS
      ↓
RECORD FINDINGS / DECISIONS
      ↓
IMPLEMENT MINIMUM IN-SCOPE CHANGE
      ↓
RUN PHASE CHECKS
      ↓
REVIEW DIFF + CROSS-LAYER EFFECTS
      ↓
EXIT GATE PASS?
   ├─ NO → FIX ROOT CAUSE → RECHECK
   └─ YES → NEXT PHASE
      ↓
M8: FULL E2E + AGENTS 10-CHECK AUDIT
      ↓
READY-TO-USE REPORT
~~~

Complete each phase and continue to the next automatically. Do not stop after planning, compiling or rendering the UI. Fix in-scope failures and repeat checks.

## Authorized scope

Dedicated Workspace Collision Generator:
- Convex Decomposition;
- Single Convex Hull;
- Primitive Proxy;
- backend-owned method schemas and evidence-backed quality presets;
- full verified Advanced controls;
- explicit operation/form/persistence state machines;
- geometry preflight and QA;
- persisted collision artifacts and lineage;
- viewer preview and existing export integration.

Not authorized:
- Physics simulation, rigid body, mass, gravity or physics material editor;
- image-to-3D rewrite or new automatic postprocess stage;
- LOD changes;
- second queue/scheduler/DB/storage/export system;
- new UI framework/icon pack or separate mobile UI;
- unrelated refactors and package upgrades.

## Dependency rules

- CoACD already exists in requirements. Validate it and pin `coacd==1.0.14` only after real target-runtime install/import/output tests.
- Never add a duplicate CoACD declaration.
- CuACD 0.1.0 remains research-only due GPU/runtime, nondeterminism and LGPL considerations.
- No other dependency add/remove/upgrade without explaining why current code/platform/dependencies are insufficient and obtaining the approval required by AGENTS.md.
- Update only real dependency/lock/image manifests used by this project.

## Existing-code-first

Before adding any function/class/route/component/store/schema:
- search the target branch;
- read complete implementation and direct callers;
- trace API, scheduler, DB, source asset, storage and export;
- prove no existing helper/contract already satisfies the requirement;
- add the smallest extension at its canonical location.

One source of truth for parameter schemas, presets and state. SQLite authoritative. Keep Job ID separate from Operation ID. New service must not depend on legacy postprocess.

## State and failure discipline

- Use explicit operation state and derive UI state.
- Synchronous Generate lock + backend idempotency.
- Pin source asset at operation start.
- Advanced drafts keyed by source/method/schema; clear timers on source/method switch; flush valid drafts on blur/submit.
- Do not claim Cancelled before worker confirmation.
- Restore operation from server after refresh.
- No fake progress, fake metrics, placeholder files, success fallback or optimistic Ready.
- Source is immutable; previous valid artifact survives failed regeneration.
- No broad catch that hides errors; log safely and return actionable errors.
- No browser Blob/local path as canonical source.

## Verification

- Re-read live CI workflows before checks.
- Preserve existing prohibition on adding test/spec files, test directories and test-only CI jobs.
- Do not repeatedly run `bun run dev` or `bun run build` as routine checks.
- Never claim a test, build, agent, scanner, GPU run or manual check unless it really ran.
- Run the complete AGENTS.md ten-check audit in M8.

## Stop condition

Stop only when M8 and `15-FINAL-REVIEW-AND-READY-TO-USE.md` pass, or when a genuine owner-only/security/legal/runtime blocker is proven. The goal is a verified complete feature, not merely code that compiles.
