/// <reference lib="dom" />
/**
 * What an open page shows once its own body, or the data its route binds, really changed. Puck reads its data when it
 * mounts, so this runs the installed Puck: the suite's mock shows whatever it is handed. Every case runs with a
 * resolveData that answers at once and with one that takes its time. Every request runs through the real client, the
 * real content router and the content files on disk.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import {
  ContentAPIClient,
  type EditorDataBindings,
  getContentAPIClient,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Config, Data } from '@puckeditor/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type * as Y from 'yjs';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import { requestEditorChrome } from '../src/editor-chrome.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { readPuckData } from '../src/live/puck-binding.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { mountInstalledPuck } from './installed-puck.js';

mountInstalledPuck();

/** Whether the case is about a resolveData that takes its time. */
let later = false;
/** The resolves held back until `answer`; null while resolveData answers at once. */
let held: (() => void)[] | null = null;
/** What each resolveData run of the feed made. */
let feeds: string[] = [];
/** Runs in each resolveData of the feed. */
let onFeed: () => void = () => {};
/** The reads an open page makes of itself: its body in the open language, and the list of its versions. */
interface PageReads {
  body?: Promise<void>;
  versions?: Promise<void>;
}
type PageRead = keyof PageReads;
/** Holds back the answers to reads of the page, which the server has made by then. */
let pageReads: PageReads = {};
/** The reads of the page that get no good answer. */
let failing: PageRead[] = [];
/** The status that answers every read of the data the route binds; null while the server answers them. */
let boundDataStatus: number | null = null;

let root: string;
let api: FileSystemContentAPI;
let previousClient: ContentAPIClient;

interface SiteFieldProps {
  value?: string;
  onChange: (value: string) => void;
}

/** A field as a site writes its own: it keeps the text to itself until Apply is pressed. */
function LinkField({ value = '', onChange }: SiteFieldProps) {
  const [text, setText] = useState(value);
  return (
    <>
      <input aria-label="Link" value={text} onChange={(event) => setText(event.currentTarget.value)} />
      <button type="button" onClick={() => onChange(text)}>
        Apply
      </button>
    </>
  );
}

/** A site's field of the page itself that reports by itself, with no press or key in the editor, and a note it keeps. */
function StampField({ onChange }: SiteFieldProps) {
  useEffect(() => {
    const report = () => onChange('stamped');
    window.addEventListener('site-stamp', report);
    return () => window.removeEventListener('site-stamp', report);
  }, [onChange]);
  return <input aria-label="Note" />;
}

const CONFIG: Config = {
  root: { fields: { stamp: { type: 'custom', render: StampField } } },
  components: {
    Own: {
      fields: {
        link: { type: 'custom', render: LinkField },
        person: {
          type: 'external',
          placeholder: 'Choose a person',
          showSearch: true,
          fetchList: async () => [{ name: 'Ann' }],
          mapProp: ({ name }) => name,
          getItemSummary: (name) => name,
        },
      },
      render: () => <p>Own</p>,
    },
    Text: { fields: { text: { type: 'text' } }, render: () => <p>Text</p> },
    Feed: {
      fields: {},
      render: () => <p>Feed</p>,
      resolveData: ({ props }, { metadata }) => {
        const shows = `${metadata.pages?.length} pages, ${metadata.collections?.team?.length} people`;
        feeds.push(shows);
        onFeed();
        const resolved = { props: { ...props, shows } };
        if (!held) return resolved;
        const { promise, resolve } = Promise.withResolvers<typeof resolved>();
        held.push(() => resolve(resolved));
        return promise;
      },
    },
    ContentFragmentSection: {
      fields: { image: { type: 'text', metadata: { fieldKind: 'image' } }, fragmentId: { type: 'text' } },
      render: () => <p>Section</p>,
    },
  },
};

const blocks = (text: string): Data => ({
  root: { props: {} },
  zones: {},
  content: [
    { type: 'Text', props: { id: 'Text-1', text } },
    { type: 'Feed', props: { id: 'Feed-1' } },
  ],
});

/** `blocks`, and a block whose fields hold what is typed in them until it is done: an image address, a fragment. */
const blocksWithSection = (text: string): Data => {
  const data = blocks(text);
  data.content.push({
    type: 'ContentFragmentSection',
    props: { id: 'Section-1', image: '/old.png', fragmentId: '' },
  });
  return data;
};

/** `blocksWithSection`, and a block with a site's own field and one that opens Puck's search window. */
const blocksWithOwn = (text: string): Data => {
  const data = blocksWithSection(text);
  data.content.push({ type: 'Own', props: { id: 'Own-1', link: '/old', person: null } });
  return data;
};

async function createPage(name: string, puckData = blocks(name)): Promise<string> {
  const { id } = await api.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    meta: { title: name },
    locales: { en: { pathname: `/${name}`, meta: { title: name }, content: { puckData } } },
  });
  if (!id) throw new Error('the page was not created');
  return id;
}

