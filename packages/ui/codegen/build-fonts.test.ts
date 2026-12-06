import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renameFontFaces } from './build-fonts.js';

const urls = (css: string) => [...css.matchAll(/url\(\.\/files\/[^)]+\)/g)].map((m) => m[0]);

describe('renameFontFaces', () => {
  it('renames every Inter face to Conloca Inter and keeps its file URLs', () => {
    const input = readFileSync(require.resolve('@fontsource-variable/inter/index.css'), 'utf8');
    const output = renameFontFaces(input, 'Inter Variable', 'Conloca Inter');
    expect(output).not.toContain('Inter Variable');
    expect(output.match(/Conloca Inter/g)).toHaveLength(7);
    expect(urls(output)).toEqual(urls(input));
  });

  it('refuses CSS that lacks the family it should rename', () => {
    expect(() => renameFontFaces('@font-face { font-family: "Other"; }', 'Inter Variable', 'Conloca Inter')).toThrow();
  });
});
