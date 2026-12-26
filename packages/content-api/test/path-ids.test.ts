import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createContentWatchHandlers } from '../src/content-watcher.js';
import { FileSystemContentAPI } from '../src/filesystem-content-api.js';
import { parseContentHeader } from '../src/header-parser.js';
import type { ContentData, SitesConfig } from '../src/types.js';
import { must } from './test-helpers.js';
import { testTempDir } from './test-temp-dir.js';

/**
 * A file that declares no id is named by its path, by the same rule in local mode as in every reader built on
 * parseContentHeader. Reading never writes the id into the file; a save does.
 */
const SITES: SitesConfig = {
  sites: { main: { locales: ['en', 'de'], defaultLocale: 'en' } },
  globalLocales: ['en', 'de'],
};

let root: string;
let contentRoot: string;
let docsRoot: string;

beforeEach(async () => {
  root = testTempDir('path-ids');
  contentRoot = join(root, 'content');
  docsRoot = join(root, 'docs');
  await mkdir(docsRoot, { recursive: true });
  await put('sites.json', JSON.stringify(SITES));
});

afterEach(async () => {
  FileSystemContentAPI.clearCaches();
  await rm(root, { recursive: true, force: true });
});

const at = (path: string) => join(contentRoot, path);
const text = (path: string) => readFile(at(path), 'utf8');

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), content);
}

/** A cold start over the content root and the docs folder. */
function open(): Promise<FileSystemContentAPI> {
  FileSystemContentAPI.clearCaches();
  return FileSystemContentAPI.create({
    contentRoot,
    mdxPagesRoot: docsRoot,
    mdxPagesSite: 'main',
    lockDir: join(root, 'locks'),
    validateDocumentMdx: async () => undefined,
  });
}

/** The id parseContentHeader gives the file at `layoutPath`, from its first `read` bytes when that is given. */
function layoutId(layoutPath: string, content: string, read?: number): string {
  const bytes = new TextEncoder().encode(content);
  const header = bytes.subarray(0, read);
  const complete = header.byteLength === bytes.byteLength;
  const parsed = parseContentHeader({ path: layoutPath, header, size: bytes.byteLength, complete });
  if (!parsed.ok) throw new Error(`not parsed: ${layoutPath}`);
  return parsed.manifest.id;
}

/** An MDX page with its dates, declaring `id` when it is given. */
function page(id: string | null, title: string): string {
  const date = "'2024-01-01T00:00:00.000Z'";
  return `---\ntitle: ${title}\n${id ? `id: ${id}\n` : ''}created: ${date}\nmodified: ${date}\n---\n\nBody.\n`;
}

interface Claims {
  held: string[];
  refused: string[];
}

/** Which file holds each id and language, and which files are refused for an id another file holds. */
function claims(api: FileSystemContentAPI): Claims {
  const held = Array.from(api.listAllContent()).flatMap(({ id, locales }) =>
    Object.values(locales).flatMap((version) =>
      version ? [`${id} ${version.locale} ${version.sourcePath?.slice(contentRoot.length + 1)}`] : [],
    ),
  );
  const refused = api
    .getIndexProblems()
    .filter(({ reason }) => reason === 'duplicate-id')
    .map(({ path }) => path.slice(contentRoot.length + 1));
  // oxlint-disable-next-line unicorn/no-array-sort -- the target lib predates toSorted; these sort fresh local arrays.
  return { held: held.sort(), refused: refused.sort() };
}

const watch = (api: FileSystemContentAPI) => createContentWatchHandlers(api, { contentRoot }, { send: () => {} });

