# Contributing to Corona

Start with the [architecture](docs/Architecture.md) and [build instructions](docs/Build.md). Use a temporary demo group to reproduce a problem.

## Report an issue

Include your operating system, Corona version, deployment mode and the shortest steps that reproduce the behavior. Describe the expected result and what happened. Use synthetic data in screenshots.

For security issues, follow the [private reporting instructions](SECURITY.md).

## Change the code

1. Keep the patch focused. Add a regression test for a bug or a small example for a new feature.
2. Update the English and Russian guides together. Preserve existing links in `manual/tools.js`.
3. For an HTTP change, update `scripts/api.mjs` and regenerate the OpenAPI file. For a call screen change, regenerate both native views with `node scripts/room.mjs`.
4. Run `bash scripts/check.sh`. Include the relevant browser or native checks for changes to a client.

In the pull request, summarize the user-visible result, the platforms tested and any migration steps. Review the diff for private files, device data and credentials before pushing.

## Performance changes

Use [the comparison harness](bench/README.md) with synthetic calls or a local passage set. Keep raw media and private inputs outside the checkout. Include failures, settings and the measurement window with any timing claims.

The guide embeds a small table of measured video medians. When updating `bench/measurements.json`, run `node bench/guide.cjs`, inspect the chart and rebuild the server. `bash scripts/check.sh` verifies the table against the recorded trials.
