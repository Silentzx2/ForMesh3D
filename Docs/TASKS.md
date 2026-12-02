# Active Task Tracker

> **Updated:** 2026-12-02
> **Scope:** Outstanding export UX verification only.

## Export UX verification

- [ ] Run the frontend CI workflow on the final `dev` revision: TypeScript check, ESLint, frontend contract tests, and production build.
- [ ] Verify both export actions in a browser at narrow and desktop viewport sizes, including keyboard focus, download failure feedback, and retry after failure.
- [ ] Verify workspace archive contents against a populated workspace containing each supported category and an empty category selection.

## Known archive boundary

- Collision artifacts are not currently represented by a canonical workspace archive directory. Add a collision category only after the storage contract is implemented and persisted.
