/// <reference lib="dom" />
/**
 * One language setting for the Data page and its panel: the page's `?locale=`, chosen by language name on the page or
 * in the panel, where a change asks first as leaving the entry does. An entry with no version in the page language
 * shows the default language's values muted with a badge, and its panel shows them to read with a way to add the
 * missing version (data-add-translation tests) instead of opening a form. Nothing new is made in a language the site
 * does not have. A site of one language shows no language controls and no such markers, and its page language is
 * always its one.
 */
import { afterEach, beforeEach, describe, expect, mock, onTestFinished, spyOn, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import { DataOverview } from '../src/components/data/DataOverview.js';
import type { DataSchemas } from '../src/data-schemas.js';
import type { DraftToolsHost } from '../src/draft-tools.js';
import { defineDataSchema } from '../src/host-schema.js';
import { dropHeldDataValues, hasHeldDataValues } from '../src/live/data-binding.js';
import { configureUI, type UIConfig } from '../src/ui-config.js';
import { createFakeDocChannel, type FakeDocChannelOptions } from './fake-doc-channel.js';
import { requiredBio, siteSettingsFields, teamMemberFields } from './fixtures/typia/host-schemas.js';
import { pressOption, setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  // The content API takes French files too; the editor's site has only English and Georgian.
  setupTestAPI('/__cms/api', {
    sites: { default: { locales: ['en', 'ka', 'fr'], defaultLocale: 'en' } },
    globalLocales: ['en', 'ka', 'fr'],
  });
});

afterEach(() => {
  cleanup();
  dropHeldDataValues();
  testApi?.clear();
  configureUI({ readOnly: undefined });
});

const authors: DataSchemas = { authors: requiredBio };
const settings = defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single: true });

/** The editor's site languages, the first its default. */
function site(list: string[], more: Partial<UIConfig> = {}) {
  configureUI({ locales: { list, defaultLocale: list[0] ?? 'en' }, ...more });
}

