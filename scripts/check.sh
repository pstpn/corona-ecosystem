#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
go mod verify
go vet ./...
go test -count=1 ./...
mkdir -p build
CGO_ENABLED=0 go build -trimpath -o build/corona .
export CORONA_BINARY="$PWD/build/corona"
node tests/latency.cjs
if [[ "${1:-}" = "--browsers" ]]; then
 for engine in chromium webkit firefox; do
   echo "$engine"
   BROWSER=$engine node tests/flow.cjs
 done
fi
