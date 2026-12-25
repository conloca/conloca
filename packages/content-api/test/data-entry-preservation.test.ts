import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createContentWatchHandlers } from '../src/content-watcher.js';
import { FileSystemContentAPI, type FileSystemContentAPIOptions } from '../src/filesystem-content-api.js';
import { createContentAPIRouter } from '../src/middleware.js';
import { VersionLog } from '../src/served-versions.js';
import type { ContentManifest, LocaleUpdateData, LocaleVersion, SitesConfig } from '../src/types.js';
import { withFileLock } from '../src/utils/file-lock.js';
import { VXJSON } from '../src/vxjson.js';
import { must, withTimeout } from './test-helpers.js';
import { testTempDir } from './test-temp-dir.js';

/**
 * Data entries, content/data/<collection>/<name>.<locale>.json, are often written by hand: without an id, dates or
 * type, with keys of the author's own, and longer than the 4 KB the indexer reads of other files. One that has an id
 * gets its dates and type written in as it is read.
 */
const SITES: SitesConfig = {
  sites: { main: { locales: ['en', 'de'], defaultLocale: 'en' } },
  globalLocales: ['en', 'de'],
};
const CREATED = '2024-01-01T00:00:00.000Z';
const MODIFIED = '2024-01-02T00:00:00.000Z';
const STAMPS = { created: CREATED, modified: MODIFIED };

let root: string;
let contentRoot: string;
let lockDir: string;

beforeEach(async () => {
  root = testTempDir('data-preservation');
  contentRoot = join(root, 'content');
  lockDir = join(root, 'locks');
  await put('sites.json', SITES);
});

afterEach(async () => {
  FileSystemContentAPI.clearCaches();
  await rm(root, { recursive: true, force: true });
});

const at = (path: string) => join(contentRoot, path);
const ADA = 'data/authors/ada.en.json';
const ADA_DE = 'data/authors/ada.de.json';

async function put(path: string, content: unknown): Promise<void> {
  await mkdir(dirname(at(path)), { recursive: true });
  const raw = typeof content === 'string' || content instanceof Uint8Array;
  await writeFile(at(path), raw ? content : JSON.stringify(content, null, 2));
}

const text = (path: string) => readFile(at(path), 'utf8');
const json = async (path: string) => JSON.parse(await text(path));

/** A cold start over the content root. */
function open(options: Partial<FileSystemContentAPIOptions> = {}): Promise<FileSystemContentAPI> {
  FileSystemContentAPI.clearCaches();
  return FileSystemContentAPI.create({ contentRoot, lockDir, versionLog: new VersionLog(), ...options });
}

function find(api: FileSystemContentAPI, path: string): { manifest: ContentManifest; version: LocaleVersion } | null {
  for (const manifest of api.listAllContent()) {
    for (const version of Object.values(manifest.locales)) {
      if (version?.sourcePath === at(path)) return { manifest, version };
    }
  }
  return null;
}

/** The index, the cache and every read hold exactly what the file holds. */
async function expectIndexedAsOnDisk(api: FileSystemContentAPI, path: string): Promise<string> {
  const { manifest, version } = must(find(api, path));
  const bytes = await readFile(at(path));
  const disk = JSON.parse(bytes.toString('utf8'));
  const etag = VXJSON.calculateSimpleEtag(bytes);
  expect({ id: manifest.id, type: manifest.type, kind: manifest.kind }).toEqual({
    id: disk.id,
    type: 'json',
    kind: 'data',
  });
  expect(version).toMatchObject({ created: disk.created, modified: disk.modified, meta: disk.meta, etag });
  expect(await api.readFromCache(manifest.id, version.locale)).toEqual({ data: disk.data });
  const read = must(await api.getLocalized(manifest.id, version.locale)).localized;
  expect(read.content).toEqual({ data: disk.data });
  expect(read.etag).toBe(etag);
  return manifest.id;
}

