import { readFileSync } from 'node:fs';

const maxBuild = 2100000000;
const releasePattern =
  /^CORONA_VERSION = ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\r?\nCORONA_BUILD = ([1-9]\d*)$/;

export function parseRelease(source) {
  const match = releasePattern.exec(source.trim());
  if (
    !match ||
    Number(match[2]) > maxBuild ||
    !match[1].split('.').every((part) => Number.isSafeInteger(Number(part)))
  ) {
    throw new Error(
      'Expected a three-part version and a positive build number in release/version.properties.'
    );
  }
  return { version: match[1], buildNumber: Number(match[2]) };
}

export function formatRelease({ version, buildNumber }) {
  const text = `CORONA_VERSION = ${version}\nCORONA_BUILD = ${buildNumber}\n`;
  parseRelease(text);
  return text;
}

export function nextRelease(current, kind) {
  const [major, minor, patch] = current.version.split('.').map(Number);
  if (!['feature', 'fix'].includes(kind)) throw new Error('Use feature or fix.');
  const next = {
    version: kind === 'feature' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`,
    buildNumber: current.buildNumber + 1,
  };
  return parseRelease(formatRelease(next));
}

// Compare numeric components. For instance, 0.10 comes after 0.9.
export function newerThan(version, previousTag) {
  const tag = /^v(\d+)\.(\d+)\.(\d+)$/.exec(previousTag);
  if (!tag) throw Error('Expected the previous release tag to have the form vX.Y.Z.');
  const parts = version.split('.').map(Number);
  const index = parts.findIndex((part, i) => part !== Number(tag[i + 1]));
  return index !== -1 && parts[index] > Number(tag[index + 1]);
}

export const manifest = new URL('./version.properties', import.meta.url);
export const { version, buildNumber } = parseRelease(readFileSync(manifest, 'utf8'));
