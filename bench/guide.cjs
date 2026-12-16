// The guide embeds medians only. Full trials stay in the published measurements.
const fs = require('node:fs'),
  path = require('node:path');
const assert = require('node:assert/strict');
const results = require('./measurements-0.7.json');
const series = results.video.rows.map(({ variant, people, median, endSizes, failed, completed, trials }) => {
  assert(median, 'No completed trials');
  assert.equal(completed + failed, results.video.samples);
  assert.equal(completed, trials.length);
  return [
    variant,
    people,
    Math.round(median.upVideoKbps),
    Math.round(median.firstMs),
    Number(median.receiveFps.toFixed(1)),
    endSizes.join(' / '),
    completed,
    results.video.samples,
  ];
});
const output = path.resolve(__dirname, '../manual/video.json');
const json = JSON.stringify(series) + '\n';
if (process.argv.includes('--check')) assert.equal(fs.readFileSync(output, 'utf8'), json);
else fs.writeFileSync(output, json);
