import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { ContentAPI } from '../src/content-api.interface.js';
import { FileSystemContentAPI } from '../src/filesystem-content-api.js';
import { InMemoryContentAPI } from '../src/in-memory-content-api.js';
import { createContentAPIRouter } from '../src/middleware.js';
import { type AddLocaleInput, ErrorCodes, type SitesConfig } from '../src/types.js';
import { getCreatedId } from './test-helpers.js';
import { testTempDir } from './test-temp-dir.js';

/**
 * Adding a language to an existing entry.
 *
 * Nothing could before: a create always makes a new id, an update refuses a locale the entry does
 * not have, and a create under the same name in another locale is refused by the name rule. The
 * new version keeps the entry's id, name and collection, so it is a translation of that entry,
 * written where a create would put that locale of it.
 */
const sitesConfig: SitesConfig = {
  sites: { main: { locales: ['en', 'ka'], defaultLocale: 'en' } },
  globalLocales: ['en', 'ka'],
};

type Backend = { api: ContentAPI; root?: string; reopen?: () => Promise<ContentAPI> };

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fileSystemBackend(): Promise<Backend> {
  FileSystemContentAPI.clearCaches();
  const root = testTempDir('add-locale');
  roots.push(root);
  const contentRoot = join(root, 'content');
  await mkdir(contentRoot, { recursive: true });
  await writeFile(join(contentRoot, 'sites.json'), JSON.stringify(sitesConfig));
  const open = () => FileSystemContentAPI.create({ contentRoot, canvasDir: join(root, 'canvas') });
  return {
    api: await open(),
    root,
    reopen: async () => {
      FileSystemContentAPI.clearCaches();
      return open();
    },
  };
}

const backends: [label: string, make: () => Promise<Backend>][] = [
  ['filesystem', fileSystemBackend],
  ['in-memory', async () => ({ api: new InMemoryContentAPI(sitesConfig) })],
];

async function createTeamLead(api: ContentAPI): Promise<string> {
  const created = await api.createContent({
    kind: 'data',
    type: 'json',
    collection: 'people',
    name: 'team-lead',
    locales: { en: { meta: { title: 'Team lead' }, content: { data: { name: 'Ana', role: 'Lead' } } } },
  });
  return getCreatedId(created);
}

/** Every file under `root`, relative to it. */
async function filesUnder(root: string): Promise<Set<string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return new Set(
    entries.filter((entry) => entry.isFile()).map((entry) => relative(root, join(entry.parentPath, entry.name))),
  );
}

/** The entry as a reader sees it: its name, title and data in each locale. */
async function readBack(api: ContentAPI, id: string) {
  const entry = await api.getContent(id);
  return Object.fromEntries(
    Object.entries(entry?.locales ?? {}).map(([locale, version]) => [
      locale,
      { name: version.name, title: version.meta.title, data: version.content.data },
    ]),
  );
}

const ENGLISH = { name: 'team-lead', title: 'Team lead', data: { name: 'Ana', role: 'Lead' } };

async function createPage(api: ContentAPI, locale: string, pathname: string): Promise<string> {
  const created = await api.createContent({
    kind: 'page',
    type: 'puck',
    site: 'main',
    collection: 'pages',
    locales: { [locale]: { pathname, meta: { title: pathname }, content: { puckData: {} } } },
  });
  return getCreatedId(created);
}

