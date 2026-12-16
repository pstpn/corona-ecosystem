#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/api.mjs --check
node bench/guide.cjs --check
go mod verify
go vet ./...
go test -count=1 ./...
mkdir -p build
CGO_ENABLED=0 go build -trimpath -o build/corona .
export CORONA_BINARY="$PWD/build/corona"
node tests/call-policy.cjs
node tests/contract.cjs
node tests/latency.cjs
if [[ -n "${PREVIOUS_CORONA_BINARY:-}" ]]; then
  node tests/upgrade.cjs
fi
if [[ "${1:-}" = "--browsers" ]]; then
  go test -c -o build/fixture .
  for engine in chromium webkit firefox; do
    echo "$engine"
    BROWSER=$engine node tests/flow.cjs
    BROWSER=$engine node tests/interaction.cjs
    BROWSER=$engine node tests/product.cjs
    BROWSER=$engine node tests/manual.cjs
    BROWSER=$engine node tests/help.cjs
    CORONA_FIXTURE="$PWD/build/fixture" BROWSER=$engine node tests/paste.cjs
  done
  node tests/find.cjs
  node tests/offline.cjs
  node scripts/site.mjs build/site
  SITE=build/site node tests/sound.cjs
  for engine in chromium webkit firefox; do
    SITE=build/site BROWSER=$engine node tests/site.cjs
  done
  FULL_CALL=1 node tests/calls.cjs
  RELAY=1 node tests/calls.cjs
  RELAY=1 TCP_ONLY=1 node tests/calls.cjs
  GUEST=webkit node tests/guest.cjs
  GUEST=firefox node tests/guest.cjs
fi
