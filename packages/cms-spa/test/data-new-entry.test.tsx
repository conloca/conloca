/// <reference lib="dom" />
/**
 * A new data entry, made in a panel over the Data page (`?new=<collection>`): its ID comes from its title and is
 * shown under that field, nothing is written before Create, and once created the panel goes on as that entry.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { serializeDoc } from '@conloca/content-api/ydoc';
import { APIClientError, ErrorCodes, getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import { DataOverview } from '../src/components/data/DataOverview.js';
import { DataEditor, type PanelStatus } from '../src/components/editors/DataEditor.js';
import type { DataSchemas } from '../src/data-schemas.js';
import { flushOpenEditor } from '../src/editor-flush.js';
import { defineDataSchema } from '../src/host-schema.js';
import { dropHeldDataValues } from '../src/live/data-binding.js';
import { configureUI, setEditorReadOnly } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { bioFields, requiredBio, siteSettingsFields } from './fixtures/typia/host-schemas.js';
import { setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  dropHeldDataValues();
  testApi?.clear();
  configureUI({ docChannel: undefined, siteId: undefined, readOnly: undefined });
});

const authors: DataSchemas = { authors: requiredBio };
/** The query client of the page `openData` rendered last. */
let queryClient: QueryClient;

/** Writes an author entry in English; returns its id. */
async function seed(name: string, data: JsonObject, title = name) {
  const created = await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name,
    meta: { title },
    locales: { en: { meta: { title }, content: { data } } },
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
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/** The new-entry panel, once its form has loaded. */
async function openPanel() {
  const panel = await screen.findByTestId('edit-data-dialog');
  await within(panel).findByLabelText(/^Name/);
  // The panel starts listening for clicks outside it a tick after it opens.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return panel;
}

/** The panel of the entry just created, once it has replaced the new-entry panel and loaded its form. */
async function createdPanel(name: string) {
  await waitFor(() =>
    expect(screen.getByTestId('edit-data-dialog').getAttribute('aria-label')).toBe(`Edit Authors: ${name}`),
  );
  return openPanel();
}

const panelClosed = () => waitFor(() => expect(screen.queryByTestId('edit-data-dialog') === null).toBe(true));

const type = (panel: HTMLElement, label: RegExp, value: string) =>
  fireEvent.change(within(panel).getByLabelText(label), { target: { value } });

/** The ID line's text, its Change button included. */
const idLine = (panel: HTMLElement) => within(panel).getByText(/^ID: /).textContent;

const authorEntries = () => Array.from(testApi.listAllContent({ kind: 'data', collection: 'authors' }));

/** The id of the author entry named `name`. */
function idNamed(name: string) {
  const entry = authorEntries().find((candidate) => candidate.locales.en?.name === name);
  if (!entry) throw new Error(`no author named ${name}`);
  return entry.id;
}

function clickOutside() {
  const backdrop = document.querySelector('[data-slot="sheet-backdrop"]');
  if (!backdrop) throw new Error('the panel has no backdrop');
  fireEvent.pointerDown(backdrop);
  fireEvent.click(backdrop);
}

describe('the ID line of a new entry', () => {
  test('shows the ID made from the name, with the help text', async () => {
    openData('/data?new=authors');
    const panel = await openPanel();

    type(panel, /^Name/, 'John Doe');

    expect(idLine(panel)).toBe('ID: john-doe · Change');
    expect(
      within(panel).getByText("Your site's code uses this to find the entry. It can't be changed after you create it."),
    ).toBeTruthy();
  });

  test('says when the ID is taken, and which one it uses instead', async () => {
    await seed('john-doe', { name: 'John Doe' });
    openData('/data?new=authors');
    const panel = await openPanel();

    type(panel, /^Name/, 'John Doe');

    expect(idLine(panel)).toBe('ID: john-doe-2 · Change');
    expect(within(panel).getByText('john-doe is taken; using john-doe-2')).toBeTruthy();
  });

  test('says when the ID is a reserved name', async () => {
    openData('/data?new=authors');
    const panel = await openPanel();

    type(panel, /^Name/, 'Con');

    expect(within(panel).getByText('con is a reserved name; using con-1')).toBeTruthy();
  });

  test('says a reserved name is reserved when the next number is taken too', async () => {
    await seed('con-1', { name: 'Con' });
    openData('/data?new=authors');
    const panel = await openPanel();

    type(panel, /^Name/, 'Con');

    expect(within(panel).getByText('con is a reserved name; using con-2')).toBeTruthy();
  });

  test('sits under the first field when no field names the entry', async () => {
    openData('/data?new=authors', { authors: bioFields });
    const panel = await screen.findByTestId('edit-data-dialog');
    await within(panel).findByLabelText(/^Bio/);

    expect(panel.querySelector('[data-field-name="bio"]')?.textContent).toContain('ID: untitled');
  });

  test('can be changed before Create, and clearing it goes back to the one from the name', async () => {
    openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Change' }));
    const idInput = within(panel).getByLabelText(/^ID$/);
    await waitFor(() => expect(document.activeElement === idInput).toBe(true));
    type(panel, /^ID$/, 'Johnny B');
    expect(within(panel).getByText(/^ID: /).textContent).toBe('ID: johnny-b');

    type(panel, /^ID$/, '');
    expect(within(panel).getByText(/^ID: /).textContent).toBe('ID: john-doe');
  });
});

describe('Create', () => {
  test('with a required field empty says so on that field and writes nothing', async () => {
    openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Email/, 'jo@example.com');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    const name = within(panel).getByLabelText(/^Name/);
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(authorEntries()).toHaveLength(0);
  });

  test("writes the entry in the page's language, named by its ID and titled by its name", async () => {
    const createContent = spyOn(getContentAPIClient(), 'createContent');
    onTestFinished(() => createContent.mockRestore());
    // The page language counts only when it is one of the site's.
    configureUI({ locales: { list: ['en', 'ka'], defaultLocale: 'en' } });
    openData('/data?new=authors&locale=ka');
    const panel = await openPanel();
    type(panel, /^Name/, '  John Doe ');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createContent).toHaveBeenCalledTimes(1));
    expect(createContent.mock.calls[0]?.[0]).toEqual({
      kind: 'data',
      collection: 'authors',
      type: 'json',
      name: 'john-doe',
      meta: { title: 'John Doe' },
      locales: { ka: { meta: { title: 'John Doe' }, content: { data: { name: '  John Doe ' } } } },
    });
  });

  test('with its title field blank, is named and titled by the next field that names it, as an added version is', async () => {
    const createContent = spyOn(getContentAPIClient(), 'createContent');
    onTestFinished(() => createContent.mockRestore());
    openData('/data?new=authors', { authors: defineDataSchema({ ...siteSettingsFields, titleField: 'footerNote' }) });
    const panel = await screen.findByTestId('edit-data-dialog');
    type(panel, /^Site Name/, 'Acme');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(createContent).toHaveBeenCalledTimes(1));
    expect(createContent.mock.calls[0]?.[0]).toMatchObject({ name: 'acme', meta: { title: 'Acme' } });
  });

  test('goes on as the created entry, first and highlighted in its section, and Save keeps later edits', async () => {
    await seed('anna', { name: 'Anna' });
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    // Untouched, nothing says it is saved.
    expect(within(panel).queryByText('Saved')).toBeNull();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    const id = idNamed('john-doe');
    expect(router.state.location.search).toBe(`?entry=${id}`);
    // The list catches up after the panel moved on.
    await waitFor(() => {
      const table = screen.getByRole('table', { name: 'Authors', hidden: true });
      const [first] = within(table).getAllByRole('row', { hidden: true }).slice(1);
      const firstName = within(first ?? table).getAllByRole('button', { hidden: true })[0];
      expect(firstName?.textContent).toBe('John Doe');
      expect(firstName?.getAttribute('aria-current')).toBe('true');
    });

    const opened = await createdPanel('John Doe');
    expect(within(opened).getByText('ID: john-doe')).toBeTruthy();
    type(opened, /^Name/, 'John Q. Doe');
    fireEvent.click(within(opened).getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect((await testApi.getLocalized(id, 'en'))?.localized.content.data).toEqual({ name: 'John Q. Doe' }),
    );
  });

  test('in a live editor, goes on as the created entry on its shared doc', async () => {
    const fake = createFakeDocChannel({ data: { name: 'John Doe' } });
    const opens = spyOn(fake.channel, 'open');
    configureUI({ docChannel: fake.channel, siteId: 'web' });
    const router = openData('/data/authors?new=authors');
    const panel = await openPanel();
    expect(within(panel).getByRole('button', { name: 'Create' })).toBeTruthy();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    const id = idNamed('john-doe');
    expect(router.state.location.search).toBe(`?entry=${id}`);
    const opened = await createdPanel('John Doe');
    expect(within(opened).queryByRole('button', { name: /Save|Create/ })).toBeNull();
    expect(opens.mock.calls.map(([request]) => `${request.id}:${request.locale}`)).toContain(`${id}:en`);
  });

  test("in a live editor, opens the entry's shared doc once, so edits after Create reach it", async () => {
    const fake = createFakeDocChannel({ data: { name: 'John Doe' } }, { oneKeyPerPage: true });
    configureUI({ docChannel: fake.channel, siteId: 'web' });
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    const docKey = `data:web:${idNamed('john-doe')}:en`;
    const opened = await createdPanel('John Doe');
    expect(await within(opened).findByText('Saved as draft')).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    type(opened, /^Name/, 'John Q. Doe');
    await waitFor(() => expect(serializeDoc(fake.parent(docKey)).data).toMatchObject({ name: 'John Q. Doe' }));
    expect(fake.closes()).not.toContain(docKey);
  });

  test('in a live editor, typing during the create moves on to the entry and lands in its doc', async () => {
    const fake = createFakeDocChannel({ data: { name: 'Bo' } }, { oneKeyPerPage: true });
    configureUI({ docChannel: fake.channel, siteId: 'web' });
    const client = getContentAPIClient();
    const create = client.createContent.bind(client);
    const answer = Promise.withResolvers<void>();
    const createContent = spyOn(client, 'createContent').mockImplementation(async (input) => {
      await answer.promise;
      return create(input);
    });
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'Bo');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));
    type(panel, /^Name/, 'Bob');
    await act(async () => answer.resolve());

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    const id = idNamed('bo');
    expect(router.state.location.search).toBe(`?entry=${id}`);
    await waitFor(() => expect(serializeDoc(fake.parent(`data:web:${id}:en`)).data).toMatchObject({ name: 'Bob' }));
    expect(await within(screen.getByTestId('edit-data-dialog')).findByText('Saved as draft')).toBeTruthy();
  });

  test('replaces the new-entry address, so Back does not reopen an empty form', async () => {
    const router = openData('/data');
    fireEvent.click(await screen.findByRole('button', { name: 'New entry in Authors' }));
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    await createdPanel('John Doe');
    await act(() => router.navigate(-1));

    expect(router.state.location.search).toBe('');
    await panelClosed();
  });

  test('goes on as the entry before the list has it, and × then closes without asking', async () => {
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');
    // The list never answers again.
    const getData = spyOn(getContentAPIClient(), 'getData').mockImplementation(() => new Promise(() => {}));
    onTestFinished(() => getData.mockRestore());

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    const opened = await createdPanel('John Doe');
    expect(within(opened).getByText('ID: john-doe')).toBeTruthy();
    fireEvent.click(within(opened).getByRole('button', { name: 'Close' }));
    await panelClosed();
    expect(screen.queryByRole('dialog', { name: 'Discard this new entry?' })).toBeNull();
  });

  test('takes the next number free now when someone else took the ID meanwhile', async () => {
    const createContent = spyOn(getContentAPIClient(), 'createContent').mockImplementationOnce(async () => {
      // Teammates created john-doe and john-doe-2 since the page read the list.
      await seed('john-doe', { name: 'John Doe' });
      await seed('john-doe-2', { name: 'John Doe' });
      return { success: false, reason: 'name_taken' };
    });
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    expect(createContent.mock.calls.map(([input]) => input.name)).toEqual(['john-doe', 'john-doe-3']);
    expect(router.state.location.search).toBe(`?entry=${idNamed('john-doe-3')}`);
  });

  test('tries the next number once when someone else took the ID meanwhile', async () => {
    const client = getContentAPIClient();
    const createContent = spyOn(client, 'createContent').mockImplementationOnce(async () => ({
      success: false,
      reason: 'name_taken',
    }));
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    expect(createContent.mock.calls.map(([input]) => input.name)).toEqual(['john-doe', 'john-doe-2']);
    expect(router.state.location.search).toBe(`?entry=${idNamed('john-doe-2')}`);
  });

  test('with no field that names it, names and titles the entry by the ID its create used', async () => {
    const createContent = spyOn(getContentAPIClient(), 'createContent').mockImplementationOnce(async () => ({
      success: false,
      reason: 'name_taken',
    }));
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors', { authors: bioFields });
    const panel = await screen.findByTestId('edit-data-dialog');
    type(panel, /^Bio/, 'Writes about the sea.');
    fireEvent.click(within(panel).getByRole('button', { name: 'Change' }));
    type(panel, /^ID$/, 'sea-writer');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    expect(createContent.mock.calls.map(([input]) => [input.name, input.meta?.title])).toEqual([
      ['sea-writer', 'sea-writer'],
      ['sea-writer-2', 'sea-writer-2'],
    ]);
    const id = idNamed('sea-writer-2');
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta.title).toBe('sea-writer-2');
    await waitFor(() =>
      expect(screen.getByTestId('edit-data-dialog').getAttribute('aria-label')).toBe('Edit Authors: sea-writer-2'),
    );
  });

  test('says why when the next number is taken too, and tries no third time', async () => {
    const createContent = spyOn(getContentAPIClient(), 'createContent').mockImplementation(async () => {
      throw new APIClientError('A fragment with that name already exists', ErrorCodes.NAME_TAKEN);
    });
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    expect(await within(panel).findByText('john-doe-2 is taken too. Change the ID and try again.')).toBeTruthy();
    expect(createContent).toHaveBeenCalledTimes(2);
    expect(router.state.location.search).toBe('?new=authors');
  });
});

