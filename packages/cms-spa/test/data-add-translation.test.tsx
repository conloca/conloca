/// <reference lib="dom" />
/**
 * "Add <Language> version": an entry with no version in the page language gets one that starts from its main language's
 * values, titled by the shared title rule, and the panel then edits it in the page language. A refusal says why in
 * the panel, whether the content API throws it or answers it. Nothing offers it where nothing could be added.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import type { AddLocaleResult, JsonObject } from '@conloca/content-api';
import { APIClientError, ErrorCodes, getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import { DataOverview } from '../src/components/data/DataOverview.js';
import type { DataSchemas } from '../src/data-schemas.js';
import { defineDataSchema } from '../src/host-schema.js';
import { dropHeldDataValues } from '../src/live/data-binding.js';
import { configureUI, type UIConfig } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { bioFields, requiredBio, siteSettingsFields, teamMemberFields } from './fixtures/typia/host-schemas.js';
import { setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  // The content API takes French files too; the editor's site has only the languages each test gives it.
  setupTestAPI('/__cms/api', {
    sites: { default: { locales: ['en', 'ka', 'fr'], defaultLocale: 'en' } },
    globalLocales: ['en', 'ka', 'fr'],
  });
});

afterEach(() => {
  cleanup();
  dropHeldDataValues();
  testApi?.clear();
  configureUI({ readOnly: undefined, docChannel: undefined });
});

const authors: DataSchemas = { authors: requiredBio };

/** The editor's site languages, the first its default. */
function site(list: string[], more: Partial<UIConfig> = {}) {
  configureUI({ locales: { list, defaultLocale: list[0] ?? 'en' }, ...more });
}

/** An entry of `collection` with a version in each language of `versions`, each titled `title`; returns its id. */
async function seed(name: string, versions: Record<string, JsonObject>, collection = 'authors', title = name) {
  const created = await testApi.createContent({
    kind: 'data',
    collection,
    type: 'json',
    name,
    meta: { title },
    locales: Object.fromEntries(
      Object.entries(versions).map(([locale, data]) => [locale, { meta: { title }, content: { data } }]),
    ),
  });
  if (!created.success || !created.id) throw new Error(`${name} was not created`);
  return created.id;
}

