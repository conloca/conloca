import {
  type DataSchemas,
  dataCollectionLabel,
  type HostSchemaType,
  type PageSchemas,
} from '@conloca/cms-spa/page-schema-define';
import { describeEntryIssues } from './internal/entry-issues.js';
import {
  type ConlocaDataEntry,
  type ConlocaFragmentEntry,
  type ConlocaPageEntry,
  createDataEntryParser,
  createPageEntryParser,
  type EntryParser,
  parseFragmentEntry,
} from './internal/entry-validation.js';

/**
 * Typed reads of Conloca collections.
 *
 * Astro types `getCollection()` entries from a collection's Zod `schema`; the
 * Conloca factories declare none (the loader validates with generated Typia
 * validators instead), so Astro's own entry type for them is `any`. These
 * accessors take what `getCollection()` returned and hand back entries typed
 * by the same declarations the build validated with — re-running those
 * validators, so the type is earned at runtime rather than asserted:
 *
 * ```ts
 * import { getCollection } from 'astro:content';
 * import { conlocaPageEntries } from '@conloca/astro-cms/collections';
 * import { pageSchemas } from '../page-schemas';
 *
 * const pages = conlocaPageEntries(await getCollection('pages'), pageSchemas);
 * pages[0].data.title; // string
 * ```
 *
 * They take the entries rather than calling `getCollection` themselves so they
 * stay importable (and testable) outside Astro's virtual modules.
 *
 * Each call re-validates every entry it is given; call once per collection
 * read (e.g. in `getStaticPaths` or once per page) rather than per access.
 */

/** The fields every Astro collection entry carries besides `data`. */
export interface CollectionEntryLike {
  id: string;
  data: unknown;
}

/** An Astro collection entry with `data` replaced by its validated, typed form. */
export type TypedCollectionEntry<E extends CollectionEntryLike, T> = Omit<E, 'data'> & { data: T };

// Parsers fold descriptors and compare generated schemas once per registry, not
// once per read: the registries are module constants in a site's config.
const pageParsers = new WeakMap<PageSchemas, EntryParser<ConlocaPageEntry>>();
const dataParsers = new WeakMap<object, EntryParser<ConlocaDataEntry<object>>>();
const corePageParser = createPageEntryParser();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typedEntries<E extends CollectionEntryLike, T>(
  entries: readonly E[],
  parse: EntryParser<T>,
  collection: string,
): TypedCollectionEntry<E, T>[] {
  return entries.map((entry) => {
    if (!isRecord(entry.data)) {
      throw new Error(`[conloca] ${collection} entry "${entry.id}" has no data record`);
    }
    const result = parse(entry.data);
    if (!result.success) {
      throw new Error(describeEntryIssues(result.issues, { collection, id: entry.id }));
    }
    return { ...entry, data: result.data };
  });
}

/** `getCollection('pages')` entries, validated and typed as {@link ConlocaPageEntry}. */
export function conlocaPageEntries<E extends CollectionEntryLike>(
  entries: readonly E[],
  pageSchemas?: PageSchemas,
): TypedCollectionEntry<E, ConlocaPageEntry>[] {
  let parse = corePageParser;
  if (pageSchemas) {
    parse = pageParsers.get(pageSchemas) ?? createPageEntryParser(pageSchemas);
    pageParsers.set(pageSchemas, parse);
  }
  return typedEntries(entries, parse, 'pages');
}

/** A `conlocaData` collection's entries, with `data` validated and typed by that key's host schema. */
export function conlocaDataEntries<E extends CollectionEntryLike, DS extends DataSchemas, K extends keyof DS & string>(
  dataSchemas: DS,
  collection: K,
  entries: readonly E[],
): TypedCollectionEntry<E, ConlocaDataEntry<HostSchemaType<DS[K]>>>[] {
  const payload: DataSchemas[string] | undefined = dataSchemas[collection];
  if (!payload) throw new Error(`[conloca] dataSchemas declares no collection "${collection}"`);
  const parse = dataParsers.get(payload) ?? createDataEntryParser(payload);
  dataParsers.set(payload, parse);
  // `payload` is `dataSchemas[collection]`, so its generated validator checks
  // exactly `HostSchemaType<DS[K]>`; TypeScript cannot follow an indexed
  // generic through the registry lookup, so the parser is re-typed here.
  return typedEntries(entries, parse as EntryParser<ConlocaDataEntry<HostSchemaType<DS[K]>>>, collection);
}

