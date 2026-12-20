#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

npm run lint
golangci-lint fmt --diff
golangci-lint run ./...
rustfmt --check --edition 2021 search/lib.rs bench/routing.rs
mkdir -p build
clippy-driver --edition=2021 --test -D warnings search/lib.rs -o build/index-tests
build/index-tests
python3 scripts/schema.py --check
node scripts/docs.mjs
node scripts/locales.mjs --check
node scripts/architecture.mjs --check
ruff check bench scripts release
ruff format --check bench scripts release
shellcheck scripts/*.sh deploy/*.sh release/*.sh
actionlint