/** An entry, an author unless `collection` says, with a version in each language of `versions`; returns its id. */
async function seed(name: string, versions: Record<string, Record<string, string>>, collection = 'authors') {
  const created = await testApi.createContent({
    kind: 'data',
    collection,
    type: 'json',
    name,
    meta: { title: name },
    locales: Object.fromEntries(
      Object.entries(versions).map(([locale, data]) => [
        locale,
        { meta: { title: data.name ?? name }, content: { data } },
      ]),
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

/** The table row named `name`; behind an open panel, as the hidden page it is then. */
const row = async (name: string) => {
  const button = await screen.findByRole('button', { name, hidden: true });
  const tr = button.closest('tr');
  if (!tr) throw new Error(`${name} is not in a table row`);
  return tr;
};

/** Chooses the language `code` in the select named Language inside `scope`. */
async function choose(scope: HTMLElement, code: string) {
  fireEvent.click(within(scope).getByRole('combobox', { name: 'Language' }));
  pressOption(await screen.findByTestId(`locale-option-${code}`));
}

/** The panel, once it shows `text` when given. */
async function openPanel(text?: string) {
  const panel = await screen.findByTestId('edit-data-dialog');
  if (text) await within(panel).findByText(text);
  // The panel starts listening for clicks outside it a tick after it opens.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return panel;
}

function nameField(panel: HTMLElement, value = 'Anna') {
  return waitFor(() => {
    const name = within(panel).getByLabelText<HTMLInputElement>(/^Name/);
    expect(name.value).toBe(value);
    return name;
  });
}

/** Writes into a shared draft, as a live editor does; records each doc the editor opens. */
function editLive(data: JsonObject, options: FakeDocChannelOptions = {}, more: Partial<UIConfig> = {}) {
  const fake = createFakeDocChannel({ data }, options);
  const opens: string[] = [];
  const open = fake.channel.open.bind(fake.channel);
  fake.channel.open = (req, signal) => {
    opens.push(`${req.id}:${req.locale}`);
    return open(req, signal);
  };
  site(['en', 'ka'], { docChannel: fake.channel, siteId: 'web', ...more });
  return { fake, opens };
}

describe('a Data page in a language an entry has no version in', () => {
  test("shows that entry's default-language values muted, with a badge naming the language", async () => {
    site(['en', 'ka']);
    await seed('anna', { en: { name: 'Anna', email: 'anna@example.com' } });
    await seed('bob', { en: { name: 'Bob' }, ka: { name: 'ბობ' } });
    openData('/data/authors?locale=ka');

    const anna = await row('Anna');
    expect(within(anna).getByText('Not in Georgian yet')).toBeDefined();
    // Muted in words' colour, not see-through: the name and the value in its column.
    expect(within(anna).getByRole('button', { name: 'Anna' }).className).toContain('text-muted');
    const cell = (await within(anna).findAllByText('anna@example.com')).map((text) =>
      text.closest('td.md\\:table-cell'),
    );
    expect(cell.find(Boolean)?.className).toContain('text-muted');
    const bob = await row('ბობ');
    expect(within(bob).queryByText(/^Not in/)).toBeNull();
    expect(within(bob).getByRole('button', { name: 'ბობ' }).className).not.toContain('text-muted');
  });

  test('opens it in the page language: no form and no live doc, a preview of English and a way to add Georgian', async () => {
    const id = await seed('anna', { en: { name: 'Anna', email: 'anna@example.com' } });
    const { opens } = editLive({ name: 'Anna' });
    const router = openData('/data/authors?locale=ka');

    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));
    const panel = await openPanel('No Georgian version yet');

    expect(within(panel).getByRole('button', { name: 'Add Georgian version' })).toBeDefined();
    const preview = await within(panel).findByDisplayValue<HTMLInputElement>('anna@example.com');
    expect(preview.readOnly).toBe(true);
    expect(within(panel).queryByRole('button', { name: /^(Save|Create)$/ })).toBeNull();
    expect(params(router).get('locale')).toBe('ka');
    expect(params(router).get('entry')).toBe(id);
    expect(opens).toEqual([]);
  });

  test('switches the page to English with the panel language select and opens the form there', async () => {
    site(['en', 'ka']);
    await seed('anna', { en: { name: 'Anna' } });
    const router = openData('/data/authors?locale=ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));
    const panel = await openPanel('No Georgian version yet');

    await choose(panel, 'en');

    const name = await nameField(panel);
    expect(name.readOnly).toBe(false);
    expect(params(router).get('locale')).toBe('en');
    expect(within(panel).queryByText('No Georgian version yet')).toBeNull();
    // The page follows: its rows are in English now.
    expect(within(await row('Anna')).queryByText(/^Not in/)).toBeNull();
  });
});

describe('the language select', () => {
  test('names the languages, the page language chosen, and tags a file in one the site no longer has', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, fr: { name: 'Anne' } });
    openData(`/data/authors?entry=${id}`);
    const panel = await openPanel();
    await nameField(panel);

    const select = within(panel).getByRole('combobox', { name: 'Language' });
    expect(select.textContent).toContain('English');
    fireEvent.click(select);

    expect((await screen.findByTestId('locale-option-en')).textContent).toBe('English');
    expect(screen.getByTestId('locale-option-ka').textContent).toBe('Georgian · no version yet');
    expect(screen.getByTestId('locale-option-fr').textContent).toBe('French · Not on site');
  });

  test("on the page changes the page's language", async () => {
    site(['en', 'ka']);
    await seed('anna', { en: { name: 'Anna' } });
    const router = openData('/data');
    await screen.findByRole('button', { name: 'Anna' });

    await choose(document.body, 'ka');

    await waitFor(() => expect(params(router).get('locale')).toBe('ka'));
    expect(within(await row('Anna')).getByText('Not in Georgian yet')).toBeDefined();
  });

  test('closes its list on Escape, leaving the panel open', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    openData(`/data/authors?entry=${id}`);
    const panel = await openPanel();
    await nameField(panel);

    fireEvent.keyDown(within(panel).getByRole('combobox', { name: 'Language' }), { key: 'ArrowDown' });
    fireEvent.keyDown(await screen.findByRole('listbox'), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('listbox') === null).toBe(true));
    expect(screen.getByTestId('edit-data-dialog')).toBeDefined();
  });
});

