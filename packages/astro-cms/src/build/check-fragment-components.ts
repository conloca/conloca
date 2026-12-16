import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { isContentPublished } from '@conloca/content-api';
import { FileSystemContentAPI } from '@conloca/content-api/node';
import { checkDocumentMdx, type FragmentVocabulary, findUnknownFragmentComponents } from '@conloca/mdx/render';
import { runnerImport, type UserConfig } from 'vite';
import { islandVocabulary } from '../components/FragmentIsland.js';
import { discoverMdxComponents, type MdxRegistryScanOptions } from '../discovery/discover.js';
import { fragmentVocabularyOf } from '../handlers/page-render-core.js';
import { type FragmentCheckRules, fragmentCheckRules } from './fragment-manifest.js';
import { loadFragmentRender } from './fragment-render-load.js';

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface CheckInput {
  contentRoot: string;
  site?: string;
  root: string;
  vite: UserConfig;
  fragmentComponentsPath: string | undefined;
  /** A content route renders pages on request, so this check is the only one their documents get before going live. */
  onDemand: boolean;
  /** The schemas module whose `mdxComponents` describe component props and nesting, as the editor reads them. */
  schemasPath?: string;
  /** The MDX component discovery the editor's descriptors also come from. */
  registry?: MdxRegistryScanOptions;
  logger: { warn(message: string): void };
}

/** The prop specs and nesting rules the editor checks `vocabulary` with; a descriptor source that fails warns. */
async function checkRulesOf(input: CheckInput, vocabulary: FragmentVocabulary): Promise<FragmentCheckRules> {
  let mdxComponents: unknown;
  if (input.schemasPath) {
    try {
      // shortcut: runnerImport resolves plugins in serve mode, so an apply: 'build' schema transform is skipped;
      // upgrade if a site needs one.
      const { module } = await runnerImport<{ mdxComponents?: unknown }>(resolve(input.root, input.schemasPath), {
        ...input.vite,
        configFile: false,
        root: input.root,
        logLevel: 'warn',
      });
      mdxComponents = module.mdxComponents;
    } catch (error) {
      input.logger.warn(
        `@conloca/astro-cms: ${input.schemasPath} failed to load, so document pages are checked without its component prop types and nesting rules: ${messageOf(error)}`,
      );
    }
  }
  let discovered: readonly unknown[] = [];
  if (input.registry) {
    try {
      discovered = await discoverMdxComponents(input.registry);
    } catch (error) {
      input.logger.warn(
        `@conloca/astro-cms: MDX component discovery failed, so document pages are checked without discovered prop types: ${messageOf(error)}`,
      );
    }
  }
  return fragmentCheckRules({ vocabulary, mdxComponents, discovered });
}

/**
 * Problem lines for every document page or fragment the site may serve (live or scheduled, not expired) that uses a
 * component `fragmentComponentsPath` does not declare, for a document page the editor's save check would refuse
 * (prop types and nesting included), and for a `withHydration()` component the build cannot map to a module: that one
 * fails every page with fragments, so the build fails here whatever the output mode. A module that cannot load here,
 * because a module Astro builds may not load outside Astro's own pipeline, only warns when every page is prerendered:
 * rendering already checked each live document with the real list. With pages rendered on request this check is their
 * only gate, so a document that uses any component fails it.
 */
export async function checkFragmentComponents(input: CheckInput): Promise<string[]> {
  const { root, fragmentComponentsPath } = input;
  const problems: string[] = [];
  let names: ReadonlySet<string> | undefined = new Set();
  let vocabulary: FragmentVocabulary | undefined;
  if (fragmentComponentsPath) {
    try {
      const module = await loadFragmentRender({ root, vite: input.vite, fragmentComponentsPath });
      let declared: ReadonlySet<string> | undefined;
      try {
        vocabulary = fragmentVocabularyOf(module.render, fragmentComponentsPath);
        declared = new Set(Object.keys(vocabulary.components));
        // The mapping a published page renders with; it throws for a hydrated component the build cannot map.
        islandVocabulary(vocabulary, new Map(module.islands.map(([key, component]) => [component, key])));
      } catch (error) {
        problems.push(messageOf(error));
      }
      names = declared;
    } catch (error) {
      input.logger.warn(
        input.onDemand
          ? `@conloca/astro-cms: ${fragmentComponentsPath} failed to load, so the hydration mapping is not checked and every document page that uses a component fails: pages rendered on request have no other check. ${messageOf(error)}`
          : `@conloca/astro-cms: ${fragmentComponentsPath} failed to load, so neither fragment component names nor the hydration mapping are checked: ${messageOf(error)}`,
      );
      names = undefined;
    }
  }
  const declaredIn = fragmentComponentsPath ?? 'fragmentComponentsPath (not set)';

  const api = await FileSystemContentAPI.create({ contentRoot: resolve(root, input.contentRoot) });
  const documents = [...api.listAllContent()]
    .filter(
      (manifest) =>
        manifest.type === 'mdx' &&
        (manifest.kind === 'fragment' || (manifest.kind === 'page' && (!input.site || manifest.site === input.site))),
    )
    .flatMap((manifest) =>
      Object.entries(manifest.locales).flatMap(([locale, version]) =>
        // Scheduled content can go live without a rebuild. External docs never use the fragment vocabulary.
        version?.sourcePath &&
        (manifest.kind === 'fragment' || version.mdxPageSource === 'native') &&
        isContentPublished({ unpublishAt: version.unpublishAt })
          ? [{ id: manifest.id, locale, file: resolve(version.sourcePath), nativePage: manifest.kind === 'page' }]
          : [],
      ),
    );
  const rules =
    vocabulary && documents.some(({ nativePage }) => nativePage) ? await checkRulesOf(input, vocabulary) : undefined;
  const found = await Promise.all(
    documents.map(async ({ id, locale, file, nativePage }) => {
      const text = await readFile(file, 'utf8');
      const fence = /^---\r?\n[\s\S]*?\r?\n---[^\n]*(\n|$)/.exec(text)?.[0] ?? '';
      const offset = fence.split('\n').length - 1;
      const prefix = `${id} (${locale}) ${relative(root, file)}`;
      try {
        const body = text.slice(fence.length);
        if (nativePage) {
          const allowed =
            names ??
            (input.onDemand ? undefined : new Set(findUnknownFragmentComponents(body, new Set()).map((u) => u.name)));
          const problem = checkDocumentMdx(body, allowed, rules?.specs, rules?.disallow);
          if (!problem) return [];
          const location = problem.line ? `:${offset + problem.line}` : '';
          return [`${prefix}${location}: ${problem.message}`];
        }
        const unknown = findUnknownFragmentComponents(body, names ?? new Set());
        if (!names) return [];
        return unknown.map(({ name, line }) => `${prefix}:${offset + line}: <${name}> is not in ${declaredIn}`);
      } catch (error) {
        return [`${prefix}: ${messageOf(error)}`];
      }
    }),
  );
  problems.push(...found.flat());
  // oxlint-disable-next-line unicorn/no-array-sort -- the target lib predates toSorted; this sorts a fresh local array.
  return problems.sort();
}
