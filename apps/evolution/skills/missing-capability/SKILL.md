---
name: missing-capability
description: Diagnose a capability gap reported by Grisha Core (task_unfulfilled with reason missing_capability). Load when an analysis job has trigger_type capability_gap.
---
# Missing capability

1. Read the `user_request` and `missing_capability` from the task metadata.
2. Check whether an existing plugin or skill already covers it (`skills/`, `config/plugins.yaml`).
3. If not, write a short spec: goal, inputs, outputs, acceptance test, risk.
4. Never propose changes to `core/`, `security/` or `config/` — only `plugins/`, `skills/`, `tests/`.
5. Report in the sections required by the analyst system prompt.
