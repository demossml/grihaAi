# Grisha Evolution — правила для агента

- Allowed paths: apps/evolution/src/codegen/, apps/evolution/src/plugins/, apps/evolution/skills/,
  apps/evolution/prompts/, apps/evolution/tests/, apps/agent/.pi/extensions/evolution/,
  packages/skills/, packages/tool-catalog/, docs/.
- Never touch: apps/evolution/src/{core,security,storage,app,github,policy,api}/,
  apps/evolution/config/, apps/api/, apps/agent/src/, deploy/, .github/.
- Tests live under apps/evolution/tests/; run `npm test -w @griha/evolution`.
- `main` is not an agent branch: merges go through AutoMerger under autonomy policy or by a human.
- Patch limits: at most 5 files and 300 lines per patch.
