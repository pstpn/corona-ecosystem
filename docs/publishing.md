# Publish Corona

Use the repository root on `main`. You need Git, GitHub CLI, Go 1.26 or later and Node.js 24 LTS. The full release also needs macOS, Xcode, `zip` and Python 3.10 or later. Sign in with `gh auth login` and confirm that Git can push to `origin`.

## Update just the website

Commit and push the changes. Wait for [Checks](https://github.com/pstpn/corona-ecosystem/actions/workflows/checks.yml) to pass. If the current version is already public, run one command.

```sh
npm run pages:deploy
```

The command builds the website from the committed source in an empty directory. It checks the latest release, the domain and the Pages branch. It pushes only generated files to `gh-pages`. If the output is identical, it skips the push.

The Pages build runs separately. Wait for **pages build and deployment** on the [Actions page](https://github.com/pstpn/corona-ecosystem/actions), then open the [live site](https://ecorona.space/) and check the version near the ring.

## Release a new version

1. Set the version in `main.go`, `mac/Info.plist`, `ios/project.yml` and `android/app/build.gradle.kts`. Increase the native build numbers. Regenerate the Xcode project with XcodeGen from `ios/`.
2. Run `node scripts/api.mjs`. Update [the release notes](release.md), their [Russian translation](ru/release.md) and the tag in both server guides.
3. Commit, push to `main` and wait for **Checks**. From the same clean checkout on a Mac, create a draft.

```sh
npm run release:draft
```

The draft includes the six portable servers, the universal Mac app, the offline guide, OpenAPI and `sha256sums.txt`. Review the generated notes and all ten files on GitHub. Only people with push access can review this draft. Choose **Publish release** when it’s ready. You can also publish the reviewed draft with GitHub CLI. Replace the example tag with your draft’s tag.

```sh
gh release edit v0.6.1 --draft=false --latest
npm run pages:deploy
```

The website points to versioned downloads. Publishing the release first keeps those links valid. For the default Mac signing behavior and the Developer ID path see [Mac app](build.md#mac-app).

## Test without publishing

These commands build and verify the last commit locally. They remove their temporary build directories on exit.

```sh
npm run pages:deploy -- --dry-run
npm run release:draft -- --dry-run
```

## Why the Pages branch contains CNAME

The DNS records send requests to GitHub. The single line `ecorona.space` in `gh-pages/CNAME` associates this publication with its custom domain. The build reads the address from the canonical URL in [site/index.html](../site/index.html). GitHub provisions the certificate. Enable **Enforce HTTPS** in **Settings → Pages** before deploying.

Keep `CNAME` when replacing the contents of the branch. A direct Pages deployment from a custom Actions workflow uses a different setup. See [GitHub’s custom domain instructions](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).
