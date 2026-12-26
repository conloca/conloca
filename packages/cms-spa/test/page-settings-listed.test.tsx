/// <reference lib="dom" />
/**
 * Page settings of a page opened from the Pages list. A server that co-edits names the committed file's version until
 * the page itself is read, and keeps nothing to merge a save of that version from. Opening Page settings reads the
 * page, so the form has to hold the version that read answered, or no save from it lands.
 *
 * Every request runs through the real client, the real content router and the content files on disk. Made up: the
 * shared doc, and the committed version, by an etag the server never gave out in place of the real one.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import {
  ContentAPIClient,
  type ContentMetaPatch,
  getContentAPIClient,
  setContentAPIClient,
} from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { definePageSchema } from '../src/page-schema-define.js';
import { setPageSchemas } from '../src/page-schemas.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel, type FakeDocChannel } from './fake-doc-channel.js';
import { articleFields, authorImageFields } from './fixtures/typia/host-schemas.js';

const CONTENT = {
  mdx: { mdx: 'Hello\n' },
  puck: { puckData: { content: [], root: { props: {} }, zones: {} } },
};
type PageType = keyof typeof CONTENT;

let root: string;
let api: FileSystemContentAPI;
let previousClient: ContentAPIClient;
let id: string;
let client: QueryClient;
let fake: FakeDocChannel;
/** While set, every read names this version by an etag the server does not know. */
let committed: string | undefined;
/** The status of each write the editor sent. */
let writes: number[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'settings-listed-'));
  const sites = { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  await writeFile(join(root, 'sites.json'), JSON.stringify(sites));
  api = await FileSystemContentAPI.create({ contentRoot: root, validateDocumentMdx: async () => undefined });
  const server = createContentAPIRouter(api);
  committed = undefined;
  writes = [];
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(input instanceof Request ? input.url : input, 'http://localhost'), init);
    const response = await server.request(request);
    if (request.method === 'PUT') writes.push(response.status);
    if (request.method !== 'GET' || committed === undefined) return response;
    return new Response((await response.text()).replaceAll(committed, 'committed.etag'), response);
  };
  previousClient = getContentAPIClient();
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: 'http://localhost', fetch: Object.assign(transport, { preconnect: () => {} }) }),
  );
});

afterEach(async () => {
  cleanup();
  configureUI({ docChannel: undefined });
  setPageSchemas({});
  setContentAPIClient(previousClient);
  FileSystemContentAPI.clearCaches();
  await rm(root, { recursive: true, force: true });
});

async function stored() {
  const entry = await api.getLocalized(id, 'en');
  if (!entry) throw new Error('the page is not stored');
  return entry.localized;
}

/** Opens a new page from the Pages list: live, or as the local editor does, whose server knows each version it named. */
async function openPage(type: PageType, live = true) {
  const meta = { title: 'Guide' };
  const created = await api.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type,
    meta,
    locales: { en: { pathname: '/guide', meta, content: CONTENT[type] } },
  });
  if (!created.id) throw new Error('the page was not created');
  id = created.id;
  fake = createFakeDocChannel(CONTENT[type]);
  configureUI({ docChannel: live ? fake.channel : undefined });
  if (live) committed = (await stored()).etag;
  client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(['sites', 'default', 'pages', undefined], await getContentAPIClient().getSitePages('default'));
  const router = createMemoryRouter(
    [{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> }],
    { initialEntries: [`/pages/${id}`] },
  );
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: 'Page settings' });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  committed = undefined;
}

async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
  await screen.findByRole('dialog');
}

const field = (name: 'Description' | 'Robots') =>
  screen.getByLabelText<HTMLInputElement>(new RegExp(`^${name}`), { selector: 'input, textarea' });

/** Types a description and presses Save; the status the server answered. */
async function saveDescription(text: string) {
  const sent = writes.length;
  fireEvent.change(field('Description'), { target: { value: text } });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(writes).toHaveLength(sent + 1));
  return writes.at(-1);
}

const settingsClosed = () => waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));

/** A teammate saves over the page as it is stored now. */
async function teammateSaves(meta: ContentMetaPatch) {
  const { etag } = await stored();
  expect(await api.updateLocalized({ id, locale: 'en', etag, data: { meta } })).toMatchObject({ success: true });
}

/** The open editor reads the page and its list of versions again, as the dev server has it do. */
async function readAgain() {
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['content'] });
    // The query client tells the editor of the new version a timer tick later; `Bun.sleep(0)` can end before that.
    const tick = Promise.withResolvers<void>();
    setTimeout(() => tick.resolve(), 0);
    await tick.promise;
  });
}

async function pageFile() {
  const name = (await readdir(root, { recursive: true })).find((path) => /\bguide\.en\.(mdx|vxjson)$/.test(path));
  if (!name) throw new Error('the page has no file');
  return join(root, name);
}

/** Another program writes a robots setting into the page's file. */
async function writeRobotsToFile(type: PageType, robots: string) {
  const file = await pageFile();
  const text = await readFile(file, 'utf8');
  if (type === 'mdx') return writeFile(file, text.replace('---\n', `---\nrobots: ${robots}\n`));
  const page = JSON.parse(text);
  page.meta.robots = robots;
  return writeFile(file, JSON.stringify(page));
}

