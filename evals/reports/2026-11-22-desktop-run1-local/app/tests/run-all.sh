#!/bin/sh
# Runs every check of Declare Desktop against a dev server.
#   npm start            (in the repository; note the address it prints)
#   apps/desktop/tests/run-all.sh http://127.0.0.1:8200
# The hosted programs compile on first use, so a check against the dev server
# is the real thing: the same page a person opens.
BASE="${1:-http://127.0.0.1:8200}"
cd "$(dirname "$0")/../../.." || exit 1
status=0
for t in windows keyboard files dock hosting motion wallpaper misc size phone; do
  printf '%-10s ' "$t"
  out=$(npx declare-verify --url "$BASE/apps/desktop/desktop.declare" apps/desktop/desktop.declare --no-boot --assert "apps/desktop/tests/$t.mjs" 2>&1)
  echo "$out" | grep -E "^  R5 " | sed 's/^  //'
  echo "$out" | grep -q "R5 ✓" || { status=1; echo "$out" | grep -A3 "R5 ✗"; }
done
exit $status
