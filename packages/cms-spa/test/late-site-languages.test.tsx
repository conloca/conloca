/// <reference lib="dom" />
/**
 * In a parent frame the branch's own list of languages arrives after the editor opened, or fails: the languages the
 * page started with, or none, stand in until then. The Data page and fragments take the list when it comes, keep the
 * last one known when a read fails, never replace an open form, and make nothing new in a language the branch has not
 * been seen to have.
 */
import { afterEach, beforeEach, describe, expect, jest, onTestFinished, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystemContentAPI } from '@conloca/content-api/node';
import { getContentAPIClient, localesOf, type SitesConfig } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import { CreateFragmentDialog } from '../src/components/editor/CreateFragmentDialog.js';
import { FragmentEditor } from '../src/components/editor/FragmentEditor.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { defineDataSchema } from '../src/host-schema.js';
import { configureUI, type UIConfig } from '../src/ui-config.js';
import { requiredBio, siteSettingsFields } from './fixtures/typia/host-schemas.js';
import { pressOption, setupTestAPI, testApi } from './test-utils.js';

const memoryRouter = { initialPath: '/data', onNavigate() {}, subscribe: () => () => {} };
const schemas = {
  authors: requiredBio,
  settings: defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single: true }),
};

/** A sites.json in `locales`, the first its default. */
const branchIn = (...locales: string[]): SitesConfig => ({
  sites: { default: { locales, defaultLocale: locales[0] ?? 'en' } },
  globalLocales: locales,
});

const startup = (...list: string[]): UIConfig['locales'] => ({ list, defaultLocale: list[0] ?? 'en' });

beforeEach(() => {
  setupTestAPI('/__cms/api', branchIn('en', 'de', 'fr', 'ka'));
});

afterEach(() => {
  cleanup();
  testApi?.clear();
  configureUI({});
});

/** The site list as the frame reads it: held until `answer` or `fail`, then whatever was said last. */
function branchList() {
  let reply = Promise.withResolvers<SitesConfig>();
  reply.promise.catch(() => undefined);
  let settled = false;
  const reads = spyOn(getContentAPIClient(), 'getSitesConfig').mockImplementation(() => reply.promise);
  onTestFinished(() => reads.mockRestore());
  const settle = async (how: (current: typeof reply) => void) => {
    if (settled) {
      reply = Promise.withResolvers<SitesConfig>();
      reply.promise.catch(() => undefined);
    }
    settled = true;
    how(reply);
    await act(async () => {
      await queryClient?.refetchQueries({ queryKey: ['sites', 'config'] }, { cancelRefetch: false });
    });
  };
  return {
    reads,
    answer: (sites: SitesConfig) => settle((current) => current.resolve(sites)),
    fail: () => settle((current) => current.reject(new Error('the read failed'))),
  };
}

let queryClient: QueryClient;

function open(path: string, locales?: UIConfig['locales'], queries: { retry: number | boolean } = { retry: false }) {
  configureUI({ memoryRouter, locales });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0, staleTime: Number.POSITIVE_INFINITY, ...queries } },
  });
  const router = createMemoryRouter(
    [
      { path: '/data/:collection', element: <DataCollectionPage dataSchemas={schemas} /> },
      { path: '/fragments/:id', element: <FragmentEditor EditorComponent={PlainEditor} /> },
      { path: '/new-fragment', element: <CreateFragmentDialog isOpen onClose={() => {}} onCreated={() => {}} /> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return router;
}

function PlainEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <textarea aria-label="Fragment markdown" value={value} onChange={(event) => onChange(event.currentTarget.value)} />
  );
}

/** An entry with a version in each of `locales`, its name saying which; returns its id. */
async function seed(name: string, locales: string[], collection = 'authors') {
  const field = collection === 'authors' ? 'name' : 'siteName';
  const created = await testApi.createContent({
    kind: 'data',
    collection,
    type: 'json',
    name,
    meta: { title: name },
    locales: Object.fromEntries(
      locales.map((locale) => [
        locale,
        { meta: { title: `${name} ${locale}` }, content: { data: { [field]: `${name} ${locale}` } } },
      ]),
    ),
  });
  if (!created.id) throw new Error(`${name} was not created`);
  return created.id;
}

/** The entries of `collection` with the languages each has. */
const stored = (collection = 'authors') =>
  Array.from(testApi.listAllContent({ kind: 'data', collection })).map((entry) =>
    Array.from(localesOf(entry), (version) => version.locale),
  );

