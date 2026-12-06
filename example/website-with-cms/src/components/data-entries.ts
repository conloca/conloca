import type { DataCollectionEntry } from '@conloca/astro-cms';
import type { PuckContext } from '@puckeditor/core';

/** The published entries of a collection the route binds (`dataBindings` in astro.config.mjs); none when unbound. */
export function boundEntries(puck: PuckContext, collection: string): DataCollectionEntry[] {
  return puck.metadata.collections?.[collection] ?? [];
}

/**
 * A non-empty string field of an entry's data, else undefined. The build validates every entry, but the editor canvas
 * renders what the content service holds, unvalidated, so a block checks each field it shows.
 */
export function textField(entry: DataCollectionEntry, field: string): string | undefined {
  const value: unknown = entry.data?.[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
}
