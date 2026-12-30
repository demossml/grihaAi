# W0 — Baseline / реестр / manual-checks

- Base commit: `86a1349` (`main`, includes previous `PLAN-FIX-SELF-AUDIT-2026-12-30` F-01..F-10 on top of `08fcc9b`). Plan base `08fcc9b` is an ancestor; no rollback of previous fixes for zero regression.
- Plan copy: `PLAN-GRIHA-V5-AUDITED/` (12 files, audited version).
- Baseline gates (verified before V5 changes): build 40/40, typecheck 71/71, lint PASS, test:coverage 57/57 (API 612, agent 2095), e2e 49/49, doc-check/scripts/security/update-safe PASS.
- Existing docs: `docs/COMPETITOR-ADOPTION.md`, `docs/IMPLEMENTATION-BACKLOG.md`, `docs/DECISIONS.md` — updated in G5-32.
- Branch policy adaptation: one commit per task on `main` (plan branch-per-task/push-by-orchestrator adapted because owner requested final push to `origin/main`).
