/// <reference lib="dom" />
/**
 * The entry panel over the Data page's tables, open while the address has `?entry=`: it names the collection and the
 * row, edits the entry with the form the editor has, asks before closing over unsaved edits, and says when the entry
 * went away while it was open, keeping what was typed.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import { DataOverview } from '../src/components/data/DataOverview.js';
import type { DataSchemas } from '../src/data-schemas.js';
import { defineDataSchema } from '../src/host-schema.js';
import { dropHeldDataValues, hasHeldDataValues } from '../src/live/data-binding.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { requiredBio, siteSettingsFields } from './fixtures/typia/host-schemas.js';
import { clearAPIErrors, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  clearAPIErrors();
  dropHeldDataValues();
  testApi?.clear();
  configureUI({ readOnly: undefined, docChannel: undefined, draftTools: undefined, siteId: undefined });
});

/** Writes a data entry in English; returns its id. */
async function seed(collection: string, name: string, data: JsonObject, title = name) {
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

const authors: DataSchemas = { authors: requiredBio };

/** The Data page at `path`; returns the router, to read where a move led, and the query client. */
function openData(dataSchemas: DataSchemas, path: string) {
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
  return { router, queryClient };
}

/** The panel, once its form has loaded. */
async function openPanel() {
  const panel = await screen.findByTestId('edit-data-dialog');
  await waitFor(() => expect(nameField(panel).value).not.toBe(''));
  // The panel starts listening for clicks outside it a tick after it opens.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return panel;
}

// A boolean, not the element: a failing poll would print the whole element tree and outlast the wait.
const panelClosed = () => waitFor(() => expect(screen.queryByTestId('edit-data-dialog') === null).toBe(true));

const nameField = (panel: HTMLElement) => within(panel).getByLabelText<HTMLInputElement>(/^Name/);

function clickOutside() {
  const backdrop = document.querySelector('[data-slot="sheet-backdrop"]');
  if (!backdrop) throw new Error('the panel has no backdrop');
  fireEvent.pointerDown(backdrop);
  fireEvent.click(backdrop);
}

const storedData = async (id: string) => (await testApi.getLocalized(id, 'en'))?.localized.content.data;

describe('the entry panel', () => {
  test('opens from a row named after the collection and the row, focuses its title, and gives focus back on close', async () => {
    await seed('authors', 'anna', { name: 'Anna' });
    const { router } = openData(authors, '/data/authors');
    const row = await screen.findByRole('button', { name: 'Anna' });

    // A click focuses the button, as a browser does.
    row.focus();
    fireEvent.click(row);
    const panel = await openPanel();

    expect(panel.getAttribute('aria-label')).toBe('Edit Authors: Anna');
    const title = within(panel).getByRole('heading', { name: 'Anna' });
    await waitFor(() => expect(document.activeElement === title).toBe(true));
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));

    await panelClosed();
    expect(router.state.location.search).toBe('');
    await waitFor(() => expect(document.activeElement === row).toBe(true));
  });

  test('gives focus back to the open row when clicking it did not focus it, as Safari does', async () => {
    await seed('authors', 'anna', { name: 'Anna' });
    openData(authors, '/data/authors');
    const row = await screen.findByRole('button', { name: 'Anna' });

    fireEvent.click(row);
    const panel = await openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));

    await panelClosed();
    await waitFor(() => expect(document.activeElement === row).toBe(true));
  });

  test('opens over the overview from its address, and Escape closes it', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const { router } = openData(authors, `/data?entry=${id}`);
    const panel = await openPanel();

    fireEvent.keyDown(nameField(panel), { key: 'Escape' });

    await panelClosed();
    expect(router.state.location.pathname + router.state.location.search).toBe('/data');
  });

  test.each([
    ['/data/authors?entry=vx-unknown', '/data/authors'],
    ['/data?entry=vx-unknown', '/data'],
  ])('at %s says the entry was not found, with a link back', async (path, back) => {
    openData(authors, path);

    const panel = await screen.findByTestId('edit-data-dialog');
    expect(within(panel).getByText('Not found — it may have been deleted or renamed outside the editor')).toBeTruthy();
    expect(within(panel).getByRole('link').getAttribute('href')).toBe(back);
  });

  test('saving keeps the panel open, and closing after it does not ask', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();

    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });
    expect(within(panel).getByText('Unsaved changes')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

    await waitFor(async () => expect(await storedData(id)).toEqual({ name: 'Annie' }));
    expect(await within(panel).findByText('Saved')).toBeTruthy();
    expect(router.state.location.search).toBe(`?entry=${id}`);
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await panelClosed();
  });

  test.each([
    ['a click outside it', clickOutside],
    ['×', () => fireEvent.click(within(screen.getByTestId('edit-data-dialog')).getByRole('button', { name: 'Close' }))],
    [
      'Cancel',
      () => fireEvent.click(within(screen.getByTestId('edit-data-dialog')).getByRole('button', { name: 'Cancel' })),
    ],
  ])('closing with unsaved edits by %s asks first', async (_how, close) => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });

    close();

    const ask = await screen.findByRole('dialog', { name: 'Save changes to Annie?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save changes to Annie?' })).toBeNull());
    expect(nameField(panel).value).toBe('Annie');
    expect(router.state.location.search).toBe(`?entry=${id}`);

    close();
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Save changes to Annie?' })).getByRole('button', {
        name: 'Discard changes',
      }),
    );
    await panelClosed();
    expect(await storedData(id)).toEqual({ name: 'Anna' });
  });

  test("shows what is typed in the open row's cells", async () => {
    const id = await seed('authors', 'anna', { name: 'Anna', email: 'anna@example.com' });
    openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    const table = screen.getByRole('table', { name: 'Authors', hidden: true });
    // The address shows in its column and, at phone width, under the name.
    await within(table).findAllByText('anna@example.com');

    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });
    fireEvent.change(within(panel).getByLabelText(/^Email/), { target: { value: 'annie@example.com' } });

    expect(within(table).getByRole('button', { name: 'Annie', hidden: true })).toBeTruthy();
    expect(within(table).getAllByText('annie@example.com')).not.toHaveLength(0);
    expect(panel.getAttribute('aria-label')).toBe('Edit Authors: Annie');
  });

  test('says when the entry was deleted elsewhere while open, keeps what was typed and re-creates nothing', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const { router, queryClient } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });

    testApi.clear();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data'] }));

    expect(await within(panel).findByText('This entry was deleted or renamed outside the editor')).toBeTruthy();
    // Nothing can be saved any more, so nothing says it is or is not.
    expect(within(panel).queryByText(/saved/i)).toBeNull();
    // To read and copy: read-only, not disabled.
    expect(nameField(panel).value).toBe('Annie');
    expect(nameField(panel).readOnly).toBe(true);
    expect(nameField(panel)).not.toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(Array.from(testApi.listAllContent({ kind: 'data' }))).toEqual([]);
    // Nothing can be saved, so closing does not offer to.
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  test('Escape in its question closes only the question', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });
    fireEvent.keyDown(nameField(panel), { key: 'Escape' });
    const ask = await screen.findByRole('dialog', { name: 'Save changes to Annie?' });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    fireEvent.keyDown(within(ask).getByRole('button', { name: 'Cancel' }), { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save changes to Annie?' }) === null).toBe(true));
    expect(screen.getByTestId('edit-data-dialog')).toBeTruthy();
    expect(router.state.location.search).toBe(`?entry=${id}`);
    expect(nameField(panel).value).toBe('Annie');
  });

  test('stays open and says why when saving on the way out fails', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });
    mockAPIError(`/content/${id}`, 500, 'WRITE_ERROR', 'The disk is full');

    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    const ask = await screen.findByRole('dialog', { name: 'Save changes to Annie?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Save & Continue' }));

    expect(await within(panel).findByText('The disk is full')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save changes to Annie?' }) === null).toBe(true));
    expect(router.state.location.search).toBe(`?entry=${id}`);
    expect(nameField(panel).value).toBe('Annie');
  });

  test('has the rows the page shows read their entries again when it closes', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const bob = await seed('authors', 'bob', { name: 'Bob' });
    openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    const table = screen.getByRole('table', { name: 'Authors', hidden: true });
    await within(table).findByRole('button', { name: 'Bob', hidden: true });
    // Someone renames Bob meanwhile.
    const etag = (await testApi.getLocalized(bob, 'en'))?.localized.etag ?? '';
    await testApi.updateLocalized({ id: bob, locale: 'en', data: { content: { data: { name: 'Robert' } } }, etag });

    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));

    expect(await within(table).findByRole('button', { name: 'Robert' })).toBeTruthy();
  });

  test('shows the ID to read at the bottom, with Copy ID and Delete in its menu', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const copy = spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();

    expect(within(panel).getByText('ID: anna')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy ID' }));
    expect(copy).toHaveBeenCalledWith('anna');

    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Delete' }));

    await panelClosed();
    expect(router.state.location.search).toBe('');
    expect(Array.from(testApi.listAllContent({ kind: 'data' }))).toEqual([]);
    copy.mockRestore();
  });

  test("shows a read-only editor the fields to read, the host's reason, and no Delete", async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    configureUI({ readOnly: { reason: 'Your trial has ended.' } });
    openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();

    expect(nameField(panel)).toBeDisabled();
    expect(within(panel).getByText('Your trial has ended.')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Copy ID' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
  });

  test('opens an entry of a single-entry collection with no ID and no entry actions', async () => {
    const id = await seed('settings', 'settings', { siteName: 'Acme' }, 'Site settings');
    const settings = defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single: true });
    openData({ settings }, `/data?entry=${id}`);

    const panel = await screen.findByTestId('edit-data-dialog');
    await waitFor(() => expect(within(panel).getByLabelText<HTMLInputElement>(/^Site Name/).value).toBe('Acme'));
    expect(panel.getAttribute('aria-label')).toBe('Edit Site settings: Acme');
    expect(within(panel).queryByText(/^ID:/)).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Entry actions' })).toBeNull();
  });

  test("in a live editor, has one menu in its header, holding the entry's actions and its draft's", async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    configureUI({
      docChannel: createFakeDocChannel({ data: { name: 'Anna' } }).channel,
      draftTools: {
        listConflicts: async () => [],
        resolveConflict: async () => ({ ok: true }),
        discardPage: async () => ({ ok: true }),
        listVersions: async () => [],
        restoreVersion: async () => ({ ok: true, kept: [] }),
        listPageNotes: async () => [],
      },
      siteId: 'web',
    });
    openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();

    // Entry actions is the one: no other menu, such as a page's draft menu, is named for actions or a draft.
    expect(within(panel).getAllByRole('button', { name: /actions|draft/i })).toHaveLength(1);
    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    await screen.findByRole('menuitem', { name: 'Discard changes' });
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Copy ID',
      'Discard changes',
      'Recent versions',
      'Delete',
    ]);
  });

  test('in a live editor, discarding an entry that was never published closes the panel', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    configureUI({
      docChannel: createFakeDocChannel({ data: { name: 'Anna' } }).channel,
      draftTools: {
        listConflicts: async () => [],
        resolveConflict: async () => ({ ok: true }),
        // The host deletes a draft nothing was published from.
        discardPage: async () => {
          testApi.clear();
          return { ok: true };
        },
        listVersions: async () => [],
        restoreVersion: async () => ({ ok: true, kept: [] }),
        listPageNotes: async () => [],
      },
      siteId: 'web',
    });
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();

    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Discard changes' }));

    await panelClosed();
    expect(router.state.location.search).toBe('');
  });
});

