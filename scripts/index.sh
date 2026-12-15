#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
rustc --edition 2021 --test search/lib.rs -o build/index-tests
build/index-tests
rustc --edition=2021 --crate-type=cdylib --target wasm32-unknown-unknown -C opt-level=3 -C strip=symbols -C panic=abort search/lib.rs -o search/index.wasm