/** Each kind of content file without an id: where local mode keeps it and its path in the content layout. */
const KINDS: { kind: string; path: string; layoutPath: string; content: string; edit: ContentData }[] = [
  {
    kind: 'an MDX page',
    path: 'content/main/pages/guide/start.en.mdx',
    layoutPath: 'main/pages/guide/start.en.mdx',
    content: '---\ntitle: Start\n---\n\nBody.\n',
    edit: { mdx: 'Edited text.\n' },
  },
  {
    kind: 'a docs page',
    path: 'docs/guide/index.mdx',
    layoutPath: 'main/pages/guide/index.en.mdx',
    content: '---\ntitle: Guide\n---\n\nBody.\n',
    edit: { mdx: 'Edited text.\n' },
  },
  {
    kind: 'a visual page',
    path: 'content/main/pages/home.en.vxjson',
    layoutPath: 'main/pages/home.en.vxjson',
    content: '{"type":"puck","meta":{"title":"Home"},"content":{"puckData":{"root":{}}}}',
    edit: { puckData: { content: [], root: { props: { title: 'Edited text.' } } } },
  },
  {
    kind: 'an MDX fragment',
    path: 'content/fragments/blocks/hero.en.mdx',
    layoutPath: 'fragments/blocks/hero.en.mdx',
    content: '---\ntitle: Hero\n---\n\nBody.\n',
    edit: { mdx: 'Edited text.\n' },
  },
  {
    kind: 'a visual fragment',
    path: 'content/fragments/blocks/box.en.vxjson',
    layoutPath: 'fragments/blocks/box.en.vxjson',
    content: '{"type":"puck","meta":{"title":"Box"},"content":{"puckData":{"root":{}}}}',
    edit: { puckData: { content: [], root: { props: { title: 'Edited text.' } } } },
  },
  {
    kind: 'a data entry',
    path: 'content/data/authors/ada.en.json',
    layoutPath: 'data/authors/ada.en.json',
    content: '{"meta":{"title":"Ada"},"data":{"name":"Ada"}}',
    edit: { data: { name: 'Edited text.' } },
  },
];

const PLACE = 'main/pages/a.en.mdx';
const MOVED = 'main/pages/b.en.mdx';
/** The id the path of {@link PLACE} gives: a page saved there and then moved to {@link MOVED} declares it. */
const PATH_ID = 'vx-Byv4csqT';