async function save(api: FileSystemContentAPI, id: string, data: LocaleUpdateData, locale = 'en') {
  const { etag } = must(await api.getLocalized(id, locale)).localized;
  return api.updateLocalized({ id, locale, etag, data });
}

const problemsAt = (api: FileSystemContentAPI, path: string) =>
  api
    .getIndexProblems()
    .filter((problem) => problem.path === at(path))
    .map((problem) => problem.reason);

/** Runs `edit` once, in the window between the read a repair is based on and its write. */
function duringRepair(edit: () => Promise<void>): Partial<FileSystemContentAPIOptions> {
  let done = false;
  return {
    testBeforeRepair: async () => {
      if (done) return;
      done = true;
      await edit();
    },
  };
}

const route = async (api: FileSystemContentAPI, locale: string) =>
  (
    await createContentAPIRouter(api).fetch(
      new Request(`http://localhost/data/ada?collection=authors&locale=${locale}`),
    )
  ).status;

const handwritten = {
  $schema: './author.schema.json',
  notes: 'ask Ada before changing',
  publishAt: '2024-03-01T00:00:00.000Z',
  meta: { title: 'Ada', tags: ['math'] },
  data: { name: 'Ada', bio: '', links: [{ url: 'https://example.com', label: '' }], empty: null },
};
const undated = { id: 'ada', ...handwritten };
const complete = { id: 'ada', type: 'json', ...STAMPS, ...handwritten };
const LONG = 'ä'.repeat(4000);

async function expectBothLanguagesServed(api: FileSystemContentAPI): Promise<void> {
  expect([await route(api, 'en'), await route(api, 'de')]).toEqual([200, 200]);
  expect(must(await api.getLocalized('ada', 'en')).localized.content).toEqual({ data: handwritten.data });
  expect(must(await api.getLocalized('ada', 'de')).localized.content).toEqual({ data: handwritten.data });
}

describe('repairing a data entry', () => {
  test('fills created, modified and type and keeps every hand-written key', async () => {
    await put(ADA, undated);
    const api = await open();
    const { created, modified, type, ...kept } = await json(ADA);
    expect(kept).toEqual(undated);
    expect(type).toBe('json');
    expect([created, modified].every((value) => typeof value === 'string' && value !== '')).toBe(true);
    await expectIndexedAsOnDisk(api, ADA);
  });

  test('fills only what is missing', async () => {
    const { modified: _, ...unstamped } = complete;
    await put(ADA, unstamped);
    const api = await open();
    const { modified, ...kept } = await json(ADA);
    expect(kept).toEqual(unstamped);
    expect(typeof modified).toBe('string');
    expect(await expectIndexedAsOnDisk(api, ADA)).toBe('ada');
  });

  test('replaces a blank date and a wrong type, once each, and leaves nested keys of those names', async () => {
    const nested = { id: '', type: 'puck', created: null, list: [{ id: '', type: 'x' }] };
    await put(ADA, {
      data: nested,
      id: 'ada',
      type: 'puck',
      created: null,
      modified: MODIFIED,
      meta: { title: 'Ada' },
    });
    const api = await open();
    const disk = await json(ADA);
    expect(disk.data).toEqual(nested);
    expect(disk).toMatchObject({ type: 'json', modified: MODIFIED, meta: { title: 'Ada' } });
    expect((await text(ADA)).match(/^ {2}"(id|type|created|modified)"/gm)).toHaveLength(4);
    await expectIndexedAsOnDisk(api, ADA);
  });

  test('keeps numbers, escapes, line ends and a byte order mark as written', async () => {
    const lines = ['{', '  "id": "ada", "meta": { "title": "A\\u0064a \\"}{\\"" },'];
    lines.push('  "data": { "ratio": 0.1234567890123456789012, "price": 1.0, "10": 1, "2": 2 }', '}', '');
    await put(ADA, `\uFEFF${lines.join('\r\n')}`);
    const api = await open();
    const after = await text(ADA);
    expect(after.startsWith('\uFEFF{')).toBe(true);
    for (const line of lines.slice(1, 3)) expect(after).toContain(`${line}\r\n`);
    expect(JSON.parse(after.slice(1))).toMatchObject({ type: 'json', data: { price: 1 } });
    expect(must(find(api, ADA)).manifest.id).toBe('ada');
  });

  test('repairs a file once: the next start changes nothing', async () => {
    await put(ADA, undated);
    await open();
    const repaired = await text(ADA);
    const api = await open();
    expect(await text(ADA)).toBe(repaired);
    expect(JSON.parse(repaired).data).toEqual(handwritten.data);
    await expectIndexedAsOnDisk(api, ADA);
  });

  test('repairs a file whose fields sit at the root, without data', async () => {
    const source = { id: 'ada', name: 'Ada', born: 1815 };
    await put(ADA, source);
    const api = await open();
    expect(await json(ADA)).toMatchObject({ ...source, type: 'json' });
    expect(must(find(api, ADA)).manifest.id).toBe('ada');
  });

  for (const [label, source] of [
    ['a hand-written file', JSON.stringify(handwritten, null, 2)],
    ['a file with a blank id', '{"id":"","data":{"name":"Ada"}}'],
    ['a file whose fields sit at the root, without data', '{"name":"Ada","born":1815}'],
    ['an empty object', '{ }'],
  ]) {
    test(`leaves ${label} as written: without an id it is served under the one its path gives`, async () => {
      await put(ADA, source);
      const api = await open();
      const { manifest } = must(find(api, ADA));
      expect(manifest.id).toMatch(/^vx-[\w-]{8}$/);
      const { content } = must(await api.getLocalized(manifest.id, 'en')).localized;
      expect(content).toEqual({ data: JSON.parse(source).data ?? {} });
      expect(await text(ADA)).toBe(source);
    });
  }

  test('repairs a file the watcher reports', async () => {
    const api = await open();
    await put(ADA, undated);
    await createContentWatchHandlers(api, { contentRoot }, { send: () => {} }).onAdd(at(ADA));
    expect(await json(ADA)).toMatchObject(handwritten);
    await expectIndexedAsOnDisk(api, ADA);
  });
});

