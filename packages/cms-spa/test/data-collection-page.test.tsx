/// <reference lib="dom" />
/**
 * A data collection's own page at `/data/:collection`: every entry in a table that searches, sorts by name or last
 * edit and pages by 50; a single-entry collection shows its one entry's form instead, or Set up while it has none.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import type { DataSchemas } from '../src/data-schemas.js';
import { defineDataSchema, type HostSchema } from '../src/host-schema.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { bioFields, requiredBio, siteSettingsFields } from './fixtures/typia/host-schemas.js';
import { clearAPIErrors, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  clearAPIErrors();
  testApi?.clear();
  configureUI({ readOnly: undefined, docChannel: undefined });
});

/** Writes a data entry in English; returns its id. */
async function seed(collection: string, name: string, data: JsonObject = {}, title = name) {
  const created = await testApi.createContent({
    kind: 'data',
    collection,
    type: 'json',
    name,
    meta: { title },
    locales: { en: { meta: { title }, content: { data } } },
  });
  if (!created.success || !created.id) throw new Error(`${name} was not created`);
  return created.id;
}

/** The page at `path`; returns the router, to read where a click led, and the query client. */
function openPage(dataSchemas: DataSchemas, path: string) {
  const router = createMemoryRouter(
    [
      { path: '/data', element: <p>overview</p> },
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
  return { router, queryClient };
}

/** An entry's stored English values. */
async function storedData(id: string) {
  return (await testApi.getLocalized(id, 'en'))?.localized.content.data;
}

/** The names of the table's rows, top to bottom. */
const rowTitles = (table: HTMLElement) =>
  within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('button')[0]?.textContent);

const settings = (single = true) => defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single });

