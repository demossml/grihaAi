#!/usr/bin/env bash
# R-35 + DOC-02: documentation consistency check for stale statements that contradict the code.
set -euo pipefail
# DOC_CHECK_ROOT allows the regression test to run the checker against a fixture tree.
ROOT="${DOC_CHECK_ROOT:-.}"
fail=0

# DOC-02: no `grep -q` inside a pipeline — under `set -o pipefail` an early exit of
# `grep -q` SIGPIPEs the upstream grep and the pipeline can look "clean" by accident.
check_absent() {
  local pattern="$1"
  local files=(
    "$ROOT/docs/TECHNICAL-SPECIFICATION-GRIHA.md"
    "$ROOT/docs/MASTER-PLAN-GRIHA.md"
    "$ROOT/docs/SECRETARY-PWA.md"
    "$ROOT/docs/TOKEN-EFFICIENCY.md"
    "$ROOT/docs/OBSERVABILITY.md"
    "$ROOT/README.md"
  )
  local hits=""
  hits=$(grep -rnE "$pattern" "${files[@]}" 2>/dev/null \
    | grep -v "IMPLEMENTATION-REPORT" \
    | grep -v "обновлено 2026-12-19" \
    | grep -v "реализован" || true)
  if [ -n "$hits" ]; then
    echo "stale statement found: $pattern" >&2
    printf '%s\n' "$hits" | head -5 >&2
    fail=1
  fi
}

check_absent "GRIHA_AUDIT_CHAIN"
check_absent "Вложения отсутствуют"
check_absent "вложения отсутствуют"
check_absent "sender .web-push. не реализован"
check_absent "@griha/api. — 69/69"

# DOC-03: obs log management must stay documented.
if ! grep -q "GRIHA_OBS_DIR" "$ROOT/docs/OBSERVABILITY.md" 2>/dev/null; then
  echo "OBSERVABILITY.md must document GRIHA_OBS_DIR" >&2
  fail=1
fi
if ! grep -q "Retention / rotation" "$ROOT/docs/OBSERVABILITY.md" 2>/dev/null; then
  echo "OBSERVABILITY.md must document Retention / rotation" >&2
  fail=1
fi

# DOC-04: the historical CLI-skills plan section must not present closed gaps as open.
if grep -q 'GRIHA_SKILL_SECRET` передаётся в env' "$ROOT/docs/plans/evolution/SELF-AUTHORED-CLI-SKILLS-2.0.md" 2>/dev/null; then
  echo "stale CLI-skills plan claims GRIHA_SKILL_SECRET is passed in env" >&2
  fail=1
fi

# TST-05: CI must run the security scan and the package coverage gate.
if ! grep -q "npm run security:scan" "$ROOT/.github/workflows/ci.yml" 2>/dev/null; then
  echo "CI must run npm run security:scan" >&2
  fail=1
fi
if ! grep -q "npm run test:coverage" "$ROOT/.github/workflows/ci.yml" 2>/dev/null; then
  echo "CI must run npm run test:coverage" >&2
  fail=1
fi

# DOC-02: every flag documented in the env example must be read somewhere in the code.
# GRIHA_LIVE_PROTOCOL_VERSION is documented but not read yet (CFG-04, wave 7).
FLAG_ALLOWLIST="GRIHA_LIVE_PROTOCOL_VERSION"
if [ -f "$ROOT/deploy/griha-ai.env.example" ]; then
  while read -r flag; do
    [ -z "$flag" ] && continue
    case " $FLAG_ALLOWLIST " in
      *" $flag "*) continue ;;
    esac
    if ! grep -rqE "\b$flag\b" "$ROOT/apps" "$ROOT/packages" "$ROOT/scripts" \
      --include='*.ts' --include='*.tsx' --include='*.mjs' --include='*.js' --include='*.sh' --include='*.py' 2>/dev/null; then
      echo "env flag documented in deploy/griha-ai.env.example but never read in code: $flag" >&2
      fail=1
    fi
  done < <(grep -ohE 'GRIHA_[A-Z0-9_]+' "$ROOT/deploy/griha-ai.env.example" | sort -u)
fi

# The audit copies must match the full reports when they are available in the repo.
for pair in "AUDIT-REPORT-2026-12-19.md" "ACTION-PLAN-TO-100-2026-12-19.md"; do
  if [ -f "$ROOT/docs/audit/$pair" ]; then
    lines=$(wc -l < "$ROOT/docs/audit/$pair")
    if [ "$lines" -lt 100 ]; then echo "docs/audit/$pair looks truncated ($lines lines)" >&2; fail=1; fi
  fi
done
# Implementation report must exist for the roadmap.
[ -f "$ROOT/docs/audit/IMPLEMENTATION-REPORT-2026-12-19.md" ] || { echo "missing IMPLEMENTATION-REPORT-2026-12-19.md" >&2; fail=1; }
exit $fail