test('repairs a file with a million escapes and deep nesting', async () => {
  const source = {
    id: 'ada',
    meta: { title: 'Ada' },
    data: { text: '"{\n'.repeat(500_000), deep: JSON.parse('['.repeat(2000) + ']'.repeat(2000)) },
  };
  await put(ADA, JSON.stringify(source));
  const api = await open();
  const disk = await json(ADA);
  expect(disk.data.text === source.data.text).toBe(true);
  expect(JSON.stringify(disk.data.deep)).toBe(JSON.stringify(source.data.deep));
  expect(must(find(api, ADA)).manifest.id).toBe(disk.id);
});

describe('a data file is known by its path', () => {
  const { type: _type, ...untyped } = complete;

  test('reads a file without a type as its data', async () => {
    await put(ADA, untyped);
    const api = await open();
    expect(must(await api.getLocalized('ada', 'en')).localized.content).toEqual({ data: handwritten.data });
    expect(must(await api.getContent('ada')).locales.en.content).toEqual({ data: handwritten.data });
    expect(await json(ADA)).toEqual(untyped);
  });

  test('a metadata save on a file without a type keeps its data and every other key', async () => {
    await put(ADA, untyped);
    const api = await open();
    expect((await save(api, 'ada', { meta: { title: 'Ada L.' } })).success).toBe(true);
    const { modified: _, ...disk } = await json(ADA);
    const { modified: __, ...expected } = complete;
    expect(disk).toEqual({ ...expected, meta: { ...handwritten.meta, title: 'Ada L.' } });
    await expectIndexedAsOnDisk(api, ADA);
  });

  test('a save on a complete file keeps the keys Conloca does not know', async () => {
    await put(ADA, complete);
    const api = await open();
    expect((await save(api, 'ada', { content: { data: { name: 'Ada L.' } } })).success).toBe(true);
    expect(await json(ADA)).toMatchObject({ $schema: handwritten.$schema, notes: handwritten.notes });
    expect((await json(ADA)).data).toEqual({ name: 'Ada L.' });
  });

  test('a key named content is neither the data nor a reason to rewrite the file', async () => {
    const source = { ...untyped, content: { mine: true }, last: 1 };
    await put(ADA, source);
    const api = await open();
    expect(must(await api.getLocalized('ada', 'en')).localized.content).toEqual({ data: handwritten.data });
    expect(await json(ADA)).toEqual(source);
    expect((await save(api, 'ada', { meta: { title: 'Ada L.' } })).success).toBe(true);
    expect(await json(ADA)).toMatchObject({ data: handwritten.data, content: { mine: true }, last: 1 });
  });

  test('an overwritten version without a type is offered back with its data', async () => {
    await put(ADA, complete);
    const edited = { ...untyped, data: { name: 'typed by hand' } };
    const api = await open({ testBeforeFinalLink: () => put(ADA, edited) });
    expect((await save(api, 'ada', { meta: { title: 'Saved' } })).success).toBe(true);
    const [{ etag }] = must(must(await api.getLocalized('ada', 'en', { editor: true })).clobbered);
    expect(must(await api.getClobbered('ada', 'en', etag)).saved.content).toEqual({ data: edited.data });
  });

  test('a stale metadata save merges with a hand edit that dropped the type', async () => {
    await put(ADA, complete);
    const api = await open();
    const { etag } = must(await api.getLocalized('ada', 'en')).localized;
    const { type: _, ...edited } = { ...complete, data: { ...handwritten.data, name: 'by hand' }, notes: 'new' };
    await put(ADA, edited);
    const result = await api.updateLocalized({ id: 'ada', locale: 'en', etag, data: { meta: { title: 'Saved' } } });
    expect(result.success).toBe(true);
    expect(await json(ADA)).toMatchObject({ data: edited.data, notes: 'new', meta: { title: 'Saved' } });
  });
});

