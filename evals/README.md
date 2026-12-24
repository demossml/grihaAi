# Griha eval suites

- `npm run eval` — golden dialogue suite (`evals/golden-dialogues.json`).
- `npm run eval:all` — golden + all `evals/suites/*.json` suites.
- `npm run eval:security` — security API smoke suite.
- `npm run eval:skills` — skills trust/import access suite.

 All suites use an in-process mock provider and temporary HOME; no network or real secrets are required. Reports are written to `evals/eval-report.json` by default (`--out` overrides).

CI runs `eval:all` (golden + all suites) as the release gate. The golden suite covers chat economy, tasks/reminders/memory, finance expenses, high-risk approval, readonly denial, voice settings, private room isolation, employee allowlists, budgets, prompt-injection and self-escalation.

Feedback-to-dataset export: `GET /api/app/observability/feedback/export?rating=-1&limit=100` returns feedback rows with `turnId`, `rating`, `note`, `userMessage`, `assistantMessage`, `conversationId`, `traceId` (for PWA turns: `pwa:<turnId>`) and turn metadata. Owner/admin can export another tenant user via `userId`; regular users can only export their own feedback.

Local promotion helper: `npm run eval:feedback:prepare -- --rating -1 --limit 50 --out evals/feedback-candidates.json` writes a reviewable candidate file with `scenario` skeletons for golden-dialogue review. It never edits `golden-dialogues.json` automatically.

Optional automatic refresh: set `GRIHA_FEEDBACK_CANDIDATES=1` to have the API worker write the same candidate snapshot on `GRIHA_FEEDBACK_CANDIDATES_INTERVAL_MS` (default 24h). Multi-tenant deployments write one file per tenant to `<config>/evals/feedback-candidates/<tenantId>.json` (mode 0600); `GRIHA_FEEDBACK_CANDIDATES_TENANT_ID` restricts export to one tenant, and `GRIHA_FEEDBACK_CANDIDATES_PATH` is honored as a single file only when exactly one tenant (or the tenant filter) is active. It still requires human review; candidates are not applied automatically.

Review flow:
1. Edit selected candidates in the candidate file: fill a deterministic `scenario.expect.*` (for example `replyIncludes`, `tools`, `taskTitle`, `promptExcludes`), optionally set `role`/`mode`, and set `approved: true`.
2. Run `npm run eval:feedback:apply -- --from evals/feedback-candidates.json --target evals/golden-dialogues.json` to merge approved scenarios (or `npm run eval:feedback:prepare -- --apply ...`). Use `--ids feedback-123` to select explicitly, `--dry-run` to preview, and empty `expect` is rejected. Existing ids are skipped; the target file is written atomically.
3. Run `npm run eval:all` (or the relevant suite) against the updated golden file.