describe('adding a language to an existing entry', () => {
  for (const [label, make] of backends) {
    describe(`on the ${label} backend`, () => {
      test('adds a Georgian version to an English data entry under the same id and name', async () => {
        const { api, root, reopen } = await make();
        const id = await createTeamLead(api);

        const result = await api.addLocale({
          id,
          locale: 'ka',
          meta: { title: 'გუნდის ლიდერი' },
          content: { data: { name: 'ანა', role: 'ლიდერი' } },
        });

        expect(result).toMatchObject({ success: true, id });
        expect(result.etag).toBe((await api.getLocalized(id, 'ka'))?.localized.etag);
        const expected = {
          en: ENGLISH,
          ka: { name: 'team-lead', title: 'გუნდის ლიდერი', data: { name: 'ანა', role: 'ლიდერი' } },
        };
        expect(await readBack(api, id)).toEqual(expected);
        expect(api.data.getByName('people', 'team-lead', 'ka')?.id).toBe(id);
        if (root && reopen) {
          expect(await filesUnder(root)).toEqual(
            new Set([
              'content/data/people/team-lead.en.json',
              'content/data/people/team-lead.ka.json',
              'content/sites.json',
            ]),
          );
          const written = JSON.parse(await readFile(join(root, 'content/data/people/team-lead.ka.json'), 'utf8'));
          expect(written.id).toBe(id);
          expect(await readBack(await reopen(), id)).toEqual(expected);
        }
      });

      test('adds a language to a fragment under its name', async () => {
        const { api, root } = await make();
        const created = await api.createContent({
          kind: 'fragment',
          type: 'mdx',
          collection: 'general',
          name: 'hero',
          locales: { en: { meta: { title: 'Hero' }, content: { mdx: '# Hello' } } },
        });
        const id = getCreatedId(created);

        const result = await api.addLocale({
          id,
          locale: 'ka',
          meta: { title: 'გმირი' },
          content: { mdx: '# გამარჯობა' },
        });

        expect(result).toMatchObject({ success: true, id });
        const ka = await api.getLocalized(id, 'ka');
        expect(ka?.localized).toMatchObject({
          name: 'hero',
          meta: { title: 'გმირი' },
          content: { mdx: '# გამარჯობა' },
        });
        if (root) expect((await filesUnder(root)).has('content/fragments/general/hero.ka.mdx')).toBe(true);
      });

      test('refuses a language the entry already has, in any capitals, as locale_exists', async () => {
        const { api, root } = await make();
        const id = await createTeamLead(api);
        const before = root ? await filesUnder(root) : new Set<string>();

        const results = await Promise.all(
          ['en', 'EN'].map((locale) =>
            api.addLocale({ id, locale, meta: { title: 'Other' }, content: { data: { name: 'x' } } }),
          ),
        );

        for (const result of results) expect(result).toMatchObject({ success: false, reason: 'locale_exists' });
        expect(await readBack(api, id)).toEqual({ en: ENGLISH });
        if (root) expect(await filesUnder(root)).toEqual(before);
      });

      test('refuses an id no entry has as not_found', async () => {
        const { api } = await make();

        const result = await api.addLocale({
          id: 'missing',
          locale: 'ka',
          meta: { title: 'X' },
          content: { data: {} },
        });

        expect(result).toMatchObject({ success: false, reason: 'not_found' });
      });

      test('refuses a locale the file layout cannot read back as invalid_locale', async () => {
        const { api, root } = await make();
        const id = await createTeamLead(api);
        const before = root ? await filesUnder(root) : new Set<string>();

        const results = await Promise.all(
          ['../x', 'georgian', ''].map((locale) =>
            api.addLocale({ id, locale, meta: { title: 'X' }, content: { data: {} } }),
          ),
        );

        for (const result of results) expect(result).toMatchObject({ success: false, reason: 'invalid_locale' });
        if (root) expect(await filesUnder(root)).toEqual(before);
      });

      test('refuses metadata without a title as metadata_too_large, as a create does', async () => {
        const { api } = await make();
        const id = await createTeamLead(api);

        const result = await api.addLocale({ id, locale: 'ka', meta: {}, content: { data: { name: 'ანა' } } });

        expect(result).toMatchObject({ success: false, reason: 'metadata_too_large' });
        expect(result.error?.message).toBe('Title is required in metadata');
        expect(await api.getLocalized(id, 'ka')).toBeNull();
      });

      test("adds a Georgian version to a page at the English page's path, also after a restart", async () => {
        const { api, root, reopen } = await make();
        const id = await createPage(api, 'en', '/about');

        const result = await api.addLocale({ id, locale: 'ka', meta: { title: 'შესახებ' }, content: { puckData: {} } });

        expect(result).toMatchObject({ success: true, id });
        const read = async (reader: ContentAPI) => {
          const ka = await reader.getLocalized(id, 'ka');
          return {
            pathname: ka?.localized.pathname,
            meta: ka?.localized.meta,
            at: reader.getSite('main')?.getByPathname('/about', 'ka')?.id,
          };
        };
        const expected = { pathname: '/about', meta: { title: 'შესახებ' }, at: id };
        expect(await read(api)).toEqual(expected);
        expect((await api.getLocalized(id, 'en'))?.localized.pathname).toBe('/about');
        if (root && reopen) {
          expect((await filesUnder(root)).has('content/main/pages/about.ka.vxjson')).toBe(true);
          expect(await read(await reopen())).toEqual(expected);
        }
      });

      test("puts a page's new language at the path given beside its metadata, tidied, as a create does", async () => {
        const { api } = await make();
        const id = await createPage(api, 'en', '/about');

        const result = await api.addLocale({
          id,
          locale: 'ka',
          pathname: 'chven-shesakheb/',
          meta: { title: 'ჩვენ შესახებ' },
          content: { puckData: {} },
        });

        expect(result).toMatchObject({ success: true, id });
        const ka = await api.getLocalized(id, 'ka');
        expect(ka?.localized.pathname).toBe('/chven-shesakheb');
        expect(ka?.localized.meta).toEqual({ title: 'ჩვენ შესახებ' });
        expect(api.getSite('main')?.getByPathname('/chven-shesakheb', 'ka')?.id).toBe(id);
      });

      test('keeps a pathname in the metadata as metadata, as a create does, and the page at the English path', async () => {
        const { api } = await make();
        const id = await createPage(api, 'en', '/about');

        const meta = { title: 'შესახებ', pathname: '/elsewhere' };
        const result = await api.addLocale({ id, locale: 'ka', meta, content: { puckData: {} } });

        expect(result).toMatchObject({ success: true, id });
        const ka = await api.getLocalized(id, 'ka');
        expect({ pathname: ka?.localized.pathname, meta: ka?.localized.meta }).toEqual({ pathname: '/about', meta });
      });

      test("refuses a page's new language with the reason a create gives the same mistake", async () => {
        const { api, root } = await make();
        const id = await createPage(api, 'en', '/about');
        const takenId = await createPage(api, 'ka', '/taken');
        const movedId = await createPage(api, 'ka', '/old');
        const moved = await api.getLocalized(movedId, 'ka');
        const etag = moved?.localized.etag ?? '';
        expect(
          await api.updateLocalized({ id: movedId, locale: 'ka', etag, data: { pathname: '/new' } }),
        ).toMatchObject({
          success: true,
        });
        const before = root ? await filesUnder(root) : new Set<string>();
        const add = (locale: string, pathname?: string) =>
          api.addLocale({ id, locale, pathname, meta: { title: 'შესახებ' }, content: { puckData: {} } });

        expect(await add('de')).toMatchObject({ success: false, reason: 'invalid_locale' });
        expect(await add('en')).toMatchObject({ success: false, reason: 'locale_exists' });
        expect(await add('ka', '/taken')).toMatchObject({
          success: false,
          reason: 'pathname_taken',
          existingId: takenId,
        });
        expect(await add('ka', '/old')).toMatchObject({ success: false, reason: 'pathname_in_redirects' });
        expect(await add('ka', '/About')).toMatchObject({ success: false, reason: 'invalid_pathname' });
        expect(await api.getLocalized(id, 'ka')).toBeNull();
        if (root) expect(await filesUnder(root)).toEqual(before);
      });
    });
  }

  test('never overwrites a file that appeared at the new locale path since the entry was read', async () => {
    const { api, root } = await fileSystemBackend();
    const id = await createTeamLead(api);
    const path = join(root ?? '', 'content/data/people/team-lead.ka.json');
    const handWritten = JSON.stringify({ id, type: 'json', meta: { title: 'Hand' }, data: { name: 'Hand' } });
    await writeFile(path, handWritten);

    const result = await api.addLocale({ id, locale: 'ka', meta: { title: 'Mine' }, content: { data: { name: 'x' } } });

    expect(result).toMatchObject({ success: false, reason: 'locale_exists' });
    expect(await readFile(path, 'utf8')).toBe(handWritten);
  });
});