describe('entries above 4 KB', () => {
  const long = { ...complete, data: { ...handwritten.data, bio: LONG } };
  for (const end of ['', '\n']) {
    test(`reads a long complete file ending in ${JSON.stringify(end)} whole`, async () => {
      const source = JSON.stringify(long, null, 2) + end;
      await put(ADA, source);
      const api = await open();
      await expectIndexedAsOnDisk(api, ADA);
      expect(api.getIndexProblems()).toEqual([]);
      expect(await text(ADA)).toBe(source);
      expect((await save(api, 'ada', { meta: { title: 'Ada L.' } })).success).toBe(true);
      expect((await json(ADA)).data).toEqual(long.data);
    });

    test(`reads a file of exactly 4096 bytes ending in ${JSON.stringify(end)}`, async () => {
      const bare = JSON.stringify({ ...complete, data: { bio: '' } }) + end;
      const source = bare.replace('"bio":""', `"bio":"${'x'.repeat(4096 - bare.length)}"`);
      expect(source).toHaveLength(4096);
      await put(ADA, source);
      await expectIndexedAsOnDisk(await open(), ADA);
    });
  }

  test('repairs a long file and keeps its data', async () => {
    const source = { ...undated, data: { ...handwritten.data, bio: LONG } };
    await put(ADA, source);
    const api = await open();
    expect(await json(ADA)).toMatchObject(source);
    await expectIndexedAsOnDisk(api, ADA);
  });
});