describe('changing the language in the panel', () => {
  test('asks first, and keeps the language, the edits and the reason when Save refuses them', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    const router = openData(`/data/authors?entry=${id}`);
    const panel = await openPanel();
    await nameField(panel);
    fireEvent.change(within(panel).getByLabelText(/^Email/), { target: { value: 'nope' } });

    await choose(panel, 'ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));

    expect(await within(panel).findByText('Not saved: fix Email')).toBeDefined();
    // The refusal shows at once; the question closes with the router's reset, a render that can land a moment later.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save & Continue' })).toBeNull());
    expect(params(router).get('locale')).toBeNull();
    expect(within(panel).getByLabelText<HTMLInputElement>(/^Email/).value).toBe('nope');
  });

  test('to a version the entry still has, after someone deleted the one it showed, edits and deletes that one', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    openData(`/data/authors?entry=${id}&locale=ka`);
    const panel = await openPanel();
    const name = await nameField(panel, 'ანა');
    const etag = (await testApi.getLocalized(id, 'ka'))?.localized.etag ?? '';
    await testApi.deleteLocalized({ id, locale: 'ka', etag });
    fireEvent.change(name, { target: { value: 'ანი' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(await within(panel).findByText('This entry was deleted or renamed outside the editor')).toBeDefined();

    await choose(panel, 'en');

    await nameField(panel);
    expect(await within(panel).findByText('Saved')).toBeDefined();
    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeDefined();
  });

  test("shows the new language's values with no field messages once the edits are discarded", async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    openData(`/data/authors?entry=${id}`);
    const panel = await openPanel();
    await nameField(panel);
    fireEvent.change(within(panel).getByLabelText(/^Email/), { target: { value: 'nope' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(await within(panel).findByText('Enter an email address, like name@example.com')).toBeDefined();

    await choose(panel, 'ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));

    await nameField(panel, 'ანა');
    expect(within(panel).queryByText('Enter an email address, like name@example.com')).toBeNull();
    expect(within(panel).queryByText('Not saved: fix Email')).toBeNull();
  });

  test('asks before dropping values held invalid in a live editor, and drops them only on Leave anyway', async () => {
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    const { fake, opens } = editLive({ name: 'Anna' });
    const router = openData(`/data/authors?entry=${id}`);
    const panel = await openPanel();
    await nameField(panel);
    fireEvent.change(within(panel).getByLabelText(/^Email/), { target: { value: 'not-an-email' } });
    // Named as the form labels it, here and in what the host says when asked to sync.
    const held = "Email isn't valid yet, so it hasn't been saved.";
    expect(fake.channel.held()).toBe(held);

    await choose(panel, 'ka');
    expect(await screen.findByText(held)).toBeDefined();
    expect(screen.queryByText(/haven't reached the server/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));

    await waitFor(() => expect(screen.queryByText('Changes not synced yet')).toBeNull());
    expect(within(panel).getByLabelText<HTMLInputElement>(/^Email/).value).toBe('not-an-email');
    expect(params(router).get('locale')).toBeNull();
    expect(opens).toEqual([`${id}:en`]);

    await choose(panel, 'ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));

    await waitFor(() => expect(opens).toEqual([`${id}:en`, `${id}:ka`]));
    expect(params(router).get('locale')).toBe('ka');
    expect(hasHeldDataValues()).toBe(false);
    expect(fake.channel.held()).toBeNull();
  });

  test("drops the last language's save status with its form", async () => {
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    const { fake } = editLive({ name: 'Anna' }, { holdOpen: true });
    const router = openData(`/data/authors?entry=${id}`);
    const panel = await openPanel();
    await act(async () => fake.releaseOpens());
    await nameField(panel);
    fireEvent.change(within(panel).getByLabelText(/^Email/), { target: { value: 'not-an-email' } });
    expect(await within(panel).findByText('Not saved: fix Email')).toBeDefined();

    // Georgian's doc does not open yet, so its form says nothing of its own.
    await choose(panel, 'ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));

    await waitFor(() => expect(params(router).get('locale')).toBe('ka'));
    expect(within(panel).queryByText('Not saved: fix Email')).toBeNull();
  });

  test("discards the language the form shows from the entry's menu", async () => {
    const discardPage = mock(async () => ({ ok: true as const }));
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    editLive({ name: 'Anna' }, {}, { draftTools: draftTools(discardPage) });
    openData(`/data/authors?entry=${id}`);
    const panel = await openPanel();
    await nameField(panel);

    await choose(panel, 'ka');
    await waitFor(() =>
      expect(within(panel).getByRole('combobox', { name: 'Language' }).textContent).toContain('Georgian'),
    );
    await nameField(panel);
    fireEvent.click(await within(panel).findByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Discard changes' }));

    await waitFor(() => expect(discardPage).toHaveBeenCalledWith({ site: 'web', id, locale: 'ka' }));
  });

  test('never shows values typed in one language on the row read in another', async () => {
    const id = await seed('bob', { en: { name: 'Bob' }, ka: { name: 'ბობ' } });
    const { fake, opens } = editLive({ name: 'ბობ' }, { holdOpen: true });
    openData(`/data/authors?locale=ka&entry=${id}`);
    const panel = await openPanel();
    await act(async () => fake.releaseOpens());
    fireEvent.change(await nameField(panel, 'ბობ'), { target: { value: 'ბობი' } });
    expect(await row('ბობი')).toBeDefined();

    // English's doc does not open yet, so its form reports nothing while the row reads English.
    await choose(panel, 'en');
    await waitFor(() => expect(opens).toEqual([`${id}:ka`, `${id}:en`]));

    expect(await row('Bob')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'ბობი', hidden: true })).toBeNull();
  });
});

describe("a single-entry collection's page", () => {
  test('says when its entry has no version in the page language, and edits it once the page is in English', async () => {
    site(['en', 'ka']);
    await seed('settings', { en: { siteName: 'Acme' }, fr: { siteName: 'Acmé' } }, 'settings');
    const router = openData('/data/settings?locale=ka', { settings });

    expect(await screen.findByText('No Georgian version yet')).toBeDefined();
    expect((await screen.findByDisplayValue<HTMLInputElement>('Acme')).readOnly).toBe(true);
    fireEvent.click(screen.getByRole('combobox', { name: 'Language' }));
    expect((await screen.findByTestId('locale-option-ka')).textContent).toBe('Georgian · no version yet');
    expect(screen.getByTestId('locale-option-fr').textContent).toBe('French · Not on site');

    pressOption(screen.getByTestId('locale-option-en'));

    await waitFor(() => {
      const siteName = screen.getByLabelText<HTMLInputElement>(/^Site Name/);
      expect(siteName.readOnly).toBe(false);
      expect(siteName.value).toBe('Acme');
    });
    expect(params(router).get('locale')).toBe('en');
  });
});

describe('the panel of an entry with no version in the page language', () => {
  test('offers a read-only editor the English version to view, and says when it cannot be read', async () => {
    site(['en', 'ka'], { readOnly: { reason: 'Your trial has ended.' } });
    await seed('anna', { en: { name: 'Anna' } });
    const read = spyOn(getContentAPIClient(), 'getLocalized').mockImplementation(async () => {
      throw new Error('offline');
    });
    onTestFinished(() => read.mockRestore());
    openData('/data/authors?locale=ka');

    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));
    const panel = await openPanel('No Georgian version yet');

    expect(within(panel).getByRole('button', { name: 'Switch to English to view' })).toBeDefined();
    expect(await within(panel).findByText("Couldn't load the English version.")).toBeDefined();
  });
});

describe('a page in a language the site does not have', () => {
  test('makes nothing new in it and says why', async () => {
    site(['en', 'ka']);
    await seed('anna', { en: { name: 'Anna' }, fr: { name: 'Anne' } });
    const router = openData('/data?locale=fr', { authors: requiredBio, settings });

    const newEntry = await screen.findByRole('button', { name: 'New entry in Authors' });
    expect(newEntry.matches(':disabled, [aria-disabled="true"]')).toBe(true);
    expect(screen.getByText("French isn't one of your site's languages")).toBeDefined();
    // Still focusable (no native disabled), it says why it does nothing.
    expect(newEntry.hasAttribute('disabled')).toBe(false);
    expect(document.getElementById(newEntry.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      "French isn't one of your site's languages",
    );
    expect(screen.queryByRole('link', { name: 'Set up Site settings' })).toBeNull();

    await act(() => router.navigate('/data/settings?locale=fr'));
    const setUp = await screen.findByRole('button', { name: 'Set up' });
    expect(setUp.matches(':disabled, [aria-disabled="true"]')).toBe(true);
    expect(document.getElementById(setUp.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      "French isn't one of your site's languages",
    );

    // Not even by its address.
    await act(() => router.navigate('/data/authors?locale=fr&new=authors'));
    await row('Anne');
    expect(screen.queryByTestId('edit-data-dialog')).toBeNull();
  });
});

describe('a new entry', () => {
  test("is created in the page's language", async () => {
    site(['en', 'ka']);
    await seed('anna', { en: { name: 'Anna' } });
    openData('/data/authors?locale=ka');
    fireEvent.click(await screen.findByRole('button', { name: 'New entry in Authors' }));
    const panel = await openPanel();
    fireEvent.change(await nameField(panel, ''), { target: { value: 'ნინო' } });

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      const made = Array.from(testApi.listAllContent({ kind: 'data', collection: 'authors' })).find(
        (entry) => entry.locales.ka?.name === 'nino',
      );
      expect(made && Object.keys(made.locales)).toEqual(['ka']);
    });
  });
});

describe('a site of one language', () => {
  test('creates a new entry in its language, whatever the address says', async () => {
    site(['en']);
    openData('/data/authors?locale=ka');
    fireEvent.click(await screen.findByRole('button', { name: 'New entry in Authors' }));
    const panel = await openPanel();
    fireEvent.change(await nameField(panel, ''), { target: { value: 'Nino' } });

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      const [made] = Array.from(testApi.listAllContent({ kind: 'data', collection: 'authors' }));
      expect(made && Object.keys(made.locales)).toEqual(['en']);
    });
  });

  test('shows no language select, no badge and no missing version, whatever the address says', async () => {
    site(['en']);
    await seed('anna', { en: { name: 'Anna' } });
    openData('/data/authors?locale=ka');

    const anna = await row('Anna');
    expect(within(anna).queryByText(/^Not in/)).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Language' })).toBeNull();

    fireEvent.click(within(anna).getByRole('button', { name: 'Anna' }));
    const panel = await openPanel();
    expect((await nameField(panel)).readOnly).toBe(false);
    expect(within(panel).queryByText(/version yet$/)).toBeNull();
    expect(within(panel).queryByRole('combobox', { name: 'Language' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: /^(Switch|Add) / })).toBeNull();
  });
});

test("a table shows dates in the editor's language, not the page's", async () => {
  site(['en', 'ka']);
  const joined = '2026-03-15T12:00:00Z';
  await seed('ana', { en: { name: 'Ana', joined }, ka: { name: 'ანა', joined } }, 'team');
  openData('/data/team?locale=ka', { team: teamMemberFields });

  const ana = await row('ანა');

  expect(await within(ana).findByText(new Intl.DateTimeFormat('en').format(Date.parse(joined)))).toBeDefined();
});

function draftTools(discardPage: DraftToolsHost['discardPage']): DraftToolsHost {
  return {
    listConflicts: async () => [],
    resolveConflict: async () => ({ ok: true }),
    discardPage,
    listVersions: async () => [],
    restoreVersion: async () => ({ ok: true, kept: [] }),
    listPageNotes: async () => [],
  };
}
