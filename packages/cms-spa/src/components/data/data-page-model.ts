import { dataCollectionKeyLabel } from '@conloca/content-api/data-entry-naming';
import { type ContentManifest, localesOf, metaString } from '@conloca/content-api-client';
import type { DataSchemas } from '../../data-schemas.js';
import { dataCollectionLabel, type HostSchema } from '../../host-schema.js';

/** A data entry as the Data page lists it: what the list call returns, per locale. */
export interface DataRow {
  id: string;
  collection: string;
  /** The entry's name (the ID the site's code finds it by); the content ID when its files carry none. */
  name: string;
  /** Each locale's name, `meta.title` and last edit time. */
  locales: Record<string, { name: string; title: string; modified: string }>;
}

/** The list's entries as rows, one list per collection, in the order the list returned them. */
export function groupDataRows(items: ContentManifest[]): Map<string, DataRow[]> {
  const groups = new Map<string, DataRow[]>();
  for (const entry of items) {
    const versions = Array.from(localesOf(entry));
    const name = versions.find((version) => version.name)?.name ?? entry.id;
    const locales = Object.fromEntries(
      versions.map((version) => [
        version.locale,
        // A hand-written file's meta may lack a title.
        { name: version.name ?? name, title: metaString(version.meta.title) ?? '', modified: version.modified },
      ]),
    );
    const rows = groups.get(entry.collection) ?? [];
    rows.push({ id: entry.id, collection: entry.collection, name, locales });
    groups.set(entry.collection, rows);
  }
  return groups;
}

/** The row of the entry `id`, when `items` lists it. */
export function dataRowOf(items: ContentManifest[], id: string): DataRow | undefined {
  const item = items.find((candidate) => candidate.id === id);
  return item && groupDataRows([item]).get(item.collection)?.[0];
}

/** The schema the site's code declares for `key`; not `dataSchemas[key]` alone, or `constructor` finds a prototype. */
export function declaredSchema(dataSchemas: DataSchemas, key: string): HostSchema | undefined {
  return Object.keys(dataSchemas).includes(key) ? dataSchemas[key] : undefined;
}

/** A collection's label: the one its schema gives, else its key in sentence case. */
export function collectionLabel(key: string, schema: HostSchema | undefined): string {
  return schema ? dataCollectionLabel(key, schema) : dataCollectionKeyLabel(key);
}

/** The locale a row is read and opened in: the page's when it has one, else the default, else any it has. */
export function rowLocale(row: DataRow, pageLocale: string, defaultLocale: string): string {
  return (
    [pageLocale, defaultLocale].find((locale) => row.locales[locale]) ?? Object.keys(row.locales)[0] ?? defaultLocale
  );
}

/** The newest edit of any locale, in epoch milliseconds; an unreadable time counts as the oldest. */
export function lastModified(row: DataRow): number {
  return Math.max(0, ...Object.values(row.locales).map((version) => Date.parse(version.modified) || 0));
}

const byLastEdit = (a: DataRow, b: DataRow) => lastModified(a) - lastModified(b);

/** A sorted copy of the rows; the package's ES2020 lib has no `toSorted`. */
function sortedCopy(rows: DataRow[], compare: (a: DataRow, b: DataRow) => number): DataRow[] {
  const sorted = [...rows];
  sorted.sort(compare);
  return sorted;
}

/** The `count` most recently edited rows, newest first. */
export function recentRows(rows: DataRow[], count = 5): DataRow[] {
  return sortedCopy(rows, (a, b) => byLastEdit(b, a)).slice(0, count);
}

/**
 * What a row is sorted by before its field values load: `meta.title` in the page language, else in the default
 * language, else the entry's name.
 */
function standInName(row: DataRow, locale: string, defaultLocale: string): string {
  return row.locales[locale]?.title || row.locales[defaultLocale]?.title || row.name;
}

/** `locale`'s collation; a code Intl refuses (`en_US`) gets the browser's own. */
function collatorFor(locale: string): Intl.Collator {
  try {
    return new Intl.Collator(locale);
  } catch {
    return new Intl.Collator();
  }
}

/** How `sortRows` orders rows; `locale` is the page language, `defaultLocale` the site's default. */
export interface SortRowsOptions {
  by: 'name' | 'modified';
  order: 'asc' | 'desc';
  locale: string;
  defaultLocale: string;
}

/** The rows in a new array, by name in `locale`'s collation (e.g. `ka`) or by the newest edit of any locale. */
export function sortRows(rows: DataRow[], { by, order, locale, defaultLocale }: SortRowsOptions): DataRow[] {
  const direction = order === 'asc' ? 1 : -1;
  const { compare } = collatorFor(locale);
  const byName = (a: DataRow, b: DataRow) =>
    compare(standInName(a, locale, defaultLocale), standInName(b, locale, defaultLocale));
  const byField = by === 'name' ? byName : byLastEdit;
  return sortedCopy(rows, (a, b) => direction * byField(a, b));
}

/**
 * The rows whose name (the ID people see) or any locale's `meta.title` contains `query`, ignoring letter case. The
 * hidden content ID is not searched: its shared prefix would match every row.
 */
export function searchRows(rows: DataRow[], query: string): DataRow[] {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) =>
    [row.name, ...Object.values(row.locales).map((version) => version.title)].some((text) =>
      text.toLowerCase().includes(needle),
    ),
  );
}

/** Page `page` (counted from 1) of `size` rows. */
export function pageOf<T>(rows: T[], page: number, size = 50): T[] {
  return rows.slice((page - 1) * size, page * size);
}

/** The collections the site's code declares, in declaration order, then folders on disk it does not describe. */
export function collectionOrder(
  dataSchemas: DataSchemas,
  diskCollections: string[],
): { name: string; declared: boolean }[] {
  const declared = Object.keys(dataSchemas);
  return [
    ...declared.map((name) => ({ name, declared: true })),
    ...diskCollections.filter((name) => !declared.includes(name)).map((name) => ({ name, declared: false })),
  ];
}
