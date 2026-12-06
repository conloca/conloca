import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

describe('tokens.css', () => {
  it('declares only --conloca-ds- names', () => {
    expect(css).not.toContain('--color-');
    const names = [...css.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name).toStartWith('--conloca-ds-');
  });

  it("keeps the website's values", () => {
    expect(css).toContain('--conloca-ds-stone-800: #292524;');
    expect(css).toContain('--conloca-ds-lime-300: #bbf451;');
    expect(css).toContain('--conloca-ds-bg-primary-initial: var(--conloca-ds-stone-800);');
  });

  it('fixes the two Figma data bugs', () => {
    expect(css).toContain('--conloca-ds-zinc-700: #3f3f46;');
    expect(css).toContain('--conloca-ds-background-button:');
    expect(css).not.toContain('background-buttn');
  });

  it('names the private font families', () => {
    expect(css).toContain('--conloca-ds-font-sans: "Conloca Inter", ui-sans-serif, system-ui, sans-serif;');
    expect(css).toContain('--conloca-ds-font-mono: "Conloca Roboto Mono", ui-monospace, monospace;');
  });

  it('zeroes motion under reduced motion, keeps the delay', () => {
    expect(css).toContain('--conloca-ds-spinner-delay: 300ms;');
    const reduced = css.split('@media (prefers-reduced-motion: reduce)')[1] ?? '';
    expect(reduced).toContain('--conloca-ds-duration-fast: 0ms;');
    expect(reduced).toContain('--conloca-ds-duration-pulse: 0ms;');
    expect(reduced).not.toContain('--conloca-ds-spinner-delay');
  });
});
