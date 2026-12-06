/**
 * Writes dist/fonts.css: the Inter and Roboto Mono variable faces from Fontsource, renamed to the private families
 * `Conloca Inter` and `Conloca Roboto Mono` so they never clash with a host site's own Inter. Copies every woff2 the
 * CSS references, and each font's licence, to dist/files/.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Renames every `font-family` of `from` to `to`; throws when `from` is absent so an upstream rename can't slip by. */
export function renameFontFaces(css: string, from: string, to: string): string {
  const pattern = new RegExp(`font-family:\\s*'${from}'`, 'g');
  if (!pattern.test(css)) throw new Error(`No font-family '${from}' to rename`);
  return css.replace(pattern, `font-family: '${to}'`);
}

const FONTS = [
  { pkg: '@fontsource-variable/inter', from: 'Inter Variable', to: 'Conloca Inter', license: 'LICENSE-inter.txt' },
  {
    pkg: '@fontsource-variable/roboto-mono',
    from: 'Roboto Mono Variable',
    to: 'Conloca Roboto Mono',
    license: 'LICENSE-roboto-mono.txt',
  },
];

if (import.meta.main) {
  const out = join(import.meta.dir, '../dist');
  const files = join(out, 'files');
  mkdirSync(files, { recursive: true });
  const sheets = FONTS.map(({ pkg, from, to, license }) => {
    const dir = dirname(Bun.resolveSync(`${pkg}/index.css`, import.meta.dir));
    const css = renameFontFaces(readFileSync(join(dir, 'index.css'), 'utf8'), from, to);
    for (const [, file] of css.matchAll(/url\(\.\/files\/([^)]+)\)/g))
      copyFileSync(join(dir, 'files', file), join(files, file));
    copyFileSync(join(dir, 'LICENSE'), join(files, license));
    return css;
  });
  writeFileSync(join(out, 'fonts.css'), sheets.join('\n'));
}