describe('Page settings of a live page opened from the list', () => {
  test.each(['mdx', 'puck'] as const)("of type %s save beside a teammate's change to another setting", async (type) => {
    await openPage(type);
    await openSettings();
    await teammateSaves({ robots: 'noindex' });

    expect(await saveDescription('Mine')).toBe(200);
    await settingsClosed();
    expect((await stored()).meta).toMatchObject({ title: 'Guide', description: 'Mine', robots: 'noindex' });
  });

  test('save the first time when nobody else changed the page', async () => {
    await openPage('mdx');
    await openSettings();

    expect(await saveDescription('Mine')).toBe(200);
    await settingsClosed();
    expect((await stored()).meta).toMatchObject({ title: 'Guide', description: 'Mine' });
  });

  test('refuse a setting the teammate changed too, and keep what the author typed in the form', async () => {
    await openPage('mdx');
    await openSettings();
    await teammateSaves({ description: 'Theirs' });

    expect(await saveDescription('Mine')).toBe(412);
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toBeTruthy();
    expect(field('Description').value).toBe('Mine');
    expect((await stored()).meta.description).toBe('Theirs');
  });

  test("keep the teammate's setting through the save after the merged one", async () => {
    await openPage('mdx');
    await openSettings();
    await teammateSaves({ robots: 'noindex' });
    expect(await saveDescription('First')).toBe(200);
    await settingsClosed();

    await openSettings();
    expect(await saveDescription('Second')).toBe(200);
    await settingsClosed();
    expect((await stored()).meta).toMatchObject({ description: 'Second', robots: 'noindex' });
  });

  test("open with a teammate's change made while the page was open", async () => {
    await openPage('mdx');
    await teammateSaves({ robots: 'noindex' });

    await openSettings();
    expect(field('Robots').value).toBe('noindex');
  });
});

test.each([
  ['a live text page keep what they opened with', true, ''],
  ['a local text page follow the page', false, 'noindex'],
])('untouched Page settings of %s when it is read again, and a save keeps both changes', async (_, live, robots) => {
  await openPage('mdx', live);
  await openSettings();
  await teammateSaves({ robots: 'noindex' });
  await readAgain();
  expect(field('Robots').value).toBe(robots);

  expect(await saveDescription('Mine')).toBe(200);
  await settingsClosed();
  expect((await stored()).meta).toMatchObject({ title: 'Guide', description: 'Mine', robots: 'noindex' });
});

/** Enter as a browser takes it: the key, then the form's submit unless the field kept the key for itself. */
function pressEnter(input: HTMLInputElement) {
  const { form } = input;
  if (!form) throw new Error('the field is in no form');
  if (fireEvent.keyDown(input, { key: 'Enter' })) fireEvent.submit(form);
}

describe('Enter in a field of Page settings that reports its text only when left', () => {
  beforeEach(async () => {
    setPageSchemas({
      '/': definePageSchema({
        schema: authorImageFields,
        ui: {
          featuredImage: { control: 'image', label: 'Featured image' },
          tags: { control: 'chips', label: 'Tags' },
        },
      }),
    });
    await openPage('mdx');
    await openSettings();
  });

  test('saves the image address as typed', async () => {
    const image = screen.getByLabelText<HTMLInputElement>('Featured image');
    fireEvent.change(image, { target: { value: '/assets/typed.png' } });
    pressEnter(image);

    await settingsClosed();
    expect(writes).toEqual([200]);
    expect((await stored()).meta).toMatchObject({ title: 'Guide', featuredImage: '/assets/typed.png' });
  });

  test('adds the typed tag and keeps the dialog open, and Save sends it', async () => {
    const tags = screen.getByLabelText<HTMLInputElement>('Tags');
    fireEvent.change(tags, { target: { value: 'news' } });
    pressEnter(tags);
    expect(screen.getByRole('button', { name: 'Remove news' })).toBeTruthy();
    expect(writes).toEqual([]);

    expect(await saveDescription('Mine')).toBe(200);
    await settingsClosed();
    expect((await stored()).meta).toMatchObject({ description: 'Mine', tags: ['news'] });
  });
});

test("a tag typed in Page settings between a teammate's keys is one tag in the page's file", async () => {
  setPageSchemas({ '/': definePageSchema({ schema: articleFields }) });
  await openPage('mdx');
  await openSettings();
  const tags = screen.getByLabelText<HTMLInputElement>(/^Tags/);
  act(() => tags.focus());
  // As a browser does, which happy-dom leaves out: the page's selection leaves the text for the field.
  document.getSelection()?.removeAllRanges();
  for (const typed of ['ne', 'new', 'news']) {
    fireEvent.input(tags, { target: { value: typed } });
    act(() => fake.parentEdit(`mdx:web:${id}:en#1`, (doc) => doc.getText('body').insert(0, 'x')));
    // oxlint-disable-next-line eslint/no-await-in-loop -- in order: the editor shows the teammate's key before the next one
    await waitFor(() => {
      const { length } = document.querySelector('[contenteditable]')?.textContent ?? '';
      expect(length).toBe('Hello'.length + typed.length - 1);
    });
  }
  // Pressing Save takes the focus from the field first.
  act(() => tags.blur());
  expect(await saveDescription('Mine')).toBe(200);
  await settingsClosed();
  expect((await stored()).meta).toMatchObject({ description: 'Mine', tags: ['news'] });
  expect(await readFile(await pageFile(), 'utf8')).toMatch(/^tags:\n +- news\n(?! +- )/m);
});

test.each(['mdx', 'puck'] as const)(
  'Page settings of a local page of type %s save beside a setting another program wrote into its file',
  async (type) => {
    await openPage(type, false);
    await openSettings();
    await writeRobotsToFile(type, 'noindex');

    expect(await saveDescription('Mine')).toBe(200);
    await settingsClosed();
    expect((await stored()).meta).toMatchObject({ title: 'Guide', description: 'Mine', robots: 'noindex' });
  },
);