async function createPerson(name: string): Promise<void> {
  await api.createContent({
    kind: 'data',
    type: 'json',
    collection: 'team',
    name,
    meta: { title: name },
    locales: { en: { meta: { title: name }, content: { data: { name } } } },
  });
}

const field = () => screen.getByLabelText<HTMLInputElement>('Text');
const feed = () => screen.getByLabelText('Feed').textContent;
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
/** Lets React, the query cache and a frame's worth of live changes hand on what already settled. */
const settle = () => Bun.sleep(40);

async function storedBlocks(id: string): Promise<Data['content']> {
  return (await api.getLocalized(id, 'en'))?.localized.content.puckData.content;
}

const storedText = async (id: string) => (await storedBlocks(id))[0]?.props.text;

/** From here on resolveData takes its time, where the case is about that. */
const hold = () => {
  if (later) held = [];
};

/** Every resolve still out answers, and those that follow from it. */
async function answer(): Promise<void> {
  await settle();
  const waiting = held?.splice(0) ?? [];
  if (waiting.length === 0) return;
  for (const resolve of waiting) resolve();
  return answer();
}

/** Someone else saves the page with `props` in the block at `index`. */
async function saveElsewhere(id: string, props: Record<string, string>, index = 0): Promise<void> {
  const now = await api.getLocalized(id, 'en');
  if (!now) throw new Error('the page is not stored');
  const puckData = structuredClone(now.localized.content.puckData);
  Object.assign(puckData.content[index].props, props);
  const { etag } = now.localized;
  const saved = await api.updateLocalized({ id, locale: 'en', etag, data: { content: { puckData } } });
  expect(saved.success).toBe(true);
}

/** Someone else saves the page, as `saveElsewhere` does, and the open editor reads it. */
async function changeElsewhere(id: string, props: Record<string, string>, index = 0): Promise<void> {
  await saveElsewhere(id, props, index);
  hold();
  await queries.refetchQueries({ queryKey: ['content', id] });
  await answer();
}

/** Waits for the editor that opens on a changed body once the loading screen is gone. */
const opensOn = (text: string) =>
  waitFor(
    async () => {
      await answer();
      expect(field().value).toBe(text);
    },
    { timeout: 5000 },
  );

/** Opens a page whose editor saves with Save. */
async function openWithSave(embeddedChrome = false, opening = open): Promise<string> {
  configureUI({ dataBindings: DATA_BINDINGS, hosted: true, embeddedChrome });
  const id = await createPage('stored', blocksWithOwn('stored'));
  await opening(id);
  return id;
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

/** Types in a field that the page has not been told about. */
function typeIn<T extends HTMLElement>(input: T, value = 'typed'): T {
  fireEvent.input(input, { target: { value } });
  return input;
}

const note = () => screen.getByLabelText<HTMLInputElement>('Note');

/** What a person can do first in the open editor. The note keeps its text to itself. */
const FIRST_EVENTS = {
  'a press': () => fireEvent.pointerDown(field()),
  'a click': () => fireEvent.click(field()),
  'a key': () => fireEvent.keyDown(field()),
  'an input': () => typeIn(note()),
  'a change': () => fireEvent.change(note(), { target: { value: 'typed' } }),
};

const DATA_BINDINGS: EditorDataBindings = {
  siteName: 'default',
  locale: 'en',
  routes: { pages: { pages: { prefix: '/' }, collections: ['team'] } },
};

/** As the content router words a failure. */
const failure = (status: number) =>
  Response.json({ error: { code: 'INTERNAL_ERROR', message: `Answered ${status}` } }, { status });

let queries: QueryClient;

/** Opens a page, up to the moment its first field appears. */
async function show(id: string): Promise<void> {
  // The unsaved-changes guard needs a data router.
  const router = createMemoryRouter([{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={CONFIG} /> }], {
    initialEntries: [`/pages/${id}`],
  });
  render(
    <QueryClientProvider client={queries}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await screen.findByLabelText('Text');
}

async function open(id: string): Promise<void> {
  await show(id);
  await settle();
}

/** Opens a page from the list of pages, whose entry then names the version to read. */
async function openListed(id: string): Promise<void> {
  queries.setQueryData(['sites', 'default', 'pages', undefined], await getContentAPIClient().getSitePages('default'));
  await open(id);
}

const OPENINGS = [
  ['from the list', openListed],
  ['by its address', open],
] as const;

/** The orders in which an open page can hear of a change: which read answers last, if both are made. */
const ORDERS = ['the body first', 'the version list first', 'only the body'] as const;

/** Someone else saves the page, and the open editor reads it again, the answers in that order. */
async function changeInOrder(id: string, order: (typeof ORDERS)[number], props: Record<string, string>) {
  await saveElsewhere(id, props);
  hold();
  const answered = Promise.withResolvers<void>();
  if (order === 'the body first') pageReads = { versions: answered.promise };
  if (order === 'the version list first') pageReads = { body: answered.promise };
  const read = queries.refetchQueries({
    queryKey: order === 'only the body' ? ['content', id, 'en'] : ['content', id],
  });
  await answer();
  answered.resolve();
  await read;
  await answer();
  pageReads = {};
}

const failedReadNotices = () => screen.queryAllByText(/^(Could not check for changes|Showing cached page versions)/);

/** Whether the browser asks before the page is reloaded or closed. */
const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

const readBoundData = () => queries.refetchQueries({ queryKey: ['data', 'context'] });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'resolved-data-'));
  const sites = { sites: { default: { locales: ['en', 'fr'], defaultLocale: 'en' } }, globalLocales: ['en', 'fr'] };
  await writeFile(join(root, 'sites.json'), JSON.stringify(sites));
  api = await FileSystemContentAPI.create({ contentRoot: root });
  const server = createContentAPIRouter(api);
  boundDataStatus = null;
  onFeed = () => {};
  pageReads = {};
  failing = [];
  const answering = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(input instanceof Request ? input.url : input, 'http://localhost'), init);
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname.startsWith('/content/')) {
      const read = pathname.endsWith('/en') ? 'body' : 'versions';
      const response = failing.includes(read) ? failure(503) : await server.request(request);
      await pageReads[read];
      return response;
    }
    return boundDataStatus === null || pathname !== '/content' ? server.request(request) : failure(boundDataStatus);
  };
  previousClient = getContentAPIClient();
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: 'http://localhost', fetch: Object.assign(answering, { preconnect: () => {} }) }),
  );
  configureUI({ dataBindings: DATA_BINDINGS });
  queries = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY }, mutations: { retry: false } },
  });
  later = false;
  held = null;
  feeds = [];
});

