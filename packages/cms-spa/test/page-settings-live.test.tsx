/// <reference lib="dom" />
/**
 * Page settings on a Puck or MDX page edited live. The page's body syncs through the shared doc; its settings are not in
 * that doc but in the page, so Apply writes them with the version they were read from, and opening the dialog reads
 * them first.
 */
import { afterEach, beforeEach, describe, expect, it, jest, onTestFinished, spyOn } from 'bun:test';
import type { ContentMeta } from '@conloca/content-api';
import { APIClientError, ErrorCodes, getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, waitForElementToBeRemoved, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { MdxPageEditor } from '../src/components/editor/MdxPageEditor.js';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import { PAGE_SETTINGS_READ_WAIT_MS } from '../src/components/editor/use-live-page-settings.js';
import { PageBodyVersions } from '../src/components/editor/use-page-body.js';
import { Toaster, toast } from '../src/components/toast.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { definePageSchema } from '../src/page-schema-define.js';
import { setPageSchemas } from '../src/page-schemas.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel, type FakeDocChannel } from './fake-doc-channel.js';
import { articleFields, authorFields, starlightFields, titleFields } from './fixtures/typia/host-schemas.js';
import { API_ROUTES, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

const BASE_URL = '/__cms/api';
const PUCK_DATA = { content: [], root: { props: {} }, zones: {} };
let fake: FakeDocChannel | undefined;
let queryClient: QueryClient;

beforeEach(() => {
  setupTestAPI(BASE_URL);
});

afterEach(() => {
  configureUI({ docChannel: undefined });
  fake = undefined;
  testApi?.clear();
  toast.dismiss();
});

/**
 * Opens a new page of `type` with `meta` (titled `Old`) at `pathname` in its editor, live through a doc channel when
 * `live`. With `withVersions` the MDX editor gets the page's versions first, as its route hands them over.
 */
async function openPage(
  live: boolean,
  type: 'puck' | 'mdx' = 'puck',
  meta: ContentMeta = { title: 'Old' },
  withVersions = false,
  pathname = '/old',
): Promise<string> {
  // An MDX page's doc holds its body alone: its front matter is the page's settings.
  const content = type === 'puck' ? { puckData: PUCK_DATA } : { mdx: 'Hello\n' };
  const created = await testApi.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type,
    meta,
    locales: { en: { pathname, meta, content } },
  });
  const id = created.id ?? '';
  if (live) {
    fake = createFakeDocChannel(content);
    configureUI({ docChannel: fake.channel });
  }
  const confirmed = withVersions ? ((await testApi.getContent(id)) ?? undefined) : undefined;
  const editor =
    type === 'puck' ? (
      <PageEditorWrapper puckConfig={{ components: {} }} />
    ) : (
      <PageBodyVersions.Provider value={{ confirmed }}>
        <MdxPageEditor />
      </PageBodyVersions.Provider>
    );
  const router = createMemoryRouter([{ path: '/pages/:id', element: editor }], { initialEntries: [`/pages/${id}`] });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
        <Toaster />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  if (type === 'puck') expect(await screen.findByTestId('mock-puck-editor')).toBeTruthy();
  else await waitFor(() => expect(document.querySelector('[contenteditable]')).toBeTruthy());
  return id;
}

/** A teammate's settings write, made from the version the editor loaded. */
async function teammateRetitles(id: string, title: string): Promise<void> {
  const loaded = await testApi.getLocalized(id, 'en');
  const result = await testApi.updateLocalized({
    id,
    locale: 'en',
    etag: loaded?.localized.etag ?? '',
    data: { meta: { title } },
  });
  expect(result.success).toBe(true);
}

const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
// The question about a setting has its label too.
const shownIn = (label: RegExp) =>
  screen.getByLabelText<HTMLInputElement>(label, { selector: 'input, textarea' }).value;

