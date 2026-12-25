/**
 * Astro-free render core for the page handler.
 *
 * The pure frontmatter logic of `page-handler.astro` (entry shaping/filtering,
 * data context assembly, puck-data resolution, MDX fragment loading) lives here,
 * parameterized over a narrow {@link PageContentSource} so the same logic runs
 * against two backends: Astro content collections, and a ContentAPI reader a
 * caller installs on `Astro.locals.contentApi`. No `astro:content` import and
 * no `import.meta.env` — the `.astro` file injects `getCollection` (via
 * {@link createCollectionContentSource}) and the dev flag, so this module is
 * importable outside an Astro page.
 */

import { mergeDefaultProps } from '@conloca/cms-spa/merge-default-props';
import {
  type ContentAPI,
  type ContentManifest,
  type ContentMeta,
  isContentPublished,
  type MDXHeading,
  pageTimestampsOf,
  selectPagesByPrefix,
} from '@conloca/content-api';
import {
  checkDocumentMdx,
  EMPTY_FRAGMENT_VOCABULARY,
  evaluateMDXToComponent as evaluateMdx,
  type FragmentOutlineComponent,
  type FragmentOutlineEntry,
  type FragmentVocabulary,
  isFragmentVocabulary,
} from '@conloca/mdx/render';
import type { Config } from '@puckeditor/core';
import { type Data, resolveAllData } from '@puckeditor/core';
import type { ComponentType } from 'react';
import React from 'react';
import { isFragmentIsland, islandVocabulary } from '../components/FragmentIsland.js';
import { describeEntryIssues } from '../internal/entry-issues.js';
import type { EntryParser } from '../internal/entry-validation.js';
import { isSlotContent, type PuckItem } from '../lib/unknown-components.js';
import { FRAGMENT_COMPONENTS_FAILED } from '../lib/virtual-module-generators.js';
import type { DataCollectionEntry, DataContext, PageReference, ResolvedRoutingConfig } from '../types.js';
import { builtRecordOf } from './collection-content-api.js';
import { ALL_FRAGMENTS_COLLECTION } from './collection-names.js';

// Re-exported so the copied `dist/internal/page-handler.astro` reaches
// everything it renders with through this one module.
export { findUnknownComponentTypes } from '../lib/unknown-components.js';

export { ALL_FRAGMENTS_COLLECTION };

/**
 * The single content-access seam the render core depends on: give me the raw
 * frontmatter data records for a collection. The collection-backed impl wraps
 * Astro's `getCollection`; the reader-backed impl (preview) projects
 * ContentAPI content into the same record shape.
 */
export interface PageContentSource {
  listEntries(collection: string): Promise<Record<string, unknown>[]>;
}

interface BaseEntryData {
  id: string;
  locale: string;
  title?: string;
  description?: string;
  created?: string | Date;
  modified?: string | Date;
  publishAt?: string | Date | null;
  unpublishAt?: string | Date | null;
}

export interface PageEntryData extends BaseEntryData {
  pathname?: string;
  puckData?: Data;
  mdx?: string;
}

/**
 * A page entry as the content loader delivers it: the structural fields above
 * plus the host page schema's meta fields flattened alongside them.
 */
export type PageEntryRecord = PageEntryData & Record<string, unknown>;

interface FragmentEntryData extends BaseEntryData {
  name?: string;
  mdx?: string;
}

interface DataEntryData extends BaseEntryData {
  name?: string;
  data?: Record<string, unknown>;
}

/** An evaluated MDX fragment ready to render, matching RenderWithFragments' shape. */
export interface MdxFragmentComponent {
  id: string;
  title: string;
  Component: ComponentType;
  outline: readonly MDXHeading[];
  componentOutline: readonly FragmentOutlineComponent[];
  orderedOutline: readonly FragmentOutlineEntry[];
  /** Whether the fragment renders a `withHydration()` component, so the page needs the hydration script. */
  islands: boolean;
}

type EvaluateMDXToComponentFn = typeof evaluateMdx;

