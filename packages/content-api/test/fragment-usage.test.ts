import { describe, expect, spyOn, test } from 'bun:test';
import { isRecord } from '../src/component-vocabulary.js';
import { InMemoryContentAPI } from '../src/in-memory-content-api.js';
import { createContentAPIRouter } from '../src/middleware.js';
import type { ContentData, CreateContentInput } from '../src/types.js';

function store(sites = ['default']) {
  const locales = ['en', 'nl'];
  return new InMemoryContentAPI({
    sites: Object.fromEntries(sites.map((site) => [site, { locales, defaultLocale: 'en' }])),
    globalLocales: locales,
  });
}

async function create(api: InMemoryContentAPI, input: CreateContentInput): Promise<string> {
  const { id } = await api.createContent(input);
  if (!id) throw new Error('fixture was not created');
  return id;
}

const fragment = (api: InMemoryContentAPI, name: string, mdx = 'Shared text') =>
  create(api, {
    kind: 'fragment',
    collection: 'general',
    type: 'mdx',
    name,
    locales: { en: { meta: { title: name }, content: { mdx } } },
  });

const version = (pathname: string, puckData: ContentData['puckData']) => ({
  pathname,
  meta: { title: pathname },
  content: { puckData },
});

const page = (api: InMemoryContentAPI, pathname: string, puckData: ContentData['puckData'], site = 'default') =>
  create(api, {
    kind: 'page',
    site,
    collection: 'pages',
    type: 'puck',
    locales: { en: version(pathname, puckData) },
  });

const section = (fragmentId: string) => ({ type: 'ContentFragmentSection', props: { id: 'section-1', fragmentId } });
const placing = (fragmentId: string) => ({ root: {}, content: [section(fragmentId)], zones: {} });

const ask = (api: InMemoryContentAPI, id: string) => createContentAPIRouter(api).request(`/fragments/usage/${id}`);

async function pages(api: InMemoryContentAPI, id: string) {
  const response = await ask(api, id);
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  if (!isRecord(body) || !Array.isArray(body.usage)) throw new Error('Expected a usage list');
  return body.usage.map((usage: { page: string }) => usage.page);
}

/** What the editor lists before a fragment is deleted: everything that places it, so its text would vanish there. */
describe('which content places a fragment', () => {
  test('no page, one page and many pages', async () => {
    const api = store();
    const id = await fragment(api, 'hero');
    expect(await pages(api, id)).toEqual([]);

    await page(api, '/p0', placing(id));
    expect(await pages(api, id)).toEqual(['/p0 (en)']);

    const paths = Array.from({ length: 20 }, (_, i) => `/p${i + 1}`);
    await Promise.all(paths.map((path) => page(api, path, placing(id))));
    expect(await pages(api, id)).toEqual(['/p0', ...paths].map((path) => `${path} (en)`));
  });

  test('a page that places it only in another language', async () => {
    const api = store();
    const id = await fragment(api, 'hero');
    await create(api, {
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type: 'puck',
      locales: { en: version('/about', { root: {}, content: [] }), nl: version('/over', placing(id)) },
    });

    expect(await pages(api, id)).toEqual(['/over (nl)']);
  });

  test('another fragment, in its text or in its blocks, but never the fragment itself', async () => {
    const api = store();
    const id = await fragment(api, 'hero');
    await fragment(api, 'footer', `Before\n\n<ContentFragmentSection fragmentId="${id}" />\n`);
    await fragment(api, 'aside', `<Shared fragmentId={'${id}'} />\n`);
    const own = await api.getLocalized(id, 'en');
    await api.updateLocalized({
      id,
      locale: 'en',
      etag: own?.localized.etag ?? '',
      data: { content: { mdx: `<Shared fragmentId="${id}" />` } },
    });

    expect(await pages(api, id)).toEqual(['general/footer (en)', 'general/aside (en)']);
  });

  test('a page that is not published yet', async () => {
    const api = store();
    const id = await fragment(api, 'hero');
    const draft = { ...version('/soon', placing(id)), publishAt: '2999-01-01T00:00:00.000Z' };
    await create(api, { kind: 'page', site: 'default', collection: 'pages', type: 'puck', locales: { en: draft } });

    expect(await pages(api, id)).toEqual(['/soon (en)']);
  });

  test('a block of its own, inside another block and in a zone', async () => {
    const api = store();
    const id = await fragment(api, 'hero');
    const own = { type: `Fragment_${id}`, props: { id: 'own-1', contentId: id } };
    await page(api, '/slot', { root: {}, content: [{ type: 'Columns', props: { id: 'c-1', left: [own] } }] });
    await page(api, '/zone', { root: {}, content: [], zones: { 'c-1:right': [section(id)] } });

    expect(await pages(api, id)).toEqual(['/slot (en)', '/zone (en)']);
  });

  test('text that only names it, and another fragment whose id begins the same, do not count', async () => {
    const api = store();
    const id = await fragment(api, 'hero');
    const block = { type: 'Text', props: { id, text: `See ${id}`, variant: id } };
    await page(api, '/names-it', { root: {}, content: [block, section(`${id}-2`)] });
    await fragment(api, 'names-it', `The fragment ${id}, not <Shared fragmentId="${id}-2" />.`);

    expect(await pages(api, id)).toEqual([]);
  });

  test('with more than one site, each page names its site', async () => {
    const api = store(['main', 'blog']);
    const id = await fragment(api, 'hero');
    await page(api, '/', placing(id), 'main');
    await page(api, '/', placing(id), 'blog');

    expect(await pages(api, id)).toEqual(['main: / (en)', 'blog: / (en)']);
  });

  test('a page that cannot be read fails the answer instead of passing for one without the fragment', async () => {
    const api = store();
    const id = await fragment(api, 'hero');
    const broken = await page(api, '/broken', placing(id));
    const getLocalized = api.getLocalized.bind(api);
    spyOn(api, 'getLocalized').mockImplementation(async (entry, locale) =>
      entry === broken ? null : getLocalized(entry, locale),
    );

    expect((await ask(api, id)).status).toBe(500);
  });
});
