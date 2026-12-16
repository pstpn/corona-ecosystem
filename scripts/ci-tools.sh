#!/bin/bash
# Checked Linux x86-64 tools for the hosted test runner.
set -euo pipefail

tools="${RUNNER_TEMP:?Run on a GitHub Actions runner}/corona-tools"
mkdir -p "$tools"
cd "$tools"

install_tool() {
  local url="$1" digest="$2" member="$3"
  curl -fsSL --retry 3 "$url" -o tool.tar.gz
  if [[ "$(sha256sum tool.tar.gz | cut -d ' ' -f1)" != "$digest" ]]; then
    echo "Unexpected SHA-256 for $member" >&2
    exit 1
  fi
  tar -xOzf tool.tar.gz "$member" > "${member##*/}"
  chmod +x "${member##*/}"
}

install_tool \
  https://github.com/golangci/golangci-lint/releases/download/v2.13.2/golangci-lint-2.13.2-linux-amd64.tar.gz \
  2277d43b98ec0054280f2ac26b53268bae97682444678a59a657dd565da021d6 \
  golangci-lint-2.13.2-linux-amd64/golangci-lint
install_tool \
  https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz \
  8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 \
  actionlint
install_tool \
  https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz \
  551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb \
  gitleaks
echo "$tools" >> "$GITHUB_PATH"