afterEach(async () => {
  cleanup();
  configureUI({});
  setContentAPIClient(previousClient);
  FileSystemContentAPI.clearCaches();
  await rm(root, { recursive: true, force: true });
});

for (const timing of ['at once', 'later'] as const) {
  describe(`blocks that resolve ${timing}`, () => {
    beforeEach(() => {
      later = timing === 'later';
    });

    test('new pages and entries the route binds reach the blocks, and leave nothing to save', async () => {
      await open(await createPage('stored'));
      expect(feed()).toBe('1 pages, 0 people');

      await createPage('second');
      hold();
      await readBoundData();
      await answer();
      expect(feed()).toBe('2 pages, 0 people');

      await createPerson('ann');
      await readBoundData();
      await answer();
      expect(feed()).toBe('2 pages, 1 people');
      expect(isOpenEditorDirty()).toBe(false);
    });

    test('new bound data keeps the unsaved edit, the field being typed in and the way back', async () => {
      const id = await createPage('stored');
      await open(id);
      const input = field();
      input.focus();
      type('edited');
      // Puck adds an edit to its history a moment after it.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled());

      await createPerson('ann');
      hold();
      await readBoundData();
      await answer();

      expect(feed()).toBe('1 pages, 1 people');
      expect(field()).toBe(input);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('edited');
      expect(isOpenEditorDirty()).toBe(true);

      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await answer();
      expect(field().value).toBe('stored');
      expect(feed()).toBe('1 pages, 1 people');

      type('edited again');
      expect(await flushOpenEditor()).toEqual({ ok: true });
      expect(await storedText(id)).toBe('edited again');
    });

    test('new bound data that lands while a save is out does not make the save look unfinished', async () => {
      const id = await createPage('stored');
      await open(id);
      type('edited');
      const client = getContentAPIClient();
      const write = client.updateLocalized.bind(client);
      const sending = Promise.withResolvers<void>();
      const update = spyOn(client, 'updateLocalized').mockImplementation(async (input) => {
        await sending.promise;
        return write(input);
      });
      try {
        const saved = flushOpenEditor();
        await settle();
        await createPerson('ann');
        hold();
        await readBoundData();
        await answer();
        expect(feed()).toBe('1 pages, 1 people');
        sending.resolve();
        expect(await saved).toEqual({ ok: true });
      } finally {
        update.mockRestore();
      }
      expect(isOpenEditorDirty()).toBe(false);
      expect(await storedText(id)).toBe('edited');
    });

    test.each([
      ['fails', 503, undefined],
      ['fails while the author types on', 503, 'typed after the failure'],
      ['is refused', 403, undefined],
    ] as const)(
      'saved text and new bound data outlast a read that %s, and the next save stores both',
      async (_read, status, typedAfter) => {
        const id = await createPage('stored');
        await open(id);
        type('saved');
        expect(await flushOpenEditor()).toEqual({ ok: true });
        await createPerson('ann');
        hold();
        await readBoundData();
        await answer();
        expect(feed()).toBe('1 pages, 1 people');

        await createPerson('bob');
        boundDataStatus = status;
        await readBoundData();
        await answer();
        // A refusal takes the editor down; any other failure leaves it as it is.
        expect(screen.queryByLabelText<HTMLInputElement>('Text')?.value).toBe(status === 403 ? undefined : 'saved');
        if (typedAfter) type(typedAfter);
        boundDataStatus = null;
        await readBoundData();
        await answer();

        expect(feed()).toBe('1 pages, 2 people');
        expect(field().value).toBe(typedAfter ?? 'saved');
        expect(isOpenEditorDirty()).toBe(typedAfter !== undefined);
        if (!typedAfter) type(`${field().value}, and more`);
        expect(await flushOpenEditor()).toEqual({ ok: true });
        expect((await storedBlocks(id)).map(({ props }) => props)).toEqual([
          { id: 'Text-1', text: typedAfter ?? 'saved, and more' },
          { id: 'Feed-1', shows: '1 pages, 2 people' },
        ]);
      },
    );

    test("new bound data after a save merged with a teammate's change keeps that change through the next save", async () => {
      const id = await createPage('stored', blocksWithSection('stored'));
      await open(id);
      const theirs = blocksWithSection('stored');
      Object.assign(theirs.content[2]?.props ?? {}, { image: '/theirs.png' });
      const etag = (await api.getLocalized(id, 'en'))?.localized.etag ?? '';
      const data = { content: { puckData: theirs } };
      expect(await api.updateLocalized({ id, locale: 'en', etag, data })).toMatchObject({ success: true });
      type('saved');
      expect(await flushOpenEditor()).toEqual({ ok: true });

      await createPerson('ann');
      hold();
      await readBoundData();
      await answer();
      expect(feed()).toBe('1 pages, 1 people');
      expect(field().value).toBe('saved');
      type('saved again');
      expect(await flushOpenEditor()).toEqual({ ok: true });

      const [text, , section] = await storedBlocks(id);
      expect([text?.props.text, section?.props.image]).toEqual(['saved again', '/theirs.png']);
    });

    test('a changed body shows while nothing was done in the editor, and the first save keeps it', async () => {
      const id = await openWithSave();
      await changeElsewhere(id, { text: 'theirs' });
      await opensOn('theirs');
      await changeElsewhere(id, { text: 'theirs again' });
      await opensOn('theirs again');
      expect(isOpenEditorDirty()).toBe(false);

      press('Select Own');
      typeIn(await screen.findByLabelText('Link'));
      press('Apply');
      await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
      expect(await flushOpenEditor()).toEqual({ ok: true });
      const [text, , , own] = await storedBlocks(id);
      expect([text?.props.text, own?.props.link]).toEqual(['theirs again', 'typed']);
    });

    for (const [name, first] of Object.entries(FIRST_EVENTS)) {
      test(`after ${name} as soon as the editor shows a changed body waits until the page is opened again`, async () => {
        const id = await openWithSave(false, show);
        const input = field();
        first();
        await settle();
        const resolved = feeds.length;
        await changeElsewhere(id, { text: 'theirs' });
        await changeElsewhere(id, { text: 'theirs again' });
        expect(field()).toBe(input);
        expect(input.value).toBe('stored');
        // Resolving it would take the editor away for as long as that lasts.
        expect(feeds).toHaveLength(resolved);

        cleanup();
        held = null;
        await open(id);
        expect(field().value).toBe('theirs again');
      });

      test(`${name} while a changed body is being read keeps the open one`, async () => {
        const id = await openWithSave();
        const input = field();
        await saveElsewhere(id, { text: 'theirs' });
        const answered = Promise.withResolvers<void>();
        pageReads = { body: answered.promise, versions: answered.promise };
        hold();
        const read = queries.refetchQueries({ queryKey: ['content', id] });
        await settle();
        first();
        answered.resolve();
        await read;
        await answer();
        expect(field()).toBe(input);
        expect(input.value).toBe('stored');
      });
    }

    for (const order of ORDERS) {
      describe(`a page opened from the list that hears of a change from ${order}`, () => {
        test.each(Object.entries(FIRST_EVENTS))('keeps the open body after %s', async (_name, first) => {
          const id = await openWithSave(false, openListed);
          const input = field();
          first();
          await changeInOrder(id, order, { text: 'theirs' });
          await changeInOrder(id, order, { text: 'theirs again' });
          expect(field()).toBe(input);
          expect(input.value).toBe('stored');
        });

        test('shows it while nothing was done in the editor', async () => {
          const id = await openWithSave(false, openListed);
          await changeInOrder(id, order, { text: 'theirs' });
          await opensOn('theirs');
          await changeInOrder(id, order, { text: 'theirs again' });
          await opensOn('theirs again');
          type('typed');
          expect(await flushOpenEditor()).toEqual({ ok: true });
          expect(await storedText(id)).toBe('typed');
        });
      });

      for (const [way, opening] of OPENINGS) {
        test(`text in a site's field is stored beside a change heard of from ${order}, on a page opened ${way}`, async () => {
          const id = await openWithSave(false, opening);
          press('Select Own');
          const link = typeIn(await screen.findByLabelText('Link'));
          expect(isOpenEditorDirty()).toBe(false);
          await changeInOrder(id, order, { text: 'theirs' });
          expect(link.isConnected).toBe(true);
          expect(link).toHaveValue('typed');

          press('Apply');
          await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
          expect(await flushOpenEditor()).toEqual({ ok: true });
          const [text, , , own] = await storedBlocks(id);
          expect([text?.props.text, own?.props.link]).toEqual(['theirs', 'typed']);
        });

        test(`a new fragment's title is stored beside a change heard of from ${order}, on a page opened ${way}`, async () => {
          const id = await openWithSave(false, opening);
          press('Select ContentFragmentSection');
          fireEvent.click(await screen.findByRole('button', { name: 'Create New Fragment' }));
          const title = typeIn(await screen.findByTestId('fragment-title-input'));
          expect(isOpenEditorDirty()).toBe(false);
          await changeInOrder(id, order, { text: 'theirs' });
          expect(title.isConnected).toBe(true);
          expect(title).toHaveValue('typed');

          fireEvent.click(screen.getByTestId('create-fragment-submit'));
          await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
          expect(await flushOpenEditor()).toEqual({ ok: true });
          const [fragment] = (await getContentAPIClient().getFragments()).items;
          expect(fragment?.locales.en?.meta?.title).toBe('typed');
          const [text, , section] = await storedBlocks(id);
          expect([text?.props.text, section?.props.fragmentId]).toEqual(['theirs', fragment?.id]);
        });
      }
    }

    test('a press while a changed body is still checked against the version list keeps the open one', async () => {
      const id = await openWithSave(false, openListed);
      const input = field();
      await saveElsewhere(id, { text: 'theirs' });
      const [arrives, checked] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      pageReads = { body: arrives.promise };
      hold();
      const read = queries.refetchQueries({ queryKey: ['content', id, 'en'] });
      await settle();
      pageReads = { body: checked.promise };
      arrives.resolve();
      await read;
      await settle();
      expect(field()).toBe(input);
      fireEvent.pointerDown(input);
      checked.resolve();
      await answer();
      expect(field()).toBe(input);
      expect(input.value).toBe('stored');
    });

    for (const [way, opening] of OPENINGS) {
      test.each<[string, PageRead[]]>([
        ['the body', ['body']],
        ['the version list', ['versions']],
        ['both', ['body', 'versions']],
      ])(`text in a site's field outlasts a failed read of %s, on a page opened ${way}`, async (_read, reads) => {
        const id = await openWithSave(false, opening);
        press('Select Own');
        const link = typeIn(await screen.findByLabelText('Link'));
        await saveElsewhere(id, { text: 'theirs' });
        failing = reads;
        hold();
        await queries.refetchQueries({ queryKey: ['content', id] });
        await answer();
        expect(link.isConnected).toBe(true);
        expect(failedReadNotices()).toHaveLength(reads.length);

        failing = [];
        await queries.refetchQueries({ queryKey: ['content', id] });
        await answer();
        expect(failedReadNotices()).toHaveLength(0);
        expect(link.isConnected).toBe(true);
        expect(link).toHaveValue('typed');
        press('Apply');
        await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
        expect(await flushOpenEditor()).toEqual({ ok: true });
        const [text, , , own] = await storedBlocks(id);
        expect([text?.props.text, own?.props.link]).toEqual(['theirs', 'typed']);
      });

      test(`a failed read closes an editor nobody touched, and a good one opens it on the change, on a page opened ${way}`, async () => {
        const id = await openWithSave(false, opening);
        await saveElsewhere(id, { text: 'theirs' });
        failing = ['body'];
        await queries.refetchQueries({ queryKey: ['content', id] });
        await screen.findByText("This page didn't load");
        failing = [];
        await queries.refetchQueries({ queryKey: ['content', id] });
        await opensOn('theirs');
      });
    }

    test('an editor nobody touched is gone before a changed body resolves, and presses meanwhile do not count', async () => {
      const id = await openWithSave();
      const inEditor: (HTMLElement | null)[] = [];
      onFeed = () => {
        inEditor.push(screen.queryByLabelText('Text'));
        fireEvent.keyDown(document.body);
        fireEvent.pointerDown(document.body);
      };
      await changeElsewhere(id, { text: 'theirs' });
      await opensOn('theirs');
      expect(inEditor[0]).toBeNull();
      onFeed = () => {};
      await changeElsewhere(id, { text: 'theirs again' });
      await opensOn('theirs again');
    });

    test('text typed after a changed body was held back is saved beside that change', async () => {
      const id = await openWithSave();
      fireEvent.keyDown(field());
      await changeElsewhere(id, { link: '/theirs' }, 3);
      await changeElsewhere(id, { image: '/theirs.png' }, 2);
      type('typed');
      expect(await flushOpenEditor()).toEqual({ ok: true });
      await changeElsewhere(id, { link: '/theirs again' }, 3);
      expect(field().value).toBe('typed');
      type('typed again');
      expect(await flushOpenEditor()).toEqual({ ok: true });
      const [text, , section, own] = await storedBlocks(id);
      expect([text?.props.text, section?.props.image, own?.props.link]).toEqual([
        'typed again',
        '/theirs.png',
        '/theirs again',
      ]);
    });

    test('text typed over a changed body that was held back asks instead of writing over it', async () => {
      const id = await openWithSave();
      fireEvent.keyDown(field());
      await changeElsewhere(id, { text: 'theirs' });
      type('typed');
      expect(await flushOpenEditor()).toMatchObject({ ok: false });
      expect(await storedText(id)).toBe('theirs');
      expect(field().value).toBe('typed');
    });

    test('typed text stays as a changed body arrives, and both are stored', async () => {
      const id = await openWithSave();
      const input = field();
      type('typed');
      await changeElsewhere(id, { link: '/theirs' }, 3);
      expect(field()).toBe(input);
      expect(input.value).toBe('typed');
      expect(await flushOpenEditor()).toEqual({ ok: true });
      const [text, , , own] = await storedBlocks(id);
      expect([text?.props.text, own?.props.link]).toEqual(['typed', '/theirs']);
    });

    test('an edit that was undone keeps the open body as well', async () => {
      const id = await openWithSave();
      const input = field();
      type('typed');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled());
      press('Undo');
      await changeElsewhere(id, { text: 'theirs' });
      expect(field()).toBe(input);
      expect(input.value).toBe('stored');
    });

    test('saving what was typed does not make the editor take a changed body over again', async () => {
      const id = await openWithSave();
      type('saved');
      expect(await flushOpenEditor()).toEqual({ ok: true });
      expect(await storedText(id)).toBe('saved');
      await changeElsewhere(id, { text: 'theirs' });
      expect(field().value).toBe('saved');
    });

    test('a changed body between a save and its read-back is held back, and the next save keeps it', async () => {
      const id = await openWithSave();
      const input = field();
      const client = getContentAPIClient();
      const write = client.updateLocalized.bind(client);
      const update = spyOn(client, 'updateLocalized').mockImplementationOnce(async (sent) => {
        const result = await write(sent);
        await saveElsewhere(id, { link: '/theirs' }, 3);
        return result;
      });
      type('saved');
      hold();
      expect(await flushOpenEditor()).toEqual({ ok: true });
      await answer();
      update.mockRestore();
      expect(field()).toBe(input);
      type('saved again');
      expect(await flushOpenEditor()).toEqual({ ok: true });
      const [text, , , own] = await storedBlocks(id);
      expect([text?.props.text, own?.props.link]).toEqual(['saved again', '/theirs']);
    });

    test('bound data read again without a change resolves nothing', async () => {
      await open(await createPage('stored'));
      type('edited');
      const before = feeds.length;
      hold();
      await readBoundData();
      await answer();
      expect(feeds).toHaveLength(before);
      expect(field().value).toBe('edited');
    });

    test('on a page edited live, new bound data keeps what was typed since it opened and writes nothing', async () => {
      const id = await createPage('stored');
      // A page saved before it was edited live holds what its feed resolved to then.
      const saved = blocks('stored');
      Object.assign(saved.content[1]?.props ?? {}, { shows: '7 pages, 7 people' });
      const fake = createFakeDocChannel({ puckData: saved });
      configureUI({ dataBindings: DATA_BINDINGS, docChannel: fake.channel });
      await open(id);
      const docKey = `puck:web:${id}:en#1`;
      type('typed live');
      fake.parentEdit(docKey, (doc) => {
        doc.getMap<Y.Map<Y.Map<unknown>>>('blocks').get('Feed-1')?.get('props')?.set('note', 'from a teammate');
      });
      await settle();
      const written = fake.updates().length;

      await createPerson('ann');
      hold();
      await readBoundData();
      await answer();

      expect(feed()).toBe('1 pages, 1 people');
      expect(field().value).toBe('typed live');
      expect(fake.updates()).toHaveLength(written);
      const doc = readPuckData(fake.parent(docKey));
      expect(doc.content.map(({ props }) => props)).toEqual([
        { id: 'Text-1', text: 'typed live' },
        { id: 'Feed-1', note: 'from a teammate', shows: '7 pages, 7 people' },
      ]);
    });

    for (const mode of ['with Save', 'that saves by itself', 'edited live'] as const) {
      test(`a fragment created from a page ${mode} keeps its text, the text's selection and the new choice`, async () => {
        const id = await createPage('stored', blocksWithSection('stored'));
        const fake =
          mode === 'edited live' ? createFakeDocChannel({ puckData: blocksWithSection('stored') }) : undefined;
        configureUI({
          dataBindings: DATA_BINDINGS,
          ...(mode === 'with Save' ? { hosted: true } : {}),
          ...(fake ? { docChannel: fake.channel } : {}),
        });
        const client = getContentAPIClient();
        const list = client.getFragments.bind(client);
        const listed = Promise.withResolvers<void>();
        await open(id);
        const input = field();
        type('edited');
        fireEvent.click(screen.getByRole('button', { name: 'Select ContentFragmentSection' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Create New Fragment' }));
        fireEvent.change(await screen.findByTestId('fragment-title-input'), { target: { value: 'Welcome note' } });
        const read = spyOn(client, 'getFragments').mockImplementation(async () => {
          await listed.promise;
          return list();
        });
        try {
          fireEvent.click(screen.getByTestId('create-fragment-submit'));
          await screen.findByRole('button', { name: 'Clear selection' });
          await waitFor(() => expect(screen.queryByTestId('create-fragment-dialog')).toBeNull());
          const picker = screen.getByRole('combobox', { name: 'Reusable Content Fragment' });
          input.focus();
          input.setSelectionRange(2, 4);

          hold();
          listed.resolve();
          await settle();
          expect(screen.queryByLabelText('Text')).toBe(input);
          await answer();

          expect(field()).toBe(input);
          expect(document.activeElement).toBe(input);
          expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['edited', 2, 4]);
          expect(screen.getByRole('combobox', { name: 'Reusable Content Fragment' })).toBe(picker);
          expect(picker).toHaveValue('Welcome note');
        } finally {
          read.mockRestore();
        }

        const fragment = (await list()).items[0]?.id;
        if (!fragment) throw new Error('the fragment was not created');
        if (!fake) {
          expect(isOpenEditorDirty()).toBe(true);
          expect(await flushOpenEditor()).toEqual({ ok: true });
        }
        const stored = fake ? readPuckData(fake.parent(`puck:web:${id}:en#1`)).content : await storedBlocks(id);
        expect([stored[0]?.props.text, stored[2]?.props.fragmentId]).toEqual(['edited', fragment]);
      });
    }

    for (const mode of ['saved', 'live'] as const) {
      test(`new bound data keeps text still being typed in the side panel of a ${mode} page`, async () => {
        const id = await createPage('stored', blocksWithSection('stored'));
        const fake = mode === 'live' ? createFakeDocChannel({ puckData: blocksWithSection('stored') }) : undefined;
        if (fake) configureUI({ dataBindings: DATA_BINDINGS, docChannel: fake.channel });
        await open(id);
        fireEvent.click(screen.getByRole('button', { name: 'Select ContentFragmentSection' }));
        const image = await screen.findByPlaceholderText<HTMLInputElement>('Image URL or path');
        image.focus();
        fireEvent.change(image, { target: { value: '/typed.png' } });

        hold();
        await createPerson('ann');
        await readBoundData();
        await answer();
        expect(feed()).toBe('1 pages, 1 people');
        expect(screen.getByPlaceholderText('Image URL or path')).toBe(image);
        expect(document.activeElement).toBe(image);
        expect(image.value).toBe('/typed.png');

        fireEvent.click(screen.getByRole('button', { name: 'Create New Fragment' }));
        const title = await screen.findByTestId<HTMLInputElement>('fragment-title-input');
        // Leaving the address field hands the address to the page.
        title.focus();
        fireEvent.change(title, { target: { value: 'Typed title' } });

        await createPerson('bob');
        await readBoundData();
        await answer();
        expect(feed()).toBe('1 pages, 2 people');
        expect(screen.getByTestId('fragment-title-input')).toBe(title);
        expect(document.activeElement).toBe(title);
        expect(title.value).toBe('Typed title');

        if (fake) {
          const doc = readPuckData(fake.parent(`puck:web:${id}:en#1`));
          expect(doc.content[2]?.props.image).toBe('/typed.png');
          return;
        }
        expect(await flushOpenEditor()).toEqual({ ok: true });
        expect((await storedBlocks(id))[2]?.props.image).toBe('/typed.png');
      });
    }
  });
}

test.each<[string, () => Promise<HTMLElement>]>([
  ["a site's field with an Apply button", async () => typeIn(await screen.findByLabelText('Link'))],
  [
    "the search window of Puck's external field",
    async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Choose a person' }));
      return typeIn(await screen.findByRole('searchbox'));
    },
  ],
  [
    'the dialog of a new fragment',
    async () => {
      press('Select ContentFragmentSection');
      fireEvent.click(await screen.findByRole('button', { name: 'Create New Fragment' }));
      return typeIn(await screen.findByTestId('fragment-title-input'));
    },
  ],
])('text typed in %s stays as a changed body arrives', async (_where, typeThere) => {
  const id = await openWithSave();
  press('Select Own');
  const typed = await typeThere();
  await changeElsewhere(id, { text: 'theirs' });
  expect(typed.isConnected).toBe(true);
  expect(typed).toHaveValue('typed');
});

