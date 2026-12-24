import { beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Loader, LoaderContext } from 'astro/loaders';
import { conlocaSingleDataEntry } from '../src/entries.js';
import { defineDataSchema } from '../src/page-schemas.js';
import { type Testimonial, testimonialPayload } from './fixtures/typia/host-schemas.js';
// The stub's defineCollection is an identity, so conlocaData runs under bun:test.
import './astro-content-stub.js';

const { conlocaData } = await import('../src/collections.js');
const { resetDeclaredCollections } = await import('../src/internal/declared-collections.js');

const settings = defineDataSchema({ ...testimonialPayload, single: true, label: 'Site settings' });
const dataSchemas = { settings, 'site-settings': testimonialPayload };

/** An entry as Astro hands it over: `id` is the content id, `name` its file name. */
function entry(id: string, name: string, locale: string, data?: Testimonial) {
  return { id: `${id}/${locale}`, data: { id, locale, name, title: name, ...(data ? { data } : {}) } };
}

describe('conlocaSingleDataEntry — the one entry of a single-entry collection', () => {
  test('returns the payload of the only entry, without a name', () => {
    expect(conlocaSingleDataEntry(dataSchemas, 'settings', [entry('vx-1', 'main', 'en', { quote: 'Q' })])).toEqual({
      quote: 'Q',
    });
  });

  test('asks for the entry by the collection label when there is none', () => {
    expect(() => conlocaSingleDataEntry(dataSchemas, 'settings', [])).toThrow('Fill in Site settings in the editor');
  });

  test('without a label, names the collection key in sentence case', () => {
    expect(() => conlocaSingleDataEntry(dataSchemas, 'site-settings', [])).toThrow(
      'Fill in Site settings in the editor',
    );
  });

  test('fails naming both entries when the collection holds two', () => {
    expect(() =>
      conlocaSingleDataEntry(dataSchemas, 'settings', [
        entry('vx-1', 'main', 'en', { quote: 'A' }),
        entry('vx-2', 'extra', 'en', { quote: 'B' }),
      ]),
    ).toThrow('[conloca] data collection "settings" holds one entry but has 2: "extra", "main"');
  });

  test('tells two entries with one name apart by their ids', () => {
    expect(() =>
      conlocaSingleDataEntry(dataSchemas, 'settings', [
        entry('vx-def', 'main', 'en', { quote: 'A' }),
        entry('vx-abc', 'main', 'de', { quote: 'B' }),
      ]),
    ).toThrow('has 2: "main" (vx-abc), "main" (vx-def)');
  });

  test('picks the locale asked for when the one entry has several', () => {
    const entries = [entry('vx-1', 'main', 'en', { quote: 'A' }), entry('vx-1', 'main', 'de', { quote: 'Ä' })];
    expect(conlocaSingleDataEntry(dataSchemas, 'settings', entries, 'de')).toEqual({ quote: 'Ä' });
    expect(() => conlocaSingleDataEntry(dataSchemas, 'settings', entries)).toThrow(/\(de, en\); pass a locale/);
  });
});

/** A content root holding the given data files, keyed `collection/name.locale.json` → content id. */
function seed(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'conloca-single-entry-'));
  for (const [path, id] of Object.entries(files)) {
    const file = join(root, 'data', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        created: '2026-01-01T00:00:00.000Z',
        data: { quote: id },
        id,
        meta: { title: id },
        modified: '2026-01-01T00:00:00.000Z',
        type: 'json',
      }),
    );
  }
  return root;
}

/** An entry as Astro's data store holds it. */
type StoredEntry = ReturnType<LoaderContext['store']['values']>[number];

/** The parts of Astro's loader context the Conloca loader reads. */
type ReadLoaderContext = Pick<LoaderContext, 'collection' | 'parseData' | 'generateDigest'> & {
  store: Pick<LoaderContext['store'], 'clear' | 'keys' | 'values' | 'set'>;
  logger: Pick<LoaderContext['logger'], 'info'>;
};

/** A collection conlocaData builds. */
type DataCollection = ReturnType<typeof conlocaData>[string];

/** Runs a collection's loader against a recording store; resolves to the stored entry ids. */
async function load(collection: DataCollection, name: string, stored: StoredEntry[] = []): Promise<string[]> {
  if (!('loader' in collection) || collection.loader === undefined) throw new Error(`${name} has no loader`);
  const loader: Loader = collection.loader;
  const context: ReadLoaderContext = {
    collection: name,
    store: {
      clear() {},
      keys: () => stored.map((item) => item.id),
      values: () => stored,
      set(item) {
        stored.push(item);
        return true;
      },
    },
    parseData: async ({ data }) => data,
    generateDigest: String,
    logger: { info() {} },
  };
  // SAFETY: the Conloca loader and its declaration check read only the ReadLoaderContext fields built here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  await loader.load(context as LoaderContext);
  const ids = stored.map((item) => item.id);
  ids.sort();
  return ids;
}

describe('a single-entry collection fails the load when it holds more than one entry', () => {
  beforeEach(() => {
    resetDeclaredCollections();
  });

  test('names both entries and stores neither', async () => {
    const root = seed({ 'settings/main.en.json': 'vx-main0001', 'settings/extra.en.json': 'vx-extra001' });
    try {
      const cols = conlocaData({ dataSchemas: { settings }, contentRoot: root });
      const stored: StoredEntry[] = [];
      const failure = await load(cols.settings, 'settings', stored).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).toHaveProperty(
        'message',
        expect.stringContaining('[conloca] data collection "settings" holds one entry but has 2: "extra", "main"'),
      );
      expect(stored).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('loads one entry in several locales, and a list collection with several entries', async () => {
    const root = seed({
      'settings/main.en.json': 'vx-main0001',
      'settings/main.de.json': 'vx-main0001',
      'quotes/a.en.json': 'vx-quote001',
      'quotes/b.en.json': 'vx-quote002',
    });
    try {
      const cols = conlocaData({ dataSchemas: { settings, quotes: testimonialPayload }, contentRoot: root });
      expect(await load(cols.settings, 'settings')).toEqual(['vx-main0001/de', 'vx-main0001/en']);
      expect(await load(cols.quotes, 'quotes')).toEqual(['vx-quote001/en', 'vx-quote002/en']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * Compile-time proof that a schema carrying editor hints still types the payload it reads.
 * The bun run ignores this alias; `typecheck-tests` is what enforces it.
 */
type Assert<T extends true> = T;
type IsExactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export type SingleEntryTypeProof = Assert<
  IsExactly<ReturnType<typeof conlocaSingleDataEntry<typeof dataSchemas, 'settings'>>, Testimonial>
>;