describe('adding a language through the local route', () => {
  for (const [label, make] of backends) {
    test(`POST /content/:id/locales round-trips on the ${label} backend`, async () => {
      const { api } = await make();
      const id = await createTeamLead(api);
      const router = createContentAPIRouter(api);
      const add = async (entryId: string, input: Omit<AddLocaleInput, 'id'>) => {
        const response = await router.fetch(
          new Request(`http://localhost/content/${entryId}/locales`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
          }),
        );
        const body: unknown = await response.json();
        return { status: response.status, body };
      };
      const georgian = { locale: 'ka', meta: { title: 'გუნდის ლიდერი' }, content: { data: { name: 'ანა' } } };

      const added = await add(id, georgian);

      const etag = (await api.getLocalized(id, 'ka'))?.localized.etag;
      expect(added).toMatchObject({ status: 201, body: { success: true, id, etag } });
      const read = await router.fetch(new Request(`http://localhost/content/${id}/ka`));
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({
        id,
        localized: { locale: 'ka', name: 'team-lead', etag, content: { data: { name: 'ანა' } } },
      });

      expect(await add(id, georgian)).toMatchObject({
        status: 409,
        body: { success: false, reason: 'locale_exists', error: { code: ErrorCodes.ALREADY_EXISTS } },
      });
      expect(await add('missing', georgian)).toMatchObject({
        status: 404,
        body: { error: { code: ErrorCodes.CONTENT_NOT_FOUND } },
      });
      expect(await add(id, { ...georgian, locale: '../x' })).toMatchObject({
        status: 400,
        body: { success: false, reason: 'invalid_locale', error: { code: ErrorCodes.INVALID_LOCALE } },
      });
      const pageId = await createPage(api, 'en', '/about');
      const takenId = await createPage(api, 'ka', '/taken');
      const page = { locale: 'ka', meta: { title: 'შესახებ' }, content: { puckData: {} } };
      expect(await add(pageId, { ...page, pathname: '/taken' })).toMatchObject({
        status: 409,
        body: { reason: 'pathname_taken', existingId: takenId, error: { code: ErrorCodes.PATHNAME_TAKEN } },
      });
      expect(await add(pageId, { ...page, meta: {} })).toMatchObject({
        status: 400,
        body: { reason: 'metadata_too_large', error: { code: ErrorCodes.METADATA_TOO_LARGE } },
      });
      expect(await add(pageId, page)).toMatchObject({ status: 201, body: { success: true, id: pageId } });
    });
  }
});