test('text typed in Page settings, opened from the toolbar around the editor, keeps the open body', async () => {
  const id = await openWithSave(true);
  act(() => requestEditorChrome({ action: 'pageSettings' }));
  const description = await screen.findByLabelText(/^Description/);
  fireEvent.change(description, { target: { value: 'typed' } });
  await changeElsewhere(id, { text: 'theirs' });
  expect(description.isConnected).toBe(true);
  expect(description).toHaveValue('typed');
  expect(field().value).toBe('stored');
});

test('a change Puck reports with no press or key keeps the open body, its save included', async () => {
  const id = await openWithSave();
  act(() => void window.dispatchEvent(new Event('site-stamp')));
  await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
  expect(await flushOpenEditor()).toEqual({ ok: true });
  await changeElsewhere(id, { text: 'theirs' });
  expect(field().value).toBe('stored');
});

/** The open editor makes one of its reads of the page again. */
async function readAgain(...key: string[]): Promise<void> {
  await queries.refetchQueries({ queryKey: ['content', ...key], exact: true });
  await settle();
}

const etagOf = async (id: string) => (await api.getLocalized(id, 'en'))?.localized.etag ?? '';

/** Opens the English version from the list, and someone deletes it, leaving the French one. */
async function deleteEnglish(first: () => void): Promise<HTMLInputElement> {
  const id = await createPage('stored', blocksWithOwn('stored'));
  const content = { puckData: blocksWithOwn('stocké') };
  const french = { id, locale: 'fr', pathname: '/fr/stored', meta: { title: 'stocké' }, content };
  expect(await api.addLocale(french)).toMatchObject({ success: true });
  configureUI({ dataBindings: DATA_BINDINGS, hosted: true });
  await openListed(id);
  const input = field();
  first();
  expect(await api.deleteLocalized({ id, locale: 'en', etag: await etagOf(id) })).toMatchObject({ success: true });
  await readAgain(id);
  return input;
}