/**
 * Collection-backed {@link PageContentSource}. The production render path
 * injects Astro's `getCollection`; the dev flag preserves the handler's
 * cache-bypass-in-DEV behaviour and the per-render dedup cache. Kept identical
 * to the handler's former inline `loadCollectionEntries`/`getCollectionEntries`
 * so the built page HTML is byte-for-byte unchanged.
 */
export function createCollectionContentSource(deps: {
  getCollection: (collection: string) => Promise<{ data: unknown }[]>;
  isDev: boolean;
}): PageContentSource {
  const collectionCache = new Map<string, Promise<{ data: unknown }[]>>();

  async function getCollectionEntries(collectionName: string) {
    return deps.getCollection(collectionName).catch((error) => {
      if (
        error instanceof Error &&
        error.message.includes(`The collection "${collectionName}" does not exist or is empty`)
      ) {
        return [];
      }

      throw error;
    });
  }

  async function loadCollectionEntries(collectionName: string) {
    if (deps.isDev) {
      return getCollectionEntries(collectionName);
    }

    let entriesPromise = collectionCache.get(collectionName);

    if (!entriesPromise) {
      entriesPromise = getCollectionEntries(collectionName);
      collectionCache.set(collectionName, entriesPromise);
    }

    return entriesPromise;
  }

  return {
    async listEntries(collection) {
      const entries = await loadCollectionEntries(collection);
      return entries.map((entry) => entry.data as Record<string, unknown>);
    },
  };
}

/**
 * Canonical pathname form: no trailing slash, except the root itself. Site
 * nav links carry trailing slashes ('/faq/') while entry pathnames are
 * canonical ('/faq'); every exact-equality match must go through this.
 */
export function normalizePathname(pathname: string): string {
  const stripped = pathname.replace(/\/+$/u, '');
  return stripped === '' ? '/' : stripped;
}

/**
 * Response for a matched route whose content lookup found nothing. The
 * 'passthrough' body is deliberately null: Astro only reroutes a 404 to the
 * site's own /404 route when the body is empty, and that reroute serves even a
 * prerendered /404 page with a real 404 status — so the site keeps its designed
 * not-found page without a soft-404 redirect.
 */
export function pageNotFoundResponse(fallback: '404' | 'passthrough'): Response {
  if (fallback === 'passthrough') {
    return new Response(null, { status: 404 });
  }

  return new Response('Page not found', { status: 404 });
}

/**
 * Runtime narrow from a raw loader record to a page entry. Checks the fields
 * a {@link PageReference} is built from, so nothing downstream carries a type
 * the record never had — a record without a string id is dropped here instead
 * of becoming a PageReference whose `id: string` is a lie.
 */
function isPageEntryRecord(data: Record<string, unknown>): data is PageEntryRecord & { pathname: string } {
  return typeof data.id === 'string' && typeof data.locale === 'string' && typeof data.pathname === 'string';
}

/**
 * Published page entries for a collection/locale, shaped for downstream use.
 * The narrowing `isPageEntryRecord` performs is kept in the return type, so
 * callers read `pathname` as the string the filter already guaranteed.
 */
export async function getPageEntries(
  source: PageContentSource,
  collectionName: string,
  locale: string,
): Promise<(PageEntryRecord & { pathname: string })[]> {
  const entries = await source.listEntries(collectionName);

  return entries.filter(isPageEntryRecord).filter((data) => data.locale === locale && isContentPublished(data));
}

function toPageReference(entry: PageEntryRecord, collection: string): PageReference {
  // The content loader flattens localeVersion.meta into the entry record, so
  // everything that isn't a structural field IS the page's metadata: the rest
  // element peels the structural fields off rather than allowlisting meta
  // keys — host page schemas add arbitrary fields (author, tags, …) that
  // listing components read via `page.meta`, and the editor's page feed
  // (`pageReferenceOf`) passes the full meta; the rendered site must match it.
  const { id, locale, pathname, name, created, modified, publishAt, unpublishAt, puckData, mdx, data, ...rest } = entry;
  // `pageMetaSchema` makes `title` required, so a page that reached the
  // collection carries one; the loader-record type marks it optional because it
  // describes the raw flattened shape, before that schema runs. Assert the
  // narrower ContentMeta here rather than inventing an empty title downstream.
  const meta = rest as ContentMeta;

  return {
    id,
    pathname: pathname || '/',
    title: meta.title,
    collection,
    meta,
    timestamps: pageTimestampsOf({ created, modified, publishAt }),
  };
}

