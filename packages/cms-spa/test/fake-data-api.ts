import type { JsonObject } from '@conloca/content-api';
import {
  ContentAPIClient,
  type ContentEntry,
  type ContentListResult,
  type DeleteResult,
  type LocalizedEntry,
} from '@conloca/content-api-client';

const STAMP = '2026-11-01T10:00:00.000Z';

/** A data entry the Data page's stories start with, stored in English. */
export interface StoryEntry {
  id: string;
  collection: string;
  title: string;
  data: JsonObject;
}

/** An in-memory content API holding `entries`; `deleted` lists the ids deleted from it, in order. */
export class FakeDataAPI extends ContentAPIClient {
  deleted: string[] = [];
  #entries: StoryEntry[];

  constructor(entries: StoryEntry[]) {
    super();
    this.#entries = entries;
  }

  override async getDataCollections(): Promise<string[]> {
    return [...new Set(this.#entries.map((entry) => entry.collection))];
  }

  override async getData(collection?: string): Promise<ContentListResult> {
    const items = this.#entries
      .filter((entry) => collection === undefined || entry.collection === collection)
      .map(({ id, collection: folder, title }) => ({
        id,
        type: 'json' as const,
        kind: 'data' as const,
        collection: folder,
        locales: { en: { locale: 'en', name: id, etag: 'v1', created: STAMP, modified: STAMP, meta: { title } } },
      }));
    return { items, total: items.length };
  }

  override async getLocalized(id: string, locale: string): Promise<LocalizedEntry | null> {
    const entry = this.#entries.find((stored) => stored.id === id);
    if (!entry) return null;
    return {
      id,
      type: 'json',
      kind: 'data',
      site: 'default',
      collection: entry.collection,
      localized: {
        locale,
        etag: 'v1',
        created: STAMP,
        modified: STAMP,
        meta: { title: entry.title },
        content: { data: entry.data },
      },
    };
  }

  override async getContent(id: string): Promise<ContentEntry | null> {
    const found = await this.getLocalized(id, 'en');
    if (!found) return null;
    const { localized, ...entry } = found;
    return { ...entry, locales: { en: localized } };
  }

  override async deleteContent(id: string): Promise<DeleteResult> {
    this.deleted.push(id);
    this.#entries = this.#entries.filter((entry) => entry.id !== id);
    return { success: true };
  }
}