/** The Data page at `path`; returns the router, to read where a move led. */
function openData(path: string, dataSchemas = authors) {
  const router = createMemoryRouter(
    [
      { path: '/data', element: <DataOverview dataSchemas={dataSchemas} /> },
      { path: '/data/:collection', element: <DataCollectionPage dataSchemas={dataSchemas} /> },
    ],
    { initialEntries: [path] },
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const params = (router: ReturnType<typeof openData>) => new URLSearchParams(router.state.location.search);

/** The panel, once it shows `text`. */
async function openPanel(text: RegExp | string) {
  const panel = await screen.findByTestId('edit-data-dialog');
  await within(panel).findByText(text);
  // The panel starts listening for clicks outside it a tick after it opens.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return panel;
}

/** Spies on the content API's add of a language, which goes on to the real one unless a test answers it. */
function addRequests() {
  const add = spyOn(getContentAPIClient(), 'addLocale');
  onTestFinished(() => add.mockRestore());
  return add;
}

/** Clicks "Add Georgian version" in `panel` once the English version it copies is read. */
async function addGeorgian(panel: HTMLElement) {
  const button = within(panel).getByRole('button', { name: 'Add Georgian version' });
  await waitFor(() => expect(button.matches(':disabled')).toBe(false));
  fireEvent.click(button);
}

/** The form's name field, once it shows the loaded `Anna`: the form renders its labels before it fills the values in. */
async function nameField(panel: HTMLElement) {
  const name = await within(panel).findByLabelText<HTMLInputElement>(/^Name/);
  await waitFor(() => expect(name.value).toBe('Anna'));
  return name;
}

/** Changes the English version behind the page's reads, as a teammate's edit does; `null` deletes it. */
async function editEnglish(id: string, name: string | null) {
  const etag = (await testApi.getLocalized(id, 'en'))?.localized.etag ?? '';
  const result =
    name === null
      ? await testApi.deleteLocalized({ id, locale: 'en', etag })
      : await testApi.updateLocalized({ id, locale: 'en', etag, data: { content: { data: { name } } } });
  if (!result.success) throw new Error('the English version did not change');
}

describe('an entry with no version in the page language', () => {
  test('adds one from the English values, titled by them, and opens the Georgian form in the panel', async () => {
    site(['en', 'ka']);
    // The stored title is out of step with the name, as an old entry's can be: the new version is titled by its values.
    const id = await seed('anna', { en: { name: 'Anna', email: 'anna@example.com' } }, 'authors', 'An old title');
    const add = addRequests();
    const router = openData('/data/authors?locale=ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));
    const panel = await openPanel('No Georgian version yet');
    expect(within(panel).queryByRole('button', { name: /^Switch to/ }) === null).toBe(true);

    await addGeorgian(panel);

    await waitFor(() => expect(within(panel).queryByText('No Georgian version yet') === null).toBe(true));
    const name = await nameField(panel);
    expect(name.value).toBe('Anna');
    expect(name.readOnly).toBe(false);
    // The button the focus was on is gone: the new version's first field takes it.
    await waitFor(() => expect(document.activeElement === name).toBe(true));
    expect(add.mock.calls).toEqual([
      [
        {
          id,
          locale: 'ka',
          meta: { title: 'Anna' },
          content: { data: { name: 'Anna', email: 'anna@example.com' } },
        },
      ],
    ]);
    const georgian = await testApi.getLocalized(id, 'ka');
    expect(georgian?.localized.meta.title).toBe('Anna');
    expect(georgian?.localized.content.data).toEqual({ name: 'Anna', email: 'anna@example.com' });
    expect(params(router).get('locale')).toBe('ka');
    expect(params(router).get('entry')).toBe(id);
    // The row is read in Georgian now.
    const row = (await screen.findByRole('button', { name: 'Anna', hidden: true })).closest('tr');
    expect(row?.textContent).not.toContain('Not in');
  });

  test('copies the English values as they are now, not as the page first read them', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' } });
    const add = addRequests();
    openData('/data/authors?locale=ka');
    // The page has read the English values for its row.
    const row = await screen.findByRole('button', { name: 'Anna' });
    await editEnglish(id, 'Anna Beridze');
    fireEvent.click(row);
    const panel = await openPanel('No Georgian version yet');
    // The preview reads them again as it opens.
    await within(panel).findByDisplayValue('Anna Beridze');
    await editEnglish(id, 'Ana Beridze');

    await addGeorgian(panel);

    await waitFor(() => expect(within(panel).queryByText('No Georgian version yet') === null).toBe(true));
    expect(add.mock.calls.map(([input]) => input.content)).toEqual([{ data: { name: 'Ana Beridze' } }]);
    expect((await testApi.getLocalized(id, 'ka'))?.localized.content.data).toEqual({ name: 'Ana Beridze' });
  });

  test('adds nothing, and says so, when the English version is gone by the time it is added', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, fr: { name: 'Anne' } });
    const add = addRequests();
    openData(`/data/authors?locale=ka&entry=${id}`);
    const panel = await openPanel('No Georgian version yet');
    await within(panel).findByDisplayValue('Anna');
    await editEnglish(id, null);

    fireEvent.click(within(panel).getByRole('button', { name: 'Add Georgian version' }));

    expect((await within(panel).findByRole('alert')).textContent).toBe("Couldn't load the English version.");
    expect(add).not.toHaveBeenCalled();
  });

  test('forgets a refusal once the page moves to another language the entry has no version in', async () => {
    site(['en', 'ka', 'fr']);
    const id = await seed('anna', { en: { name: 'Anna' } });
    addRequests().mockImplementation(async () => ({ success: false, reason: 'busy', error: new Error('busy') }));
    const router = openData(`/data/authors?locale=ka&entry=${id}`);
    const panel = await openPanel('No Georgian version yet');
    await addGeorgian(panel);
    await within(panel).findByRole('alert');

    await act(() => router.navigate(`/data/authors?locale=fr&entry=${id}`));

    await within(panel).findByText('No French version yet');
    expect(within(panel).queryByRole('alert') === null).toBe(true);
    expect(within(panel).getByRole('button', { name: 'Add French version' }).matches(':disabled')).toBe(false);
  });

  test.each([
    ['the field the schema names, over the others', 'team', { name: 'Ana', role: 'Editor', featured: true }, 'Editor'],
    ['the ID, when no field names it', 'bios', { bio: 'Writes about the mountains of Svaneti.' }, 'ana'],
  ])('titles the new version by %s', async (_rule, collection, data, title) => {
    site(['en', 'ka']);
    const schemas: DataSchemas = {
      team: defineDataSchema({ ...teamMemberFields, titleField: 'role' }),
      bios: bioFields,
    };
    const id = await seed('ana', { en: data }, collection, 'An old title');
    openData(`/data/${collection}?locale=ka&entry=${id}`, schemas);
    const panel = await openPanel('No Georgian version yet');

    await addGeorgian(panel);

    await waitFor(() => expect(within(panel).queryByText('No Georgian version yet') === null).toBe(true));
    expect((await testApi.getLocalized(id, 'ka'))?.localized.meta.title).toBe(title);
  });

  test("opens the new version's shared draft once it is added, and no draft before", async () => {
    const id = await seed('anna', { en: { name: 'Anna' } });
    const fake = createFakeDocChannel({ data: { name: 'Anna' } });
    const opens: string[] = [];
    const open = fake.channel.open.bind(fake.channel);
    fake.channel.open = (req, signal) => {
      opens.push(`${req.id}:${req.locale}`);
      return open(req, signal);
    };
    site(['en', 'ka'], { docChannel: fake.channel, siteId: 'web' });
    openData(`/data/authors?locale=ka&entry=${id}`);
    const panel = await openPanel('No Georgian version yet');
    expect(opens).toEqual([]);

    await addGeorgian(panel);

    await waitFor(() => expect(opens).toEqual([`${id}:ka`]));
    const name = await nameField(panel);
    expect(name.readOnly).toBe(false);
    await waitFor(() => expect(document.activeElement === name).toBe(true));
  });

  test('added back after its version was deleted in the same panel, shows the new version', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    openData(`/data/authors?entry=${id}&locale=ka`);
    const panel = await openPanel(/^Name/);
    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete data entry' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Georgian version' }));
    await within(panel).findByText('No Georgian version yet');

    await addGeorgian(panel);

    await waitFor(() => expect(within(panel).queryByText('No Georgian version yet') === null).toBe(true));
    const name = await nameField(panel);
    expect(name.value).toBe('Anna');
    expect(name.readOnly).toBe(false);
    expect((await testApi.getLocalized(id, 'ka'))?.localized.content.data).toEqual({ name: 'Anna' });
  });

  test.each([
    [
      'the content API throws that the entry has the language',
      async (): Promise<AddLocaleResult> => {
        throw new APIClientError('Content anna already has locale ka', ErrorCodes.ALREADY_EXISTS);
      },
      'A version in this language already exists under this name.',
    ],
    [
      'the content API answers that another entry has the file',
      async (): Promise<AddLocaleResult> => ({
        success: false,
        reason: 'locale_exists',
        error: new Error('data/authors/anna.ka.json already exists'),
        existingId: 'data-anna-ka',
      }),
      'Another entry already uses this name in this language.',
    ],
    [
      'the content API answers that the version is too large',
      async (): Promise<AddLocaleResult> => ({
        success: false,
        reason: 'page_too_large',
        error: new Error('413 page-too-large'),
      }),
      'This is too large to save. Remove some content, then try again.',
    ],
    [
      'the content API answers that the branch is busy',
      async (): Promise<AddLocaleResult> => ({
        success: false,
        reason: 'busy',
        error: new Error('503 the branch is busy'),
      }),
      'Too many large pages are open on this branch. Try again in a moment.',
    ],
  ])('says why it was not added when %s, and lets it be tried again', async (_how, refuse, reason) => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' } });
    addRequests().mockImplementation(refuse);
    openData(`/data/authors?locale=ka&entry=${id}`);
    const panel = await openPanel('No Georgian version yet');

    await addGeorgian(panel);

    expect((await within(panel).findByRole('alert')).textContent).toBe(reason);
    expect(within(panel).getByText('No Georgian version yet')).toBeDefined();
    expect(within(panel).getByRole('button', { name: 'Add Georgian version' }).matches(':disabled')).toBe(false);
    expect(Object.keys((await testApi.getContent(id))?.locales ?? {})).toEqual(['en']);
  });
});