/** Settles the open question about the setting labelled `label`. */
async function choose(label: string, answer: RegExp) {
  const picker = within(await screen.findByRole('group', { name: `${label}, changed elsewhere` }));
  fireEvent.click(picker.getByRole('radio', { name: answer }));
  fireEvent.click(picker.getByRole('button', { name: 'Save choice' }));
}
const chooseTitle = (answer: RegExp) => choose('Title', answer);

/** Each of these settings the open form has a field for, with the value shown. */
const shownSettings = () =>
  (['title', 'description', 'pathname', 'robots'] as const).flatMap((name) => {
    const field = `[data-field-name="${name}"]`;
    const control = document.querySelector<HTMLInputElement>(`${field} input, ${field} textarea`);
    return control ? [{ name, value: control.value }] : [];
  });

/** The editor's query reads the page again (focus, a host Save), and the version it now holds. */
async function refetched(id: string): Promise<string> {
  const fresh = await testApi.getLocalized(id, 'en');
  await act(async () => {
    queryClient.setQueryData(['content', id, 'en'], fresh);
    // React Query tells its readers on a later task.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return fresh?.localized.etag ?? '';
}

async function openSettings(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
  return screen.findByRole('heading', { name: /page metadata/i });
}

describe.each(['puck', 'mdx'] as const)('Page settings while editing a %s page live', (type) => {
  it("open with the page's settings, and an Apply keeps every setting it left alone", async () => {
    const id = await openPage(true, type, { title: 'Guide', description: 'How it works', order: 3 });
    const dialog = await openSettings();
    expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Guide');
    expect(screen.getByLabelText<HTMLInputElement>(/^Description/).value).toBe('How it works');
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Guide 2' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitForElementToBeRemoved(dialog);

    expect((await testApi.getLocalized(id, 'en'))?.localized.meta).toMatchObject({
      title: 'Guide 2',
      description: 'How it works',
      order: 3,
    });
  });

  it('open, and an Apply reaches the server without writing to the shared doc', async () => {
    const id = await openPage(true, type);
    const dialog = await openSettings();
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitForElementToBeRemoved(dialog);

    expect((await testApi.getLocalized(id, 'en'))?.localized.meta.title).toBe('New');
    expect(fake?.updates()).toEqual([]);
  });

  it("show a teammate's settings change on open, and both changes land", async () => {
    const id = await openPage(true, type);
    await teammateRetitles(id, 'Pricing for teams');

    const dialog = await openSettings();
    expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Pricing for teams');
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitForElementToBeRemoved(dialog);

    const stored = await testApi.getLocalized(id, 'en');
    expect(stored?.localized.meta).toMatchObject({ title: 'Pricing for teams', description: 'Mine' });
  });

  it('the choice after a same-field clash lands, sent from the page read again after the clash', async () => {
    const id = await openPage(true, type);
    const dialog = await openSettings();
    await teammateRetitles(id, 'Theirs');
    // The in-memory store refuses any stale write; this stands in for the server's merge, which names a title clash.
    const client = getContentAPIClient();
    const update = client.updateLocalized.bind(client);
    const spy = spyOn(client, 'updateLocalized').mockImplementation(async (input) => {
      const stored = await testApi.getLocalized(input.id, input.locale);
      const etag = stored?.localized.etag ?? '';
      if (input.etag === etag) return update(input);
      const theirs = String(stored?.localized.meta.title);
      return {
        success: false,
        reason: 'stale_write',
        currentEtag: etag,
        conflictDetails: {
          metaChanged: true,
          contentChanged: false,
          conflicts: [{ anchor: 'meta.title', base: 'Old', ours: 'Mine', theirs }],
          changedBy: 'Maria',
        },
      };
    });
    onTestFinished(() => spy.mockRestore());

    fill(/^Title/, 'Mine');
    pressSave();
    expect((await screen.findByRole('alert')).textContent).toContain('(last edited by Maria), and nothing was saved');
    expect(shownIn(/^Title/)).toBe('Mine');
    await chooseTitle(/^Yours/);
    pressSave();
    await waitForElementToBeRemoved(dialog);

    expect((await testApi.getLocalized(id, 'en'))?.localized.meta.title).toBe('Mine');
    // The retry goes from the version read after the clash, not the one the dialog opened with.
    const [first, retry] = spy.mock.calls.map(([input]) => input.etag);
    expect(retry).not.toBe(first);
  });

  it('a clash keeps every setting typed, asks only about the one changed on both sides, and asks again next time', async () => {
    const id = await openPage(true, type);
    const dialog = await openSettings();
    await teammateRetitles(id, 'Theirs');
    fill(/^Title/, 'Mine');
    fill(/^Description/, 'My desc');
    pressSave();
    await chooseTitle(/^Yours/);
    expect(screen.queryByRole('group', { name: /changed elsewhere/ })).toBeNull();
    expect([shownIn(/^Title/), shownIn(/^Description/)]).toEqual(['Mine', 'My desc']);

    // Changed again before the choice was saved.
    await teammateRetitles(id, 'Theirs again');
    pressSave();
    await chooseTitle(/^The other version/);
    expect(shownIn(/^Title/)).toBe('Theirs again');
    pressSave();
    await waitForElementToBeRemoved(dialog);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta).toEqual({
      title: 'Theirs again',
      description: 'My desc',
    });
  });

  it('an untouched schedule is sent as the dialog opened with it, after a refetch moved its text', async () => {
    const id = await openPage(true, type);
    const write = async (publishAt: string) => {
      const loaded = await testApi.getLocalized(id, 'en');
      const result = await testApi.updateLocalized({
        id,
        locale: 'en',
        etag: loaded?.localized.etag ?? '',
        data: { publishAt },
      });
      expect(result.success).toBe(true);
    };
    await write('2024-01-01');
    await openSettings();
    await write('2024-01-01T00:00:00.000Z');
    await refetched(id);
    const spy = spyOn(getContentAPIClient(), 'updateLocalized');
    onTestFinished(() => spy.mockRestore());

    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]?.[0].data.publishAt).toBe('2024-01-01');
  });

  it('a clash whose page cannot be read again says so and keeps the form as typed', async () => {
    await openPage(true, type);
    await openSettings();
    const client = getContentAPIClient();
    const update = spyOn(client, 'updateLocalized').mockResolvedValue({
      success: false,
      reason: 'stale_write',
      currentEtag: 'newer',
      conflictDetails: {
        metaChanged: true,
        contentChanged: false,
        conflicts: [{ anchor: 'meta.title', base: 'Old', ours: 'Mine', theirs: 'Theirs' }],
      },
    });
    const read = spyOn(client, 'getLocalized').mockRejectedValue(new Error('offline'));
    onTestFinished(() => {
      update.mockRestore();
      read.mockRestore();
    });

    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect((await screen.findByRole('alert')).textContent).toContain("the latest settings couldn't be loaded");
    expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Mine');
  });

  it('a clash whose page read never answers says so after the wait, and keeps the form as typed', async () => {
    await openPage(true, type);
    await openSettings();
    const client = getContentAPIClient();
    const update = spyOn(client, 'updateLocalized').mockResolvedValue({
      success: false,
      reason: 'stale_write',
      currentEtag: 'newer',
      conflictDetails: {
        metaChanged: true,
        contentChanged: false,
        conflicts: [{ anchor: 'meta.title', base: 'Old', ours: 'Mine', theirs: 'Theirs' }],
      },
    });
    const readStarted = Promise.withResolvers<void>();
    const read = spyOn(client, 'getLocalized').mockImplementation(() => {
      readStarted.resolve();
      return new Promise(() => {});
    });
    onTestFinished(() => {
      update.mockRestore();
      read.mockRestore();
    });

    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Mine' } });
    jest.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
      // Save reads the page again only once its write has answered: move the clock once that read and its wait run.
      await act(() => readStarted.promise);
      await act(async () => jest.advanceTimersByTime(PAGE_SETTINGS_READ_WAIT_MS));
      expect(screen.getByRole('alert').textContent).toContain("the latest settings couldn't be loaded");
      expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Mine');
    } finally {
      await act(async () => jest.runOnlyPendingTimers());
      jest.useRealTimers();
    }
  });

  it('Apply sends the version the dialog opened with, after a refetch moved the editor to a newer one', async () => {
    const id = await openPage(true, type);
    await openSettings();
    const opened = (await testApi.getLocalized(id, 'en'))?.localized.etag ?? '';
    await teammateRetitles(id, 'Theirs');
    await refetched(id);
    const client = getContentAPIClient();
    const spy = spyOn(client, 'updateLocalized');
    onTestFinished(() => spy.mockRestore());

    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]?.[0].etag).toBe(opened);
  });
  it('show the read is pending, and open with the held settings when it fails', async () => {
    await openPage(true, type);
    const client = getContentAPIClient();
    const read = Promise.withResolvers<never>();
    const spy = spyOn(client, 'getLocalized').mockImplementation(() => read.promise);
    onTestFinished(() => spy.mockRestore());

    fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
    expect(await screen.findByText(/loading the latest page settings/i)).toBeTruthy();
    read.reject(new Error('offline'));

    expect(await screen.findByRole('heading', { name: /page metadata/i })).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Old');
    expect(await screen.findByText(/couldn't load the latest page settings/i)).toBeTruthy();
  });

  it('read once when Page settings is clicked again while its read is pending', async () => {
    await openPage(true, type);
    const read = Promise.withResolvers<null>();
    const spy = spyOn(getContentAPIClient(), 'getLocalized').mockImplementation(() => read.promise);
    onTestFinished(() => spy.mockRestore());

    const button = await screen.findByRole('button', { name: 'Page settings' });
    fireEvent.click(button);
    fireEvent.click(button);
    read.resolve(null);

    expect(await screen.findByRole('heading', { name: /page metadata/i })).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('open with the held settings when the read never answers', async () => {
    await openPage(true, type);
    const spy = spyOn(getContentAPIClient(), 'getLocalized').mockImplementation(() => new Promise(() => {}));
    onTestFinished(() => spy.mockRestore());
    const button = await screen.findByRole('button', { name: 'Page settings' });

    jest.useFakeTimers();
    try {
      fireEvent.click(button);
      // The click starts the read and its wait at once, so the clock moves only once both run.
      expect(spy).toHaveBeenCalledTimes(1);
      await act(async () => jest.advanceTimersByTime(PAGE_SETTINGS_READ_WAIT_MS));
      // The toast shows on a zero-delay timer queued as the wait ran out.
      await act(async () => jest.advanceTimersByTime(0));
      expect(screen.getByRole('heading', { name: /page metadata/i })).toBeTruthy();
      expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Old');
      // Checked before the clock moves on: running the pending timers can pass the toast's own 4 s lifetime and close it.
      expect(screen.getByText(/couldn't load the latest page settings/i)).toBeTruthy();
    } finally {
      // Timers the dialog, the toast and react-query queued under fake time would be dropped with it, and React
      // Query's batching then stalls for later tests: run them first.
      await act(async () => jest.runOnlyPendingTimers());
      jest.useRealTimers();
    }
  });

  it('Save after a clash does not bring back a setting a teammate removed', async () => {
    // The site schema holds the title, so the form holds no description key once it moved to the page as it is now.
    setPageSchemas({ '/': definePageSchema({ schema: titleFields, coreFields: { mode: 'minimal' } }) });
    onTestFinished(() => setPageSchemas({}));
    const id = await openPage(true, type, { title: 'Old', description: 'Old desc' });
    const dialog = await openSettings();
    const loaded = await testApi.getLocalized(id, 'en');
    const removed = await testApi.updateLocalized({
      id,
      locale: 'en',
      etag: loaded?.localized.etag ?? '',
      data: { meta: { title: 'Theirs', description: null } },
    });
    expect(removed.success).toBe(true);
    fill(/^Title/, 'Mine');
    pressSave();
    await chooseTitle(/^Yours/);
    pressSave();
    await waitForElementToBeRemoved(dialog);

    expect((await testApi.getLocalized(id, 'en'))?.localized.meta).toEqual({ title: 'Mine' });
  });

  it('a failed Apply that is not a clash keeps the dialog open and shows why', async () => {
    await openPage(true, type);
    await openSettings();
    const spy = spyOn(getContentAPIClient(), 'updateLocalized').mockResolvedValue({
      success: false,
      reason: 'page_too_large',
    });
    onTestFinished(() => spy.mockRestore());

    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /page metadata/i })).toBeTruthy();
  });
});

/** Opens the settings of a page edited live, and the key of its shared doc. */
async function openFields(ui?: Parameters<typeof definePageSchema>[0]['ui']) {
  setPageSchemas({ '/': definePageSchema({ schema: articleFields, ui }) });
  onTestFinished(() => setPageSchemas({}));
  const id = await openPage(true, 'mdx');
  return { id, docKey: `mdx:web:${id}:en#1`, dialog: await openSettings() };
}

/** A teammate types `key` at the start of the page, and the editor behind the dialog shows it. */
async function teammateTypes(docKey: string, key: string) {
  act(() => fake?.parentEdit(docKey, (doc) => doc.getText('body').insert(0, key)));
  const body = fake?.parent(docKey).getText('body').toJSON().trim();
  await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe(body));
}