describe('JSON under data that is not an entry stays as written, and the entry beside it is repaired', () => {
  const BOB = 'data/authors/bob.en.json';
  for (const [place, path] of [
    ['a schema', 'data/authors/author.schema.json'],
    ['a file with no language in its name', 'data/authors/ada.json'],
    ['a file in a deeper folder', 'data/authors/archive/ada.en.json'],
    ['a file directly in data', 'data/ada.en.json'],
  ]) {
    for (const [size, filler] of [
      ['below', ''],
      ['above', LONG],
    ]) {
      for (const [kind, source] of [
        ['no id', { type: 'object', description: filler, properties: { id: { type: 'string' } } }],
        ['an id and dates', { ...complete, data: { bio: filler } }],
      ] as const) {
        test(`${place} ${size} 4 KB with ${kind}`, async () => {
          const entry = { ...undated, data: { ...handwritten.data, bio: filler } };
          await put(path, source);
          await put(BOB, entry);
          const before = await text(path);

          const first = await open();
          expect(await text(path)).toBe(before);
          expect(problemsAt(first, path)).toEqual(['unsupported-locale-path']);
          const repaired = await text(BOB);
          expect(JSON.parse(repaired)).toMatchObject(entry);
          const id = await expectIndexedAsOnDisk(first, BOB);

          const api = await open();
          await api.reindex();
          expect(await text(path)).toBe(before);
          expect(await text(BOB)).toBe(repaired);

          expect((await save(api, id, { meta: { title: 'Bob' } })).success).toBe(true);
          expect(await text(path)).toBe(before);
          expect(await expectIndexedAsOnDisk(api, BOB)).toBe(id);
          expect(Array.from(api.listAllContent(), (manifest) => manifest.id)).toEqual([id]);
        });
      }
    }
  }
});

describe('a .vxjson file under data', () => {
  const { id: _id, ...withoutId } = complete;
  const { modified: _modified, ...withoutModified } = complete;
  for (const [label, path, source] of [
    ['with no id or dates', 'data/authors/ada.en.vxjson', { meta: handwritten.meta, data: handwritten.data }],
    ['with dates but no id', 'data/authors/ada.en.vxjson', withoutId],
    ['with an id but no modified date', 'data/authors/ada.en.vxjson', withoutModified],
    [
      'with content before its data',
      'data/authors/ada.en.vxjson',
      { ...STAMPS, id: 'ada', content: {}, data: { a: 1 } },
    ],
    ['with no language in its name', 'data/authors/ada.vxjson', handwritten],
    ['directly in data', 'data/ada.en.vxjson', handwritten],
  ] as const) {
    test(`${label} is reported and stays as written, and the entry beside it is repaired`, async () => {
      const BOB = 'data/authors/bob.en.json';
      await put(path, source);
      await put(BOB, { id: 'bob', ...handwritten });
      const before = await text(path);

      const api = await open();
      expect(await text(path)).toBe(before);
      expect(problemsAt(api, path)).toEqual(['unsupported-locale-path']);
      const id = await expectIndexedAsOnDisk(api, BOB);
      expect(Array.from(api.listAllContent(), (manifest) => manifest.id)).toEqual([id]);

      await api.reindex();
      expect(await text(path)).toBe(before);
    });
  }

  test('that needs no repair is still read as its data', async () => {
    const path = 'data/authors/ada.en.vxjson';
    await put(path, complete);
    const before = await text(path);
    const api = await open();
    expect(must(await api.getLocalized('ada', 'en')).localized.content).toEqual({ data: handwritten.data });
    expect(await text(path)).toBe(before);
    expect(problemsAt(api, path)).toEqual([]);
  });
});

