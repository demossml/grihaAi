#!/usr/bin/env bash
# R-35: documentation consistency check for stale statements that contradict the code.
set -euo pipefail
fail=0
check_absent() {
  local pattern="$1"
  if grep -rnE "$pattern" docs/TECHNICAL-SPECIFICATION-GRIHA.md docs/MASTER-PLAN-GRIHA.md docs/SECRETARY-PWA.md 2>/dev/null | grep -v "IMPLEMENTATION-REPORT" | grep -v "обновлено 2026-12-19" | grep -v "реализован" | grep -q .; then
    echo "stale statement found: $pattern" >&2
    fail=1
  fi
}
if grep -q "Вложения отсутствуют" docs/TECHNICAL-SPECIFICATION-GRIHA.md; then echo "stale: 'Вложения отсутствуют'" >&2; fail=1; fi
if grep -q "вложения отсутствуют" docs/TECHNICAL-SPECIFICATION-GRIHA.md; then echo "stale: 'вложения отсутствуют'" >&2; fail=1; fi
if grep -qE "sender .web-push. не реализован" docs/TECHNICAL-SPECIFICATION-GRIHA.md; then echo "stale: web-push sender" >&2; fail=1; fi
if grep -q "@griha/api. — 69/69" docs/TECHNICAL-SPECIFICATION-GRIHA.md; then echo "stale: api 69/69" >&2; fail=1; fi
# The audit copies must match the full reports when they are available in the repo.
for pair in "AUDIT-REPORT-2026-12-19.md" "ACTION-PLAN-TO-100-2026-12-19.md"; do
  if [ -f "docs/audit/$pair" ]; then
    lines=$(wc -l < "docs/audit/$pair")
    if [ "$lines" -lt 100 ]; then echo "docs/audit/$pair looks truncated ($lines lines)" >&2; fail=1; fi
  fi
done
# Implementation report must exist for the roadmap.
[ -f docs/audit/IMPLEMENTATION-REPORT-2026-12-19.md ] || { echo "missing IMPLEMENTATION-REPORT-2026-12-19.md" >&2; fail=1; }
exit $fail