/** Types `text` in `field`, the caret after its first letter as when a letter is put in between. */
function typeIn(field: HTMLInputElement, text: string) {
  act(() => field.focus());
  // As a browser does, which happy-dom leaves out: the page's selection leaves the text for the field.
  document.getSelection()?.removeAllRanges();
  fireEvent.input(field, { target: { value: text } });
  field.setSelectionRange(1, 1);
}

/** Presses Save, which takes the focus from the field first. */
function pressSave() {
  const button = screen.getByRole('button', { name: /^save$/i });
  act(() => button.focus());
  fireEvent.click(button);
}

const tagsShown = () =>
  screen.queryAllByRole('button', { name: /^Remove / }).map((button) => button.getAttribute('aria-label'));

describe('text half typed in a field of Page settings that keeps it until it is left', () => {
  it.each([
    ["a tag in the site schema's form", /^Tags/, undefined, ['ne', 'new', 'news'], { tags: ['news'] }],
    [
      "a tag in the site's own fields",
      /^Tags/,
      { tags: { control: 'chips', label: 'Tags' } },
      ['ne', 'new', 'news'],
      { tags: ['news'] },
    ],
    ['an image address', /^Featured image/i, undefined, ['/p', '/ph', '/photo.png'], { featuredImage: '/photo.png' }],
  ] as const)('%s stays as typed, with its caret, on every key of a teammate', async (_, label, ui, typed, stored) => {
    const { id, docKey, dialog } = await openFields(ui);
    const field = screen.getByLabelText<HTMLInputElement>(label);
    for (const text of typed) {
      typeIn(field, text);
      for (const key of 'xy') {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each key of the teammate shows before the next one
        await teammateTypes(docKey, key);
        expect([field.value, field.selectionStart, document.activeElement === field]).toEqual([text, 1, true]);
        expect(tagsShown()).toEqual([]);
      }
    }
    pressSave();
    await waitForElementToBeRemoved(dialog);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta).toMatchObject(stored);
  });

  it('a tag becomes one when the host saves the page, and is stored once the settings are saved', async () => {
    const { id, docKey, dialog } = await openFields();
    const field = screen.getByLabelText<HTMLInputElement>(/^Tags/);
    typeIn(field, 'news');
    await teammateTypes(docKey, 'x');
    expect(isOpenEditorDirty()).toBe(true);
    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect([field.value, tagsShown(), document.activeElement === field]).toEqual(['', ['Remove news'], true]);
    expect(isOpenEditorDirty()).toBe(false);

    pressSave();
    await waitForElementToBeRemoved(dialog);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta.tags).toEqual(['news']);
  });
});