export async function getPagesByPrefix(
  source: PageContentSource,
  prefix: string,
  locale: string,
  config: ResolvedRoutingConfig,
  options?: { sort?: 'date-desc' | 'date-asc' | 'title'; limit?: number },
): Promise<PageReference[]> {
  const pageCollections = Array.from(new Set(Object.values(config.routes).map((route) => route.collection)));
  const pages = (
    await Promise.all(
      pageCollections.map(async (collectionName) => {
        const entries = await getPageEntries(source, collectionName, locale);

        return entries.map((data) => toPageReference(data, collectionName));
      }),
    )
  ).flat();

  return selectPagesByPrefix(pages, prefix, options);
}

export async function getDataCollectionEntries(
  source: PageContentSource,
  collectionName: string,
  locale: string,
): Promise<DataCollectionEntry[]> {
  const entries = await source.listEntries(collectionName);

  return entries
    .map((data) => data as Partial<DataEntryData>)
    .filter((data) => data.locale === locale && typeof data.name === 'string' && isContentPublished(data))
    .map((data) => ({
      id: data.id || '',
      name: data.name || '',
      data: data.data || {},
      meta: {
        title: data.title,
        description: data.description,
      },
    })) satisfies DataCollectionEntry[];
}

/** A site's `fragmentComponentsPath` module, as loaded: its export is checked by {@link fragmentVocabularyOf}. */
export interface FragmentComponentsModule {
  readonly fragmentComponents?: unknown;
}

/**
 * The vocabulary a site's `fragmentComponentsPath` module exports; the empty
 * vocabulary when it exports none.
 */
export function fragmentVocabularyOf(module: FragmentComponentsModule, path: string | undefined): FragmentVocabulary {
  if (!('fragmentComponents' in module)) return EMPTY_FRAGMENT_VOCABULARY;
  if (!isFragmentVocabulary(module.fragmentComponents)) {
    throw new TypeError(`${path} must export fragmentComponents = defineFragmentComponents(...)`);
  }
  return module.fragmentComponents;
}

/** A loaded vocabulary; `mappingError` is set when a hydrated value has no island, and `vocabulary` renders it static. */
interface LoadedFragmentVocabulary {
  vocabulary: FragmentVocabulary;
  mappingError?: unknown;
}

// Module state, not .astro frontmatter state: frontmatter re-runs on every render.
const fragmentVocabularies = new WeakMap<() => Promise<FragmentComponentsModule>, Promise<LoadedFragmentVocabulary>>();
const reportedFragmentVocabularyFailures = new WeakSet<() => Promise<FragmentComponentsModule>>();

/**
 * The site's fragment vocabulary, loaded once per server instance, with each
 * hydrated component the build discovered wrapped as an island. A broken
 * render module throws when `failHard` (prerender, dev, draft preview); a live
 * on-demand page gets `undefined`, renders without fragments, and the failure
 * is logged once. A hydrated component the build could not map throws the same
 * way when `failHard`; a live on-demand page renders it without hydration,
 * keeps every other fragment and island, and logs that once.
 *
 * @param islandLoaders - Registry key → loader of each discovered hydrated component (`fragmentIslandLoaders`)
 */
