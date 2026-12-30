# W4 report — dialogue UX (G5-19…G5-26, G5-33)

Status: DONE (all tasks accepted). Implemented UI additions for bulk/intents/queue in `apps/secretary/src/screens/panels.ts` and `thread.ts`.

- G5-19: fork + temporary chat, 24h expiry, memory/automation/subagent restrictions, worker purge, UI fork/temp badge/warning. Tests: `apps/api/src/temporary-fork.test.ts`, `apps/secretary/src/screens/thread.test.ts`.
- G5-20: soft-delete `deleted_at`, bulk API atomic 403, stale 7d, restore; UI bulk modal with selection, stale selector and undo toast/action. Tests: `apps/api/src/bulk-archive.test.ts`, `apps/secretary/src/screens/panels.test.ts`.
- G5-21: collect debounce 1500ms, followup, send-now route, queue mode setting; UI queue plaque + send-now + queue mode selector. Tests: `apps/api/src/queue-modes.test.ts`, `apps/secretary/src/ui/composer-parts.test.ts`.
- G5-22: progress_cards table/store/tool/route/ARIA; message API + sync snapshot attach progressCard to assistant messages. Tests: `apps/api/src/progress-card.test.ts`, e2e scenario.
- G5-23: context modes `/notes|/general|/online|/code`, `@chat:`/`@room:` mentions with 403 `mention_forbidden`, slash hints. Tests: `apps/api/src/chat-context-modes.test.ts`.
- G5-24: citations block UI + escaping. Tests: `apps/secretary/src/ui/transcript-parts.test.ts`.
- G5-25: chat snapshots, public `/s/:token`, noindex/CSP/no-store, revoke/expiry, UI menu action. Tests: `apps/api/src/chat-snapshot.test.ts`, e2e scenario.
- G5-26: run detail usage + filesTouched + empty states. Tests: `apps/secretary/src/screens/run-detail.test.ts`.
- G5-33: event_intents DDL/store/CRUD/prompt firing/expiry/cancel + UI modal in chat menu. Tests: `apps/api/src/event-intents.test.ts`, `apps/secretary/src/screens/panels.test.ts`.
