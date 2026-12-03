import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// The lockfile is not published; registry consumers resolve this manifest's range.
// GHSA-2rq8-3rm6-2w8f and GHSA-qhgm-jj2j-75wj are fixed in 7.18.5 on the supported 7.x line.
// Keep the range bounded to 7.x: an open-ended >= range can also admit vulnerable 8.x releases.
const manifest: { dependencies: Record<string, string> } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

describe('react-router-dom declared floor', () => {
  test('the published range stays on patched 7.x releases', () => {
    const range = manifest.dependencies['react-router-dom'];
    expect(range).toBeDefined();
    // As with the DOMPurify floor test, unfamiliar range syntax fails closed.
    const minimum = /^(?:\^|~)?(7\.\d+\.\d+)$/.exec((range ?? '').trim())?.[1];
    expect(minimum).toBeDefined();
    expect(Bun.semver.satisfies(minimum ?? '', '>=7.18.5 <8.0.0')).toBe(true);
  });
});