export async function loadFragmentVocabulary(
  load: () => Promise<FragmentComponentsModule>,
  failHard: boolean,
  path: string | undefined,
  islandLoaders: Readonly<Record<string, () => Promise<object | undefined>>>,
): Promise<FragmentVocabulary | undefined> {
  let loading = fragmentVocabularies.get(load);
  if (!loading) {
    loading = load().then(
      async (module): Promise<LoadedFragmentVocabulary> => {
        const vocabulary = fragmentVocabularyOf(module, path);
        const keys = new Map(
          await Promise.all(Object.entries(islandLoaders).map(async ([key, loader]) => [await loader(), key] as const)),
        );
        try {
          return { vocabulary: islandVocabulary(vocabulary, keys) };
        } catch (mappingError) {
          return { vocabulary: islandVocabulary(vocabulary, keys, 'static'), mappingError };
        }
      },
      (error: unknown) => {
        throw new Error(`${FRAGMENT_COMPONENTS_FAILED} ${String(error)}`);
      },
    );
    fragmentVocabularies.set(load, loading);
  }
  let loaded: LoadedFragmentVocabulary;
  try {
    loaded = await loading;
  } catch (error) {
    if (failHard) throw error;
    if (!reportedFragmentVocabularyFailures.has(load)) {
      reportedFragmentVocabularyFailures.add(load);
      console.error('[Conloca] Rendering pages without fragments:', error);
    }
    return undefined;
  }
  if (loaded.mappingError === undefined) return loaded.vocabulary;
  if (failHard) throw loaded.mappingError;
  if (!reportedFragmentVocabularyFailures.has(load)) {
    reportedFragmentVocabularyFailures.add(load);
    console.error('[Conloca] Rendering hydrated fragment components without hydration:', loaded.mappingError);
  }
  return loaded.vocabulary;
}

/** Render a document through the fragment evaluator only after its source passes the document language check. */
export async function loadDocumentPage(mdx: string, vocabulary: FragmentVocabulary | undefined) {
  const names = vocabulary && new Set(Object.keys(vocabulary.components));
  const problem = checkDocumentMdx(mdx, names);
  if (problem) throw new Error(problem.message);
  const { Component, componentNames, error } = await evaluateMdx(mdx, vocabulary);
  if (!Component) throw error ?? new Error('Document could not be rendered');
  return { Component, islands: componentNames.some((name) => isFragmentIsland(vocabulary?.components[name])) };
}

/**
 * Evaluate every published MDX fragment for a locale into a renderable React
 * component, with the site's fragment `vocabulary`. `evaluateMDXToComponent`
 * and `isDev` are injected so the core stays astro/vite-free; `showErrors`
 * renders a failing fragment's error card (dev and draft previews).
 */
export async function loadMdxComponents(
  source: PageContentSource,
  locale: string,
  evaluateMDXToComponent: EvaluateMDXToComponentFn,
  isDev: boolean,
  vocabulary: FragmentVocabulary = EMPTY_FRAGMENT_VOCABULARY,
  showErrors: boolean = isDev,
): Promise<MdxFragmentComponent[]> {
  const entries = (await source.listEntries(ALL_FRAGMENTS_COLLECTION)).map(
    (data) => data as Partial<FragmentEntryData>,
  );

  return Promise.all(
    entries
      .filter(
        (data): data is Partial<FragmentEntryData> & { id: string } =>
          data.locale === locale && typeof data.id === 'string' && isContentPublished(data),
      )
      .map(async (data) => {
        const title = data.title || data.name || data.id;
        const mdx = data.mdx;

        if (!mdx) {
          if (isDev) {
            console.warn(`[Conloca] No MDX content found for fragment: ${title}`);
          }
          return {
            id: data.id || title,
            title,
            Component: () => null,
            outline: [],
            componentOutline: [],
            orderedOutline: [],
            islands: false,
          };
        }

        const { Component, error, outline, componentOutline, orderedOutline, componentNames } =
          await evaluateMDXToComponent(mdx, vocabulary);

        if (!Component || error) {
          const errorMessage = error?.message || 'MDX evaluation failed';
          console.error(`[Conloca] Fragment ${data.id} (${locale}, "${title}") failed to render: ${errorMessage}`);

          return {
            id: data.id || title,
            title,
            Component: showErrors
              ? () =>
                  React.createElement(
                    'div',
                    { className: 'p-4 bg-red-50 border border-red-200 rounded text-red-600' },
                    React.createElement('p', { className: 'font-semibold mb-2' }, 'MDX Compilation Error'),
                    React.createElement('p', { className: 'text-sm' }, `Fragment: ${title}`),
                    React.createElement('p', { className: 'text-xs mt-2' }, errorMessage),
                  )
              : () => null,
            outline: [],
            componentOutline: [],
            orderedOutline: [],
            islands: false,
          };
        }

        return {
          id: data.id || title,
          title,
          Component,
          outline,
          componentOutline,
          orderedOutline,
          islands: componentNames.some((name) => isFragmentIsland(vocabulary.components[name])),
        };
      }),
  );
}

