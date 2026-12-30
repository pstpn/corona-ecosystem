# Build Corona

To use a prebuilt package, follow [Install Corona](install.md). To work on the server, start at the repository root with Go 1.26 or later.

```sh
mkdir -p build
go build -trimpath -o build/corona .
./build/corona -demo -open
```

Go reads the files listed by `//go:embed` at compile time. [main.go](../main.go) embeds the browser client and schema, [manual.go](../manual.go) the guide and API specification, and [search.go](../search.go) the compiled Rust search module. The server serves them from memory. It writes group data separately to the directory passed to `-data`.

## Where to make a change

Follow a feature from its entry point to its data. For example, sending a message starts in [web chat](../web/src/chat.js), goes through the [route table](../main.go) and [access checks](../http.go), and ends in [chat.go](../chat.go). The clients receive updates over [the event stream](../chat.go#L45).

| Area | Start here |
| --- | --- |
| Server | [Commands and flags](../cli.go) · [Startup and shutdown](../startup.go) · [SQLite](../database.go) · [Schema](../schema.sql) |
| Accounts | [Sign-in](../auth.go) · [First-owner code](../setup_code.go) · [Server usage](../usage.go) |
| Browser | [App shell](../web/index.html) · [Navigation](../web/src/app.js) · [Invitations](../web/src/invite.js) · [Usage panel](../web/src/usage.js) |
| iOS | [Session](../ios/Corona/Hub.swift) · [History](../ios/Corona/Chat.swift) · [Composer and drafts](../ios/Corona/MessageComposer.swift) |
| Android | [Navigation](../android/app/src/main/java/org/pstpn/corona/Workspace.kt) · [History](../android/app/src/main/java/org/pstpn/corona/ChatHistory.kt) · [Drafts](../android/app/src/main/java/org/pstpn/corona/MessageDraft.kt) |
| Mac | [Window and menus](../mac/HostView.swift) · [Local server](../mac/Host.swift) · [Launcher checks](../mac/HostVerification.swift) |
| Desktop | [Launcher and packaging](../desktop/readme.md) · [Permissions](../desktop/main.cjs) |
| Notifications | [Call invitations](../ring.go) · [Delivery](../notifications.go) · [Configuration](notifications.md) |
| Voice to text | [Playback](../web/src/audio-player.js) · [Recognition](../web/speech/worker.js) · [iOS](../ios/Corona/VoiceNote.swift) · [Android](../android/app/src/main/java/org/pstpn/corona/VoiceNotes.kt) |
| Video attachments | [Browser and Desktop](../web/src/video-player.js) · [iOS](../ios/Corona/MediaPreview.swift) · [Android](../android/app/src/main/java/org/pstpn/corona/InlineVideo.kt) · [File previews](../drive.go) |
| Calls | [Signaling](../calls.go) · [Media](../web/src/rtc.js) · [Native bridge](../mobile/entry.js) · [TURN](../relay.go) |
| Search and integrations | [Rust index](../search/lib.rs) · [Ranking](../search.go) · [Optional vectors](../vectors.go) · [MCP](../mcp.go) |
| Website and guide | [Homepage](../site/index.html) · [Product tour](../site/product.js) · [Chapter list](../internal/guide/render.go) · [Section IDs](../manual/tools.js) |

When adding a chapter, update both languages and keep the heading order in sync with its section IDs. Check links with `node scripts/docs.mjs`.

## Rebuild generated files

| After changing | Run before building |
| --- | --- |
| Russian labels in `locales/ru.json` | `node scripts/locales.mjs` followed by `node scripts/room.mjs` |
| SQLite schema | `python3 scripts/schema.py` |
| Routes or API descriptions | `node scripts/api.mjs` |
| Call screen or shared translations | `node scripts/room.mjs` |
| Architecture diagram | `node scripts/architecture.mjs` |
| Sample photos | `node scripts/previews.mjs` with `cwebp` |
| Icons | `node scripts/identity.mjs` with `rsvg-convert` |
| Ring rendering | `node scripts/guide-art.cjs` and `node scripts/artwork.cjs` with Chromium |
| Search engine | `bash scripts/index.sh` with Rust 1.89.0 and target `wasm32-unknown-unknown` |

A change to the guide, the client or a generated asset requires another Go build. Rust is only needed to rebuild the search module.

## Tests

Use Node.js 24 LTS and the checked-in lockfile. The fast checks start temporary servers with sample accounts.

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

For browser and call tests, install the Playwright engines. The race detector needs a C compiler.

```sh
npx playwright install chromium firefox webkit
RACE=1 npm run test:browsers
```

Set `PREVIOUS_CORONA_BINARY` to an older executable to include the [upgrade fixture](../tests/upgrade.cjs). See [Contributing](../CONTRIBUTING.md) for the other linters.

The [recording](../tests/transcription.cjs) and [mobile bridge](../tests/speech-bridge.cjs) tests block external model requests. To include recognition, set `CORONA_SPEECH_MODELS` to a local test directory containing the three compressed files listed in the [worker](../web/speech/worker.js) and two synthetic WAV files. The Russian sample `sample-ru.wav` should include “северного входа” and the English sample `sample-en.wav` should include “train leaves tomorrow”. Keep the pack and test recordings outside the repository.

To measure a [shared movie](../tests/shared-movie.cjs) during a three- and six-person call, use a silent synthetic test clip longer than 24 seconds. Both presentations, cameras and microphones use simulated input. The fixture runs on loopback.

```sh
CORONA_BINARY=build/corona FULL_CALL=1 ALL_CAMERAS=1 MOVING_SHARES=1 \
SHARE_SECONDS=75 WATCH_MOVIE_FIXTURE=/path/to/test.mp4 node tests/calls.cjs
```

## Website and offline guide

Go and Node.js are enough to build the website. The [guide renderer](../internal/guide/render.go) reads the current chapters and assets directly. The server uses the same renderer for `/docs`.

```sh
node scripts/kit.mjs dist
node scripts/site.mjs dist/offline
npm run site
```

The first command exports `dist/corona-guide.html` and `dist/openapi.json`. Open `dist/offline/index.html` directly. Serve only `dist/site/` over HTTP. For a fork, set your hostname in `site/index.html` and in [Pages settings](publishing.md#domain-and-https). The product tour works with local sample data. It never signs in to your server.

## Server archives

On a POSIX host with `zip` and Python 3.10 or later, build the six archives and verify their contents.

```sh
bash release/servers.sh dist
python3 release/packages.py dist
```

The verifier writes `dist/sha256sums.txt`. Add `--mac` to include an existing `dist/corona-mac.zip`. The architecture diagram is embedded in the offline guide.

## Mac app

Use Xcode on a Mac. Start with a directory that contains no other `Corona.app`.

```sh
bash release/mac-app.sh dist
codesign --verify --deep --strict dist/Corona.app
ditto -c -k --norsrc --keepParent dist/Corona.app dist/corona-mac.zip
```

The default signature is ad hoc. If you have a Developer ID Application certificate and a notary profile in Keychain, [the distribution script](../release/notarize-mac.sh) can sign and submit a separate build to Apple.

For mobile development, see [iOS](../ios/readme.md) and [Android](../android/readme.md).
