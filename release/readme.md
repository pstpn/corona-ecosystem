# Releases

Run these commands from the repository root. [Publishing guide](../docs/publishing.md) · [Инструкция на русском](../docs/ru/publishing.md)

| Task | Command |
| --- | --- |
| Read the current version and build | `npm run release:status` |
| Preview a feature release | `npm run release:feature -- --dry-run` |
| Prepare new features | `npm run release:feature` |
| Prepare fixes only | `npm run release:fix` |
| Check platform settings and OpenAPI | `npm run release:check` |
| Build server archives | `npm run package:servers` |
| Build the original macOS host | `npm run package:mac` |
| Build the desktop client | `npm ci --prefix desktop --ignore-scripts`, then `npm run package:desktop` |
| Build and verify the desktop clients, servers, Mac host and guide on macOS | `npm run release:draft -- --dry-run` |
| Verify the website locally | `npm run pages:deploy -- --dry-run` |

## Prepare a release

1. Choose one bump per release. A feature increments the minor version and resets the patch to zero. A fix increments the patch. Both advance the build number once. Preparation edits [version.properties](version.properties) and refreshes the generated API specification.
2. Describe the changes in [English](../docs/release.md) and [Russian](../docs/ru/release.md). Keep links to previous releases in compatibility tests and benchmark reports.
3. Run the checks and review the diff. Follow the [draft process](../docs/publishing.md#release-a-new-version) after merge. Signing keys and provider credentials stay outside the repository.

The draft builds both architectures of all three desktop apps from the committed snapshot. To use locally cached Electron downloads set `CORONA_ELECTRON_ZIPS` to the directory containing all six pinned runtime archives. Set `CORONA_ANDROID_APK` to include a signed APK in a dry run. Publication requires it.

## Layout

- The Go server embeds the version. Android reads it as Java properties. Xcode includes it through the iOS base configuration. The macOS host fills its plist at build time.
- [version.mjs](version.mjs) reads the same values for the desktop packager, guide, website, API and publishing commands.
- [manage.mjs](manage.mjs) changes the two numbers. [publish.mjs](publish.mjs) builds from a committed snapshot and checks the published tag before deploying Pages.
