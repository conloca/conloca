/// <reference lib="dom" />
/**
 * What the data editor stores.
 *
 * "New entry" wrote an entry with empty data before the author filled the form, and Save stored
 * whatever the form held. The build validates every entry against its collection's schema, so an
 * entry closed unsaved, or saved with a required field empty or a wrong format, broke the site's
 * build. The editor now writes only on Save and only data the schema accepts.
 */
import { afterEach, describe, expect, jest, onTestFinished, spyOn, test } from 'bun:test';
import { type DataCollectionEntry, getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataOverview } from '../src/components/data/DataOverview.js';
import { EDITOR_DIRTY_CHANGED_EVENT, flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import type { HostSchema } from '../src/host-schema.js';
import { configureUI } from '../src/ui-config.js';
import { articleFields, bioFields, prunedRequiredBio, requiredBio } from './fixtures/typia/host-schemas.js';
import { API_ROUTES, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

afterEach(() => {
  cleanup();
  testApi?.clear();
});

/** A site in English only. */
function setupSite() {
  setupTestAPI('/__cms/api', { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] });
  configureUI({ apiBaseUrl: '/__cms/api', locales: { list: ['en'], defaultLocale: 'en' } });
}

/** The Data page at `path`, its authors collection declared by `schema`; returns the router and the query client. */
function renderAuthors(path: string, schema: HostSchema = requiredBio) {
  const router = createMemoryRouter([{ path: '/data', element: <DataOverview dataSchemas={{ authors: schema }} /> }], {
    initialEntries: [path],
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

/** The author entries stored so far. */
function authors() {
  return Array.from(testApi.listAllContent({ kind: 'data', collection: 'authors' }));
}

/** An author entry holding `data` in English; returns its id. */
async function createAuthor(data: DataCollectionEntry['data']) {
  const created = await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name: 'anna',
    meta: { title: 'Anna' },
    locales: { en: { meta: { title: 'Anna' }, content: { data } } },
  });
  if (!created.success || !created.id) throw new Error('the author was not created');
  return created.id;
}

/** Opens a new author's panel; returns its Name field. */
async function openNewAuthor() {
  renderAuthors('/data?new=authors');
  await screen.findByTestId('edit-data-dialog');
  return screen.findByLabelText(/^Name/);
}

/** Opens the panel of the entry `id`, once its stored name is in the form; returns its Email field. */
async function openAuthor(id: string, schema?: HostSchema) {
  renderAuthors(`/data?entry=${id}`, schema);
  await screen.findByDisplayValue('Anna');
  return screen.getByLabelText(/^Email/);
}

/** The data stored for the entry `id` in English. */
async function storedData(id: string) {
  return (await testApi.getLocalized(id, 'en'))?.localized.content.data;
}

describe('saving an existing entry with an invalid email', () => {
  test('refuses and leaves the stored entry as it was', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    fireEvent.change(await openAuthor(id), { target: { value: 'nope' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Not saved: fix Email')).toBeDefined();
    expect(await storedData(id)).toEqual({ name: 'Anna' });
  });
});

describe('saving an entry that holds keys its schema does not declare', () => {
  test('keeps those keys', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna', legacy: 1 });
    await openAuthor(id, prunedRequiredBio);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Ann' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => expect(await storedData(id)).toEqual({ name: 'Ann', legacy: 1 }));
  });
});

/** Hold every write until the returned release is called; returns the write spy. */
function holdWrites() {
  const client = getContentAPIClient();
  const update = client.updateLocalized.bind(client);
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const writes = spyOn(client, 'updateLocalized').mockImplementation(async (input) => {
    await released;
    return update(input);
  });
  onTestFinished(() => writes.mockRestore());
  return { writes, release };
}

describe('an unsaved edit in the data editor', () => {
  // The host's pill, Save and Cmd+S read the open editor's dirty state; without it they said Saved over this edit.
  test('reads dirty to the host until the host saves it', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const email = await openAuthor(id);
    const seen: boolean[] = [];
    const record = () => seen.push(isOpenEditorDirty());
    window.addEventListener(EDITOR_DIRTY_CHANGED_EVENT, record);
    onTestFinished(() => window.removeEventListener(EDITOR_DIRTY_CHANGED_EVENT, record));
    expect(isOpenEditorDirty()).toBe(false);

    fireEvent.change(email, { target: { value: 'anna@example.com' } });
    expect(seen.at(-1)).toBe(true);

    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.com' });
    expect(seen.at(-1)).toBe(false);
  });

  test.each([
    ['a tag', /^Tags/, 'typed', { tags: ['typed'] }],
    ['an image address', /^Featured image/i, '/typed.png', { featuredImage: '/typed.png' }],
  ])('%s still being typed is unsaved, and the host save stores it', async (_, label, text, stored) => {
    setupSite();
    const id = await createAuthor({ author: 'Anna' });
    renderAuthors(`/data?entry=${id}`, articleFields);
    await screen.findByDisplayValue('Anna');
    fireEvent.input(screen.getByLabelText(label), { target: { value: text } });
    expect(isOpenEditorDirty()).toBe(true);

    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect(await storedData(id)).toEqual({ author: 'Anna', ...stored });
    expect(isOpenEditorDirty()).toBe(false);
  });

  test('fails the host save when the schema refuses the values', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    fireEvent.change(await openAuthor(id), { target: { value: 'nope' } });

    expect((await act(() => flushOpenEditor())).ok).toBe(false);
    expect(isOpenEditorDirty()).toBe(true);
    expect(await storedData(id)).toEqual({ name: 'Anna' });
  });

  test('a host save during the editor own save waits for it and writes once', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const email = await openAuthor(id);
    const { writes, release } = holdWrites();
    fireEvent.change(email, { target: { value: 'anna@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const flushing = flushOpenEditor();
    release();

    expect(await act(() => flushing)).toEqual({ ok: true });
    expect(writes).toHaveBeenCalledTimes(1);
    expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.com' });
  });

  test('two quick host saves write once', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const email = await openAuthor(id);
    const { writes, release } = holdWrites();
    fireEvent.change(email, { target: { value: 'anna@example.com' } });

    const first = flushOpenEditor();
    const second = flushOpenEditor();
    release();

    expect(await act(() => Promise.all([first, second]))).toEqual([{ ok: true }, { ok: true }]);
    expect(writes).toHaveBeenCalledTimes(1);
  });

  // The flush joined a save of older values; reporting ok there lost the typing done during the write.
  test('typing during the editor own save stays unsaved and the host flush does not report it saved', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const email = await openAuthor(id);
    const { release } = holdWrites();
    fireEvent.change(email, { target: { value: 'anna@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.change(email, { target: { value: 'anna@example.org' } });

    const flushing = flushOpenEditor();
    release();

    expect((await act(() => flushing)).ok).toBe(false);
    expect(isOpenEditorDirty()).toBe(true);
    expect(email).toHaveProperty('value', 'anna@example.org');
    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.org' });
    expect(isOpenEditorDirty()).toBe(false);
  });

  // The write had landed, yet it read as failed and the next save was refused as someone else's change.
  test('a save the server took is saved though the read after it fails, and the next save stores what was typed during it', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const email = await openAuthor(id);
    const { writes, release } = holdWrites();
    mockAPIError(API_ROUTES.LOCALIZED_CONTENT(id, 'en'), 503, 'INTERNAL_ERROR', 'Unavailable');
    fireEvent.change(email, { target: { value: 'anna@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.change(email, { target: { value: 'anna@example.org' } });
    release();

    await waitFor(async () => expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.com' }));
    await waitFor(async () => expect(await act(() => flushOpenEditor())).toEqual({ ok: true }));
    expect(screen.queryByText(/Failed to fetch/) === null).toBe(true);
    expect(email).toHaveProperty('value', 'anna@example.org');
    expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.org' });
    expect(writes).toHaveBeenCalledTimes(2);
  });

  test('a failed host save can be retried', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    fireEvent.change(await openAuthor(id), { target: { value: 'anna@example.com' } });
    const client = getContentAPIClient();
    const fail = spyOn(client, 'updateLocalized').mockRejectedValueOnce(new Error('offline'));
    onTestFinished(() => fail.mockRestore());

    expect((await act(() => flushOpenEditor())).ok).toBe(false);
    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.com' });
  });

  for (const close of ['Cancel', 'Close'] as const) {
    test(`closed with ${close}, its edit discarded, leaves the host clean`, async () => {
      setupSite();
      const id = await createAuthor({ name: 'Anna' });
      fireEvent.change(await openAuthor(id), { target: { value: 'anna@example.com' } });
      expect(isOpenEditorDirty()).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: close }));
      const ask = await screen.findByRole('dialog', { name: 'Save changes to Anna?' });
      fireEvent.click(within(ask).getByRole('button', { name: 'Discard changes' }));

      await waitFor(() => expect(screen.queryByTestId('edit-data-dialog')).toBeNull());
      expect(isOpenEditorDirty()).toBe(false);
      expect(await storedData(id)).toEqual({ name: 'Anna' });
    });
  }
});

describe('an entry a teammate saved while it is open with an unsaved edit', () => {
  // A refetch handed the stale form the teammate's etag, so the next save overwrote their data unchecked.
  test('the next save conflicts and keeps the teammate data', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const { queryClient } = renderAuthors(`/data?entry=${id}`);
    await screen.findByDisplayValue('Anna');
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'mine@example.com' } });
    const etag = (await testApi.getLocalized(id, 'en'))?.localized.etag ?? '';
    await testApi.updateLocalized({ id, locale: 'en', data: { content: { data: { name: 'Anna Teammate' } } }, etag });
    await act(() => queryClient.invalidateQueries());
    // Nothing on screen changes when the refetched entry reaches the editor: one macrotask lets TanStack's
    // notify batch (scheduled with setTimeout 0) hand it over.
    const tick = Promise.withResolvers<void>();
    setTimeout(() => tick.resolve(), 0);
    await act(() => tick.promise);

    expect((await act(() => flushOpenEditor())).ok).toBe(false);
    expect(await storedData(id)).toEqual({ name: 'Anna Teammate' });
  });
});