describe('a page or language deleted elsewhere', () => {
  test('keeps an editor that was worked in until its body is read as gone, too', async () => {
    const id = await openWithSave();
    press('Select Own');
    const link = typeIn(await screen.findByLabelText('Link'));
    expect(await api.deleteContent(id, await etagOf(id))).toMatchObject({ success: true });
    await readAgain(id);
    expect(link.isConnected).toBe(true);
    expect(link).toHaveValue('typed');
    await readAgain(id, 'en');
    expect(await screen.findByText('This page version no longer exists.')).toBeTruthy();
  });

  test('does not move an editor that was worked in to another language', async () => {
    const input = await deleteEnglish(() => fireEvent.pointerDown(field()));
    expect(field()).toBe(input);
    expect(input.value).toBe('stored');
  });

  test('moves an editor nobody touched to a language that is left', async () => {
    await deleteEnglish(() => {});
    await opensOn('stocké');
  });
});

test.each(['saved', 'live'] as const)(
  'an image address of a %s page is unsaved while the caret is in its field, and saved from there',
  async (mode) => {
    const id = await createPage('stored', blocksWithSection('stored'));
    const fake = mode === 'live' ? createFakeDocChannel({ puckData: blocksWithSection('stored') }) : undefined;
    if (fake) configureUI({ dataBindings: DATA_BINDINGS, docChannel: fake.channel });
    await open(id);
    fireEvent.click(screen.getByRole('button', { name: 'Select ContentFragmentSection' }));
    const image = await screen.findByPlaceholderText<HTMLInputElement>('Image URL or path');
    image.focus();
    expect([isOpenEditorDirty(), asks()]).toEqual([false, false]);
    fireEvent.input(image, { target: { value: '/typed.png' } });
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));

    if (fake) {
      expect(await flushOpenEditor()).toEqual({ ok: true });
      const stored = () => readPuckData(fake.parent(`puck:web:${id}:en#1`)).content[2]?.props.image;
      await waitFor(() => expect(stored()).toBe('/typed.png'));
    } else {
      expect(asks()).toBe(true);
      fireEvent.keyDown(image, { key: 's', ctrlKey: true });
      await waitFor(async () => expect((await storedBlocks(id))[2]?.props.image).toBe('/typed.png'), { timeout: 500 });
    }
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    expect(document.activeElement).toBe(image);
  },
);

