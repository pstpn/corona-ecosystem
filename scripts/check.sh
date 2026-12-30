#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/design.mjs --check
node scripts/room.mjs --check
node release/manage.mjs check
node --test tests/release.cjs
node --test tests/watch-media.cjs tests/watch-stream.cjs
node bench/guide.cjs --check
go mod verify
go vet ./...
flags=(-count=1)
if [[ "${RACE:-0}" == 1 ]]; then
  flags+=(-race)
fi
go test "${flags[@]}" ./...
mkdir -p build
CGO_ENABLED=0 go build -trimpath -o build/corona .
export CORONA_BINARY="$PWD/build/corona"
node tests/call-policy.cjs
node tests/media-updates.cjs
node tests/call-video.cjs
node tests/call-layout.cjs
node tests/usage.cjs
node tests/notifications.cjs
node tests/contract.cjs
node tests/latency.cjs
if [[ -n "${PREVIOUS_CORONA_BINARY:-}" ]]; then
  node tests/upgrade.cjs
fi
if [[ "${1:-}" = "--browsers" ]]; then
  node tests/voice.cjs
  node tests/guest-call.cjs
  node tests/hangup.cjs
  node tests/reconnect.cjs
  go test -c -o build/fixture .
  node scripts/site.mjs build/site
  "$CORONA_BINARY" manual | cmp build/site/docs/index.html -
  "$CORONA_BINARY" openapi | cmp build/site/openapi.json -
  export SITE="$PWD/build/site"
  export CORONA_FIXTURE="$PWD/build/fixture"
  for engine in chromium webkit firefox; do
    echo "$engine"
    BROWSER=$engine node tests/flow.cjs
    BROWSER=$engine node tests/interaction.cjs
    BROWSER=$engine node tests/workspace.cjs
    BROWSER=$engine node tests/continuity.cjs
    BROWSER=$engine node tests/attachments.cjs
    BROWSER=$engine node tests/voice-recording.cjs
    BROWSER=$engine node tests/transcription.cjs
    BROWSER=$engine node tests/speech-bridge.cjs
    BROWSER=$engine node tests/chat-motion.cjs
    BROWSER=$engine node tests/outbox.cjs
    BROWSER=$engine node tests/sheets.cjs
    BROWSER=$engine node tests/photos.cjs
    BROWSER=$engine node tests/product.cjs
    BROWSER=$engine node tests/design.cjs
    BROWSER=$engine node tests/together.cjs
    BROWSER=$engine node tests/manual.cjs
    BROWSER=$engine node tests/help.cjs
    BROWSER=$engine node tests/paste.cjs
    BROWSER=$engine node tests/site.cjs
    BROWSER=$engine node tests/hold.cjs
  done
  node tests/motion.cjs
  node tests/site-web.cjs
  node tests/hosted.cjs
  node tests/private.cjs
  if [[ -n "${LEGACY_CALLS_BINARY:-}" ]]; then node tests/mixed-calls.cjs; fi
  node tests/find.cjs
  node tests/offline.cjs
  node tests/sound.cjs
  FULL_CALL=1 node tests/calls.cjs
  node tests/call-features.cjs
  node tests/mobile-display.cjs
  node tests/presentation.cjs
  node tests/presentation-gestures.cjs
  node tests/call-panels.cjs
  node tests/call-minimize.cjs
  RELAY=1 node tests/calls.cjs
  RELAY=1 TCP_ONLY=1 node tests/calls.cjs
  GUEST=webkit node tests/guest.cjs
  GUEST=firefox node tests/guest.cjs
fi