const nameField = () => screen.findByLabelText<HTMLInputElement>(/^(Name|Site Name)/);
const typeName = async (value: string) => fireEvent.change(await nameField(), { target: { value } });
const create = () => fireEvent.click(screen.getByRole('button', { name: 'Create' }));
const picker = () => screen.queryByRole('combobox', { name: 'Language' });

/** The languages the page's select offers, in order; the one chosen first. */
async function offered() {
  const select = await screen.findByRole('combobox', { name: 'Language' });
  const chosen = select.textContent;
  fireEvent.click(select);
  const options = await screen.findAllByRole('option');
  const names = options.map((option) => option.textContent);
  fireEvent.keyDown(await screen.findByRole('listbox'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  return { chosen, names };
}

describe('the Data page languages', () => {
  test('on a cold start appear once the branch answers', async () => {
    const list = branchList();
    await seed('anna', ['de']);
    open('/data/authors');
    await screen.findByRole('button', { name: 'anna de' });
    expect(picker()).toBeNull();

    await list.answer(branchIn('de', 'en'));

    expect(await offered()).toEqual({ chosen: 'German', names: ['German', 'English'] });
  });

  test("after a branch switch follow the new branch, not the last one's", async () => {
    const list = branchList();
    await seed('anna', ['de']);
    open('/data/authors', startup('en', 'ka'));
    expect(await offered()).toEqual({ chosen: 'English', names: ['English', 'Georgian'] });

    await list.answer(branchIn('de', 'fr'));

    expect(await offered()).toEqual({ chosen: 'German', names: ['German', 'French'] });
  });

  test('stay as they started when the read fails', async () => {
    const list = branchList();
    await seed('anna', ['de']);
    open('/data/authors', startup('de', 'en'));

    await list.fail();

    expect(await offered()).toEqual({ chosen: 'German', names: ['German', 'English'] });
  });

  test('stay as last answered when a later read fails', async () => {
    const list = branchList();
    await seed('anna', ['de']);
    open('/data/authors');
    await list.answer(branchIn('de', 'en'));

    await list.fail();

    expect(await offered()).toEqual({ chosen: 'German', names: ['German', 'English'] });
  });

  test('stay as they started when the answer names no site', async () => {
    const list = branchList();
    await seed('anna', ['de']);
    open('/data/authors', startup('de', 'en'));

    await list.answer({ sites: {}, globalLocales: ['en'] });

    expect(await offered()).toEqual({ chosen: 'German', names: ['German', 'English'] });
  });

  test('come with the second try when the first one fails', async () => {
    const list = branchList();
    list.reads.mockRejectedValueOnce(new Error('once')).mockResolvedValue(branchIn('de', 'en'));
    await seed('anna', ['de']);

    open('/data/authors', undefined, { retry: 1 });

    expect(await offered()).toEqual({ chosen: 'German', names: ['German', 'English'] });
  });
});

describe('a new entry typed before the languages arrive', () => {
  test('keeps its text and is stored once, in the default language, as the server writes it', async () => {
    const contentRoot = await mkdtemp(join(tmpdir(), 'conloca-late-languages-'));
    onTestFinished(() => rm(contentRoot, { recursive: true, force: true }));
    const canvasDir = join(contentRoot, 'canvas');
    await mkdir(canvasDir);
    await writeFile(join(contentRoot, 'sites.json'), JSON.stringify(branchIn('de', 'en')));
    const files = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    const writes = spyOn(getContentAPIClient(), 'createContent').mockImplementation((input) =>
      files.createContent(input),
    );
    onTestFinished(() => writes.mockRestore());
    const list = branchList();
    open('/data/authors?new=authors');
    await typeName('Jürgen');

    await list.answer(branchIn('de', 'en'));
    expect((await nameField()).value).toBe('Jürgen');
    create();

    await waitFor(() => expect(writes).toHaveBeenCalledTimes(1));
    await writes.mock.results[0]?.value;
    const folder = join(contentRoot, 'data', 'authors');
    const written = await readdir(folder);
    expect(written).toEqual(['jurgen.de.json']);
    expect(JSON.parse(await readFile(join(folder, written[0] ?? ''), 'utf8'))).toMatchObject({
      data: { name: 'Jürgen' },
    });
  });

  test('created while they are still on their way waits for them, and its form goes on', async () => {
    const list = branchList();
    const router = open('/data/authors?new=authors');
    await typeName('Anna');
    create();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(stored()).toEqual([]);

    await list.answer(branchIn('de', 'en'));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    expect(stored()).toEqual([['de']]);
    expect((await nameField()).value).toBe('Anna');
    await typeName('Anne');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const [entry] = Array.from(testApi.listAllContent({ kind: 'data', collection: 'authors' }));
    await waitFor(async () =>
      expect((await testApi.getLocalized(entry?.id ?? '', 'de'))?.localized.content.data).toEqual({ name: 'Anne' }),
    );
  });

  test('is refused and kept when they cannot be read, then stored once they can', async () => {
    const list = branchList();
    const router = open('/data/authors?new=authors');
    await typeName('Anna');
    await list.fail();

    create();
    expect(await screen.findByText("Couldn't read your site's languages. Try again.")).toBeDefined();
    expect((await nameField()).value).toBe('Anna');
    expect(stored()).toEqual([]);

    await list.answer(branchIn('de', 'en'));
    expect((await nameField()).value).toBe('Anna');
    create();
    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    expect(stored()).toEqual([['de']]);
  });

  test('sets up a single entry in the default language, keeping what was typed', async () => {
    const list = branchList();
    open('/data/settings?new=settings');
    await typeName('Acme');

    await list.answer(branchIn('de', 'en'));
    expect((await nameField()).value).toBe('Acme');
    create();

    await waitFor(() => expect(stored('settings')).toEqual([['de']]));
    await screen.findByRole('button', { name: 'Save' });
    expect((await nameField()).value).toBe('Acme');
  });

  test('in Set up stays when the entry is set up elsewhere in another language, until the author discards it', async () => {
    const list = branchList();
    open('/data/settings?new=settings', startup('en', 'de'));
    await list.answer(branchIn('en', 'de'));
    await typeName('Acme');
    await seed('settings', ['de'], 'settings');
    await act(() => queryClient.refetchQueries({ queryKey: ['data'] }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
    expect((await nameField()).value).toBe('Acme');

    fireEvent.click(screen.getByRole('combobox', { name: 'Language' }));
    pressOption(await screen.findByTestId('locale-option-de'));
    fireEvent.click(await screen.findByRole('button', { name: /^Discard/ }));

    await waitFor(async () => expect((await nameField()).value).toBe('settings de'));
  });
});

describe('a new entry typed in a language the page showed', () => {
  test('stays in it when the branch has another default', async () => {
    const list = branchList();
    open('/data/authors?new=authors', startup('de', 'en'));
    await typeName('Jürgen');

    await list.answer(branchIn('en', 'de'));
    expect((await nameField()).value).toBe('Jürgen');
    create();

    await waitFor(() => expect(stored()).toEqual([['de']]));
  });

  test('is refused and kept when the branch does not have it', async () => {
    const list = branchList();
    open('/data/authors?new=authors', startup('de', 'en'));
    await typeName('Jürgen');

    await list.answer(branchIn('en', 'fr'));
    create();

    expect(await screen.findByText("German isn't one of your site's languages")).toBeDefined();
    expect((await nameField()).value).toBe('Jürgen');
    expect(stored()).toEqual([]);
  });

  test("is kept when the address's language turns out not to be on the site", async () => {
    const list = branchList();
    open('/data/authors?new=authors&locale=ka');
    await typeName('ნინო');

    await list.answer(branchIn('en', 'fr'));
    expect((await nameField()).value).toBe('ნინო');
    create();

    expect(await screen.findByText("Georgian isn't one of your site's languages")).toBeDefined();
    expect(stored()).toEqual([]);
  });
});

describe('an open entry', () => {
  test.each([
    ['none known', undefined],
    ["the last branch's", startup('en', 'ka')],
  ])('keeps its form and its edits when the languages arrive (%s before)', async (_before, locales) => {
    const list = branchList();
    const id = await seed('anna', ['en', 'de']);
    open(`/data/authors?entry=${id}`, locales);
    await waitFor(async () => expect((await nameField()).value).toBe('anna en'));
    const field = await nameField();
    await typeName('Anna edited');

    await list.answer(branchIn('de', 'en'));

    expect(await nameField()).toBe(field);
    expect(field.value).toBe('Anna edited');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const text = async (locale: string) => (await testApi.getLocalized(id, locale))?.localized.content.data;
    await waitFor(async () => expect(await text('en')).toEqual({ name: 'Anna edited' }));
    expect(await text('de')).toEqual({ name: 'anna de' });
    // The new languages are on offer all the same.
    const panel = screen.getByTestId('edit-data-dialog');
    fireEvent.click(within(panel).getByRole('combobox', { name: 'Language' }));
    pressOption(await screen.findByTestId('locale-option-de'));
    await waitFor(async () => expect((await nameField()).value).toBe('anna de'));
  });

  test("keeps a single-entry collection's form and its edits", async () => {
    const list = branchList();
    await seed('settings', ['en', 'de'], 'settings');
    open('/data/settings');
    await waitFor(async () => expect((await nameField()).value).toBe('settings en'));
    await typeName('Acme');

    await list.answer(branchIn('de', 'en'));

    expect((await nameField()).value).toBe('Acme');
    expect((await offered()).chosen).toBe('English');
  });
});

test('an entry still loading as the languages arrive opens in their default', async () => {
  const list = branchList();
  const id = await seed('anna', ['en', 'de']);
  const client = getContentAPIClient();
  const getData = client.getData.bind(client);
  const held = Promise.withResolvers<void>();
  const reads = spyOn(client, 'getData').mockImplementation(async (...args) => {
    await held.promise;
    return getData(...args);
  });
  onTestFinished(() => reads.mockRestore());
  open(`/data/authors?entry=${id}`, startup('en', 'ka'));

  await list.answer(branchIn('de', 'en'));
  await act(async () => held.resolve());

  await waitFor(async () => expect((await nameField()).value).toBe('anna de'));
});

async function ask() {
  fireEvent.click(await screen.findByRole('button', { name: 'More actions for anna en' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  return screen.findByRole('dialog', { name: 'Delete data entry' });
}

describe('deleting an entry of several languages before they arrive', () => {
  test.each([
    ['Delete English version', [['de']]],
    ['Delete in all languages', []],
  ])('asks about one language and about all apart: %s', async (button, left) => {
    const list = branchList();
    await seed('anna', ['en', 'de']);
    open('/data/authors');
    const dialog = await ask();
    // The question on screen keeps meaning what it says.
    await list.answer(branchIn('de', 'en'));
    fireEvent.click(within(dialog).getByRole('button', { name: button }));

    await waitFor(() => expect(stored()).toEqual(left));
  });
});

async function seedFragment() {
  const created = await testApi.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type: 'mdx',
    name: 'intro',
    meta: { title: 'Intro' },
    locales: Object.fromEntries(
      ['en', 'de'].map((locale) => [locale, { meta: { title: 'Intro' }, content: { mdx: `# Intro ${locale}` } }]),
    ),
  });
  if (!created.id) throw new Error('the fragment was not created');
  return created.id;
}

/** The languages of each fragment. */
const fragments = () =>
  Array.from(testApi.listAllContent({ kind: 'fragment' })).map((entry) => Object.keys(entry.locales));

describe('a fragment', () => {
  test("opens at once in the startup default, then offers the branch's languages without replacing the editor", async () => {
    const list = branchList();
    const id = await seedFragment();
    open(`/fragments/${id}`, startup('en', 'ka'));
    const editor = await screen.findByDisplayValue('# Intro en');
    fireEvent.change(editor, { target: { value: '# Draft' } });

    await list.answer(branchIn('de', 'en'));

    expect(screen.getByLabelText('Fragment markdown')).toBe(editor);
    expect(editor).toHaveValue('# Draft');
    const select = screen.getByRole('combobox', { name: 'Locale' });
    expect(select.textContent).toBe('en');
    fireEvent.click(select);
    await screen.findByTestId('locale-option-de');
    expect(screen.queryByTestId('locale-option-ka')).toBeNull();
  });

  test('created before the languages arrive is stored once, in the default language', async () => {
    const list = branchList();
    open('/new-fragment');
    fireEvent.change(await screen.findByTestId('fragment-title-input'), { target: { value: 'Hallo' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));

    await list.answer(branchIn('de', 'en'));

    await waitFor(() => expect(fragments()).toEqual([['de']]));
  });

  test('is not created, and its title stays, when the languages cannot be read', async () => {
    const list = branchList();
    open('/new-fragment');
    await list.fail();
    const title = await screen.findByTestId('fragment-title-input');
    fireEvent.change(title, { target: { value: 'Hallo' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));

    expect(await screen.findByText("Couldn't read your site's languages. Try again.")).toBeDefined();
    expect(title).toHaveValue('Hallo');
    expect(fragments()).toEqual([]);
  });
});

test('a new entry is refused and kept when the languages never arrive', async () => {
  branchList();
  open('/data/authors?new=authors', startup('de', 'en'));
  await typeName('Anna');
  jest.useFakeTimers();
  try {
    create();
    await act(async () => jest.advanceTimersByTime(10_001));
  } finally {
    jest.useRealTimers();
  }

  expect(await screen.findByText("Couldn't read your site's languages. Try again.")).toBeDefined();
  expect((await nameField()).value).toBe('Anna');
  expect(stored()).toEqual([]);
});
