#!/bin/sh
# Usage: sh scripts/bump-version.sh 1.3.1
# Sets APP_VERSION in app.js and moves the offline cache in sw.js to a new number, so every
# headset drops its old copy and loads the new code. Run it before every change you publish.
set -e
cd "$(dirname "$0")/.."
new="$1"
case "$new" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "usage: sh scripts/bump-version.sh X.Y.Z   (now: $(grep -o "APP_VERSION = '[0-9.]*'" app.js))"; exit 1 ;;
esac
n=$(grep -o "part-inspector-v[0-9]*" sw.js | grep -o "[0-9]*$")
next=$((n + 1))
sed -i.bak "s/APP_VERSION = '[0-9.]*'/APP_VERSION = '$new'/" app.js
sed -i.bak "s/part-inspector-v$n'/part-inspector-v$next'/" sw.js
rm -f app.js.bak sw.js.bak
grep -o "APP_VERSION = '[0-9.]*'" app.js
grep -o "part-inspector-v[0-9]*" sw.js