/**
 * The validated payload of the one `collection` entry named `name` (in `locale`, when given), so a missing shared
 * entry fails the build instead of rendering empty.
 */
export function conlocaDataEntry<DS extends DataSchemas, K extends keyof DS & string>(
  dataSchemas: DS,
  collection: K,
  entries: readonly CollectionEntryLike[],
  name: string,
  locale?: string,
): HostSchemaType<DS[K]> {
  const named = conlocaDataEntries(dataSchemas, collection, entries).filter((entry) => entry.data.name === name);
  return localePayload(collection, name, named, locale);
}

/**
 * The validated payload of a single-entry collection's one entry (in `locale`, when given), read without naming
 * it. A collection with no entry fails asking for it to be filled in; one with a second entry fails as the build does.
 */
export function conlocaSingleDataEntry<DS extends DataSchemas, K extends keyof DS & string>(
  dataSchemas: DS,
  collection: K,
  entries: readonly CollectionEntryLike[],
  locale?: string,
): HostSchemaType<DS[K]> {
  const typed = conlocaDataEntries(dataSchemas, collection, entries);
  assertSingleDataEntry(
    collection,
    typed.map((entry) => entry.data),
  );
  const [first] = typed;
  if (!first) {
    const label = dataCollectionLabel(collection, dataSchemas[collection]);
    throw new Error(`[conloca] data collection "${collection}" has no entry. Fill in ${label} in the editor.`);
  }
  return localePayload(collection, first.data.name, typed, locale);
}

/**
 * Fails naming every entry when a single-entry collection holds more than one; locales of one entry count once.
 * When two entries share a name, each is listed with its id so they can be told apart.
 */
export function assertSingleDataEntry(collection: string, entries: readonly { id?: unknown; name?: unknown }[]): void {
  const byId = new Map(entries.map((entry) => [String(entry.id), String(entry.name ?? entry.id)]));
  if (byId.size < 2) return;
  const ambiguous = new Set(byId.values()).size < byId.size;
  const listed = [...byId].map(([id, name]) => (ambiguous ? `"${name}" (${id})` : `"${name}"`));
  listed.sort();
  throw new Error(
    `[conloca] data collection "${collection}" holds one entry but has ${byId.size}: ${listed.join(', ')}; keep one and delete the others`,
  );
}

/** The payload of the one entry among `named` (all named `name`) in `locale`, or the build error saying why not. */
function localePayload<T>(
  collection: string,
  name: string,
  named: readonly { data: ConlocaDataEntry<T> }[],
  locale: string | undefined,
): T {
  const matches = named.filter((entry) => locale === undefined || entry.data.locale === locale);
  const [match] = matches;
  if (!match) {
    const where = locale === undefined ? '' : ` in locale "${locale}"`;
    throw new Error(`[conloca] data collection "${collection}" has no entry named "${name}"${where}`);
  }
  if (matches.length > 1) {
    const locales = matches.map((entry) => entry.data.locale);
    locales.sort();
    throw new Error(
      `[conloca] data collection "${collection}" has ${matches.length} entries named "${name}" (${locales.join(', ')}); pass a locale`,
    );
  }
  if (match.data.data === undefined) throw new Error(`[conloca] data entry "${name}" in "${collection}" has no data`);
  return match.data.data;
}

/** Fragment collection entries, validated and typed as {@link ConlocaFragmentEntry}. */
export function conlocaFragmentEntries<E extends CollectionEntryLike>(
  entries: readonly E[],
): TypedCollectionEntry<E, ConlocaFragmentEntry>[] {
  return typedEntries(entries, parseFragmentEntry, 'fragments');
}

export type { ConlocaDataEntry, ConlocaFragmentEntry, ConlocaPageEntry };