/** The name field of the one form on screen, in a panel or on the page. */
const nameInput = () => screen.getByLabelText(/^Name/);
const typeName = (value: string) => fireEvent.change(nameInput(), { target: { value } });

describe.each([
  ['the panel over Data', '/data?new=authors', false],
  ["the panel over a collection's page", '/data/authors?new=authors', false],
  ['Set up', '/data/authors?new=authors', true],
] as const)('typing on after Create in %s', (_form, path, single) => {
  const madeId = () => idNamed(single ? 'authors' : 'ann');
  const storedData = async () => (await testApi.getLocalized(madeId(), 'en'))?.localized.content.data;

  /** The form with Ann typed in it; Create, once pressed, is answered when `answer` resolves. */
  async function typeAnn() {
    const client = getContentAPIClient();
    const create = client.createContent.bind(client);
    const answer = Promise.withResolvers<void>();
    const createContent = spyOn(client, 'createContent').mockImplementation(async (input) => {
      await answer.promise;
      return create(input);
    });
    onTestFinished(() => createContent.mockRestore());
    openData(path, { authors: defineDataSchema({ ...requiredBio, single }) });
    await screen.findByLabelText(/^Name/);
    typeName('Ann');
    return { answer, createContent };
  }

  /** Create pressed for Ann and not answered yet, with Anna typed since. */
  async function typeOn() {
    const started = await typeAnn();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(started.createContent).toHaveBeenCalledTimes(1));
    typeName('Anna');
    return started;
  }

  test.each(['before', 'after'])('keeps it when write access is lost and returns %s the answer', async (returns) => {
    const { answer, createContent } = await typeOn();
    act(() => setEditorReadOnly({ reason: 'Billing is paused' }));
    // A teammate adds an entry elsewhere, and the page reads its list again.
    const meta = { title: 'Tag' };
    const locales = { en: { meta, content: { data: {} } } };
    await testApi.createContent({ kind: 'data', collection: 'tags', type: 'json', name: 'tag', meta, locales });
    await act(() => queryClient.refetchQueries({ queryKey: ['data'] }));
    // The page renders the new list a tick after it is read.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(nameInput()).toHaveValue('Anna');
    expect(nameInput()).toBeDisabled();
    if (returns === 'before') act(() => setEditorReadOnly(null));

    await act(async () => answer.resolve());
    const save = await screen.findByRole('button', { name: 'Save' });
    if (returns === 'after') {
      expect(save).toBeDisabled();
      expect((await act(() => flushOpenEditor())).ok).toBe(false);
      expect(await storedData()).toEqual({ name: 'Ann' });
      act(() => setEditorReadOnly(null));
    }

    expect(nameInput()).toHaveValue('Anna');
    expect(nameInput()).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await storedData()).toEqual({ name: 'Anna' }));
    expect(createContent).toHaveBeenCalledTimes(1);
    expect(authorEntries()).toHaveLength(1);
  });

  test("keeps it, with Save, when the created entry's first read fails", async () => {
    const { answer } = await typeOn();
    const getLocalized = spyOn(getContentAPIClient(), 'getLocalized').mockRejectedValue(new Error('Unavailable'));
    onTestFinished(() => getLocalized.mockRestore());

    await act(async () => answer.resolve());
    await waitFor(() => expect(getLocalized).toHaveBeenCalled());
    const save = await screen.findByRole('button', { name: 'Save' });
    expect(nameInput()).toHaveValue('Anna');
    getLocalized.mockRestore();
    fireEvent.click(save);

    await waitFor(async () => expect(await storedData()).toEqual({ name: 'Anna' }));
    expect(authorEntries()).toHaveLength(1);
  });

  test("in a live editor, writes it once access returns and keeps a teammate's other fields", async () => {
    const fake = createFakeDocChannel({ data: { name: 'Ann', email: 'mate@example.com' } }, { oneKeyPerPage: true });
    configureUI({ docChannel: fake.channel, siteId: 'web' });
    const { answer } = await typeOn();
    act(() => setEditorReadOnly({ reason: 'Billing is paused' }));

    await act(async () => answer.resolve());
    const sharedData = () => serializeDoc(fake.parent(`data:web:${madeId()}:en`)).data;
    await waitFor(() => expect(sharedData()).toEqual({ name: 'Ann', email: 'mate@example.com' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(fake.updates()).toHaveLength(0);
    act(() => setEditorReadOnly(null));

    await waitFor(() => expect(sharedData()).toEqual({ name: 'Anna', email: 'mate@example.com' }));
  });

  test('is still refused when write access was lost before Create', async () => {
    const { answer, createContent } = await typeAnn();
    answer.resolve();
    act(() => setEditorReadOnly({ reason: 'Billing is paused' }));

    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    expect((await act(() => flushOpenEditor())).ok).toBe(false);
    expect(createContent).not.toHaveBeenCalled();
    act(() => setEditorReadOnly(null));

    expect(nameInput()).toHaveValue('Ann');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(async () => expect(await storedData()).toEqual({ name: 'Ann' }));
  });
});

describe('a refused Create', () => {
  test('says why the server refused it and stays a new entry', async () => {
    const createContent = spyOn(getContentAPIClient(), 'createContent').mockResolvedValue({
      success: false,
      reason: 'write_error',
      error: new Error('The store is read-only'),
    });
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'Grace');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    expect((await within(panel).findByRole('alert')).textContent).toBe('The store is read-only');
    expect(within(panel).getByRole('button', { name: 'Create' })).toBeTruthy();
    expect(router.state.location.search).toBe('?new=authors');
  });

  test('says in words that the branch is busy, never its status line', async () => {
    const createContent = spyOn(getContentAPIClient(), 'createContent').mockResolvedValue({
      success: false,
      reason: 'busy',
      error: new Error('503 the branch is busy'),
    });
    onTestFinished(() => createContent.mockRestore());
    openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'Grace');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    expect((await within(panel).findByRole('alert')).textContent).toBe(
      'Too many large pages are open on this branch. Try again in a moment.',
    );
  });

  test('clicked twice while it runs creates the entry once', async () => {
    const client = getContentAPIClient();
    const create = client.createContent.bind(client);
    const answer = Promise.withResolvers<void>();
    const createContent = spyOn(client, 'createContent').mockImplementation(async (input) => {
      await answer.promise;
      return create(input);
    });
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'Grace');

    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));
    await act(async () => answer.resolve());

    await waitFor(() => expect(router.state.location.search).toMatch(/^\?entry=/));
    expect(createContent).toHaveBeenCalledTimes(1);
    expect(authorEntries()).toHaveLength(1);
  });
});