/** Hold every create until the returned release is called; `withoutEtag` answers as a server that returns no tag. */
function holdCreates(withoutEtag = false) {
  const client = getContentAPIClient();
  const create = client.createContent.bind(client);
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const creates = spyOn(client, 'createContent').mockImplementation(async (input) => {
    await released;
    const created = await create(input);
    return withoutEtag ? { ...created, etag: undefined } : created;
  });
  onTestFinished(() => creates.mockRestore());
  return release;
}

describe('a new data entry saved by the host', () => {
  test('reports the host save as done', async () => {
    setupSite();
    fireEvent.change(await openNewAuthor(), { target: { value: 'Anna' } });

    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect(authors()).toHaveLength(1);
  });
});

describe('a new data entry saved without typing', () => {
  // The form's first values are the ones the editor compares a save against, so an untouched save is not typing.
  test('is created, with nothing left unsaved', async () => {
    setupSite();
    renderAuthors('/data?new=authors', bioFields);
    await screen.findByLabelText(/^Bio/);

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(authors()).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy());
    expect(isOpenEditorDirty()).toBe(false);
  });
});

describe('typing while a new data entry is created', () => {
  test('stays open and unsaved, and the next save updates the created entry', async () => {
    setupSite();
    const name = await openNewAuthor();
    const release = holdCreates();
    fireEvent.change(name, { target: { value: 'Anna' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.change(name, { target: { value: 'Anna Typed' } });

    release();
    await waitFor(() => expect(authors()).toHaveLength(1));
    await act(() => Promise.resolve());

    expect(screen.getByTestId('edit-data-dialog')).toBeDefined();
    expect(name).toHaveProperty('value', 'Anna Typed');
    expect(isOpenEditorDirty()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const [entry] = authors();
    if (!entry) throw new Error('the entry was not created');
    await waitFor(async () => expect(await storedData(entry.id)).toEqual({ name: 'Anna Typed' }));
    expect(authors()).toHaveLength(1);
  });
});

/** Presses Save and, once the read of the entry's text has started, lets the wait for its answer run out. */
async function saveWaitingOut(read: Promise<void>) {
  await act(async () => {
    jest.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await read;
      jest.advanceTimersByTime(5000);
    } finally {
      // Timers queued under fake time would be dropped with it, and React Query's batching then stalls: run them, and
      // leave fake time before what follows the wait queues more.
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });
}

describe('a save the server took, when the read after it never answers', () => {
  test('ends as saved with the text on screen', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const email = await openAuthor(id);
    const reading = Promise.withResolvers<void>();
    const read = spyOn(getContentAPIClient(), 'getLocalized').mockImplementation(() => {
      reading.resolve();
      return new Promise(() => {});
    });
    onTestFinished(() => read.mockRestore());
    fireEvent.change(email, { target: { value: 'anna@example.com' } });

    await saveWaitingOut(reading.promise);

    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-busy')).toBe('false');
    expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.com' });
    expect(email).toHaveProperty('value', 'anna@example.com');
  });
});

describe('a new data entry the editor could never read', () => {
  for (const met of ['fails', 'never answers'] as const) {
    test(`is saved when every read ${met}, its form stays, and the next save lands`, async () => {
      setupSite();
      const name = await openNewAuthor();
      const release = holdCreates();
      let reading = Promise.withResolvers<void>();
      const read = spyOn(getContentAPIClient(), 'getLocalized').mockImplementation(() => {
        reading.resolve();
        return met === 'fails' ? Promise.reject(new Error('Unavailable')) : new Promise(() => {});
      });
      onTestFinished(() => read.mockRestore());
      fireEvent.change(name, { target: { value: 'Anna' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      fireEvent.change(name, { target: { value: 'Anna Typed' } });
      release();
      await screen.findByRole('button', { name: 'Save' });
      const [entry] = authors();
      if (!entry) throw new Error('the entry was not created');

      for (const typed of ['Anna Typed', 'Anna Again']) {
        fireEvent.change(name, { target: { value: typed } });
        reading = Promise.withResolvers();
        // oxlint-disable-next-line no-await-in-loop -- the second save is made from what the first returned.
        if (met === 'never answers') await saveWaitingOut(reading.promise);
        else fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        // oxlint-disable-next-line no-await-in-loop -- as above.
        await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await storedData(entry.id)).toEqual({ name: typed });
        expect(screen.queryByText(/Unavailable|Failed/) === null).toBe(true);
        expect(name.isConnected).toBe(true);
        expect(name).toHaveProperty('value', typed);
      }
      expect(authors()).toHaveLength(1);
    });
  }
});

describe('typing while a new data entry is created by a server that returns no tag', () => {
  // A tag fetched after the create matches a teammate's later save, so the next save would overwrite it unchecked.
  test('refuses the next save, writes nothing and keeps the typing', async () => {
    setupSite();
    const name = await openNewAuthor();
    const release = holdCreates(true);
    fireEvent.change(name, { target: { value: 'Anna' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.change(name, { target: { value: 'Anna Typed' } });
    release();
    await waitFor(() => expect(authors()).toHaveLength(1));
    await act(() => Promise.resolve());
    const update = spyOn(getContentAPIClient(), 'updateLocalized');
    onTestFinished(() => update.mockRestore());

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await screen.findByText(
      "Could not confirm this entry's version. Close it, reopen it and enter your changes again.",
    );
    expect(update).not.toHaveBeenCalled();
    expect(name).toHaveProperty('value', 'Anna Typed');
    expect(isOpenEditorDirty()).toBe(true);
    const [entry] = authors();
    expect(entry && (await storedData(entry.id))).toEqual({ name: 'Anna' });
  });
});

describe('an existing entry stored with no data', () => {
  // The load gate skipped an entry without content.data, so its etag was never taken and every save was refused.
  test('is saved with the etag it was loaded with', async () => {
    setupSite();
    const created = await testApi.createContent({
      kind: 'data',
      collection: 'authors',
      type: 'json',
      name: 'anna',
      meta: { title: 'Anna' },
      locales: { en: { meta: { title: 'Anna' }, content: {} } },
    });
    const { id } = created;
    if (!created.success || !id) throw new Error('the author was not created');
    const etag = (await testApi.getLocalized(id, 'en'))?.localized.etag ?? '';
    const update = spyOn(getContentAPIClient(), 'updateLocalized');
    onTestFinished(() => update.mockRestore());
    renderAuthors(`/data?entry=${id}`);
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Anna' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(async () => expect(await storedData(id)).toEqual({ name: 'Anna' }));
    expect(etag).toBeTruthy();
    expect(update.mock.calls[0]?.[0].etag).toBe(etag);
  });
});

describe('an existing entry whose stored tag is empty', () => {
  // A server may serve an entry not indexed yet with the real tag '' and accept '' for it, so the editor must send it.
  test('is saved with the empty tag', async () => {
    setupSite();
    const id = await createAuthor({ name: 'Anna' });
    const realEtag = (await testApi.getLocalized(id, 'en'))?.localized.etag ?? '';
    const client = getContentAPIClient();
    const get = client.getLocalized.bind(client);
    const read = spyOn(client, 'getLocalized').mockImplementation(async (...args) => {
      const found = await get(...args);
      return found && { ...found, localized: { ...found.localized, etag: '' } };
    });
    const write = client.updateLocalized.bind(client);
    // The in-memory API mints real tags; it stands in for the server that accepts '' while the row's tag is ''.
    const update = spyOn(client, 'updateLocalized').mockImplementation((input) =>
      write(input.etag === '' ? { ...input, etag: realEtag } : input),
    );
    onTestFinished(() => {
      read.mockRestore();
      update.mockRestore();
    });
    fireEvent.change(await openAuthor(id), { target: { value: 'anna@example.com' } });

    expect((await act(() => flushOpenEditor())).ok).toBe(true);
    expect(update.mock.calls[0]?.[0].etag).toBe('');
    expect(await storedData(id)).toEqual({ name: 'Anna', email: 'anna@example.com' });
  });
});
