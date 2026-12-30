# W5 report — retrieval/personas/programs (G5-27…G5-30, G5-34)

Status: DONE (all tasks accepted).

- G5-27: optional reranker in `recall()` only (env `GRIHA_RERANK_PROVIDER=1`, settings endpoint/model via `/settings/reranker`, 3s timeout, fallback, top 20→5), `recallSync` pass-through. Tests: `apps/api/src/reranker.test.ts`.
- G5-28: persona columns in `room_agent_profiles`, validation, `persona.manage` capability for public, `GET /personas`, persona fields in room list/detail, UI persona fields in room agent modal + header/list display. Tests: `apps/api/src/persona-catalog.test.ts`.
- G5-29: `parseFilterQuery` tag/folder/source/-source with 400 unknown filter, additive `items`/`filters` in knowledge/search, sources chips panel UI. Tests: `apps/api/src/knowledge-filters.test.ts`, `apps/secretary/src/screens/panels.test.ts`.
- G5-30: `GET /skills/catalog` read-only aggregation, UI catalog section. Tests: `apps/api/src/skills-catalog.test.ts`.
- G5-34: standing_orders DDL/store/CRUD with capability and limits (5 orders/8000 chars), prompt injection; UI section «Программы» on tasks screen. Tests: `apps/api/src/standing-orders.test.ts`, `apps/secretary/src/screens/panels.test.ts`.