test('an image address typed on after a leave was called off stays as typed when the page hands the first half back', async () => {
  const id = await createPage('stored', blocksWithSection('stored'));
  const fake = createFakeDocChannel({ puckData: blocksWithSection('stored') });
  configureUI({ dataBindings: DATA_BINDINGS, docChannel: fake.channel });
  await open(id);
  fireEvent.click(screen.getByRole('button', { name: 'Select ContentFragmentSection' }));
  const image = await screen.findByPlaceholderText<HTMLInputElement>('Image URL or path');
  image.focus();
  fireEvent.input(image, { target: { value: '/ty' } });
  // Asking whether to leave has the half written, which Puck takes a task later.
  asks();
  fireEvent.input(image, { target: { value: '/typed.png' } });
  image.setSelectionRange(2, 2);
  const stored = () => readPuckData(fake.parent(`puck:web:${id}:en#1`)).content[2]?.props.image;
  await waitFor(() => expect(stored()).toBe('/ty'));
  await settle();
  expect([image.value, image.selectionStart, document.activeElement === image]).toEqual(['/typed.png', 2, true]);

  expect(await flushOpenEditor()).toEqual({ ok: true });
  await waitFor(() => expect(stored()).toBe('/typed.png'));
});

test('an edit made while the new bound data resolves is kept, and shown with that data', async () => {
  await open(await createPage('stored'));
  await createPerson('ann');
  later = true;
  hold();
  await readBoundData();
  await waitFor(() => expect(held).toHaveLength(1));
  type('typed meanwhile');
  await answer();
  expect(field().value).toBe('typed meanwhile');
  expect(feed()).toBe('1 pages, 1 people');
});
