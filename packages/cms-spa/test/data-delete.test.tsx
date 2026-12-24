/// <reference lib="dom" />
/**
 * Delete, from a row's menu or the entry panel's: the question names the row, and an entry with a version in the page
 * language and another offers to delete that version alone or the entry in all languages. An entry in one language,
 * or any entry on a one-language site, goes whole after a plain confirm. (A single-entry collection's form and panel
 * offer no Delete, and its fallback table's rows keep theirs: data-collection-page and data-panel tests.) In a live
 * editor it waits for the save under way, and deletes nothing when that fails or someone else changed the version.
 * Nothing is sent once the question is gone, nor a second time unless asked, and never for a version changed since.
 */
import { afterEach, beforeEach, describe, expect, jest, onTestFinished, spyOn, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { getContentAPIClient } from '@conloca/content-api-client';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import { DataOverview } from '../src/components/data/DataOverview.js';
import type { DataSchemas } from '../src/data-schemas.js';
import type { EditorFlushResult } from '../src/editor-flush.js';
import { dropHeldDataValues, hasHeldDataValues } from '../src/live/data-binding.js';
import type { LiveMessage, LiveStatus } from '../src/live/messages.js';
import { configureUI, type UIConfig } from '../src/ui-config.js';
import { createFakeDocChannel, type FakeDocChannel } from './fake-doc-channel.js';
import { requiredBio } from './fixtures/typia/host-schemas.js';
import { setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI('/__cms/api', {
    // The content API takes French files too; the editor's site has only the languages each test gives it.
    sites: { default: { locales: ['en', 'ka', 'fr'], defaultLocale: 'en' } },
    globalLocales: ['en', 'ka', 'fr'],
  });
});

afterEach(() => {
  cleanup();
  dropHeldDataValues();
  testApi?.clear();
  configureUI({ readOnly: undefined });
  onlineManager.setOnline(true);
});

const authors: DataSchemas = { authors: requiredBio };

/** The editor's site languages, the first its default. */
function site(list: string[], more: Partial<UIConfig> = {}) {
  configureUI({ locales: { list, defaultLocale: list[0] ?? 'en' }, ...more });
}

/** An author entry with a version in each language of `versions`; returns its id. */
async function seed(name: string, versions: Record<string, JsonObject>) {
  const created = await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name,
    meta: { title: name },
    locales: Object.fromEntries(
      Object.entries(versions).map(([locale, data]) => [locale, { meta: { title: name }, content: { data } }]),
    ),
  });
  if (!created.success || !created.id) throw new Error(`${name} was not created`);
  return created.id;
}

/**
 * The Data page at `path`; returns the router, to read where a move led, and the query client. `gcTime` keeps reads
 * nothing observes, to tell whether something read them again.
 */
