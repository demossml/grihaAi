# W1 report — memory (G5-01…G5-06)

Status: DONE (all tasks accepted).

- G5-01: `directive` memory kind, key normalization + supersede-in-place, `memory_key`/`superseded_by`, 409 `memory_superseded_conflict`, directive prompt block. Tests: `apps/api/src/memory-directive.test.ts`.
- G5-02: `trust`/`trustReason`, group auto-capture → unverified candidate, recall excludes unverified unless `includeUnverified`, trust filter API, `POST /memory/:id/promote`, capability `memory.promote`, audit. Tests: `apps/api/src/memory-trust.test.ts`.
- G5-03: `memory_item_revisions`, revisions on add/update/restore/supersede, export/list/restore routes, backfill script. Tests: `packages/secretary-data/src/memory-revisions.test.ts`, `apps/api/src/memory-restore.test.ts`.
- G5-04: memory UI trust badges/promote/history/restore. Tests: `apps/secretary/src/screens/memory.test.ts`.
- G5-05: `memory_dream_runs`, preview/apply/runs API, approval gate env `GRIHA_DREAM_REQUIRE_APPROVAL=1`, no schedule by default. Tests: `apps/api/src/memory-dream.test.ts`.
- G5-06: citations in message metadata from context-builder, chat API exposes citations, UI sources block. Tests: `apps/api/src/memory-recall-sources.test.ts`, `apps/secretary/src/ui/transcript-parts.test.ts`.

Deviations: touched `packages/secretary-data/src/store.ts` and API routes needed by memory semantics; all covered by tests.