describe('a file that is not a JSON object is refused and never rewritten', () => {
  const whole = JSON.stringify({ ...handwritten, data: { bio: LONG } });
  const broken: [label: string, source: string | Uint8Array][] = [
    ['a missing brace', '{"meta":{"title":"Ada"},"data":{"name":"Ada"}'],
    ['a trailing comma', '{"meta":{"title":"Ada"},"data":{"name":"Ada",}}'],
    ['a long file cut off', whole.slice(0, 3000)],
    ['a long file cut off after a brace', `${whole.slice(0, 3000)}"}`],
    ['text after 4 KB of valid JSON', `${JSON.stringify(complete)}${' '.repeat(5000)}oops`],
    ['an empty file', ''],
    ['an array', '[{"name":"Ada"}]'],
    ['a string', '"Ada"'],
    ['a number', '42'],
    ['null', 'null'],
  ];
  for (const [label, source] of broken) {
    test(`at startup: ${label}`, async () => {
      await put(ADA, source);
      const api = await open();
      expect(await text(ADA)).toBe(String(source));
      expect(find(api, ADA)).toBeNull();
      expect(problemsAt(api, ADA)).toEqual(['malformed-json']);
    });

    test(`after it was indexed: ${label}`, async () => {
      await put(ADA, complete);
      await put(ADA_DE, { ...complete, data: { name: 'Ada (de)' } });
      const api = await open();
      const { etag } = must(await api.getLocalized('ada', 'en')).localized;
      await put(ADA, source);
      expect(await api.getLocalized('ada', 'en')).toBeNull();
      const update = await api.updateLocalized({ id: 'ada', locale: 'en', etag, data: { meta: { title: 'X' } } });
      expect(update.success).toBe(false);
      expect(await text(ADA)).toBe(String(source));
      expect(must(await api.getLocalized('ada', 'de')).localized.content.data).toEqual({ name: 'Ada (de)' });
    });
  }

  test('a raw read never serves a cut-off file', async () => {
    await put(ADA, complete);
    const api = await open();
    await put(ADA, JSON.stringify(complete).slice(0, -20));
    expect(await api.getContentAsBuffer('ada', 'en').catch((error) => error)).toBeInstanceOf(Error);
  });

  test('a repair leaves a file that is not UTF-8 as it is', async () => {
    const source = Buffer.from(JSON.stringify({ ...handwritten, data: { name: 'Müller' } }), 'latin1');
    await put(ADA, source);
    await open();
    expect((await readFile(at(ADA))).equals(source)).toBe(true);
  });

  test('a save refuses a file that is not UTF-8, which stays readable', async () => {
    const source = Buffer.from(JSON.stringify({ ...complete, data: { name: 'Müller' } }), 'latin1');
    await put(ADA, source);
    const api = await open();
    expect(await api.getLocalized('ada', 'en')).not.toBeNull();
    expect((await save(api, 'ada', { meta: { title: 'X' } })).success).toBe(false);
    expect((await readFile(at(ADA))).equals(source)).toBe(true);
  });
});

describe('a repair that was not written is not taken for saved', () => {
  test('a complete edit made during the repair stays and is what the index holds', async () => {
    await put(ADA, undated);
    const edit = { ...complete, id: 'by-hand', data: { name: 'edited' } };
    const api = await open(duringRepair(() => put(ADA, edit)));
    expect(await json(ADA)).toEqual(edit);
    expect(await expectIndexedAsOnDisk(api, ADA)).toBe('by-hand');
  });

  test('an edit without an id made during the repair stays and is served', async () => {
    await put(ADA, undated);
    const edit = { ...handwritten, data: { name: 'edited' } };
    const api = await open(duringRepair(() => put(ADA, edit)));
    expect(await json(ADA)).toEqual(edit);
    const { manifest } = must(find(api, ADA));
    expect(must(await api.getLocalized(manifest.id, 'en')).localized.content).toEqual({ data: edit.data });
    expect(await api.readFromCache(manifest.id, 'en')).toEqual({ data: edit.data });
  });

  test('an edit cut off during the repair stays and is reported', async () => {
    await put(ADA, undated);
    const api = await open(duringRepair(() => put(ADA, '{"data":{"name":"edi')));
    expect(await text(ADA)).toBe('{"data":{"name":"edi');
    expect(find(api, ADA)).toBeNull();
    expect(problemsAt(api, ADA)).toEqual(['malformed-json']);
  });

  test('a file deleted during the repair stays deleted and is not indexed', async () => {
    await put(ADA, undated);
    const api = await open(duringRepair(() => rm(at(ADA))));
    expect(await text(ADA).catch((error) => error)).toBeInstanceOf(Error);
    expect(find(api, ADA)).toBeNull();
  });

  test('a file another writer has locked is served from disk, and the next save stores its id', async () => {
    await put(ADA, handwritten);
    const api = await withFileLock(at(ADA), () => withTimeout(open(), 'opening'), { lockDir });
    expect(await json(ADA)).toEqual(handwritten);
    const { manifest, version } = must(find(api, ADA));
    const read = must(await api.getLocalized(manifest.id, 'en')).localized;
    expect(read.content).toEqual({ data: handwritten.data });
    expect(version.etag).toBe(read.etag);
    expect((await save(api, manifest.id, { meta: { title: 'Ada L.' } })).success).toBe(true);
    const disk = await json(ADA);
    expect(disk).toMatchObject({ id: manifest.id, type: 'json', data: handwritten.data, notes: handwritten.notes });
    expect(disk.created).toBe(version.created);
    expect(await expectIndexedAsOnDisk(await open(), ADA)).toBe(manifest.id);
  });

  test('two dev servers starting at once leave one whole repaired file', async () => {
    await put(ADA, undated);
    let other: FileSystemContentAPI | undefined;
    const api = await open(
      duringRepair(async () => {
        other = await open();
      }),
    );
    expect(await json(ADA)).toMatchObject(handwritten);
    const id = await expectIndexedAsOnDisk(api, ADA);
    expect(await expectIndexedAsOnDisk(must(other), ADA)).toBe(id);
  });
});