describe('a collection page', () => {
  test('links back to Data and names the collection, with New entry', async () => {
    await seed('authors', 'anna', {}, 'Anna');
    const { router } = openPage({ authors: defineDataSchema({ ...bioFields, label: 'Writers' }) }, '/data/authors');

    expect(await screen.findByRole('heading', { level: 1, name: 'Writers' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '← Data' }).getAttribute('href')).toBe('/data');
    fireEvent.click(await screen.findByRole('button', { name: 'New entry in Writers' }));

    expect(router.state.location.search).toBe('?new=authors');
  });

  test('says under the table that the site sets the order', async () => {
    await seed('authors', 'anna', {}, 'Anna');
    openPage({ authors: bioFields }, '/data/authors');

    await screen.findByRole('table', { name: 'Authors' });
    expect(screen.getByText("The order on your site is set by the site's code.")).toBeTruthy();
  });

  test('says an empty collection has no entries and offers a new one', async () => {
    const { router } = openPage({ authors: bioFields }, '/data/authors');

    await screen.findByText('No entries yet ·', { exact: false });
    fireEvent.click(screen.getByRole('button', { name: 'New entry in Authors' }));

    expect(router.state.location.search).toBe('?new=authors');
  });

  test('finds entries by ID or title', async () => {
    await seed('authors', 'anna', {}, 'Anna');
    await seed('authors', 'bob', {}, 'Robert');
    openPage({ authors: bioFields }, '/data/authors');
    const table = await screen.findByRole('table', { name: 'Authors' });

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Authors' }), { target: { value: 'rob' } });
    expect(rowTitles(table)).toEqual(['Robert']);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Authors' }), { target: { value: 'ANNA' } });
    expect(rowTitles(table)).toEqual(['Anna']);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Authors' }), { target: { value: 'nobody' } });
    expect(screen.getByText('No entries match your search.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(rowTitles(screen.getByRole('table', { name: 'Authors' }))).toEqual(['Anna', 'Robert']);
  });

  test('sorts by name until a header is clicked, then by that header, each click turning the order', async () => {
    await seed('authors', 'cara', {}, 'Cara');
    await Bun.sleep(5);
    await seed('authors', 'alma', {}, 'Alma');
    await Bun.sleep(5);
    await seed('authors', 'bea', {}, 'Bea');
    openPage({ authors: bioFields }, '/data/authors');
    const table = await screen.findByRole('table', { name: 'Authors' });
    const header = (name: string) => within(table).getByRole('columnheader', { name });

    expect(rowTitles(table)).toEqual(['Alma', 'Bea', 'Cara']);
    expect(header('Name').getAttribute('aria-sort')).toBe('ascending');

    fireEvent.click(within(table).getByRole('button', { name: 'Last edited' }));
    expect(rowTitles(table)).toEqual(['Bea', 'Alma', 'Cara']);
    expect(header('Last edited').getAttribute('aria-sort')).toBe('descending');
    expect(header('Name').getAttribute('aria-sort')).toBeNull();

    fireEvent.click(within(table).getByRole('button', { name: 'Last edited' }));
    expect(rowTitles(table)).toEqual(['Cara', 'Alma', 'Bea']);

    fireEvent.click(within(table).getByRole('button', { name: 'Name' }));
    expect(rowTitles(table)).toEqual(['Alma', 'Bea', 'Cara']);
    fireEvent.click(within(table).getByRole('button', { name: 'Name' }));
    expect(rowTitles(table)).toEqual(['Cara', 'Bea', 'Alma']);
  });

  test('shows 50 entries a page, and a search that shrinks the results goes back to the first page', async () => {
    await Promise.all(
      Array.from({ length: 120 }, (_, index) => {
        const number = String(index + 1).padStart(3, '0');
        return seed('authors', `entry-${number}`, {}, `Entry ${number}`);
      }),
    );
    openPage({ authors: bioFields }, '/data/authors');
    const table = await screen.findByRole('table', { name: 'Authors' });
    const pages = screen.getByRole('navigation', { name: 'Pages' });

    expect(rowTitles(table)).toHaveLength(50);
    expect(rowTitles(table)[0]).toBe('Entry 001');
    expect(pages.textContent).toContain('Page 1 of 3');
    expect(within(pages).getByRole('button', { name: 'Previous' })).toBeDisabled();

    fireEvent.click(within(pages).getByRole('button', { name: 'Next' }));
    expect(rowTitles(table)[0]).toBe('Entry 051');
    fireEvent.click(within(pages).getByRole('button', { name: 'Next' }));
    expect(rowTitles(table)).toHaveLength(20);
    expect(rowTitles(table)[0]).toBe('Entry 101');
    expect(within(pages).getByRole('button', { name: 'Next' })).toBeDisabled();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Authors' }), { target: { value: 'entry-00' } });
    expect(rowTitles(screen.getByRole('table', { name: 'Authors' }))).toHaveLength(9);
    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();
  });

  test('keeps the last page that has entries when entries go, and stays on it when entries come', async () => {
    await Promise.all(
      Array.from({ length: 101 }, (_, index) => {
        const number = String(index + 1).padStart(3, '0');
        return seed('authors', `entry-${number}`, {}, `Entry ${number}`);
      }),
    );
    const { queryClient } = openPage({ authors: bioFields }, '/data/authors');
    const pages = await screen.findByRole('navigation', { name: 'Pages' });
    fireEvent.click(within(pages).getByRole('button', { name: 'Next' }));
    fireEvent.click(within(pages).getByRole('button', { name: 'Next' }));
    expect(rowTitles(screen.getByRole('table', { name: 'Authors' }))).toEqual(['Entry 101']);

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Entry 101' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Delete' }));

    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Pages' }).textContent).toContain('Page 2 of 2'));
    expect(rowTitles(screen.getByRole('table', { name: 'Authors' }))[0]).toBe('Entry 051');

    await seed('authors', 'entry-102', {}, 'Entry 102');
    await act(() => queryClient.refetchQueries({ queryKey: ['data'] }));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Pages' }).textContent).toContain(' of 3'));
    expect(screen.getByRole('navigation', { name: 'Pages' }).textContent).toContain('Page 2 of 3');
    expect(rowTitles(screen.getByRole('table', { name: 'Authors' }))[0]).toBe('Entry 051');
  });

  test('shows a loading state, then lists a folder the site does not describe by name, read-only', async () => {
    await seed('notes', 'first-note', {}, 'First note');
    openPage({ authors: bioFields }, '/data/notes');

    expect(screen.getByRole('status').textContent).toContain('Loading data entries…');
    const table = await screen.findByRole('table', { name: 'Notes' });
    expect(within(table).getByRole('button', { name: 'First note' })).toBeTruthy();
    expect(
      screen.getByText("The site's code needs to describe this collection before it can be edited here."),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^New entry/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More actions/ })).toBeNull();
  });

  test('lists a collection with an outdated schema by name, with the notice', async () => {
    const outdated: HostSchema = { validate: bioFields.validate, metadata: JSON.parse('{"version":"3.0"}') };
    await seed('legacy', 'old-entry', {}, 'Old entry');
    openPage({ legacy: outdated }, '/data/legacy');

    expect(await screen.findByTestId('schema-form-outdated-schema')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Old entry' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^New entry/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More actions/ })).toBeNull();
  });

  test('shows a failed list inline with Retry', async () => {
    await seed('authors', 'anna', {}, 'Anna');
    mockAPIError('/data', 500, 'FETCH_ERROR', 'Server error');
    openPage({ authors: bioFields }, '/data/authors');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Couldn't load your data entries.");
    clearAPIErrors();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('button', { name: 'Anna' })).toBeTruthy();
  });

  test('offers no New entry or Delete to a read-only editor', async () => {
    configureUI({ readOnly: { reason: 'Billing' } });
    await seed('authors', 'anna', {}, 'Anna');
    openPage({ authors: bioFields }, '/data/authors');

    await screen.findByRole('button', { name: 'Anna' });
    expect(screen.queryByRole('button', { name: /^New entry/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More actions/ })).toBeNull();
  });
});

