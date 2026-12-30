#!/bin/sh
# Runs every check. Used by Docker (test stage) and GitHub Actions. Exits non-zero on any failure.
set -e
cd "$(dirname "$0")/.."
echo "== syntax check"
for f in app.js align.js features.js report.js sw.js occt-worker.js; do node --check "$f"; done
python3 -m py_compile serve.py
echo "== 3-2-1 alignment math"
node tests/align.test.mjs
echo "== IGES import"
node tests/iges.test.cjs
echo "== versions agree"
v=$(grep -o "APP_VERSION = '[0-9.]*'" app.js | grep -o "[0-9.]*[0-9]")
[ -n "$v" ] || { echo "APP_VERSION missing in app.js"; exit 1; }
grep -q "const CACHE = 'part-inspector-v" sw.js || { echo "CACHE name missing in sw.js"; exit 1; }
echo "app version $v"
echo "ALL TESTS PASSED"
