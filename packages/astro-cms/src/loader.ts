import { createContentAPI } from '@conloca/content-api/reader';
import type { Loader, LoaderContext } from 'astro/loaders';
import { describeEntryIssues } from './internal/entry-issues.js';
import type { EntryParser } from './internal/entry-validation.js';

declare global {
  // Counts the starts of our loader in this process. On globalThis because a dev server loads the content config, and
  // this module with it, as a second copy of the one the integration imports.
  var conlocaLoaderRuns: number | undefined;
}

export interface ConlocaLoaderOptions {
  /** Must equal the content.config key this loader is mounted under — load() asserts it. */
  collection?: string;
  contentRoot: string;
  site?: string;
  /** Collection kind. If not provided, defaults to 'fragment' for 'fragments' collection, 'page' otherwise. */
  kind?: 'page' | 'fragment' | 'data';
  /**
   * Validates every entry before it is stored; a failing entry fails the load
   * with its file and every issue. The collection factories pass the generated
   * Typia parsers for the collection's kind and host schemas. Without it, the
   * entry is stored as loaded (and whatever `schema` the collection was
   * declared with still runs through `parseData`).
   */
  parseEntry?: EntryParser<Record<string, unknown>>;
}

/**
 * Custom Astro content loader for Conloca CMS.
 * Loads content from the Conloca content directory into Astro collections.
 */
export function conlocaLoader(options: ConlocaLoaderOptions): Loader {
  return {
    name: 'conloca-loader',
    async load(context: LoaderContext): Promise<void> {
      const { store, parseData, generateDigest, logger } = context;
      globalThis.conlocaLoaderRuns = (globalThis.conlocaLoaderRuns ?? 0) + 1;
      // Tells the refresh after a save that this run is its own.
      if (context.refreshContextData) context.refreshContextData.conlocaLoaderRan = true;

      // The config key IS the name Astro types and queries; a mismatched
      // mount (`landing: conlocaPages(...)`) would silently serve another
      // collection's content under the wrong name.
      if (options.collection && context.collection !== options.collection) {
        throw new Error(
          `[conloca] collection mismatch: this loader is mounted under "${context.collection}" ` +
            `but loads "${options.collection}". The content.config key must match the Conloca collection name.`,
        );
      }

      // Create content API instance
      const api = await createContentAPI({ contentRoot: options.contentRoot });

      // Use provided kind, or fall back to inferring from collection name
      const kind = options.kind ?? (options.collection === 'fragments' ? 'fragment' : 'page');

      // List all content for this collection
      // Note: fragments and data don't have a site, so only pass site for pages
      // Copied: a save that lands while the entries are read takes its language out of the index entry for a moment.
      const content = Array.from(
        api.listAllContent({
          collection: options.collection,
          kind,
          site: kind === 'page' ? options.site : undefined,
        }),
        (manifest) => ({ ...manifest, locales: { ...manifest.locales } }),
      );

      // Stored only once all of them are valid: a failing load leaves the site's current content in place.
      const entries: Parameters<typeof store.set>[0][] = [];

      for (const manifest of content) {
        for (const [locale, localeVersion] of Object.entries(manifest.locales)) {
          if (!localeVersion) continue;
          if (kind === 'page' && manifest.type === 'mdx' && localeVersion.mdxPageSource !== 'native') continue;

          const entryId = `${manifest.id}/${locale}`;

          // oxlint-disable-next-line eslint/no-await-in-loop -- reads one file at a time, never a whole collection at once.
          const entry = await api.getLocalized(manifest.id, locale);
          const stored = entry?.localized.content;
          const { mdx: _mdx, puckData: _puck, ...meta } = localeVersion.meta;

          // Any key added here that is not part of PageMeta must also be
          // listed in LOADER_RESERVED_FIELDS (internal/entry-validation.ts),
          // or a host page-meta field of the same name will replace it on every page.
          const data = {
            id: manifest.id,
            locale,
            ...(localeVersion.pathname && { pathname: localeVersion.pathname }),
            ...(localeVersion.name && { name: localeVersion.name }),
            ...meta,
            created: localeVersion.created,
            modified: localeVersion.modified,
            publishAt: localeVersion.publishAt,
            unpublishAt: localeVersion.unpublishAt,
            ...(kind === 'data' && stored?.data && { data: stored.data }),
            ...(manifest.type === 'mdx' && stored?.mdx !== undefined && { mdx: stored.mdx }),
            ...(kind === 'page' &&
              manifest.type === 'puck' &&
              stored?.puckData !== undefined && { puckData: stored.puckData }),
          };

          const validatedData = options.parseEntry
            ? validEntryData(options.parseEntry, data, {
                collection: context.collection,
                id: entryId,
                filePath: localeVersion.sourcePath,
              })
            : data;

          // filePath feeds Astro's error location: without it a validation
          // failure names only the opaque content id, not a file to open.
          const parsedData = await parseData({
            id: entryId,
            data: validatedData,
            ...(localeVersion.sourcePath ? { filePath: localeVersion.sourcePath } : {}),
          });

          entries.push({
            id: entryId,
            data: parsedData,
            digest: generateDigest(localeVersion.etag),
          });
        }
      }

      store.clear();
      for (const entry of entries) store.set(entry);

      logger.info(`Loaded ${store.keys().length} entries from ${options.collection || `${kind} content`}`);
    },
  };
}

/** The parsed entry data, or the build error naming the entry, its file and every issue. */
function validEntryData(
  parseEntry: EntryParser<Record<string, unknown>>,
  data: Record<string, unknown>,
  where: { collection: string; id: string; filePath?: string },
): Record<string, unknown> {
  const result = parseEntry(data);
  if (!result.success) throw new Error(describeEntryIssues(result.issues, where));
  return result.data;
}
