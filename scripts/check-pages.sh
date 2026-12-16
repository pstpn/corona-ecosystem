#!/bin/bash
# Check the guide or the public website without starting an app server.
set -euo pipefail
cd "$(dirname "$0")/.."

kind="${1:-docs}"
if [[ "$kind" != docs && "$kind" != site ]]; then
  echo "Usage: bash scripts/check-pages.sh [docs|site]" >&2
  exit 2
fi

npm run lint
node scripts/docs.mjs
node scripts/architecture.mjs --check
node scripts/api.mjs --check
node bench/guide.cjs --check
python3 scripts/schema.py --check
node tests/site-web.cjs

if [[ "$kind" == site ]]; then
  export SITE="$PWD/build/site"
  node scripts/site.mjs "$SITE"
  for engine in chromium webkit firefox; do
    BROWSER="$engine" node tests/site.cjs
    BROWSER="$engine" node tests/hold.cjs
  done
  node tests/motion.cjs
  node tests/sound.cjs
fi
