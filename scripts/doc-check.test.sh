#!/usr/bin/env bash
# DOC-02 regression test: doc-check.sh must fail on a stale statement and pass on a clean fixture.
set -euo pipefail
ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

mkfixture() {
  rm -rf "$tmp/tree"
  mkdir -p "$tmp/tree/docs/audit" "$tmp/tree/docs/plans/evolution" "$tmp/tree/deploy" "$tmp/tree/apps" "$tmp/tree/packages" "$tmp/tree/scripts" "$tmp/tree/.github/workflows"
  for doc in TECHNICAL-SPECIFICATION-GRIHA MASTER-PLAN-GRIHA SECRETARY-PWA TOKEN-EFFICIENCY OBSERVABILITY; do
    : > "$tmp/tree/docs/$doc.md"
  done
  printf '## Retention / rotation / env\nGRIHA_OBS_DIR\n' > "$tmp/tree/docs/OBSERVABILITY.md"
  : > "$tmp/tree/docs/plans/evolution/SELF-AUTHORED-CLI-SKILLS-2.0.md"
  printf 'run: npm run security:scan\nrun: npm run test:coverage\n' > "$tmp/tree/.github/workflows/ci.yml"
  : > "$tmp/tree/README.md"
  printf '# GRIHA_TRACE_DB=  # used by the fixture app\n' > "$tmp/tree/deploy/griha-ai.env.example"
  printf 'export const traceDb = process.env.GRIHA_TRACE_DB;\n' > "$tmp/tree/apps/probe.ts"
  for f in AUDIT-REPORT-2026-12-19.md ACTION-PLAN-TO-100-2026-12-19.md; do
    seq 1 120 | sed 's/.*/line/' > "$tmp/tree/docs/audit/$f"
  done
  echo "report" > "$tmp/tree/docs/audit/IMPLEMENTATION-REPORT-2026-12-19.md"
}

mkfixture
if ! DOC_CHECK_ROOT="$tmp/tree" bash "$ROOT_DIR/scripts/doc-check.sh"; then
  echo "FAIL: clean fixture must pass" >&2
  exit 1
fi

echo "GRIHA_AUDIT_CHAIN=1 включает цепочку аудита" >> "$tmp/tree/README.md"
if DOC_CHECK_ROOT="$tmp/tree" bash "$ROOT_DIR/scripts/doc-check.sh" 2>/dev/null; then
  echo "FAIL: a stale statement (GRIHA_AUDIT_CHAIN) must be rejected" >&2
  exit 1
fi

mkfixture
printf '# GRIHA_NEVER_READ_FLAG=1\n' >> "$tmp/tree/deploy/griha-ai.env.example"
if DOC_CHECK_ROOT="$tmp/tree" bash "$ROOT_DIR/scripts/doc-check.sh" 2>/dev/null; then
  echo "FAIL: an env flag that is never read must be rejected" >&2
  exit 1
fi

echo "doc-check regression tests: ok"
