/**
 * Writes src/icons/: one React component per icons/*.svg, painted with currentColor where the artwork uses #1C1917,
 * plus an index exporting them all. The raw SVGs are never changed.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Config, transform } from '@svgr/core';

/** The component name of an icon file name: `flash-off-1` → `FlashOff1Icon`. */
export function componentName(fileName: string): string {
  return `${fileName.replace(/(?:^|-)([a-z0-9])/g, (_, c: string) => c.toUpperCase())}Icon`;
}

const config: Config = {
  plugins: ['@svgr/plugin-jsx'],
  typescript: true,
  jsxRuntime: 'automatic',
  dimensions: false,
  expandProps: 'end',
  replaceAttrValues: { '#1C1917': 'currentColor' },
  svgProps: {
    width: '{size}',
    height: '{size}',
    'aria-hidden': '{named ? undefined : true}',
    role: '{named ? "img" : undefined}',
    focusable: 'false',
  },
  exportType: 'named',
  template: ({ componentName: name, jsx }, { tpl }) => tpl`
import type { IconProps } from '../icon-props.js';

export function ${name}({ size = 24, ...props }: IconProps) {
  // An icon given an accessible name is announced as an image; any other is decoration.
  const named = props['aria-label'] != null || props['aria-labelledby'] != null;
  return ${jsx};
}
`,
};

/** Suffixes every element id with a per-instance `useId()`, so two copies of one icon on a page never collide. */
function scopeIds(source: string): string {
  if (!source.includes(' id="')) return source;
  return (
    `import { useId } from 'react';\n${source}`
      .replace(/\n(\s*)return /, '\n$1const uid = useId();\n$1return ')
      // biome-ignore lint/suspicious/noTemplateCurlyInString: emits a template literal into the generated source
      .replace(/ id="([^"]+)"/g, ' id={`$1${uid}`}')
      // biome-ignore lint/suspicious/noTemplateCurlyInString: emits a template literal into the generated source
      .replace(/"url\(#([^)]+)\)"/g, '{`url(#$1${uid})`}')
  );
}

async function format(source: string, file: string): Promise<string> {
  const biome = Bun.spawn(['biome', 'format', `--stdin-file-path=${file}`], {
    stdin: new Blob([source]),
    stderr: 'inherit',
  });
  const formatted = await new Response(biome.stdout).text();
  if ((await biome.exited) !== 0) throw new Error(`biome could not format ${file}`);
  return formatted;
}

/** The module file of an icon, without extension. Content blockers refuse `gpt.js`, the name of Google's ad script. */
function moduleName(fileName: string): string {
  return fileName === 'gpt' ? 'openai-logo' : fileName;
}

/** Renders every icon in `iconsDir` to its component module, keyed by file name, plus `index.ts`. */
export async function renderIconModules(iconsDir: string): Promise<Map<string, string>> {
  const names = readdirSync(iconsDir)
    .filter((f) => f.endsWith('.svg'))
    .map((f) => f.slice(0, -4))
    .toSorted((a, b) => (moduleName(a) < moduleName(b) ? -1 : 1));
  const icons = names.map(async (name): Promise<[string, string]> => {
    const svg = readFileSync(join(iconsDir, `${name}.svg`), 'utf8');
    const source = await transform(svg, config, { componentName: componentName(name) });
    const file = `${moduleName(name)}.tsx`;
    return [file, await format(scopeIds(source), `src/icons/${file}`)];
  });
  const index = names.map((name) => `export { ${componentName(name)} } from './${moduleName(name)}.js';\n`).join('');
  return new Map([...(await Promise.all(icons)), ['index.ts', await format(index, 'src/icons/index.ts')]]);
}

if (import.meta.main) {
  const out = join(import.meta.dir, '../src/icons');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  for (const [file, source] of await renderIconModules(join(import.meta.dir, '../icons'))) {
    writeFileSync(join(out, file), source);
  }
}