test('two starts sharing one index both serve the data that is on disk', async () => {
  await put(ADA, undated);
  FileSystemContentAPI.clearCaches();
  const options = { contentRoot, lockDir, versionLog: new VersionLog() };
  const [api] = await Promise.all([FileSystemContentAPI.create(options), FileSystemContentAPI.create(options)]);
  const disk = await json(ADA);
  expect(disk).toMatchObject(handwritten);
  const ids = Array.from(api.listAllContent(), ({ id }) => id);
  expect(ids).toContain(disk.id);
  const served = await Array.fromAsync(ids, async (id) => must(await api.getLocalized(id, 'en')).localized.content);
  expect(served).toEqual(ids.map(() => ({ data: handwritten.data })));
});

describe('what stays as it was', () => {
  test('a complete entry is not rewritten', async () => {
    const source = JSON.stringify(complete);
    await put(ADA, source);
    const api = await open();
    expect(await text(ADA)).toBe(source);
    await expectIndexedAsOnDisk(api, ADA);
  });

  test('the languages of an entry stay one entry, and one bad language does not hide the other', async () => {
    const german = { ...complete, data: { name: 'Ada (de)' } };
    await put(ADA, complete);
    await put(ADA_DE, german);
    const api = await open();
    expect(new Set(Object.keys(must(find(api, ADA)).manifest.locales))).toEqual(new Set(['de', 'en']));
    await expectIndexedAsOnDisk(api, ADA);
    await expectIndexedAsOnDisk(api, ADA_DE);
    await put(ADA, '{');
    expect(must((await open()).data.getByName('authors', 'ada', 'de')).id).toBe('ada');
  });

  test('a page is repaired as before, content last', async () => {
    await put('main/pages/about.en.vxjson', {
      content: { puckData: { root: {} } },
      id: 'about',
      type: 'puck',
      created: CREATED,
      extra: 1,
      meta: { title: 'About' },
    });
    const api = await open();
    const disk = await json('main/pages/about.en.vxjson');
    expect(Object.keys(disk)).toEqual(['created', 'id', 'meta', 'modified', 'type', 'content']);
    expect(must(await api.getLocalized('about', 'en')).localized).toMatchObject({
      modified: disk.modified,
      content: { puckData: { root: {} } },
    });
  });

  test('a page edited during its repair keeps the edit', async () => {
    const page = { id: 'about', type: 'puck', created: CREATED, meta: { title: 'About' }, content: {} };
    await put('main/pages/about.en.vxjson', page);
    const edit = { ...page, modified: MODIFIED, meta: { title: 'Edited' } };
    await open(duringRepair(() => put('main/pages/about.en.vxjson', edit)));
    expect(await json('main/pages/about.en.vxjson')).toEqual(edit);
  });

  test('a .vxjson fragment that calls itself json is still read as its data', async () => {
    const path = 'fragments/general/box.en.vxjson';
    await put(path, { id: 'box', type: 'json', ...STAMPS, meta: { title: 'Box' }, data: { size: 1 } });
    const api = await open();
    expect(must(await api.getLocalized('box', 'en')).localized.content).toEqual({ data: { size: 1 } });
  });

  test('an MDX fragment is repaired as before', async () => {
    const path = 'fragments/general/hero.en.mdx';
    await put(path, '---\nid: hero\ntitle: Hero\nnote: 1.0\n---\n\nBody text\n');
    const api = await open();
    const after = await text(path);
    expect(after).toMatch(/^---\nid: hero\ntitle: Hero\nnote: 1\.0\ncreated: .+\nmodified: .+\n---\n\nBody text\n$/);
    const { manifest } = must(find(api, path));
    expect(must(await api.getLocalized(manifest.id, 'en')).localized.content.mdx).toBe('Body text\n');
  });
});