function openData(path: string, gcTime = 0) {
  const router = createMemoryRouter(
    [
      { path: '/data', element: <DataOverview dataSchemas={authors} /> },
      { path: '/data/:collection', element: <DataCollectionPage dataSchemas={authors} /> },
    ],
    { initialEntries: [path] },
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

const params = (router: ReturnType<typeof openData>['router']) => new URLSearchParams(router.state.location.search);

/** The panel, once it shows `text`. */
async function openPanel(text: RegExp | string) {
  const panel = await screen.findByTestId('edit-data-dialog');
  await within(panel).findByText(text);
  // The panel starts listening for clicks outside it a tick after it opens.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return panel;
}

const panelClosed = () => waitFor(() => expect(screen.queryByTestId('edit-data-dialog') === null).toBe(true));

/** Opens Delete from the row menu of the row named `name` and returns the question. */
async function deleteRow(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: `More actions for ${name}` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  return screen.findByRole('dialog', { name: 'Delete data entry' });
}

/** Opens Delete from the panel's menu and returns the question. */
async function deleteInPanel(panel: HTMLElement) {
  fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  return screen.findByRole('dialog', { name: 'Delete data entry' });
}

const dialogClosed = () =>
  waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete data entry' }) === null).toBe(true));

const localesOf = async (id: string) => Object.keys((await testApi.getContent(id))?.locales ?? {});

/** Spies on both kinds of delete request; restored when the test ends. */
function deleteRequests() {
  const client = getContentAPIClient();
  const whole = spyOn(client, 'deleteContent');
  const version = spyOn(client, 'deleteLocalized');
  onTestFinished(() => {
    whole.mockRestore();
    version.mockRestore();
  });
  return { whole, version };
}

describe('Delete in a row menu', () => {
  test("offers the page language's version or all languages, and deletes only that version with its own tag", async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    const etag = (await testApi.getLocalized(id, 'ka'))?.localized.etag;
    const requests = deleteRequests();
    openData('/data/authors?locale=ka');

    const dialog = await deleteRow('ანა');
    expect(within(dialog).getByTestId('delete-item-name').textContent).toBe('"ანა"');
    expect(within(dialog).getByTestId('delete-confirm-message').textContent).toBe(
      'Delete only the Georgian version, or this entry in all languages?',
    );
    expect(within(dialog).getByRole('button', { name: 'Delete in all languages' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Georgian version' }));

    await dialogClosed();
    expect(requests.version).toHaveBeenCalledWith({ id, locale: 'ka', etag });
    expect(await localesOf(id)).toEqual(['en']);
    // The row stays, read in English now, marked as not in Georgian.
    const row = (await screen.findByRole('button', { name: 'Anna' })).closest('tr');
    expect(row && within(row).getByText('Not in Georgian yet')).toBeTruthy();
  });

  test('deletes the entry in all languages', async () => {
    site(['en', 'ka']);
    await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    await seed('bob', { en: { name: 'Bob' } });
    openData('/data/authors?locale=ka');

    const dialog = await deleteRow('ანა');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete in all languages' }));

    await dialogClosed();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'ანა' }) === null).toBe(true));
    expect(Array.from(testApi.listAllContent({ kind: 'data' })).map((entry) => entry.id)).toHaveLength(1);
  });

  test.each([
    ['Delete Georgian version', ['en']],
    ['Delete in all languages', []],
  ])('%s deletes what is there now, though the list read an older version', async (choice, left) => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    openData('/data/authors?locale=ka');
    const dialog = await deleteRow('ანა');
    // Someone edits the Georgian version after the page read the list, as live typing does.
    const etag = (await testApi.getLocalized(id, 'ka'))?.localized.etag ?? '';
    await testApi.updateLocalized({ id, locale: 'ka', data: { content: { data: { name: 'ანი' } } }, etag });

    fireEvent.click(within(dialog).getByRole('button', { name: choice }));

    await dialogClosed();
    expect(await localesOf(id)).toEqual(left);
  });

  test.each([
    [
      'Delete Georgian version',
      async (id: string) => {
        const etag = (await testApi.getLocalized(id, 'ka'))?.localized.etag ?? '';
        await testApi.deleteLocalized({ id, locale: 'ka', etag });
      },
    ],
    ['Delete in all languages', async () => testApi.clear()],
  ])(
    '%s of what someone deleted meanwhile closes quietly, and the table catches up',
    async (choice, deleteElsewhere) => {
      site(['en', 'ka']);
      const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
      const requests = deleteRequests();
      openData('/data/authors?locale=ka');
      const dialog = await deleteRow('ანა');
      await deleteElsewhere(id);

      fireEvent.click(within(dialog).getByRole('button', { name: choice }));

      await dialogClosed();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'ანა' }) === null).toBe(true));
      expect(requests.whole).not.toHaveBeenCalled();
      expect(requests.version).not.toHaveBeenCalled();
    },
  );

  test('says an entry with versions only in other languages goes in all of them', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, fr: { name: 'Anne' } });
    openData('/data/authors?locale=ka');

    const dialog = await deleteRow('Anna');
    expect(within(dialog).queryByRole('button', { name: /version$/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete in all languages' }));

    await dialogClosed();
    expect(await testApi.getContent(id)).toBeNull();
  });

  test.each([
    ['an entry in one language', ['en', 'ka'], { en: { name: 'Anna' } }],
    ['an entry on a one-language site', ['en'], { en: { name: 'Anna' }, ka: { name: 'ანა' } }],
  ])('deletes %s whole after a plain confirm', async (_case, languages, versions) => {
    site(languages);
    const id = await seed('anna', versions);
    openData('/data/authors');

    const dialog = await deleteRow('Anna');
    expect(within(dialog).queryByRole('button', { name: /version$|all languages$/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm Delete' }));

    await dialogClosed();
    expect(await testApi.getContent(id)).toBeNull();
  });

  test('says why when the delete is refused, keeping the question open', async () => {
    site(['en']);
    const id = await seed('anna', { en: { name: 'Anna' } });
    const refused = spyOn(getContentAPIClient(), 'deleteContent').mockResolvedValue({
      success: false,
      reason: 'delete_error',
      error: new Error('The store is read-only'),
    });
    onTestFinished(() => refused.mockRestore());
    openData('/data/authors');

    const dialog = await deleteRow('Anna');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm Delete' }));

    expect((await within(dialog).findByRole('alert')).textContent).toBe('The store is read-only');
    expect(screen.getByRole('dialog', { name: 'Delete data entry' })).toBeTruthy();
    expect(await localesOf(id)).toEqual(['en']);
  });

  test('says an entry that changed during the delete changed just now, and a second confirm deletes it', async () => {
    site(['en']);
    const id = await seed('anna', { en: { name: 'Anna' } });
    // Someone's change lands between the read of the version and the delete.
    const stale = spyOn(getContentAPIClient(), 'deleteContent').mockResolvedValueOnce({
      success: false,
      reason: 'stale_write',
    });
    onTestFinished(() => stale.mockRestore());
    openData('/data/authors');

    const dialog = await deleteRow('Anna');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm Delete' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('This entry changed just now. Confirm Delete again to delete it as it is now.');
    expect(within(alert).queryByRole('button', { name: 'Reload' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm Delete' }));
    await dialogClosed();
    expect(await testApi.getContent(id)).toBeNull();
  });
});

describe('Delete in the panel menu', () => {
  test('deletes the page-language version and stays on the entry, closing its doc and reading it no more', async () => {
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    const fake = createFakeDocChannel({ data: { name: 'ანა' } });
    site(['en', 'ka'], { docChannel: fake.channel, siteId: 'web' });
    const { router, queryClient } = openData(`/data/authors?entry=${id}&locale=ka`, Number.POSITIVE_INFINITY);
    const panel = await openPanel(/^Name/);
    fireEvent.change(await within(panel).findByLabelText(/^Name/), { target: { value: '' } });
    await within(panel).findByText('Not saved: fix Name');
    expect(hasHeldDataValues()).toBe(true);
    const sent = fake.updates().length;

    const dialog = await deleteInPanel(panel);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Georgian version' }));

    expect(await within(panel).findByText('No Georgian version yet')).toBeTruthy();
    expect(await localesOf(id)).toEqual(['en']);
    expect(params(router).get('entry')).toBe(id);
    expect(params(router).get('locale')).toBe('ka');
    expect(hasHeldDataValues()).toBe(false);
    expect(fake.closes().some((docKey) => docKey.startsWith(`data:web:${id}:ka`))).toBe(true);
    // Nothing reads the Georgian version again, so nothing takes it for an entry deleted elsewhere.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(queryClient.getQueryCache().find({ queryKey: ['content', id, 'ka'], exact: true })).toBeUndefined();
    expect(within(panel).queryByText('This entry was deleted or renamed outside the editor')).toBeNull();
    expect(fake.updates()).toHaveLength(sent);
    // The entry is still there to delete in English.
    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeTruthy();
  });

  test('keeps the deleted version out of the panel when a list read before the delete lands after it', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    const client = getContentAPIClient();
    const deleteVersion = client.deleteLocalized.bind(client);
    const answer = Promise.withResolvers<void>();
    const request = spyOn(client, 'deleteLocalized').mockImplementation(async (input) => {
      await answer.promise;
      return deleteVersion(input);
    });
    onTestFinished(() => request.mockRestore());
    const { queryClient } = openData(`/data/authors?entry=${id}&locale=ka`);
    const panel = await openPanel(/^Name/);
    const dialog = await deleteInPanel(panel);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Georgian version' }));

    // The list reloads meanwhile, and its answer, read before the delete, still holds the Georgian version.
    const getData = client.getData.bind(client);
    const listed = Promise.withResolvers<void>();
    const list = spyOn(client, 'getData').mockImplementation(async (collection) => {
      const read = await getData(collection);
      await listed.promise;
      return read;
    });
    onTestFinished(() => list.mockRestore());
    const reloaded = queryClient.refetchQueries({ queryKey: ['data'] });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    await act(async () => answer.resolve());
    expect(await within(panel).findByText('No Georgian version yet')).toBeTruthy();
    await act(async () => listed.resolve());
    await act(() => reloaded);

    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(within(panel).getByText('No Georgian version yet')).toBeTruthy();
    expect(within(panel).queryByText('This entry was deleted or renamed outside the editor')).toBeNull();
  });

  test('deletes the entry in all languages and closes', async () => {
    site(['en', 'ka']);
    const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
    const { router } = openData(`/data/authors?entry=${id}&locale=ka`);
    const panel = await openPanel(/^Name/);

    const dialog = await deleteInPanel(panel);
    expect(within(dialog).getByTestId('delete-item-name').textContent).toBe('"ანა"');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete in all languages' }));

    await panelClosed();
    expect(params(router).get('entry')).toBeNull();
    expect(await testApi.getContent(id)).toBeNull();
  });

  test('deletes an entry it just created before the list has it, with its current tag', async () => {
    openData('/data?new=authors');
    const panel = await openPanel(/^Name/);
    fireEvent.change(within(panel).getByLabelText(/^Name/), { target: { value: 'John Doe' } });
    // The list does not answer again.
    const getData = spyOn(getContentAPIClient(), 'getData').mockImplementation(() => new Promise(() => {}));
    onTestFinished(() => getData.mockRestore());
    fireEvent.click(within(panel).getByRole('button', { name: 'Create' }));
    const created = await openPanel('ID: john-doe');

    const dialog = await deleteInPanel(created);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm Delete' }));

    await panelClosed();
    expect(Array.from(testApi.listAllContent({ kind: 'data' }))).toEqual([]);
  });
});

const refusedWrites = 'This page is read-only.';
const unsaved = (reason: string) => `Nothing was deleted: your last edit isn't saved. ${reason}`;
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/** Anna's entry in the panel of a live editor, where a save ends as `flush` answers. */
async function openLive(
  flush: () => Promise<EditorFlushResult>,
  versions: Record<string, JsonObject> = { en: { name: 'Anna' } },
  locale = 'en',
) {
  const id = await seed('anna', versions);
  const fake = createFakeDocChannel({ data: versions[locale] }, { flush });
  site(['en', 'ka'], { docChannel: fake.channel, siteId: 'web' });
  const { router } = openData(`/data/authors?entry=${id}&locale=${locale}`);
  const panel = await openPanel('Saved as draft');
  const name = within(panel).getByLabelText<HTMLInputElement>(/^Name/);
  return { id, fake, router, panel, name, requests: deleteRequests() };
}

const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

/** The server stores the typed name, which gives the version a new tag. */
async function store(id: string, locale = 'en') {
  const etag = (await testApi.getLocalized(id, locale))?.localized.etag ?? '';
  await testApi.updateLocalized({ id, locale, data: { content: { data: { name: 'Typed' } } }, etag });
}

const report = (fake: FakeDocChannel, status: Pick<LiveStatus, 'connection' | 'pending'>) =>
  act(() => void fake.channel.receive('live.status', { ...status, persisted: true, readOnly: null }));

const press = (dialog: HTMLElement, choice = 'Confirm Delete') =>
  fireEvent.click(within(dialog).getByRole('button', { name: choice }));

const refusal = async (dialog: HTMLElement) => (await within(dialog).findByRole('alert')).textContent;

/** What the server tells a page whose draft, `docKey`, a teammate discarded. */
function discarded(docKey: string): LiveMessage {
  const [, siteId = '', id = '', locale = ''] = docKey.split(/[:#]/);
  return { type: 'conloca:discarded', site: siteId, id, locale, generation: 2, byName: 'Ben' };
}

describe('Delete while an edit is being saved', () => {
  test.each([
    ['Confirm Delete', 'en', { en: { name: 'Anna' } }, []],
    ['Delete Georgian version', 'ka', { en: { name: 'Anna' }, ka: { name: 'ანა' } }, ['en']],
    ['Delete in all languages', 'ka', { en: { name: 'Anna' }, ka: { name: 'ანა' } }, []],
  ])('%s waits for the save, then deletes what it stored, once', async (choice, locale, versions, left) => {
    const saved = Promise.withResolvers<EditorFlushResult>();
    const { id, panel, name, requests } = await openLive(() => saved.promise, versions, locale);
    type(name, 'Typed');
    const dialog = await deleteInPanel(panel);
    const button = within(dialog).getByRole('button', { name: choice });
    fireEvent.click(button);
    fireEvent.click(button);
    await settled();
    expect(await localesOf(id)).toEqual(Object.keys(versions));

    await store(id, locale);
    saved.resolve({ ok: true });

    await dialogClosed();
    expect(await localesOf(id)).toEqual(left);
    expect(requests.whole.mock.calls.length + requests.version.mock.calls.length).toBe(1);
  });

  test.each<[string, LiveStatus['connection'], string, string]>([
    ['is refused', 'read-only', refusedWrites, refusedWrites],
    ['cannot reach the server', 'offline', 'You are offline.', 'You are offline.'],
    ['is still running', 'syncing', 'Saving…', 'It is still being saved. Try again in a moment.'],
  ])(
    'deletes nothing when the save %s, until it is saved and confirmed again',
    async (_case, connection, message, reason) => {
      let answer: EditorFlushResult = { ok: false, message };
      const { id, fake, panel, name } = await openLive(async () => answer);
      type(name, 'Typed');
      const dialog = await deleteInPanel(panel);
      report(fake, { connection, pending: true });
      press(dialog);
      expect(await refusal(dialog)).toBe(unsaved(reason));

      await store(id);
      answer = { ok: true };
      report(fake, { connection: 'connected', pending: false });
      await settled();
      expect(await localesOf(id)).toEqual(['en']);

      press(dialog);
      await dialogClosed();
      expect(await localesOf(id)).toEqual([]);
    },
  );

  test('gives up after 30 seconds on a save nobody answers, and deletes nothing when the answer comes late', async () => {
    const saved = Promise.withResolvers<EditorFlushResult>();
    const { id, panel, name } = await openLive(() => saved.promise);
    type(name, 'Typed');
    const dialog = await deleteInPanel(panel);
    jest.useFakeTimers();
    try {
      press(dialog);
      await act(async () => jest.advanceTimersByTime(30_000));
    } finally {
      // Real timers drop what is still due, which would stall the tests after this one.
      await act(async () => jest.runOnlyPendingTimers());
      jest.useRealTimers();
    }
    expect(await refusal(dialog)).toBe(unsaved('It is still being saved. Try again in a moment.'));

    saved.resolve({ ok: true });
    await settled();
    expect(await localesOf(id)).toEqual(['en']);
  });

  test.each<[string, (fake: FakeDocChannel, docKey: string) => void]>([
    [
      'edits the entry',
      (fake, docKey) => fake.parentEdit(docKey, (doc) => doc.getMap('data').set('email', 'mate@example.com')),
    ],
    // The replacement doc comes later than this message, maybe after the delete read the version.
    ['discards the draft', (fake, docKey) => fake.emit(discarded(docKey))],
  ])('asks again when a teammate %s during the wait', async (_case, change) => {
    const saved = Promise.withResolvers<EditorFlushResult>();
    const { id, fake, panel, name, requests } = await openLive(() => saved.promise);
    type(name, 'Typed');
    const dialog = await deleteInPanel(panel);
    press(dialog);
    act(() => {
      change(fake, fake.updates()[0]?.docKey ?? '');
    });
    saved.resolve({ ok: true });

    expect(await refusal(dialog)).toBe('This entry changed just now. Confirm Delete again to delete it as it is now.');
    expect(requests.whole).not.toHaveBeenCalled();
    press(dialog);
    await dialogClosed();
    expect(await localesOf(id)).toEqual([]);
  });

  test('closes quietly when a teammate discards a draft never published, which deletes the entry', async () => {
    const saved = Promise.withResolvers<EditorFlushResult>();
    const { fake, panel, name, requests } = await openLive(() => saved.promise);
    type(name, 'Typed');
    press(await deleteInPanel(panel));
    testApi.clear();
    act(() => {
      fake.emit(discarded(fake.updates()[0]?.docKey ?? ''));
    });
    saved.resolve({ ok: true });

    await dialogClosed();
    expect(requests.whole).not.toHaveBeenCalled();
  });

  test('waits for a valid edit beside an invalid one, and keeps the invalid value when the save fails', async () => {
    const saved = Promise.withResolvers<EditorFlushResult>();
    const { id, fake, panel, name } = await openLive(() => saved.promise);
    type(within(panel).getByLabelText(/^Email/), 'anna@example.com');
    type(name, '');
    await within(panel).findByText('Not saved: fix Name');
    const dialog = await deleteInPanel(panel);
    press(dialog);
    await settled();
    expect(within(dialog).queryByRole('alert') === null).toBe(true);
    expect(await localesOf(id)).toEqual(['en']);
    saved.resolve({ ok: false, message: refusedWrites });

    expect(await refusal(dialog)).toBe(unsaved(refusedWrites));
    expect(await localesOf(id)).toEqual(['en']);
    expect(name.value).toBe('');
    expect(hasHeldDataValues()).toBe(true);
    expect(fake.channel.held()).toBe("Name isn't valid yet, so it hasn't been saved.");
  });

  test.each<[string, boolean, JsonObject]>([
    ['Discard changes', false, { name: 'Anna' }],
    ["a teammate's discard", true, { name: 'Anna' }],
    ['a restored version', false, { name: 'Older Anna' }],
  ])('deletes this entry and any other once a value left invalid by %s is fixed', async (_case, told, draft) => {
    const bob = await seed('bob', { en: { name: 'Bob' } });
    const { id, fake, panel, name } = await openLive(async () => ({ ok: true }));
    type(name, '');
    await within(panel).findByText('Not saved: fix Name');
    const replaced = `data:web:${id}:en#1`;
    let current = '';
    await act(async () => {
      if (told) fake.emit(discarded(replaced));
      current = fake.replace(replaced, { data: draft });
    });
    const field = within(panel).getByLabelText<HTMLInputElement>(/^Name/);
    expect(field.value).toBe('');
    type(field, 'Typed');
    expect(fake.parent(current).getMap('data').toJSON()).toEqual({ name: 'Typed' });
    await store(id);

    press(await deleteInPanel(panel));
    await dialogClosed();
    expect(await localesOf(id)).toEqual([]);
    await panelClosed();
    press(await deleteRow('Bob'));
    await dialogClosed();
    expect(await localesOf(bob)).toEqual([]);
  });

  test('deletes an entry whose value is retyped after its draft was replaced, but still invalid', async () => {
    const { id, fake, panel } = await openLive(async () => ({ ok: true }));
    type(within(panel).getByLabelText(/^Email/), 'anna');
    await within(panel).findByText('Not saved: fix Email');
    await act(async () => {
      fake.replace(`data:web:${id}:en#1`, { data: { name: 'Anna' } });
    });
    type(within(panel).getByLabelText(/^Email/), 'anna@');
    await within(panel).findByText('Not saved: fix Email');

    press(await deleteInPanel(panel));
    await dialogClosed();
    expect(await localesOf(id)).toEqual([]);
  });

  test('deletes from a read-only page with nothing unsaved', async () => {
    const { id, fake, panel } = await openLive(async () => ({ ok: false, message: refusedWrites }));
    const dialog = await deleteInPanel(panel);
    report(fake, { connection: 'read-only', pending: false });
    press(dialog);

    await dialogClosed();
    expect(await localesOf(id)).toEqual([]);
  });

  test('waits in the row menu too, right after the panel closed', async () => {
    const saved = Promise.withResolvers<EditorFlushResult>();
    const { id, router, name } = await openLive(() => saved.promise);
    type(name, 'Typed');
    await act(() => router.navigate('/data/authors?locale=en'));
    await panelClosed();
    press(await deleteRow('Anna'));
    await settled();
    expect(await localesOf(id)).toEqual(['en']);

    await store(id);
    saved.resolve({ ok: true });
    await dialogClosed();
    expect(await localesOf(id)).toEqual([]);
  });

  test('standalone, reads the version on the click itself', async () => {
    site(['en']);
    await seed('anna', { en: { name: 'Anna' } });
    openData('/data/authors');
    const dialog = await deleteRow('Anna');
    const read = spyOn(getContentAPIClient(), 'getContent');
    onTestFinished(() => read.mockRestore());

    press(dialog);
    expect(read).toHaveBeenCalledTimes(1);
    await dialogClosed();
  });
});

/** Opens the question for Anna in English and Georgian, on the Georgian page, from the row's menu or the panel's. */
async function askAnna(menu: string) {
  site(['en', 'ka']);
  const id = await seed('anna', { en: { name: 'Anna' }, ka: { name: 'ანა' } });
  const { router } = openData('/data/authors?locale=ka');
  if (menu === 'row') {
    await screen.findByRole('button', { name: 'ანა' });
  } else {
    await act(() => router.navigate(`/data/authors?locale=ka&entry=${id}`));
  }
  const dialog = menu === 'row' ? await deleteRow('ანა') : await deleteInPanel(await openPanel(/^Name/));
  return { id, router, dialog, requests: deleteRequests() };
}

/** Holds the reads a confirm checks the version with, until released. */
function holdReads() {
  const client = getContentAPIClient();
  const released = Promise.withResolvers<void>();
  const getContent = client.getContent.bind(client);
  const getLocalized = client.getLocalized.bind(client);
  const spies = [
    spyOn(client, 'getContent').mockImplementation(async (id) => {
      await released.promise;
      return getContent(id);
    }),
    spyOn(client, 'getLocalized').mockImplementation(async (id, locale) => {
      await released.promise;
      return getLocalized(id, locale);
    }),
  ];
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore();
  });
  return released.resolve;
}

/** Someone else's edit of Anna's version in `locale`. */
async function editElsewhere(id: string, locale: string, name: string) {
  const etag = (await testApi.getLocalized(id, locale))?.localized.etag ?? '';
  await testApi.updateLocalized({ id, locale, data: { content: { data: { name } } }, etag });
}

const nameIn = async (id: string, locale: string) =>
  (await testApi.getLocalized(id, locale))?.localized.content.data?.name;

const sentBy = ({ whole, version }: ReturnType<typeof deleteRequests>) =>
  whole.mock.calls.length + version.mock.calls.length;

/** The next delete request ends unanswered; `reached` when the server took it all the same. */
function loseNextDelete({ whole, version }: ReturnType<typeof deleteRequests>, reached = false) {
  whole.mockImplementationOnce(async (id, etag) => {
    if (reached) await testApi.deleteContent(id, etag);
    throw new TypeError('Failed to fetch');
  });
  version.mockImplementationOnce(async (input) => {
    if (reached) await testApi.deleteLocalized(input);
    throw new TypeError('Failed to fetch');
  });
}

/** Each menu with each choice. */
const CONFIRMS = ['row', 'panel'].flatMap((menu) =>
  ['Delete Georgian version', 'Delete in all languages'].map((choice): [string, string] => [menu, choice]),
);

describe('Delete once its question is gone', () => {
  test.each(CONFIRMS)('from the %s menu, %s is not sent when the page is left first', async (menu, choice) => {
    const { id, router, dialog, requests } = await askAnna(menu);
    const release = holdReads();
    press(dialog, choice);
    await act(() => (menu === 'row' ? router.navigate('/data') : router.navigate(-1)));
    await dialogClosed();
    release();
    await settled();

    expect(sentBy(requests)).toBe(0);
    expect(await localesOf(id)).toEqual(['en', 'ka']);
  });

  test('is not sent when Back closed the panel while the edit was being saved, and the edit stays', async () => {
    const saved = Promise.withResolvers<EditorFlushResult>();
    const { id, router, panel, name, requests } = await openLive(() => saved.promise);
    type(name, 'Typed');
    press(await deleteInPanel(panel));
    await act(() => router.navigate('/data/authors'));
    await panelClosed();
    await store(id);
    saved.resolve({ ok: true });
    await settled();

    expect(sentBy(requests)).toBe(0);
    expect(await nameIn(id, 'en')).toBe('Typed');
    // Asked again, it deletes.
    press(await deleteRow('Typed'));
    await dialogClosed();
    expect(await localesOf(id)).toEqual([]);
  });
});

describe('Delete that could not reach the server', () => {
  const failed = 'Failed to delete entry. Please try again.';

  test.each(CONFIRMS)(
    'from the %s menu, %s made offline says so, and is sent again only when asked',
    async (menu, choice) => {
      const { id, dialog, requests } = await askAnna(menu);
      loseNextDelete(requests);
      act(() => onlineManager.setOnline(false));
      press(dialog, choice);
      expect(await refusal(dialog)).toBe(failed);
      act(() => onlineManager.setOnline(true));
      await settled();
      expect(sentBy(requests)).toBe(1);
      expect(await localesOf(id)).toEqual(['en', 'ka']);

      press(dialog, choice);
      await dialogClosed();
      expect(sentBy(requests)).toBe(2);
      const [first, second] = [...requests.whole.mock.calls, ...requests.version.mock.calls];
      expect(second).toEqual(first);
    },
  );

  test.each([
    ...CONFIRMS.map(([menu, choice]) => [menu, choice, 'ka'] as const),
    // Another language is part of what goes in all languages.
    ['row', 'Delete in all languages', 'en'] as const,
  ])(
    'from the %s menu, %s tried again asks once more when its %s version changed since',
    async (menu, choice, locale) => {
      const { id, dialog, requests } = await askAnna(menu);
      loseNextDelete(requests);
      press(dialog, choice);
      expect(await refusal(dialog)).toBe(failed);
      await editElsewhere(id, locale, 'Changed since');

      press(dialog, choice);
      await waitFor(async () =>
        expect(await refusal(dialog)).toBe(
          'This entry changed just now. Confirm Delete again to delete it as it is now.',
        ),
      );
      expect(sentBy(requests)).toBe(1);
      expect(await nameIn(id, locale)).toBe('Changed since');

      press(dialog, choice);
      await dialogClosed();
      expect(await testApi.getLocalized(id, 'ka')).toBeNull();
    },
  );

  test("tried again, one language's delete is not held up by an edit of another", async () => {
    const { id, dialog, requests } = await askAnna('panel');
    loseNextDelete(requests);
    press(dialog, 'Delete Georgian version');
    expect(await refusal(dialog)).toBe(failed);
    await editElsewhere(id, 'en', 'Anna Smith');

    press(dialog, 'Delete Georgian version');
    await dialogClosed();
    expect(await localesOf(id)).toEqual(['en']);
    expect(await nameIn(id, 'en')).toBe('Anna Smith');
  });

  test.each(CONFIRMS)(
    'from the %s menu, %s whose answer was lost closes quietly when tried again',
    async (menu, choice) => {
      const { dialog, requests } = await askAnna(menu);
      loseNextDelete(requests, true);
      press(dialog, choice);
      expect(await refusal(dialog)).toBe(failed);

      press(dialog, choice);
      await dialogClosed();
      expect(sentBy(requests)).toBe(1);
    },
  );
});
