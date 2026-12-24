/// <reference lib="dom" />
/**
 * A data entry's unsaved edit when the parent frame replaces the editor page.
 *
 * What a form saved with Save holds lived in the page alone: the parent heard only that something was unsaved, so the
 * page it loaded instead opened the entry as stored, with nothing to save. The page now reports the edit, and the next
 * page opens the same entry, in the same language, with it: unsaved still, and stored by nothing but Save.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import { type DataCollectionEntry, getContentAPIClient } from '@conloca/content-api-client';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { setDataSchemas } from '../src/data-schemas.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { type FrameChannel, openFrameChannel } from '../src/frame/channel.js';
import { connectEditorFrame, type EditorFrame } from '../src/frame/editor-frame.js';
import { isUnsavedData, type UnsavedData } from '../src/frame/protocol.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel, type FakeDocChannel } from './fake-doc-channel.js';
import { fakePortPair } from './fake-ports.js';
import { requiredBio } from './fixtures/typia/host-schemas.js';
import { API_ROUTES, clearAPIErrors, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

const SAVED = 'saved@example.test';
const TYPED = 'typed@example.test';
const LOCALES = { list: ['en', 'de'], defaultLocale: 'en' };

beforeEach(() => {
  setupTestAPI('/__cms/api', {
    sites: { default: { locales: LOCALES.list, defaultLocale: 'en' } },
    globalLocales: LOCALES.list,
  });
  setDataSchemas({ authors: requiredBio });
});

afterEach(() => {
  setDataSchemas({});
  configureUI({});
  localStorage.clear();
  clearAPIErrors();
  testApi?.clear();
});

/** The parent frame, which outlives each page: the route, and what the page said is unsaved, for the next page. */
function parentFrame(initialPath: string) {
  const edits = new Map<string, UnsavedData>();
  const parent = { path: initialPath, reportedCleanTooEarly: false, open, replace };
  let page: { channel: FrameChannel; frame: EditorFrame } | undefined;

  /** The document goes: its last words, sent as it is torn down here, reach nobody. */
  function drop() {
    page?.channel.close();
    cleanup();
    page?.frame.close();
    page = undefined;
  }

  async function open(docs?: FakeDocChannel) {
    const [pagePort, parentPort] = fakePortPair();
    const channel = openFrameChannel(parentPort, {
      event(name, payload) {
        if (name === 'data.unsaved' && isUnsavedData(payload)) {
          const entry = `${payload.id}:${payload.locale}`;
          if (payload.edit) edits.set(entry, payload);
          else edits.delete(entry);
        }
        if (typeof payload !== 'object' || payload === null) return;
        if (name === 'route.changed' && 'path' in payload) parent.path = String(payload.path);
        // A leave reads both at once: clean, with an edit still kept, it would ask about what was just saved.
        if (name === 'editor.dirty' && 'dirty' in payload && payload.dirty === false && edits.size > 0) {
          parent.reportedCleanTooEarly = true;
        }
      },
    });
    const connecting = connectEditorFrame(pagePort);
    channel.post({
      kind: 'init',
      initialPath: parent.path,
      readOnly: null,
      previewCapability: 'unknown',
      theme: 'light',
      mediaEnabled: false,
      locales: LOCALES,
      unsavedData: [...edits.values()],
    });
    const frame = await connecting;
    page = { channel, frame };
    configureUI({
      ...frame.config,
      basename: '/',
      contentClient: getContentAPIClient(),
      queryClientOptions: { defaultOptions: { queries: { retry: false }, mutations: { retry: false } } },
      ...(docs ? { docChannel: docs.channel } : {}),
    });
    render(<CmsSpaApp />);
  }

  async function replace(docs?: FakeDocChannel) {
    // What the page already posted arrives first; the ports hand over in a microtask.
    await act(() => Promise.resolve());
    drop();
    await open(docs);
  }

  onTestFinished(drop);
  return parent;
}

/** An author with its own email in each language, stored under `title`. */
async function createAuthor(name: string, title = name) {
  const version = (locale: string) => ({
    meta: { title },
    content: { data: { name, email: `${locale}.${name}@example.test` } },
  });
  const created = await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name: name.toLowerCase(),
    meta: { title },
    locales: { en: version('en'), de: version('de') },
  });
  if (!created.id) throw new Error('the author was not created');
  return created.id;
}

async function storedData(id: string): Promise<DataCollectionEntry['data'] | undefined> {
  return (await testApi.getLocalized(id, 'en'))?.localized.content.data;
}

