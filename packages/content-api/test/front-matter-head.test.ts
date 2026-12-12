import { describe, expect, it } from 'bun:test';
import { frontMatterHead } from '../src/front-matter-head.js';

describe('frontMatterHead', () => {
  it('returns the front matter block with its trailing blank lines', () => {
    expect(frontMatterHead('---\ntitle: x\n---\n\nbody')).toBe('---\ntitle: x\n---\n\n');
    expect(frontMatterHead('no block')).toBe('');
  });

  it('imports no YAML parser', async () => {
    expect(await Bun.file(new URL('../src/front-matter-head.ts', import.meta.url)).text()).not.toMatch(
      /from '(js-)?yaml'/,
    );
  });
});