/**
 * Whether resolved page data places any fragment, as a `Fragment_<id>` block or a `ContentFragmentSection`. Every
 * nested value counts, slots inside array fields and the root's slots included: a fragment missed here renders empty.
 */
export function pagePlacesFragment(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const type = 'type' in data ? data.type : undefined;
  if (typeof type === 'string' && (type === 'ContentFragmentSection' || type.startsWith('Fragment_'))) return true;
  return Object.values(data).some(pagePlacesFragment);
}

/**
 * Whether `data` places a fragment that renders an island, as a `Fragment_<id>`
 * block or a `ContentFragmentSection`, anywhere: content, zones or slot props.
 */
export function pageHasFragmentIslands(data: Data, fragments: readonly MdxFragmentComponent[]): boolean {
  const islandIds = new Set(fragments.filter((fragment) => fragment.islands).map((fragment) => fragment.id));
  if (islandIds.size === 0) return false;
  const placesIsland = (items: readonly PuckItem[]): boolean =>
    items.some(
      ({ type = '', props }) =>
        (type.startsWith('Fragment_') && islandIds.has(type.slice('Fragment_'.length))) ||
        (type === 'ContentFragmentSection' && islandIds.has(String(props?.fragmentId))) ||
        Object.values(props ?? {}).some((value) => isSlotContent(value) && placesIsland(value)),
    );
  return placesIsland(data.content ?? []) || Object.values(data.zones ?? {}).some(placesIsland);
}

/**
 * Assemble the data context every block of `entry` is rendered with: the page
 * itself, plus the collections and pages-by-prefix its route's data bindings
 * declare.
 */
export async function buildDataContext(
  source: PageContentSource,
  routeConfig: ResolvedRoutingConfig['routes'][string],
  config: ResolvedRoutingConfig,
  entry: PageEntryRecord & { pathname: string },
): Promise<DataContext> {
  const dataBindings = routeConfig.dataBindings;
  const collectionNames = dataBindings.collections;
  const pagesConfig = dataBindings.pages;
  const hasCollections = collectionNames !== undefined && collectionNames.length > 0;
  const hasPages = pagesConfig?.prefix !== undefined && pagesConfig.prefix !== '';

  const bindingsLocale = dataBindings.locale ?? config.locale;
  const collections: Record<string, DataCollectionEntry[]> = {};
  let pages: PageReference[] | undefined;

  if (hasCollections) {
    for (const collectionName of collectionNames) {
      try {
        collections[collectionName] = await getDataCollectionEntries(source, collectionName, bindingsLocale);
      } catch (error) {
        console.error(`[Conloca] Failed to fetch collection '${collectionName}':`, error);
        collections[collectionName] = [];
      }
    }
  }

  if (hasPages && pagesConfig) {
    try {
      pages = await getPagesByPrefix(source, pagesConfig.prefix, bindingsLocale, config, {
        sort: pagesConfig.sort,
        limit: pagesConfig.limit,
      });
    } catch (error) {
      console.error(`[Conloca] Failed to fetch pages with prefix '${pagesConfig.prefix}':`, error);
      pages = [];
    }
  }

  return {
    collections,
    ...(pages && { pages }),
    locale: bindingsLocale,
    siteName: config.siteName,
    page: toPageReference(entry, routeConfig.collection),
  };
}

/**
 * Resolve a page's Puck data for render: apply component defaultProps, then run
 * Puck's async data-resolution with the data context as each resolver's
 * `metadata`. Falls back to the merged (unresolved) data on a resolver error,
 * matching the handler's former behaviour.
 */
export async function resolvePuckData(puckData: Data, puckConfig: Config, dataContext: DataContext): Promise<Data> {
  const mergedData = mergeDefaultProps(puckData, puckConfig);
  try {
    return await resolveAllData(mergedData, puckConfig, dataContext);
  } catch (error) {
    console.error('[Conloca] resolveAllData failed:', error);
    return mergedData;
  }
}