/** Writes into a shared draft, as a live editor does; returns the host. */
function editLive(data: JsonObject) {
  const fake = createFakeDocChannel({ data });
  configureUI({ docChannel: fake.channel, siteId: 'web' });
  return fake;
}

describe('the entry panel in a live editor', () => {
  test('names the entry by what the form shows after the host replaces its draft', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const fake = editLive({ name: 'Anna' });
    openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });
    await waitFor(() => expect(panel.getAttribute('aria-label')).toBe('Edit Authors: Annie'));

    // Discard changes or a restored version: the host replaces the draft.
    await act(async () => {
      fake.replace(`data:web:${id}:en#1`, { data: { name: 'Anna' } });
    });

    await waitFor(() => expect(panel.getAttribute('aria-label')).toBe('Edit Authors: Anna'));
    expect(nameField(panel).value).toBe('Anna');
    expect(within(panel).getByRole('heading').textContent).toBe('Anna');
    const table = screen.getByRole('table', { name: 'Authors', hidden: true });
    expect(within(table).getByRole('button', { name: 'Anna', hidden: true })).toBeTruthy();
  });

  test('asks before a click outside it leaves a value held back', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    editLive({ name: 'Anna' });
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: '' } });
    expect(await within(panel).findByText('Not saved: fix Name')).toBeTruthy();

    clickOutside();

    expect(await screen.findByRole('dialog', { name: 'Changes not synced yet' })).toBeTruthy();
    expect(router.state.location.search).toBe(`?entry=${id}`);
  });

  test('says when the entry was deleted elsewhere, keeping the typed value to read', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    editLive({ name: 'Anna' });
    const { queryClient } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: 'Annie' } });

    testApi.clear();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data'] }));

    expect(await within(panel).findByText('This entry was deleted or renamed outside the editor')).toBeTruthy();
    expect(within(panel).queryByText(/saved/i)).toBeNull();
    expect(nameField(panel).value).toBe('Annie');
    expect(nameField(panel).readOnly).toBe(true);
  });

  test('lets go of a value held back once the entry is deleted elsewhere, so leaving does not ask', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    editLive({ name: 'Anna' });
    const { router, queryClient } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: '' } });
    await within(panel).findByText('Not saved: fix Name');

    testApi.clear();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data'] }));
    expect(await within(panel).findByText('This entry was deleted or renamed outside the editor')).toBeTruthy();

    expect(within(panel).queryByText(/saved/i)).toBeNull();
    expect(hasHeldDataValues()).toBe(false);
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await panelClosed();
    expect(router.state.location.search).toBe('');
  });

  test('lets go of the values it held back once it deletes the entry', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    await seed('authors', 'bob', { name: 'Bob' });
    editLive({ name: 'Anna' });
    const { router } = openData(authors, `/data/authors?entry=${id}`);
    const panel = await openPanel();
    fireEvent.change(nameField(panel), { target: { value: '' } });
    await within(panel).findByText('Not saved: fix Name');

    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Delete' }));
    await panelClosed();
    fireEvent.click(await screen.findByRole('button', { name: 'Bob' }));
    const bob = await openPanel();
    fireEvent.click(within(bob).getByRole('button', { name: 'Close' }));

    await panelClosed();
    expect(router.state.location.search).toBe('');
  });
});