describe("a single-entry collection's page", () => {
  test('adds the version in the page language, titled by the collection, and edits it there', async () => {
    site(['en', 'ka']);
    const settings = defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single: true });
    const id = await seed('settings', { en: { siteName: 'Acme' } }, 'settings');
    const add = addRequests();
    openData('/data/settings?locale=ka', { settings });
    await screen.findByText('No Georgian version yet');

    await addGeorgian(document.body);

    await waitFor(() => expect(screen.queryByText('No Georgian version yet') === null).toBe(true));
    expect(add.mock.calls.map(([input]) => input.content)).toEqual([{ data: { siteName: 'Acme' } }]);
    const georgian = await testApi.getLocalized(id, 'ka');
    expect(georgian?.localized.content.data).toEqual({ siteName: 'Acme' });
    expect(georgian?.localized.meta.title).toBe('Site settings');
    expect((await testApi.getLocalized(id, 'en'))?.localized.content.data).toEqual({ siteName: 'Acme' });

    // The form renders its labels before it fills in the loaded values.
    await waitFor(() => {
      const siteName = screen.getByLabelText<HTMLInputElement>(/^Site Name/);
      expect(siteName.readOnly).toBe(false);
      expect(siteName).toBeEnabled();
      expect(siteName.value).toBe('Acme');
      expect(document.activeElement === siteName).toBe(true);
    });
  });
});

describe('nothing offers to add a version', () => {
  test('on a site of one language, whatever the address says', async () => {
    site(['en']);
    await seed('anna', { en: { name: 'Anna' } });
    openData('/data/authors?locale=ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));
    const panel = await openPanel(/^Name/);

    expect(within(panel).queryByRole('button', { name: /^Add / }) === null).toBe(true);
    expect(screen.queryByText(/^Not in/) === null).toBe(true);
  });

  test.each([
    ['to an editor who cannot write', '/data/authors?locale=ka', { readOnly: { reason: 'Your trial has ended.' } }],
    ["in a language the site doesn't have", '/data/authors?locale=fr', {}],
  ])('%s, which offers to switch the page to English', async (_who, path, more) => {
    site(['en', 'ka'], more);
    await seed('anna', { en: { name: 'Anna' } });
    const router = openData(path);
    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));
    const panel = await openPanel(/^No \w+ version yet$/);
    expect(within(panel).queryByRole('button', { name: /^Add / }) === null).toBe(true);

    fireEvent.click(within(panel).getByRole('button', { name: /^Switch to English to / }));

    await waitFor(() => expect(params(router).get('locale')).toBe('en'));
    expect((await nameField(panel)).value).toBe('Anna');
  });
});
