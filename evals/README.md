# Griha eval suites

- `npm run eval` — golden dialogue suite (`evals/golden-dialogues.json`).
- `npm run eval:all` — golden + all `evals/suites/*.json` suites.
- `npm run eval:security` — security API smoke suite.
- `npm run eval:skills` — skills trust/import access suite.

All suites use an in-process mock provider and temporary HOME; no network or real secrets are required. Reports are written to `evals/eval-report.json` by default (`--out` overrides).
