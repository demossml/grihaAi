# W2 report — automations (G5-07…G5-12)

Status: DONE (all tasks accepted).

- G5-07: recipe delivery (`to`, `notify` always/on_condition, required condition), run quiet/notified/delivered_to columns and API, `[[NO_NOTIFY]]`, audit `automation.run.quiet`, worker finalize, UI fields. Tests: `apps/api/src/automation-delivery.test.ts`.
- G5-08: default isolated context, legacy `recipe.context="conversation"`, `attach_history` guard, docs `docs/AUTOMATIONS-CONTEXT.md`. Tests: `apps/api/src/automation-isolation.test.ts`.
- G5-09: automation deep-link parser/builder, hash prefill on boot, share-template button. Tests: `apps/secretary/src/screens/automation-deeplink.test.ts`.
- G5-10: `scripts/trigger.mjs` with stdin, HMAC headers, exit codes, `npm run trigger`. Tests: `scripts/trigger.test.mjs`.
- G5-11: tool-catalog/decision-core automation tools + worker handlers + audit. Tests: `apps/api/src/automation-chat-control.test.ts`.
- G5-12: run cancel route, idempotency, 409 on delivered/delivering, delivery suppression. Tests: `apps/api/src/automation-takeover.test.ts`.

Deviation: tool toolset additions required `packages/decision-core/src/index.ts` domain `automation` and manifest entries.