const emailField = () => screen.findByLabelText<HTMLInputElement>(/^Email/, {}, { timeout: 5_000 });
const saveButton = () => screen.getByRole('button', { name: 'Save' });

/** The Email field once it holds `value`. */
async function emailReading(value: string) {
  await waitFor(async () => expect((await emailField()).value).toBe(value));
  return emailField();
}

/** Saves SAVED in the open entry `id` and types TYPED while the read after the save is out, which then fails. */
async function typeWhileReadBackFails(id: string) {
  const client = getContentAPIClient();
  const update = client.updateLocalized.bind(client);
  const read = client.getLocalized.bind(client);
  const reading = Promise.withResolvers<void>();
  const failing = Promise.withResolvers<void>();
  let written = false;
  const writes = spyOn(client, 'updateLocalized').mockImplementation(async (input) => {
    const result = await update(input);
    written = true;
    return result;
  });
  const reads = spyOn(client, 'getLocalized').mockImplementation(async (...args) => {
    if (written) {
      reading.resolve();
      await failing.promise;
    }
    return read(...args);
  });
  fireEvent.change(await emailField(), { target: { value: SAVED } });
  fireEvent.click(saveButton());
  await reading.promise;
  fireEvent.change(await emailField(), { target: { value: TYPED } });
  mockAPIError(API_ROUTES.LOCALIZED_CONTENT(id, 'en'), 503, 'INTERNAL_ERROR', 'Unavailable');
  failing.resolve();
  await waitFor(() => expect(saveButton()).toHaveProperty('disabled', false));
  clearAPIErrors();
  writes.mockRestore();
  reads.mockRestore();
}

/** An author's panel, saved and typed in as above; `parent` can then replace its page. */
async function openTypedAuthor(title?: string) {
  const id = await createAuthor('Anna', title);
  const parent = parentFrame(`/data?entry=${id}`);
  await parent.open();
  await emailReading('en.Anna@example.test');
  await typeWhileReadBackFails(id);
  expect((await emailField()).value).toBe(TYPED);
  return { id, parent };
}

/** Closes the panel, which asks about unsaved changes, and discards them. */
async function discard() {
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  const ask = await screen.findByRole('dialog', { name: /^Save changes to / });
  fireEvent.click(within(ask).getByRole('button', { name: 'Discard changes' }));
  await waitFor(() => expect(screen.queryByTestId('edit-data-dialog') === null).toBe(true));
}

