# W3 report — security (G5-13…G5-18)

Status: DONE (all tasks accepted). One UI observation documented.

- G5-13: conversation permission modes (`read-only/ask/auto-review/full`), API + audit + UI selector + worker enforcement. Tests: `apps/api/src/permission-modes.test.ts`.
- G5-14: approval authority rules (self-approval denied, capability `approval.resolve.any`). Tests: `apps/api/src/approval-authority.test.ts`.
- G5-15: strict exec policy (`allow`, `ask: always|on-miss`), policy route parse/check/explain. Tests: `apps/api/src/exec-policy-strict.test.ts`. UI: policy explanation API exists; dedicated button in action-center not added (observation).
- G5-16: device pairing codes (6 digits, sha256, 10 min TTL, max 3 active, 5 fails/60s), approve/deny, audits + devices screen pairing UI with timer/expiry and pending approve/deny. Tests: `apps/api/src/device-pairing.test.ts`.
- G5-17: `docs/security/THREAT-MODEL.md`, `docs/security/EXPOSURE-RUNBOOK.md`, README/backlog links.
- G5-18: `scripts/doctor.ts`, `npm run doctor`, read-only checks, JSON output, masking. Tests: `scripts/doctor.test.mjs`.

Observation: G5-16 pending list exposes only code id (plaintext code is never stored); UI uses the locally shown code or prompts for the 6-digit code. G5-15 UI explain button is API/README-level only.
