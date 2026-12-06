import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Reads the stylesheet `bun-web` builds (the test target depends on it): what ships in dist/spa, served next to
// its fonts by astro-cms and imported by apps that embed the editor.
const SPA = join(import.meta.dir, '../dist/spa');

function builtCss(): string {
  const path = join(SPA, 'main.css');
  if (!existsSync(path)) {
    throw new Error(
      'dist/spa/main.css is missing — run `bunx nx run cms-spa:bun-web` (the nx test target depends on it)',
    );
  }
  return readFileSync(path, 'utf8');
}

describe('the built editor stylesheet', () => {
  test('loads Conloca fonts only from files it ships', () => {
    const css = builtCss();
    const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+\.woff2)['"]?\s*\)/g)].map((match) => match[1]);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).toMatch(/^\.\/files\/[^/]+\.woff2$/);
      expect(existsSync(join(SPA, url))).toBe(true);
    }
    expect(css).toMatch(/font-family:\s*["']?Conloca Inter["']?/);
    expect(css).toMatch(/font-family:\s*["']?Conloca Roboto Mono["']?/);
  });

  test('defines none of the names a site theme owns', () => {
    const css = builtCss();
    expect(css).not.toContain('Inter Variable');
    expect(css).not.toMatch(
      /--color-(accent|accent-foreground|muted|foreground|selected|panel|line|page-bg|overlay|subtle|hover|stone-\d+)\s*:/,
    );
  });

  test("generates the kit's classes from @conloca/ui", () => {
    // Only @conloca/ui's components use this class; cms-spa's own src does not.
    expect(builtCss()).toContain('.data-\\[starting-style\\]\\:opacity-0');
  });
});
