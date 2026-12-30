# Publish Corona

Use the repository root on `main`. You need Git, GitHub CLI, Go 1.26 or later and Node.js 24 LTS. The full release also needs macOS, Xcode, `zip` and Python 3.10 or later. Sign in with `gh auth login` and confirm that Git can push to `origin`.

## Website and guide

Push to `main`. Once [Checks](https://github.com/pstpn/corona-ecosystem/actions/workflows/checks.yml) passes, [Pages](https://github.com/pstpn/corona-ecosystem/actions/workflows/pages.yml) builds the website, bilingual guide and API reference from that commit. If the version has changed, the site waits until its downloads are public. Publishing the release starts another build.

Checks compares the push with the last successful run on `main`. A pull request uses its base commit. The **Select checks** job shows which checks will run.

| Changes | What runs |
| --- | --- |
| Documentation | Secret scan, lint, links, both guides, search, diagrams, API and a Pages dry run |
| Public site, with or without docs | The same checks plus the tour, gestures, motion and sound in the browser |
| App, shared code, CI or an unknown base | The full suite, including native apps and server packages |

The two shorter paths build the guide directly from source. Pages still verifies the published downloads and rebuilds the public files for the checked commit. Run **Checks** manually for a full build.

To redeploy the same commit, choose **Actions → Pages → Run workflow → main**. From a clean checkout of the same commit, you can also run

```sh
npm run pages:deploy
```

Open the **Deploy Pages** job to follow the deployment. Then check the version on [ecorona.space](https://ecorona.space/) and open the [guide](https://ecorona.space/docs/#en/start).

## Release a new version

1. Run `npm run release:feature` from the repository root for new features or `npm run release:fix` for fixes only. Both increment the build number and refresh OpenAPI. Append `-- --dry-run` to preview the change.
2. Write [release notes](release.md) and [the Russian edition](ru/release.md). Run `npm run release:check`. All platforms read [one version file](../release/version.properties). These commands create no release or tag.
3. Commit, push to `main` and wait for **Checks**. From the same clean checkout on a Mac, create a draft.

4. Run `cd android && ./gradlew :app:assembleRelease`, sign the APK with the release key outside Git, then return to the repository root. Add `apksigner` and `aapt` to `PATH`. Set the path to the signed APK.

```sh
export CORONA_ANDROID_APK=/path/to/corona-android.apk
npm run release:draft
```

The draft command installs the locked Desktop dependencies in a temporary directory. It packages macOS, Windows and Linux for x86-64 and ARM64 from the same commit as the server. If you already have the six Electron archives, set `CORONA_ELECTRON_ZIPS` to their folder. The packager verifies each runtime against the pinned checksums.

5. Review the release notes and all 17 files in the GitHub draft. Expect six desktop clients, six portable servers, the universal Mac host, the signed Android APK, the offline guide, OpenAPI and `sha256sums.txt`. Keep device-specific iOS builds private.
6. Check the tag printed by `node release/manage.mjs tag`. Choose **Publish release** on GitHub or run the following command.

```sh
tag=$(node release/manage.mjs tag) &&
gh release edit "$tag" --draft=false --latest
```

The website points to versioned downloads. Publishing the release first keeps those links valid. For the default Mac signing behavior and the Developer ID path see [Mac app](build.md#mac-app).

## Test without publishing

These commands build and verify the last commit locally. They remove their temporary build directories on exit.

```sh
npm run pages:deploy -- --dry-run
npm run release:draft -- --dry-run
```

## Domain and HTTPS

In **Settings → Pages**, choose **GitHub Actions** as the source, set the custom domain to `ecorona.space` and enable **Enforce HTTPS**. The build compares these settings with the canonical URL in [site/index.html](../site/index.html). It checks all 17 downloads before publishing.

The previous branch-based deployment used `gh-pages/CNAME`. The current workflow uploads a static artifact directly. The domain lives in [Pages settings](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).