it('live MDX Page settings says it could not load them when neither the page nor the read on open loaded', async () => {
  const spy = spyOn(getContentAPIClient(), 'getLocalized').mockRejectedValue(
    new APIClientError('offline', ErrorCodes.FETCH_ERROR, { kind: 'network' }),
  );
  onTestFinished(() => spy.mockRestore());
  // The page's versions are known, as on its route: without them the editor cannot tell what kind of MDX page it is.
  await openPage(true, 'mdx', undefined, true);

  fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));

  expect(await screen.findByText(/couldn't load this page's settings/i)).toBeTruthy();
  expect(screen.queryByRole('heading', { name: /page metadata/i })).toBeNull();
});

describe('Page settings the server took, when the read after the save fails', () => {
  it.each([
    ['live', true],
    ['with the flag off', false],
  ])('close as saved, %s', async (_, live) => {
    const id = await openPage(live);
    const dialog = await openSettings();
    mockAPIError(API_ROUTES.LOCALIZED_CONTENT(id, 'en'), 503, 'INTERNAL_ERROR', 'Unavailable');
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitForElementToBeRemoved(dialog);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta).toMatchObject({ title: 'Old', description: 'Mine' });
  });

  it('keep what was typed during the save, and the next save stores it', async () => {
    const id = await openPage(false);
    const dialog = await openSettings();
    mockAPIError(API_ROUTES.LOCALIZED_CONTENT(id, 'en'), 503, 'INTERNAL_ERROR', 'Unavailable');
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'First' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Second' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /^save$/i })).toBeDefined());
    expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Second');

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitForElementToBeRemoved(dialog);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta).toMatchObject({
      title: 'Second',
      description: 'First',
    });
  });
});

