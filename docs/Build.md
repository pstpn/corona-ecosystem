# Build Corona

Start at the repository root with Go 1.26. The server embeds the web client, search module, guide and API specification. The checked-in WebAssembly binary lets you build without a Rust toolchain.

```sh
go mod verify
mkdir -p build
go build -trimpath -o build/corona .
./build/corona -demo -open
```

Open `/docs` on that server. To seed Russian sample messages, events and a packing list, add `-demo-lang ru` to the demo command. The interface follows your browser or the language you selected. Stop it with **Ctrl C**. Run `./build/corona --help` for flags and commands.

## Change a component

| Source | Rebuild |
| --- | --- |
| `docs/*.md`, `docs/ru/*.md` or `manual/` | Rebuild the Go executable |
| `scripts/api.mjs` or HTTP routes | Run `node scripts/api.mjs` and review `manual/openapi.json` |
| Guide artwork | Run `node scripts/guide-art.cjs` with Playwright and Chromium to render the single WebP frame |
| Diagram and app icons | Run `node scripts/architecture.mjs` and `node scripts/identity.mjs` with `rsvg-convert` installed |
| Call screen or shared translations | Run `node scripts/room.mjs` before rebuilding the native apps |
| Rust index | Install the `wasm32-unknown-unknown` target and run `bash scripts/index.sh` |

Run `node scripts/kit.mjs` to export the guide and OpenAPI file from the built executable into `dist/`. The same bytes are available from `corona manual` and `corona openapi`.

## Run tests

The checks use temporary groups. Install Node.js 22 alongside Go for the API, latency and upgrade fixtures.

```sh
bash scripts/check.sh
go test -race -count=1 ./...
```

For browser coverage, install Playwright in a separate tools directory. Run this in a POSIX shell with npm.

```sh
tools=$(mktemp -d)
npm install --prefix "$tools" playwright
"$tools/node_modules/.bin/playwright" install chromium webkit firefox
NODE_PATH="$tools/node_modules" bash scripts/check.sh --browsers
```

Use `CHROME_CHANNEL=chrome` to test an installed Chrome. Set `PREVIOUS_CORONA_BINARY` to an absolute path to the previous server for the optional upgrade test. See [verification](Checks.md) for what each suite covers.

## Build the public site

The website and tour are static. They use local assets from `site/` and `samples/`. The guide and API specification come from the release executable.

```sh
mkdir -p build
go build -trimpath -o build/corona .
node scripts/site.mjs dist/site
node scripts/site.mjs dist/pages --web
```

Open `dist/site/index.html` directly. For a web server, publish only the contents of `dist/pages/`. The second version loads the photos separately. Neither version connects to a workspace.

Use `NODE_PATH="$tools/node_modules" SITE=dist/site node tests/site.cjs` to check the tour. Run the same command with `tests/sound.cjs` to verify the sound controls in a muted browser. To update the fallback and link card after a shader change, run `NODE_PATH="$tools/node_modules" node scripts/artwork.cjs` and rebuild both site versions.

## Package the server

On a POSIX host with `zip` installed, `bash scripts/servers.sh` produces six archives under `dist/`. Each archive contains one server, a launcher, licenses, the guide and the OpenAPI specification. The Linux archives include a systemd unit. See [deployment](Server.md) for Docker and HTTPS.

## Build the Mac app

Use a Mac with Xcode and the macOS SDK. The universal app runs on Apple silicon and Intel Macs with macOS 14 or later. Choose an output directory that does not contain another `Corona.app`.

```sh
bash scripts/mac-app.sh dist
codesign --verify --deep --strict dist/Corona.app
ditto -c -k --norsrc --keepParent dist/Corona.app dist/Corona-Mac.zip
```

The default build uses an ad hoc signature. Public notarization requires a Developer ID Application identity and a notary profile in Keychain. The separate `scripts/notarize-mac.sh` command submits a signed build to Apple.

For phones, follow the [iOS](../ios/README.md) or [Android](../android/README.md) project instructions. Keep certificates, provisioning profiles, keys and build directories private.