describe('translations, deletions and locks', () => {
  test('every translation still answers after one of them was repaired, before and after a restart', async () => {
    const { modified: _, ...unstamped } = complete;
    await put(ADA, unstamped);
    await put(ADA_DE, complete);
    const first = await open();
    const restarted = await open();
    await expectBothLanguagesServed(first);
    await expectBothLanguagesServed(restarted);
  });

  test('a file that reads as JSON only up to its 4096th byte is not served', async () => {
    await put(ADA, `${JSON.stringify(complete)}${' '.repeat(5000)}{"cut`);
    const api = await open();
    expect(await api.getLocalized('ada', 'en')).toBeNull();
    expect(await route(api, 'en')).toBe(404);
  });

  for (const [label, source] of [
    ['hand-written', handwritten],
    ['long', { ...complete, data: { bio: LONG } }],
  ] as const) {
    test(`deleting a ${label} file is announced and leaves the other language`, async () => {
      await put(ADA, source);
      const id = must(find(await open(), ADA)).manifest.id;
      await put(ADA_DE, { ...complete, id });
      const api = await open();
      const sent: unknown[] = [];
      const watcher = createContentWatchHandlers(api, { contentRoot }, { send: ({ data }) => void sent.push(data) });
      await rm(at(ADA));
      await watcher.onUnlink(at(ADA));
      expect(sent).toEqual([{ action: 'delete', id, locale: 'en', kind: 'data' }]);
      expect(await api.getLocalized(id, 'en')).toBeNull();
      expect(must(await api.getLocalized(id, 'de')).localized.content).toEqual({ data: handwritten.data });
      expect([await route(api, 'en'), await route(api, 'de')]).toEqual([404, 200]);
    });
  }

  test('a file deleted while the watcher repairs it is still announced as deleted', async () => {
    await put(ADA, complete);
    const api = await open(duringRepair(() => rm(at(ADA))));
    const deleted: unknown[] = [];
    const watcher = createContentWatchHandlers(
      api,
      { contentRoot },
      { send: ({ data }) => void (data.action === 'delete' && deleted.push(data)) },
    );
    const { modified: _, ...unstamped } = complete;
    await put(ADA, unstamped);
    await watcher.onChange(at(ADA));
    await watcher.onUnlink(at(ADA));
    expect(deleted).toEqual([{ action: 'delete', id: 'ada', locale: 'en', kind: 'data' }]);
    expect(find(api, ADA)).toBeNull();
    expect(await route(api, 'en')).toBe(404);
  });

  test('a start and a read do not wait for another file someone else has locked', async () => {
    await put('data/authors/bob.en.json', { meta: { title: 'Bob' }, data: { name: 'Bob' } });
    await put(ADA, complete);
    await withFileLock(
      at('data/authors/bob.en.json'),
      async () => {
        const api = await withTimeout(open(), 'opening');
        const read = await withTimeout(api.getLocalized('ada', 'en'), 'reading');
        expect(must(read).localized.content).toEqual({ data: handwritten.data });
      },
      { lockDir },
    );
  });
});
