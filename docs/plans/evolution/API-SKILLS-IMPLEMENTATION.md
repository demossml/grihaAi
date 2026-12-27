# Self-authored API skills — implementation status

## Implemented

- Declarative `tool.yaml` v1 (`ApiSkillManifest`) with auth `secret_ref`, `allowed_hosts`, operation schemas, risk/approval flags and `tests/cases.json`.
- Generator from sanitized captured HTTP calls (`@griha/skills`): path normalization, input/output schema inference, SKILL.md + tool.yaml + tests + CHANGELOG.
- Capture hook in `TurnWorker` for successful `http_request` calls; captures stored in `api_skill_captures` with retention cleanup.
- API routes under `/api/app/skills`:
  - `POST /api-skills/draft`
  - `POST /api-skills/approvals`
  - `GET /api-skills`
  - `GET /:name/api`
  - `POST /:name/proposals`
  - `POST /:name/proposals/:proposalId/apply`
  - `POST /:name/rollback`
  - `POST /:name/operations/:operationId/run`
- Storage: `api_skill_versions`, `api_skill_proposals`, `api_skill_runs`, `api_skill_captures`.
- Executor: secretRef resolution through `AppSecretVault` with host binding, SSRF/private host validation, approval gates for write operations, read-only TTL cache, output schema checks, run audit.
- Importer validates `tool.yaml` on preview/apply and blocks bundled/manual skill overwrite by auto-created skills.
- PWA skills catalog shows API risk and operations for discovered workspace API skills.

## Safety controls

- Write operations require `risk: write` and `requires_approval: true` in manifest and an approved action hash at apply/run.
- Secrets are never stored in manifest/SKILL.md/captures; captured headers, URL credentials, query secrets and body keys are redacted.
- Private/local hosts and unsupported protocols are rejected.
- Apply/rollback require owner/admin or creator rules; bundled skill names are protected.

## Deferred

- Executable `scripts/` sandbox (declarative HTTP packages are supported; scripts stay non-executable).
- Automatic background skill update proposals from failed runs (manual/API proposal from new captured calls is implemented and tested).
- Full visual editor/rollback UI for API skills in PWA (API metadata is displayed in skills catalog; endpoints are available).
