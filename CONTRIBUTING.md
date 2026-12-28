# Contributing to Corona

Use the [source map](docs/build.md#where-to-make-a-change) to find the code for a feature. The [architecture](docs/architecture.md) explains how the clients and server fit together. Reproduce problems in a temporary demo group.

## Report a problem

Include the operating system, Corona version, deployment method and steps to reproduce the issue. Explain what you expected and what happened. Use sample data in screenshots.

For security issues, use the [private reporting process](SECURITY.md). Keep session cookies, invitations, setup codes, logs with personal data and signing material out of issues and patches.

## Check a change

The [release directory](release/readme.md) contains the version, package builders, verification and publishing. Run `npm run release:status` to see the shared version. For a feature release use `npm run release:feature` once. For a fix-only release use `npm run release:fix`. Keep historical tags in upgrade tests unchanged.

Use Go 1.26 or later and Node.js 24 LTS. Run the following from the repository root.

```sh
npm ci --ignore-scripts
npm run lint
npm test
```

Run `npm run format` to format the JavaScript, CSS and configuration files. For browser tests, install the Playwright engines as described in [Build Corona](docs/build.md#tests).

The [checks workflow](.github/workflows/checks.yml) runs on pushes to main and on pull requests. It reads repository contents and the history of completed checks. It needs no deployment or signing secrets.

For [documentation and website changes](docs/publishing.md#website-and-guide), run `bash scripts/check-pages.sh docs` or `bash scripts/check-pages.sh site` after installing the browser engines. The docs check uses Chromium. The site check also uses Firefox and WebKit. CI restores Go, npm and Gradle dependencies and verifies the SHA-256 digest of cached tool archives before use.

| Area | Local check |
| --- | --- |
| Go | `golangci-lint run ./...` and `go test -race ./...` |
| JavaScript and CSS | `npm run lint` checks browser entry points, scripts, styles and formatting |
| [Pearl](DESIGN.md) | Open [the catalog](kit/index.html) locally. After editing [shared values](kit/tokens.json) or [controls](kit/controls.css), run `npm run design` and `npm run design:check`. |
| Search, docs and tooling | `bash scripts/lint.sh` also checks Rust, Python, shell scripts, workflow syntax, schema metadata and guide links |
| Browser and media | `npm run test:browsers` runs the client, tour, offline guide and call fixtures |
| Apple | `xcrun swift-format lint --strict --recursive ios/Corona ios/UITests mac`, then [build](ios/readme.md) |
| Android | `cd android && ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug` |

The full lint script needs golangci-lint 2, Rust 1.89 with Clippy and rustfmt, Python 3.10 or later, Ruff, ShellCheck and actionlint. See [CI tool versions](scripts/ci-tools.sh). Heavy [comparative benchmarks](bench/readme.md) run separately.

## Keep local files private

Run `git status --short` and `git diff --cached` before committing. Keep personal Xcode signing teams, device profiles, runtime folders and test credentials on your machine. Add new iOS source files to the app target in the shared project.

## Open a pull request

1. Keep related changes together. For a bug fix, include a test that would have caught it.
2. Update the English and Russian chapters together. Edit shared UI translations in [locales/ru.json](locales/ru.json) and run `node scripts/locales.mjs`, then `node scripts/room.mjs`. Keep existing section links working and use lowercase names under `docs/` and uppercase names for root documents.
3. Refresh the [generated files](docs/build.md#rebuild-generated-files) affected by your change. Run `python3 scripts/schema.py` after a database change.
4. Summarize the visible result and list the platforms you tested. Mention any migration, permissions or compatibility considerations.

Contributions use the project’s [Apache-2.0 license](LICENSE).

## Publish a release or website update

Maintainers can [prepare a release draft and deploy Pages](docs/publishing.md) from a checked commit. The website can also be updated independently. [Инструкция на русском](docs/ru/publishing.md).