describe('a file without an id', () => {
  for (const { kind, path, layoutPath, content, edit } of KINDS) {
    test(`${kind} has the id of its place in the content layout, and only a save writes it`, async () => {
      const file = join(root, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
      const id = layoutId(layoutPath, content);
      expect(id).toMatch(/^vx-[\w-]{8}$/);

      const api = await open();
      expect(Array.from(api.listAllContent(), (manifest) => manifest.id)).toEqual([id]);
      const { etag } = must(await api.getLocalized(id, 'en')).localized;
      await api.reindex([file]);
      await api.reindex();
      expect(await readFile(file, 'utf8')).toBe(content);

      expect((await api.updateLocalized({ id, locale: 'en', etag, data: { content: edit } })).success).toBe(true);
      const saved = await readFile(file, 'utf8');
      expect(saved).toContain('Edited text.');
      // The file declares the id now, so it keeps it at another place.
      expect(layoutId(layoutPath.replace('.en.', '-moved.en.'), saved)).toBe(id);
      const read = must(await (await open()).getLocalized(id, 'en')).localized;
      expect(read.content).toEqual(edit);
      expect(saved).toContain(read.created);
      expect(Date.parse(read.created)).toBeGreaterThan(0);
    });
  }

  test('a save that changes nothing leaves the file as it is and answers with a real date', async () => {
    const [{ path, layoutPath, content }] = KINDS;
    await put(layoutPath, content);
    const api = await open();
    const id = layoutId(layoutPath, content);
    const { etag } = must(await api.getLocalized(id, 'en')).localized;
    const result = await api.updateLocalized({ id, locale: 'en', etag, data: { content: { mdx: 'Body.\n' } } });
    expect(result.modified?.getTime()).toBeGreaterThan(0);
    expect(await readFile(join(root, path), 'utf8')).toBe(content);
  });

  test('longer than the part the index reads, it has the same id; one written after the content still counts', async () => {
    const content = `"content":{"puckData":{"root":{"props":{"title":"${'x'.repeat(5000)}"}}}}`;
    const long = `{"type":"puck","meta":{"title":"Long"},${content}}\n`;
    await put('main/pages/long.en.vxjson', long);
    await put('main/pages/late.en.vxjson', `{"type":"puck","meta":{"title":"Late"},${content},"id":"late"}\n`);
    const id = layoutId('main/pages/long.en.vxjson', long, 4096);
    expect(id).toMatch(/^vx-[\w-]{8}$/);
    const api = await open();
    expect(new Set(Array.from(api.listAllContent(), (manifest) => manifest.id))).toEqual(new Set([id, 'late']));
    expect(await text('main/pages/long.en.vxjson')).toBe(long);
  });

  test('its languages are one entry, and the id follows a move made in the editor', async () => {
    await put(PLACE, page(null, 'English'));
    await put('main/pages/a.de.mdx', page(null, 'German'));
    const api = await open();
    const german = `${PATH_ID} de main/pages/a.de.mdx`;
    expect(claims(api).held).toEqual([german, `${PATH_ID} en ${PLACE}`]);
    const { etag } = must(await api.getLocalized(PATH_ID, 'en')).localized;
    const moved = await api.updateLocalized({ id: PATH_ID, locale: 'en', etag, data: { pathname: '/b' } });
    expect(moved.success).toBe(true);
    expect(await text(MOVED)).toContain(`\nid: ${PATH_ID}\n`);
    expect(await text(MOVED)).toEndWith('---\n\nBody.\n');
    expect(claims(await open()).held).toEqual([german, `${PATH_ID} en ${MOVED}`]);
  });

  for (const order of ['new file first', 'old file first']) {
    const renameOnDisk = async (api: FileSystemContentAPI, from: string, to: string) => {
      await rename(at(from), at(to));
      const { onAdd, onUnlink } = watch(api);
      if (order === 'new file first') await onAdd(at(to));
      await onUnlink(at(from));
      if (order === 'old file first') await onAdd(at(to));
    };

    test(`renamed on disk to another language, it is the same page in that language, ${order}`, async () => {
      const french = 'main/pages/a.fr.mdx';
      await put('sites.json', JSON.stringify({ sites: { main: { locales: ['en', 'fr'], defaultLocale: 'en' } } }));
      await put(PLACE, page(null, 'Text'));
      const api = await open();
      await renameOnDisk(api, PLACE, french);
      expect(claims(api)).toEqual({ held: [`${PATH_ID} fr ${french}`], refused: [] });
      expect(must(await api.getLocalized(PATH_ID, 'fr')).localized.content).toEqual({ mdx: 'Body.\n' });
      expect(claims(await open())).toEqual(claims(api));
      expect(await text(french)).toBe(page(null, 'Text'));
    });

    test(`one language renamed on disk leaves the other language its id, ${order}`, async () => {
      const german = 'main/pages/a.de.mdx';
      await put(PLACE, page(null, 'English'));
      await put(german, page(null, 'German'));
      const api = await open();
      await renameOnDisk(api, PLACE, MOVED);
      const newId = layoutId(MOVED, page(null, 'English'));
      const { held, refused } = claims(api);
      expect(new Set(held)).toEqual(new Set([`${PATH_ID} de ${german}`, `${newId} en ${MOVED}`]));
      expect(refused).toEqual([]);
      expect(claims(await open())).toEqual(claims(api));
    });
  }
});

describe('a file that declares an id keeps it from one whose path gives the same id', () => {
  const declared = { held: [`${PATH_ID} en ${MOVED}`], refused: [PLACE] };

  for (const [order, files] of [
    ['the newcomer first', [PLACE, MOVED]],
    ['the saved page first', [MOVED, PLACE]],
  ] as const) {
    test(`reported one by one, ${order}, and at the next start`, async () => {
      const api = await open();
      for (const path of files) {
        // oxlint-disable-next-line no-await-in-loop -- the files arrive one after the other.
        await put(path, page(path === MOVED ? PATH_ID : null, path));
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await watch(api).onAdd(at(path));
      }
      expect(claims(api)).toEqual(declared);
      expect(claims(await open())).toEqual(declared);
    });
  }

  test('found by one scan', async () => {
    const api = await open();
    await put(PLACE, page(null, 'Newcomer'));
    await put(MOVED, page(PATH_ID, 'Saved'));
    await api.reindex();
    expect(claims(api)).toEqual(declared);
  });

  test('a page that starts to declare the id takes it, and one that stops gives it back', async () => {
    await put(PLACE, page(null, 'Newcomer'));
    await put(MOVED, page('saved', 'Saved'));
    const api = await open();
    await put(MOVED, page(PATH_ID, 'Saved'));
    await watch(api).onChange(at(MOVED));
    expect(claims(api)).toEqual(declared);

    await put(MOVED, page('saved', 'Saved'));
    await watch(api).onChange(at(MOVED));
    const both = { held: [`saved en ${MOVED}`, `${PATH_ID} en ${PLACE}`], refused: [] };
    expect(claims(api)).toEqual(both);
    expect(claims(await open())).toEqual(both);
  });

  test('deleting the page that declares it hands it to the file whose path gives it', async () => {
    await put(PLACE, page(null, 'Newcomer'));
    await put(MOVED, page(PATH_ID, 'Saved'));
    const api = await open();
    await rm(at(MOVED));
    await watch(api).onUnlink(at(MOVED));
    expect(claims(api)).toEqual({ held: [`${PATH_ID} en ${PLACE}`], refused: [] });
    expect(must(await api.getLocalized(PATH_ID, 'en')).localized.meta.title).toBe('Newcomer');
  });

  test('a refused file that is deleted is no longer reported', async () => {
    await put(PLACE, page(null, 'Newcomer'));
    await put(MOVED, page(PATH_ID, 'Saved'));
    const api = await open();
    await rm(at(PLACE));
    await watch(api).onUnlink(at(PLACE));
    expect(claims(api).held).toEqual(declared.held);
    expect(api.getIndexProblems()).toEqual([]);
  });

  test('a file given an id by hand is one page under that id, not two', async () => {
    await put(PLACE, page(null, 'Page'));
    const api = await open();
    await put(PLACE, page('by-hand', 'Page'));
    await watch(api).onChange(at(PLACE));
    expect(claims(api)).toEqual({ held: [`by-hand en ${PLACE}`], refused: [] });
  });

  test('a saved page renamed on disk stays the same page', async () => {
    await put(PLACE, page(PATH_ID, 'Saved'));
    const api = await open();
    await rename(at(PLACE), at(MOVED));
    await watch(api).onAdd(at(MOVED));
    await watch(api).onUnlink(at(PLACE));
    expect(claims(api)).toEqual({ held: declared.held, refused: [] });
  });

  test('a second file declaring a held id is still the one refused', async () => {
    await put(MOVED, page('saved', 'Saved'));
    const api = await open();
    await put(PLACE, page('saved', 'Copy'));
    await watch(api).onAdd(at(PLACE));
    expect(claims(api)).toEqual({ held: [`saved en ${MOVED}`], refused: [PLACE] });
  });
});

describe('a file that declares an id and cannot be parsed keeps it', () => {
  const broken = `---\ntitle: [\nid: ${PATH_ID}\n---\n\nBody.\n`;

  test('while the site is open', async () => {
    await put(PLACE, page(null, 'Newcomer'));
    await put(MOVED, page(PATH_ID, 'Saved'));
    const api = await open();
    await put(MOVED, broken);
    await watch(api).onChange(at(MOVED));
    await put(PLACE, page(null, 'Newcomer, edited'));
    await watch(api).onChange(at(PLACE));
    await api.reindex();
    expect(claims(api)).toEqual({ held: [`${PATH_ID} en ${MOVED}`], refused: [PLACE] });
    // Never the newcomer's text under the saved page's id.
    expect(await api.getLocalized(PATH_ID, 'en')).toBeNull();

    await put(MOVED, page(PATH_ID, 'Saved'));
    await watch(api).onChange(at(MOVED));
    expect(must(await api.getLocalized(PATH_ID, 'en')).localized.meta.title).toBe('Saved');
  });

  const ada = 'data/authors/ada.en.json';
  for (const { format, place, holder, newcomer, id } of [
    { format: 'MDX', place: PLACE, holder: MOVED, newcomer: page(null, 'Newcomer'), id: PATH_ID },
    {
      format: 'JSON',
      place: ada,
      holder: 'data/authors/moved.en.json',
      newcomer: '{"data":{"name":"Newcomer"}}',
      id: 'vx-hxcXLsuW',
    },
  ]) {
    test(`through a start and a scan, in ${format}`, async () => {
      const fixed = format === 'MDX' ? page(id, 'Saved') : `{"id": "${id}", "data": {"name": "Saved"}}`;
      await put(place, newcomer);
      await put(holder, format === 'MDX' ? broken : fixed.slice(0, -1));
      const api = await open();
      expect(claims(api)).toEqual({ held: [], refused: [place] });
      await api.reindex();
      expect(claims(api)).toEqual({ held: [], refused: [place] });
      await put(holder, fixed);
      await watch(api).onChange(at(holder));
      expect(claims(api)).toEqual({ held: [`${id} en ${holder}`], refused: [place] });
    });
  }
});

/** A data file with its dates, declaring `id` when it is given. */
function dataFile(id: string | null, title: string): string {
  const date = '2024-01-01T00:00:00.000Z';
  const file = { ...(id && { id }), type: 'json', created: date, modified: date, meta: { title }, data: {} };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The files each of five scans in a row reports as updated. */
async function fiveScans(api: FileSystemContentAPI) {
  const reported: (string | undefined)[][] = [];
  for (let scan = 0; scan < 5; scan++) {
    // oxlint-disable-next-line no-await-in-loop -- the scans follow each other.
    const { updated } = await api.reindex();
    reported.push(updated.map(({ localized }) => localized.sourcePath?.slice(contentRoot.length + 1)));
  }
  return reported;
}
const quiet = [[], [], [], [], []];

async function titleOf(api: FileSystemContentAPI, id: string, locale: string) {
  return (await api.getLocalized(id, locale))?.localized.meta.title;
}

describe('a data file replaced by one with another id, before the watcher reports it', () => {
  const english = 'data/authors/jane.en.json';
  const german = 'data/authors/jane.de.json';

  /** An open site whose two languages of one entry share an id, and what its watcher tells the editor. */
  async function openShared() {
    await put(english, dataFile('jane', 'English'));
    await put(german, dataFile('jane', 'German'));
    const api = await open();
    const sent: string[] = [];
    const { onChange } = createContentWatchHandlers(
      api,
      { contentRoot },
      { send: ({ data }) => void sent.push(`${data.action} ${data.manifest.id} ${data.manifest.localized.locale}`) },
    );
    return { api, sent, onChange };
  }

  for (const [changed, kept, locale, keptLocale, keptTitle] of [
    [german, english, 'de', 'en', 'English'],
    [english, german, 'en', 'de', 'German'],
  ] as const) {
    for (const [replacement, content] of [
      ['another id', dataFile('other', 'Replaced')],
      ['another id, after a byte order mark', `\uFEFF${dataFile('other', 'Replaced')}`],
      ['no id', dataFile(null, 'Replaced')],
    ] as const) {
      const id = replacement === 'no id' ? layoutId(changed, content) : 'other';

      test(`${locale}, ${replacement}: a query for a missing id finds both, and the event is still announced`, async () => {
        const { api, sent, onChange } = await openShared();
        await put(changed, content);
        expect(await api.getLocalized('missing', 'en')).toBeNull();

        const expectBoth = async (index: FileSystemContentAPI) => {
          expect(new Set(claims(index).held)).toEqual(
            new Set([`jane ${keptLocale} ${kept}`, `${id} ${locale} ${changed}`]),
          );
          expect(claims(index).refused).toEqual([]);
          const named = [keptLocale, locale].map((each) => index.data.getByName('authors', 'jane', each)?.id);
          expect(named).toEqual(['jane', id]);
          expect(await titleOf(index, 'jane', keptLocale)).toBe(keptTitle);
          expect(await titleOf(index, id, locale)).toBe('Replaced');
          expect(await index.getLocalized('jane', locale)).toBeNull();
          expect(await fiveScans(index)).toEqual(quiet);
        };
        await expectBoth(api);
        await onChange(at(changed));
        expect(sent).toEqual([`update ${id} ${locale}`]);
        await expectBoth(api);
        await expectBoth(await open());
        expect(await text(kept)).toBe(dataFile('jane', keptTitle));
        expect(await text(changed)).toBe(content);
      });
    }
  }

  test('a query for its new id finds it, and a save writes there and leaves the other language as it is', async () => {
    const { api } = await openShared();
    await put(german, dataFile('other', 'Replaced'));
    const { etag } = must(await api.getLocalized('other', 'de')).localized;
    const data = { content: { data: { bio: 'Edited text.' } } };
    expect((await api.updateLocalized({ id: 'other', locale: 'de', etag, data })).success).toBe(true);
    expect(JSON.parse(await text(german))).toMatchObject({ id: 'other', data: { bio: 'Edited text.' } });
    expect(await text(english)).toBe(dataFile('jane', 'English'));
  });

  test('a query and the event at the same time agree, and the event is announced once', async () => {
    const { api, sent, onChange } = await openShared();
    await put(german, dataFile('other', 'Replaced'));
    await Promise.all([api.getLocalized('missing', 'en'), onChange(at(german)), api.getLocalized('other', 'de')]);
    expect(sent).toEqual(['update other de']);
    expect(claims(api)).toEqual({ held: [`jane en ${english}`, `other de ${german}`], refused: [] });
    expect(await fiveScans(api)).toEqual(quiet);
  });

  test('two files that swap their ids are both found by one query', async () => {
    const { api } = await openShared();
    const bob = 'data/authors/bob.en.json';
    await put(bob, dataFile('bob', 'Bob'));
    expect(await titleOf(api, 'bob', 'en')).toBe('Bob');
    await put(english, dataFile('bob', 'English'));
    await put(bob, dataFile('jane', 'Bob'));
    expect(await api.getLocalized('missing', 'en')).toBeNull();
    expect(claims(api)).toEqual({ held: [`bob en ${english}`, `jane de ${german}`, `jane en ${bob}`], refused: [] });
    expect(await fiveScans(api)).toEqual(quiet);
  });

  test('one that takes the id of another file is refused, and the other file keeps it', async () => {
    const { api } = await openShared();
    const bob = 'data/authors/bob.de.json';
    await put(bob, dataFile('bob', 'Bob'));
    expect(await titleOf(api, 'bob', 'de')).toBe('Bob');
    await put(german, dataFile('bob', 'Copy'));
    expect(await api.getLocalized('missing', 'en')).toBeNull();
    expect(await fiveScans(api)).toEqual(quiet);
    expect(claims(api)).toEqual({ held: [`bob de ${bob}`, `jane en ${english}`], refused: [german] });
    expect(await titleOf(api, 'bob', 'de')).toBe('Bob');
  });
});

describe('two files with one name in two languages hold an id each', () => {
  for (const { kind, folder, extension, fileOf } of [
    { kind: 'data', folder: 'data/authors', extension: 'json', fileOf: dataFile },
    { kind: 'fragment', folder: 'fragments/authors', extension: 'mdx', fileOf: page },
  ] as const) {
    const english = `${folder}/jane.en.${extension}`;
    const german = `${folder}/jane.de.${extension}`;
    const find = (api: FileSystemContentAPI, locale?: string) =>
      (kind === 'data' ? api.data : api.fragments).getByName('authors', 'jane', locale);
    const found = (api: FileSystemContentAPI) => ['en', 'de'].map((locale) => find(api, locale)?.id);

    for (const [changed, other, order] of [
      [german, english, ['jane', 'new']],
      [english, german, ['new', 'jane']],
    ] as const) {
      for (const [replacement, newId] of [
        ['another id', 'other'],
        ['no id', null],
      ] as const) {
        test(`${kind}: ${changed.slice(folder.length + 1)} replaced by a file with ${replacement}`, async () => {
          await put(english, fileOf('jane', 'English'));
          await put(german, fileOf('jane', 'German'));
          const api = await open();
          const replaced = fileOf(newId, 'Replaced');
          const id = newId ?? layoutId(changed, replaced);
          const ids = order.map((name) => (name === 'new' ? id : name));
          await put(changed, replaced);
          const sent: unknown[] = [];
          await createContentWatchHandlers(
            api,
            { contentRoot },
            { send: ({ data }) => sent.push([data.manifest.id, data.manifest.localized.locale]) },
          ).onChange(at(changed));
          expect(sent).toEqual([[id, changed === english ? 'en' : 'de']]);

          expect(await fiveScans(api)).toEqual(quiet);
          expect(found(api)).toEqual(ids);
          const restarted = await open();
          expect(await fiveScans(restarted)).toEqual(quiet);
          expect(found(restarted)).toEqual(ids);
          expect(await text(changed)).toBe(replaced);
          expect(await text(other)).toBe(fileOf('jane', other === english ? 'English' : 'German'));
        });
      }
    }

    test(`${kind}: a save of one language writes its text there and leaves the other file as it is`, async () => {
      await put(english, fileOf('jane', 'English'));
      await put(german, fileOf('other', 'German'));
      const api = await open();
      const { etag } = must(await api.getLocalized('jane', 'en')).localized;
      const content: ContentData = kind === 'data' ? { data: { bio: 'Edited text.' } } : { mdx: 'Edited text.\n' };
      expect((await api.updateLocalized({ id: 'jane', locale: 'en', etag, data: { content } })).success).toBe(true);
      expect(await text(english)).toContain('Edited text.');
      expect(await text(german)).toBe(fileOf('other', 'German'));
      expect(await fiveScans(api)).toEqual(quiet);
      expect(found(api)).toEqual(['jane', 'other']);
    });

    for (const [deleted, order] of [
      [english, [undefined, 'other']],
      [german, ['jane', undefined]],
    ] as const) {
      test(`${kind}: deleting ${deleted.slice(folder.length + 1)} keeps the other language`, async () => {
        await put(english, fileOf('jane', 'English'));
        await put(german, fileOf('other', 'German'));
        const api = await open();
        await rm(at(deleted));
        await watch(api).onUnlink(at(deleted));
        expect(found(api)).toEqual([...order]);
        expect(find(api)?.id).toBe(deleted === english ? 'other' : 'jane');
        expect(await fiveScans(api)).toEqual(quiet);
      });
    }

    test(`${kind}: one language renamed on disk leaves the name to the other`, async () => {
      await put(english, fileOf('jane', 'English'));
      await put(german, fileOf('other', 'German'));
      const api = await open();
      const entries = kind === 'data' ? api.data : api.fragments;
      const renamed = `${folder}/bob.en.${extension}`;
      await rename(at(english), at(renamed));
      await watch(api).onAdd(at(renamed));
      await watch(api).onUnlink(at(english));
      expect(claims(api)).toEqual({ held: [`jane en ${renamed}`, `other de ${german}`], refused: [] });
      expect(entries.getByName('authors', 'bob', 'en')?.id).toBe('jane');
      expect(found(api)).toEqual([undefined, 'other']);
      expect(entries.getNameConflict('authors', 'jane', 'other')).toBeNull();
      expect(await fiveScans(api)).toEqual(quiet);
    });

    test(`${kind}: a stray copy with a taken id is refused`, async () => {
      await put(english, fileOf('jane', 'English'));
      await put(german, fileOf('other', 'German'));
      const api = await open();
      const copy = `${folder}/copy.en.${extension}`;
      await put(copy, fileOf('jane', 'Copy'));
      await watch(api).onAdd(at(copy));
      expect(await fiveScans(api)).toEqual(quiet);
      expect(claims(api)).toEqual({ held: [`jane en ${english}`, `other de ${german}`], refused: [copy] });
      expect(found(api)).toEqual(['jane', 'other']);
    });
  }
});

test('readers find every other page while an id changes hands', async () => {
  const others = Array.from({ length: 20 }, (_, index) => `other-${index}`);
  await Promise.all(others.map((id) => put(`main/pages/${id}.en.mdx`, page(id, id))));
  await put(PLACE, page(null, 'Newcomer'));
  const api = await open();
  await put(MOVED, page(PATH_ID, 'Saved'));
  const missing = () => {
    const listed = new Set(Array.from(api.listAllContent(), ({ id }) => id));
    return others.filter((id) => !listed.has(id));
  };
  // The rebuild waits at each file it reads until a reader has listed the pages, on a turn of its own.
  const read: unknown[] = [];
  const lost: string[] = [];
  const letReaderList = async (file: unknown) => {
    await setImmediate();
    read.push(file);
    lost.push(...missing());
  };
  const { open: openFile, readFile: readWhole } = fs;
  const opening = spyOn(fs, 'open').mockImplementation(async (path, ...rest) => {
    await letReaderList(path);
    return openFile(path, ...rest);
  });
  const heldRead = async (...args: Parameters<typeof readWhole>) => {
    await letReaderList(args[0]);
    return readWhole(...args);
  };
  // SAFETY: heldRead hands the arguments and the result of every overload through unchanged.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  const reading = spyOn(fs, 'readFile').mockImplementation(heldRead as typeof readWhole);
  try {
    await watch(api).onAdd(at(MOVED));
  } finally {
    opening.mockRestore();
    reading.mockRestore();
  }
  // Held both as the new page is parsed and as the id is taken from the page that has it.
  expect(read).toEqual(expect.arrayContaining([at(MOVED), at(PLACE)]));
  expect([...lost, ...missing()]).toEqual([]);
  expect(must(await api.getLocalized(PATH_ID, 'en')).localized.pathname).toBe('/b');
});