export interface ReaderContentSourceOptions {
  /**
   * Every consumer filters records to one locale, and each shaped locale is
   * one getLocalized read, so with a render locale known, shaping the others
   * is wasted work.
   */
  renderLocale?: string;
  /**
   * The entry parser of each collection, keyed by collection name — the ones
   * the collection factories hand the loader (see `previewEntryParsers`). The
   * build runs every loader record through its parser before storing it, so a
   * preview record must go through it too: otherwise a page gets ISO strings
   * where the published one gets Dates. A collection absent here has no
   * parser to run; its records pass through.
   * An entry the reader serves from the build's own parsed collections (see
   * {@link builtRecordOf}) is not parsed again: it already is what the
   * build made of it.
   */
  parsers: Readonly<Record<string, EntryParser<Record<string, unknown>>>>;
}

/**
 * Reader-backed {@link PageContentSource} over a {@link ContentAPI}, the one a
 * caller installs on `Astro.locals.contentApi`. It projects the reader's
 * manifest listing + per-locale content into the SAME record shape the
 * collection-backed source (and the Astro loader) produce, then parses each
 * record with its collection's entry parser as the build does, so the render
 * core is oblivious to which backend served it: the page shows whatever that
 * reader returns, with the values the published page would get.
 *
 * The synthetic `__conloca_fragments` collection is not a real ContentAPI
 * collection (the loader flattens every fragment collection into it), so it maps
 * to a `kind: 'fragment'` query. External docs belong to their own renderer.
 */
export function createReaderContentSource(api: ContentAPI, options: ReaderContentSourceOptions): PageContentSource {
  const { renderLocale, parsers } = options;
  const filtersFor = (collection: string) =>
    collection === ALL_FRAGMENTS_COLLECTION ? ({ kind: 'fragment' } as const) : { collection };

  const parseRecord = (collection: string, record: Record<string, unknown>) => {
    const parse = parsers[collection];
    if (parse === undefined) return record;
    const parsed = parse(record);
    // The same error the loader fails the build with for this entry.
    if (!parsed.success) throw new Error(describeEntryIssues(parsed.issues, { collection, id: String(record.id) }));
    // The loader stores this same parse output as the entry's `data` record,
    // which is what the collection source hands out.
    return parsed.data;
  };

  const shapeEntry = async (
    collection: string,
    manifest: ContentManifest,
    locale: string,
  ): Promise<Record<string, unknown> | null> => {
    const localeVersion = manifest.locales[locale];
    if (!localeVersion) return null;
    if (manifest.kind === 'page' && manifest.type === 'mdx' && localeVersion.mdxPageSource !== 'native') return null;
    const localized = await api.getLocalized(manifest.id, locale);
    const built = localized ? builtRecordOf(localized) : undefined;
    if (built) return built;
    const content = localized?.localized.content;
    const { mdx: _mdx, puckData: _puck, ...meta } = localeVersion.meta;
    const record = {
      id: manifest.id,
      locale,
      ...(localeVersion.pathname !== undefined && { pathname: localeVersion.pathname }),
      ...(localeVersion.name !== undefined && { name: localeVersion.name }),
      ...meta,
      created: localeVersion.created,
      modified: localeVersion.modified,
      publishAt: localeVersion.publishAt,
      unpublishAt: localeVersion.unpublishAt,
      ...(content?.data !== undefined && { data: content.data }),
      ...(manifest.type === 'mdx' && content?.mdx !== undefined && { mdx: content.mdx }),
      ...(manifest.type === 'puck' && content?.puckData !== undefined && { puckData: content.puckData }),
    };
    return parseRecord(collection, record);
  };

  return {
    async listEntries(collection) {
      const records: Record<string, unknown>[] = [];
      for (const manifest of api.listAllContent(filtersFor(collection))) {
        for (const locale of Object.keys(manifest.locales)) {
          if (renderLocale !== undefined && locale !== renderLocale) continue;
          const record = await shapeEntry(collection, manifest, locale);
          if (record) records.push(record);
        }
      }
      return records;
    },
  };
}