describe('an unsaved data edit when the editor page is replaced', () => {
  test('shows on the next page, unsaved, and is written only by Save', async () => {
    const { id, parent } = await openTypedAuthor();
    const writes = spyOn(getContentAPIClient(), 'updateLocalized');
    onTestFinished(() => writes.mockRestore());

    await parent.replace();
    await emailReading(TYPED);
    await parent.replace();
    await emailReading(TYPED);

    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    expect(writes).not.toHaveBeenCalled();
    expect(await storedData(id)).toEqual({ name: 'Anna', email: SAVED });

    fireEvent.click(saveButton());
    await waitFor(async () => expect(await storedData(id)).toEqual({ name: 'Anna', email: TYPED }));
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    expect(parent.reportedCleanTooEarly).toBe(false);

    await parent.replace();
    await emailReading(TYPED);
    expect(isOpenEditorDirty()).toBe(false);
  });

  test('shows once the next page, opened offline, can read its entries', async () => {
    const { id, parent } = await openTypedAuthor();
    const list = spyOn(getContentAPIClient(), 'getData').mockRejectedValue(new Error('offline'));
    onTestFinished(() => list.mockRestore());
    await parent.replace();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    list.mockRestore();

    fireEvent.click(retry);

    await emailReading(TYPED);
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    expect(await storedData(id)).toEqual({ name: 'Anna', email: SAVED });
  });

  test('stays after a refused retry, and its next Save still checks the version it was typed over', async () => {
    const { id, parent } = await openTypedAuthor();
    const refusal = spyOn(getContentAPIClient(), 'updateLocalized').mockRejectedValue(new Error('no longer allowed'));
    onTestFinished(() => refusal.mockRestore());
    fireEvent.click(saveButton());
    await screen.findByText('no longer allowed');
    refusal.mockRestore();
    const etag = (await testApi.getLocalized(id, 'en'))?.localized.etag ?? '';
    const teammate = { name: 'Anna', email: 'teammate@example.test' };
    await testApi.updateLocalized({ id, locale: 'en', data: { content: { data: teammate } }, etag });

    await parent.replace();
    await emailReading(TYPED);
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));

    expect((await act(() => flushOpenEditor())).ok).toBe(false);
    expect((await emailField()).value).toBe(TYPED);
    expect(await storedData(id)).toEqual(teammate);
  });

  test('never shows in another entry or another language', async () => {
    const other = await createAuthor('Bert');
    const { id, parent } = await openTypedAuthor();

    parent.path = `/data?entry=${other}`;
    await parent.replace();
    await emailReading('en.Bert@example.test');
    expect(isOpenEditorDirty()).toBe(false);

    parent.path = `/data?entry=${id}&locale=de`;
    await parent.replace();
    await emailReading('de.Anna@example.test');
    expect(isOpenEditorDirty()).toBe(false);

    parent.path = `/data?entry=${id}`;
    await parent.replace();
    await emailReading(TYPED);
  });

  test('is gone once the user discards it', async () => {
    const { parent } = await openTypedAuthor();
    await parent.replace();
    await emailReading(TYPED);

    await discard();
    expect(parent.reportedCleanTooEarly).toBe(false);

    await parent.replace();
    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));
    await emailReading(SAVED);
    expect(isOpenEditorDirty()).toBe(false);
  });

  test.each([
    ['its email is discarded', async () => {}, discard],
    [
      'its email is saved',
      async () => {},
      async () => {
        fireEvent.click(saveButton());
        await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByTestId('edit-data-dialog') === null).toBe(true));
      },
    ],
    [
      'its new name is discarded',
      async () => {
        fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Annie' } });
      },
      discard,
    ],
  ])('leaves a stored title of its own alone when %s', async (_how, type, leave) => {
    const { id, parent } = await openTypedAuthor('Legacy title');
    await type();
    await parent.replace();
    await emailReading(TYPED);
    const writes = spyOn(getContentAPIClient(), 'updateLocalized');
    onTestFinished(() => writes.mockRestore());

    await leave();

    // Long enough for any write the close starts to have landed.
    await act(() => Bun.sleep(50));
    expect(writes.mock.calls.filter(([input]) => input.data.meta)).toEqual([]);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta.title).toBe('Legacy title');
  });

  test("still gives the entry its new title when the panel closes after the next page's Save", async () => {
    const id = await createAuthor('Anna');
    const parent = parentFrame(`/data?entry=${id}`);
    await parent.open();
    await emailReading('en.Anna@example.test');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Annie' } });
    await parent.replace();
    await waitFor(() => expect(screen.getByLabelText(/^Name/)).toHaveProperty('value', 'Annie'));
    await parent.replace();
    await waitFor(() => expect(screen.getByLabelText(/^Name/)).toHaveProperty('value', 'Annie'));

    fireEvent.click(saveButton());
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(async () => expect((await testApi.getLocalized(id, 'en'))?.localized.meta.title).toBe('Annie'));
  });

  // With live editing, an entry made here whose shared doc did not open is saved with Save as well.
  test('waits for Save on a page with live editing, then opens the shared doc', async () => {
    const parent = parentFrame('/data?new=authors');
    await parent.open(createFakeDocChannel({}, { refuseOpen: new Error('no doc') }));
    const client = getContentAPIClient();
    const create = client.createContent.bind(client);
    const answered = Promise.withResolvers<void>();
    const creates = spyOn(client, 'createContent').mockImplementation(async (input) => {
      const created = await create(input);
      await answered.promise;
      return created;
    });
    onTestFinished(() => creates.mockRestore());
    fireEvent.change(await emailField(), { target: { value: SAVED } });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Bo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.change(await emailField(), { target: { value: TYPED } });
    answered.resolve();
    await waitFor(() => expect(parent.path).toContain('entry='));
    const id = new URLSearchParams(parent.path.split('?')[1]).get('entry') ?? '';

    const docs = createFakeDocChannel({ data: { name: 'Bo', email: 'doc@example.test' } });
    const opens = spyOn(docs.channel, 'open');
    await parent.replace(docs);
    await emailReading(TYPED);
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    expect(opens).not.toHaveBeenCalled();
    expect(await storedData(id)).toEqual({ name: 'Bo', email: SAVED });

    fireEvent.click(saveButton());
    await waitFor(() => expect(opens).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' }) === null).toBe(true));
    await emailReading('doc@example.test');
    expect(await storedData(id)).toEqual({ name: 'Bo', email: TYPED });
    expect(docs.updates()).toEqual([]);
    expect(isOpenEditorDirty()).toBe(false);
    expect(parent.reportedCleanTooEarly).toBe(false);
  });
});
