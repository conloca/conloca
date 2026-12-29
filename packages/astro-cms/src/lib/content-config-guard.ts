import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Where Astro looks for a content config in the site's `srcDir`, newest location first. */
const CONTENT_CONFIG_CANDIDATES = [
  'content.config.ts',
  'content.config.mts',
  'content.config.mjs',
  'content.config.js',
  'content/config.ts',
  'content/config.mjs',
  'content/config.js',
];

export type ContentConfigProblem = 'missing' | 'not-wired';

/**
 * Any of these in the config means Conloca's collections get registered —
 * the factories, the deprecated wrapper, or a hand-rolled
 * `defineCollection({ loader: conlocaLoader(...) })` (a supported shape;
 * the loader carries its own mounted-key guard).
 */
const WIRED_MARKERS = ['createConlocaCollections', 'conlocaPages', 'conlocaData', 'conlocaFragments', 'conlocaLoader'];

/** The content config file Astro loads from the absolute folder `srcDir`, or null when it has none. */
export function findContentConfig(srcDir: string): string | null {
  return CONTENT_CONFIG_CANDIDATES.map((candidate) => join(srcDir, candidate)).find((path) => existsSync(path)) ?? null;
}

/**
 * Detect the single most common Conloca misconfiguration: a project whose
 * content config never registers Conloca's collections, so every page 404s
 * with no other symptom. Astro exposes no hook that reveals resolved
 * collections, so this reads the file instead.
 */
export function findContentConfigProblem(srcDir: string): ContentConfigProblem | null {
  const found = findContentConfig(srcDir);
  if (!found) return 'missing';

  const source = readFileSync(found, 'utf8');
  return WIRED_MARKERS.some((marker) => source.includes(marker)) ? null : 'not-wired';
}

/** The content config to create in `srcDir`, relative to the project with `/` between folders. */
export function contentConfigName(projectRoot: string, srcDir: string): string {
  return relative(projectRoot, join(srcDir, 'content.config.ts')).split(sep).join('/');
}

/** The copy-pasteable fix printed with either problem; `file` is the content config's path in the project. */
export const contentConfigSnippet = (file: string) => `// ${file}
import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';

export const collections = {
  pages: conlocaPages(),
  ...conlocaFragments(),
};`;