const clickClose = () =>
  fireEvent.click(within(screen.getByTestId('edit-data-dialog')).getByRole('button', { name: 'Close' }));
const pressEscape = () => fireEvent.keyDown(screen.getByLabelText(/^Name/), { key: 'Escape' });

describe('closing a new entry', () => {
  test.each([
    ['×', clickClose],
    ['Escape', pressEscape],
    ['a click outside it', clickOutside],
    [
      'Cancel',
      () => fireEvent.click(within(screen.getByTestId('edit-data-dialog')).getByRole('button', { name: 'Cancel' })),
    ],
  ])('with typed values by %s asks to discard it', async (_how, close) => {
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');

    close();

    const ask = await screen.findByRole('dialog', { name: 'Discard this new entry?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard this new entry?' })).toBeNull());
    expect(router.state.location.search).toBe('?new=authors');

    close();
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Discard this new entry?' })).getByRole('button', {
        name: 'Discard',
      }),
    );
    await panelClosed();
    expect(router.state.location.search).toBe('');
    expect(authorEntries()).toHaveLength(0);
  });

  test.each([
    ['×', clickClose],
    ['Escape', pressEscape],
    ['a click outside it', clickOutside],
  ])('by %s while Create runs keeps it open, and it goes on as the entry created', async (_how, close) => {
    const client = getContentAPIClient();
    const create = client.createContent.bind(client);
    const answer = Promise.withResolvers<void>();
    const createContent = spyOn(client, 'createContent').mockImplementation(async (input) => {
      await answer.promise;
      return create(input);
    });
    onTestFinished(() => createContent.mockRestore());
    const router = openData('/data?new=authors');
    const panel = await openPanel();
    type(panel, /^Name/, 'John Doe');
    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));

    close();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(screen.queryByRole('dialog', { name: 'Discard this new entry?' })).toBeNull();
    expect(router.state.location.search).toBe('?new=authors');
    await act(async () => answer.resolve());
    await waitFor(() => expect(router.state.location.search).toBe(`?entry=${idNamed('john-doe')}`));
    expect(screen.getByTestId('edit-data-dialog')).toBeTruthy();
  });

  test('with nothing typed closes at once', async () => {
    const router = openData('/data?new=authors');
    const panel = await openPanel();

    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));

    await panelClosed();
    expect(router.state.location.search).toBe('');
  });
});

test('an untouched new entry reports no status until it is created', async () => {
  const statuses: PanelStatus[] = [];
  const router = createMemoryRouter([
    {
      path: '/',
      element: (
        <DataEditor
          id=""
          locale="en"
          existingLocales={['en']}
          schema={requiredBio}
          title="New entry"
          onStatus={(status) => statuses.push(status)}
        />
      ),
    },
  ]);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByLabelText(/^Name/);
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  expect(statuses).toEqual([]);
});