describe('a single-entry form', () => {
  const owner = defineDataSchema({ ...requiredBio, label: 'Site owner', single: true });

  test('in a live editor, goes back to Set up once Discard changes deletes an entry nothing was published from', async () => {
    await seed('owner', 'owner', { name: 'Bo' }, 'Site owner');
    configureUI({
      docChannel: createFakeDocChannel({ data: { name: 'Bo' } }).channel,
      draftTools: {
        listConflicts: async () => [],
        resolveConflict: async () => ({ ok: true }),
        // The host deletes a draft nothing was published from.
        discardPage: async () => {
          testApi.clear();
          return { ok: true };
        },
        listVersions: async () => [],
        restoreVersion: async () => ({ ok: true, kept: [] }),
        listPageNotes: async () => [],
      },
      siteId: 'web',
    });
    openData({ owner }, '/data/owner');
    await screen.findByDisplayValue('Bo');

    fireEvent.click(screen.getByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Discard changes' }));

    expect(await screen.findByText('Not set up yet')).toBeTruthy();
    expect(screen.queryByText('This entry was deleted or renamed outside the editor')).toBeNull();
  });

  test('asks before Cancel drops what Set up holds', async () => {
    const { router } = openData({ owner }, '/data/owner?new=owner');
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ann' } });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    const ask = await screen.findByRole('dialog', { name: 'Discard this new entry?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    expect(await screen.findByText('Not set up yet')).toBeTruthy();
    expect(router.state.location.search).toBe('');
  });

  test('says when the entry Set up created was deleted elsewhere, and does not create it again', async () => {
    openData({ owner }, '/data/owner?new=owner');
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ann' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(Array.from(testApi.listAllContent({ kind: 'data' }))).toHaveLength(1));
    // The form reads the entry it created before it edits it.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true));

    testApi.clear();
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Anne' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('This entry was deleted or renamed outside the editor')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Anne');
    expect(Array.from(testApi.listAllContent({ kind: 'data' }))).toEqual([]);
  });

  test('says when its entry was deleted elsewhere, keeping what was typed to read instead of offering Set up', async () => {
    await seed('owner', 'owner', { name: 'Bo' }, 'Site owner');
    const { queryClient } = openData({ owner }, '/data/owner');
    fireEvent.change(await screen.findByDisplayValue('Bo'), { target: { value: 'Ann' } });

    testApi.clear();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data'] }));

    expect(await screen.findByText('This entry was deleted or renamed outside the editor')).toBeTruthy();
    const name = screen.getByLabelText<HTMLInputElement>(/^Name/);
    expect([name.value, name.readOnly]).toEqual(['Ann', true]);
    expect(screen.queryByText('Not set up yet')).toBeNull();
    expect(screen.queryByText(/saved/i)).toBeNull();
  });
});