describe.each(['puck', 'mdx'] as const)('Page settings of a %s page stored by Save', (type) => {
  it.each([
    [/^Yours/, 'Mine'],
    [/^The other version/, 'Theirs'],
  ])('ask about a setting changed on both sides, and store the choice %s', async (answer, stored) => {
    const id = await openPage(false, type, { title: 'Old', description: 'Old desc', order: 3 });
    const dialog = await openSettings();
    const loaded = await testApi.getLocalized(id, 'en');
    const theirs = { title: 'Theirs', description: 'Their desc' };
    await testApi.updateLocalized({
      id,
      locale: 'en',
      etag: loaded?.localized.etag ?? '',
      data: { meta: theirs },
    });
    fill(/^Title/, 'Mine');
    pressSave();
    await chooseTitle(answer);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta).toMatchObject(theirs);
    pressSave();
    await waitForElementToBeRemoved(dialog);
    const now = await testApi.getLocalized(id, 'en');
    expect(now?.localized.meta).toEqual({ title: stored, description: 'Their desc', order: 3 });
    expect(now?.localized.content).toEqual(type === 'puck' ? { puckData: PUCK_DATA } : { mdx: 'Hello\n' });
  });
});

describe('Page settings refused after a teammate changed the page', () => {
  const docsSettings = {
    default: definePageSchema({ schema: authorFields }),
    minimal: definePageSchema({ schema: starlightFields, coreFields: { mode: 'minimal' } }),
    none: definePageSchema({ schema: starlightFields, coreFields: { mode: 'none' } }),
  };
  const routes = [
    ['/old', '/docs/x'],
    ['/docs/x', '/old'],
    ['/docs/x', '/docs/x'],
  ] as const;
  const answers = ['Yours', 'The other version'] as const;
  const cases = [
    ...(['default', 'minimal', 'none'] as const).flatMap((mode) =>
      routes.flatMap(([from, to]) => answers.map((answer) => ['puck', 'live', mode, from, to, answer] as const)),
    ),
    // Each editor hands the settings of the open form on itself.
    ['mdx', 'live', 'minimal', '/old', '/docs/x', 'Yours'] as const,
    ['puck', 'by Save', 'minimal', '/old', '/docs/x', 'Yours'] as const,
    ['mdx', 'by Save', 'minimal', '/old', '/docs/x', 'Yours'] as const,
  ];

  it.each(cases)('%s stored %s, %s settings, %s to %s: Save stores what the form shows after %s', async (...row) => {
    const [type, storedBy, mode, from, to, answer] = row;
    setPageSchemas({ '/docs': docsSettings[mode] });
    onTestFinished(() => setPageSchemas({}));
    const id = await openPage(storedBy === 'live', type, { title: 'Old', description: 'Old desc' }, false, from);
    const dialog = await openSettings();
    fill(/^Title/, 'Mine');
    fill(/^Description/, 'My desc');
    const loaded = await testApi.getLocalized(id, 'en');
    const theirs = await testApi.updateLocalized({
      id,
      locale: 'en',
      etag: loaded?.localized.etag ?? '',
      data: { pathname: to, meta: { description: 'Their desc', robots: 'noindex' } },
    });
    expect(theirs.success).toBe(true);
    pressSave();
    await choose('Description', new RegExp(`^${answer}`));

    const meta = { title: 'Mine', description: answer === 'Yours' ? 'My desc' : 'Their desc', robots: 'noindex' };
    const stored = { ...meta, pathname: to };
    const shown = shownSettings();
    expect(shown.map(({ name }) => name)).toEqual(expect.arrayContaining(['title', 'description', 'pathname']));
    expect(shown).toEqual(shown.map(({ name }) => ({ name, value: stored[name] })));
    const saysMoved = screen.queryByText(/other fields/) !== null;
    pressSave();
    await waitForElementToBeRemoved(dialog);

    const now = (await testApi.getLocalized(id, 'en'))?.localized;
    expect(now?.meta).toEqual(meta);
    expect(now?.pathname).toBe(to);
    expect(saysMoved).toBe(from !== to);
  });

  it('what is typed while a save moves the page to other settings is stored by the next save', async () => {
    setPageSchemas({ '/docs': docsSettings.minimal });
    onTestFinished(() => setPageSchemas({}));
    const id = await openPage(false, 'puck', { title: 'Old', description: 'Old desc' });
    const dialog = await openSettings();
    fill(/^Pathname/, '/docs/x');
    pressSave();
    fill(/^Title/, 'Typed later');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDefined());
    expect((await testApi.getLocalized(id, 'en'))?.localized.pathname).toBe('/docs/x');
    expect([shownIn(/^Title/), shownIn(/^Description/)]).toEqual(['Typed later', 'Old desc']);
    pressSave();
    await waitForElementToBeRemoved(dialog);

    const now = (await testApi.getLocalized(id, 'en'))?.localized;
    expect(now?.meta).toEqual({ title: 'Typed later', description: 'Old desc' });
  });
});

