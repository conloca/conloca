import { describe, expect, it } from 'bun:test';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pkg from '../package.json' with { type: 'json' };

/**
 * `package.json` `sideEffects` lets bundlers drop any module a consumer does not use. These checks keep that list
 * honest: a new effect-only import or top-level browser registration elsewhere would be silently dropped.
 */
const root = join(import.meta.dir, '..');
const entries = new Set(['src/main.tsx', 'src/dev-entry.tsx']);

const sources = globSync('src/**/*.{ts,tsx}', { cwd: root })
  .filter((file) => !/\.(test|stories)\./.test(file))
  .toSorted()
  .map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));

function effectOnlyImports(): { file: string; specifier: string }[] {
  return sources.flatMap(({ file, text }) =>
    [...text.matchAll(/^import\s+['"]([^'"]+)['"]/gm)]
      .map((match) => match[1] ?? '')
      .filter((specifier) => !specifier.endsWith('.css'))
      .map((specifier) => ({ file, specifier })),
  );
}

function topLevelRegistrations(): { file: string; line: string }[] {
  return sources
    .filter(({ file }) => !entries.has(file))
    .flatMap(({ file, text }) =>
      text
        .split('\n')
        .filter((line) => /^(window|document|globalThis|self|customElements)\./.test(line))
        .map((line) => ({ file, line })),
    );
}

describe('cms-spa side effects', () => {
  it('imports for effect only stylesheets and the dev entry', () => {
    expect(effectOnlyImports()).toEqual([{ file: 'src/dev-entry.tsx', specifier: './main.js' }]);
  });

  it('runs no browser registration at the top level outside the declared entries', () => {
    expect(topLevelRegistrations()).toEqual([]);
  });

  it('declares exactly the modules that run for their effect', () => {
    expect(pkg.sideEffects).toEqual([
      '**/*.css',
      './dist/ts/main.js',
      './dist/ts/dev-entry.js',
      './src/main.tsx',
      './src/dev-entry.tsx',
    ]);
  });
});