describe('a single-entry collection page', () => {
  test("shows its entry's form full width, with no table, ID or Delete", async () => {
    await seed('settings', 'settings', { siteName: 'Acme' }, 'Site settings');
    openPage({ settings: settings() }, '/data/settings');

    expect(await screen.findByRole('heading', { level: 1, name: 'Site settings' })).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Site Name/).value).toBe('Acme'));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(screen.queryByText(/^ID:/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^New entry/ })).toBeNull();
  });

  test('with no entry offers Set up, which creates it from the form, named after the collection', async () => {
    const owner = defineDataSchema({ ...requiredBio, label: 'Site owner', single: true });
    const { router } = openPage({ owner }, '/data/owner');

    expect(await screen.findByText('Not set up yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
    expect(router.state.location.search).toBe('?new=owner');
    const name = await screen.findByLabelText<HTMLInputElement>(/^Name/);
    expect(name.value).toBe('');

    // The form checks the required field before it writes anything.
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Not saved: fix Name')).toBeTruthy();
    expect(Array.from(testApi.listAllContent({ kind: 'data', collection: 'owner' }))).toHaveLength(0);

    fireEvent.change(name, { target: { value: 'Ann' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(Array.from(testApi.listAllContent({ kind: 'data', collection: 'owner' }))).toHaveLength(1),
    );
    const [created] = Array.from(testApi.listAllContent({ kind: 'data', collection: 'owner' }));
    const entry = await testApi.getLocalized(created?.id ?? '', 'en');
    expect(entry?.localized.name).toBe('owner');
    expect(entry?.localized.meta.title).toBe('Site owner');
    expect(entry?.localized.content.data).toEqual({ name: 'Ann' });
    expect(await testApi.getLocalized(created?.id ?? '', 'nl')).toBeNull();
    // The form stays, now the created entry's: nothing is left to save, and saving again creates nothing.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ann'));
  });

  test('opens the Set up form from its address, and Cancel goes back to Not set up yet', async () => {
    const owner = defineDataSchema({ ...requiredBio, label: 'Site owner', single: true });
    const { router } = openPage({ owner }, '/data/owner?new=owner');

    expect((await screen.findByLabelText<HTMLInputElement>(/^Name/)).value).toBe('');
    // Its own page's form, not a new-entry panel over it.
    expect(screen.queryByTestId('edit-data-dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Not set up yet')).toBeTruthy();
    expect(router.state.location.search).toBe('');
    expect(screen.queryByLabelText(/^Name/)).toBeNull();
  });

  test('says when the entry was set up elsewhere meanwhile, and creates no second one', async () => {
    const owner = defineDataSchema({ ...requiredBio, label: 'Site owner', single: true });
    openPage({ owner }, '/data/owner?new=owner');
    const name = await screen.findByLabelText<HTMLInputElement>(/^Name/);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    const id = await seed('owner', 'owner', { name: 'Bo' }, 'Site owner');

    fireEvent.change(name, { target: { value: 'Ann' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('This was just set up elsewhere — reload to edit it')).toBeTruthy();
    // Cancel goes once the list read again has the other entry; the form, what was typed and the message stay.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ann');
    expect(screen.getByText('This was just set up elsewhere — reload to edit it')).toBeTruthy();
    expect(Array.from(testApi.listAllContent({ kind: 'data', collection: 'owner' }))).toHaveLength(1);
    expect(await storedData(id)).toEqual({ name: 'Bo' });

    // The page loaded again at the same address edits the other entry, as the message says.
    cleanup();
    openPage({ owner }, '/data/owner?new=owner');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Bo'));
  });

  test('keeps what was typed in Set up when the list read again has an entry set up elsewhere', async () => {
    const owner = defineDataSchema({ ...requiredBio, label: 'Site owner', single: true });
    const { queryClient } = openPage({ owner }, '/data/owner?new=owner');
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ann' } });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    await seed('owner', 'owner', { name: 'Bo' }, 'Site owner');

    await act(() => queryClient.refetchQueries({ queryKey: ['data'] }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ann');
    expect(screen.getByRole('button', { name: 'Create' })).toBeTruthy();
  });

  test("edits each collection's own entry when the page moves to another collection", async () => {
    await seed('settings', 'settings', { siteName: 'Acme' }, 'Site settings');
    const headerId = await seed('header', 'header', { siteName: 'Header Co' }, 'Header');
    const header = defineDataSchema({ ...siteSettingsFields, label: 'Header', single: true });
    const { router } = openPage({ settings: settings(), header }, '/data/settings');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Site Name/).value).toBe('Acme'));

    await act(() => router.navigate('/data/header'));

    await screen.findByRole('heading', { level: 1, name: 'Header' });
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Site Name/).value).toBe('Header Co'));
    fireEvent.change(screen.getByLabelText(/^Site Name/), { target: { value: 'New Co' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await storedData(headerId)).toEqual({ siteName: 'New Co' }));
  });

  test('in a live editor, binds the entry Set up created to its shared doc', async () => {
    const fake = createFakeDocChannel({ data: { name: 'Ann' } });
    const opens: string[] = [];
    const open = fake.channel.open.bind(fake.channel);
    fake.channel.open = (req, signal) => {
      opens.push(`${req.id}:${req.locale}`);
      return open(req, signal);
    };
    configureUI({ docChannel: fake.channel });
    const owner = defineDataSchema({ ...requiredBio, label: 'Site owner', single: true });
    openPage({ owner }, '/data/owner?new=owner');

    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ann' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: /^(Save|Create)$/ })).toBeNull());
    const [created] = Array.from(testApi.listAllContent({ kind: 'data', collection: 'owner' }));
    expect(opens).toEqual([`${created?.id}:en`]);
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ann'));
  });

  test('with two entries is a table with a warning, keeping Delete', async () => {
    await seed('settings', 'one', {}, 'One');
    await seed('settings', 'two', {}, 'Two');
    openPage({ settings: settings() }, '/data/settings');

    expect(await screen.findByRole('table', { name: 'Site settings' })).toBeTruthy();
    expect(
      screen.getByText(
        "This collection should hold one entry. Your site can't build until only one is left — delete the extra ones.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More actions for One' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^New entry/ })).toBeNull();
  });

  test('offers a read-only editor no Set up, and its form only to read', async () => {
    configureUI({ readOnly: { reason: 'Billing' } });
    openPage({ settings: settings() }, '/data/settings?new=settings');

    expect(await screen.findByText('Not set up yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    cleanup();

    await seed('settings', 'settings', { siteName: 'Acme' }, 'Site settings');
    openPage({ settings: settings() }, '/data/settings');
    expect(await screen.findByDisplayValue('Acme')).toBeDisabled();
  });
});