describe('Page settings with the flag off', () => {
  it('open with the settings the editor loaded, as before', async () => {
    const id = await openPage(false);
    await teammateRetitles(id, 'Pricing for teams');

    await openSettings();
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Old'));
  });

  it('Save retains the form revision when the editor observes a concurrent rename', async () => {
    const id = await openPage(false);
    await openSettings();
    const opened = await testApi.getLocalized(id, 'en');
    if (!opened) throw new Error('Missing initial page');
    fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: 'Mine' } });
    await teammateRetitles(id, 'Theirs');
    await refetched(id);
    const client = getContentAPIClient();
    const spy = spyOn(client, 'updateLocalized');
    onTestFinished(() => spy.mockRestore());

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]?.[0].etag).toBe(opened.localized.etag);
    expect((await testApi.getLocalized(id, 'en'))?.localized.meta.title).toBe('Theirs');
  });
  it('Save leaves the inputs editable while it is out, as before', async () => {
    await openPage(false);
    await openSettings();
    const sent = Promise.withResolvers<never>();
    const spy = spyOn(getContentAPIClient(), 'updateLocalized').mockImplementation(() => sent.promise);
    onTestFinished(() => spy.mockRestore());

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.getByLabelText(/^Title/).closest('fieldset')?.disabled).toBe(false);
  });
});
