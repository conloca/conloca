/// <reference lib="dom" />
/**
 * What an open page shows once the data its route binds really changed. Puck reads its data when it mounts, so this
 * runs the installed Puck: the suite's mock shows whatever it is handed. Every case runs with a resolveData that
 * answers at once and with one that takes its time. Every request runs through the real client, the real content router
 * and the content files on disk.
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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type * as Y from 'yjs';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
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
/** The status that answers every read of the data the route binds; null while the server answers them. */
let boundDataStatus: number | null = null;

let root: string;
let api: FileSystemContentAPI;
let previousClient: ContentAPIClient;

const CONFIG: Config = {
  components: {
    Text: { fields: { text: { type: 'text' } }, render: () => <p>Text</p> },
    Feed: {
      fields: {},
      render: () => <p>Feed</p>,
      resolveData: ({ props }, { metadata }) => {
        const shows = `${metadata.pages?.length} pages, ${metadata.collections?.team?.length} people`;
        feeds.push(shows);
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

const DATA_BINDINGS: EditorDataBindings = {
  siteName: 'default',
  locale: 'en',
  routes: { pages: { pages: { prefix: '/' }, collections: ['team'] } },
};

let queries: QueryClient;

async function open(id: string): Promise<void> {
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
  await settle();
}

/** Whether the browser asks before the page is reloaded or closed. */
const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

const readBoundData = () => queries.refetchQueries({ queryKey: ['data', 'context'] });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'resolved-data-'));
  const sites = { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  await writeFile(join(root, 'sites.json'), JSON.stringify(sites));
  api = await FileSystemContentAPI.create({ contentRoot: root });
  const server = createContentAPIRouter(api);
  boundDataStatus = null;
  const answering = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(input instanceof Request ? input.url : input, 'http://localhost'), init);
    if (boundDataStatus === null || new URL(request.url).pathname !== '/content') return server.request(request);
    // As the content router words a failure.
    const error = { code: 'INTERNAL_ERROR', message: `Answered ${boundDataStatus}` };
    return Response.json({ error }, { status: boundDataStatus });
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
