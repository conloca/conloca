/// <reference lib="dom" />
/**
 * Saves by hand that land merged with a teammate's change. The editor held its own text and the merged file's etag, so
 * its next save read as a removal of that change. The whole app runs here over the real client, router and files. The
 * blocks of a page are saved by hand only inside a host.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContentData, CreateContentInput, LocaleUpdateData, LocalizedEntry } from '@conloca/content-api';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { $getRoot, $getSelection, $isRangeSelection, getNearestEditorFromDOMNode } from 'lexical';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { setDataSchemas } from '../src/data-schemas.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { configureUI } from '../src/ui-config.js';
import { requiredBio } from './fixtures/typia/host-schemas.js';

let dir: string;
let files: FileSystemContentAPI;
/** The status of each write the editor sent. */
let writes: number[];
/** While set, the read after a write waits for it. */
let readGate: Promise<void> | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'merged-save-'));
  await mkdir(join(dir, 'locks'));
  await mkdir(join(dir, 'content'));
  await writeFile(
    join(dir, 'content', 'sites.json'),
    JSON.stringify({ sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
  );
  files = await FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async () => undefined,
  });
  writes = [];
  readGate = undefined;
  setDataSchemas({ authors: requiredBio });
});

afterEach(async () => {
  cleanup();
  configureUI({});
  setDataSchemas({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

function mountApp(path: string, inHost = false, update?: ContentAPIClient['updateLocalized']) {
  const routes = createContentAPIRouter(files);
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    const write = init?.method === 'PUT';
    if (!write && pathname.startsWith('/__cms/api/content/')) await readGate;
    const response = await routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
    if (write) writes.push(response.status);
    return response;
  };
  const contentClient = new ContentAPIClient({
    baseUrl: '/__cms/api',
    fetch: Object.assign(transport, { preconnect() {} }),
  });
  if (update) contentClient.updateLocalized = update;
  configureUI({
    hosted: inHost,
    contentClient,
    apiBaseUrl: '/__cms/api',
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: { initialPath: path, onNavigate: () => {}, subscribe: () => () => {} },
  });
  render(<CmsSpaApp />);
}

async function create(input: Omit<CreateContentInput, 'locales'>, content: ContentData, pathname?: string) {
  const meta = { title: 'Before', description: 'Before' };
  const { id } = await files.createContent({ ...input, locales: { en: { pathname, meta, content } } });
  if (!id) throw new Error('the entry was not created');
  return id;
}

async function stored(id: string): Promise<LocalizedEntry['localized']> {
  const entry = await files.getLocalized(id, 'en');
  if (!entry) throw new Error('the entry is not stored');
  return entry.localized;
}

/** A teammate saves over the entry as it is stored now. */
async function teammateSaves(id: string, change: (now: LocalizedEntry['localized']) => LocaleUpdateData) {
  const now = await stored(id);
  const saved = await files.updateLocalized({ id, locale: 'en', etag: now.etag, data: change(now) });
  expect(saved.success).toBe(true);
}

const fragmentTitle = () => screen.getByRole('textbox', { name: /^Title/ });
const typeTitle = (value: string) => fireEvent.change(fragmentTitle(), { target: { value } });
const saveProperties = () => fireEvent.click(screen.getByTestId('save-properties-submit'));

async function openProperties(id: string) {
  await screen.findByTestId(`fragment-title-${id}`);
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Properties' }));
}

describe.each(['field clashes', 'a plain refusal'])('fragment properties with %s', (reply) => {
  async function properties() {
    const id = await create(
      { kind: 'fragment', collection: 'fragments', type: 'mdx', name: 'footer' },
      { mdx: 'Body' },
    );
    // A host forwards the server's field clashes; the local router sends only a 412.
    const inHost = reply === 'field clashes';
    mountApp('/fragments', inHost, inHost ? (input) => files.updateLocalized(input) : undefined);
    await openProperties(id);
    return id;
  }

  test('properties are locked during Save but can be edited again after a clash', async () => {
    const id = await properties();
    typeTitle('Mine');
    await teammateSaves(id, () => ({ meta: { title: 'Theirs', description: 'Their description' } }));

    saveProperties();
    const description = screen.getByRole('textbox', { name: 'Description' });
    expect(description).toBeDisabled();
    expect(fragmentTitle()).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Category' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Tags' })).toBeDisabled();

    await screen.findByRole('alert');
    expect(description).toHaveValue('Their description');
    expect(description).toBeEnabled();
    fireEvent.change(description, { target: { value: 'My choice' } });
    saveProperties();
    expect(description).toBeDisabled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await stored(id)).meta).toMatchObject({ title: 'Theirs', description: 'My choice' });
    await screen.findByRole('heading', { name: 'Theirs' });
    await openProperties(id);
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('My choice');
  });

  test('a second title clash never puts back the previous description on retry', async () => {
    const id = await properties();
    typeTitle('Mine');
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'Mine too' } });
    await teammateSaves(id, () => ({ meta: { title: 'First', description: 'First description' } }));
    saveProperties();
    await screen.findByRole('alert');
    expect(fragmentTitle()).toHaveValue('First');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('First description');

    typeTitle('Mine again');
    fireEvent.change(screen.getByRole('textbox', { name: 'Category' }), { target: { value: 'Notes' } });
    const latest = { title: 'Second', description: 'Latest description' };
    await teammateSaves(id, () => ({ meta: latest }));
    saveProperties();
    await waitFor(() => expect(fragmentTitle()).toHaveValue('Second'));
    expect(screen.getByRole('alert').textContent).toContain('Title and Description');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue(latest.description);
    expect((await stored(id)).meta).toMatchObject(latest);
    saveProperties();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await stored(id)).meta).toMatchObject({ ...latest, category: 'Notes' });
  });

  test("a title change keeps a teammate's rename and description", async () => {
    const id = await properties();
    typeTitle('Mine');
    await teammateSaves(id, () => ({ name: 'renamed', meta: { description: 'New description' } }));
    saveProperties();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await stored(id)).toMatchObject({
      name: 'renamed',
      meta: { title: 'Mine', description: 'New description' },
    });
  });
});

interface Surface {
  id: string;
  type(text: string): void;
  save(): void;
  /** The author's part and the teammate's part, as stored. */
  parts(): Promise<{ mine: unknown; theirs: unknown }>;
  /** A teammate writes `text` into their own part, or into the author's. */
  teammate(part: 'theirs' | 'mine', text: string): Promise<void>;
  /** Makes the form ready to type in again once a save ended. */
  resume?(): Promise<void>;
}

const saveButton = (name = 'Save') => fireEvent.click(screen.getByRole('button', { name }));

async function dataEntry(): Promise<Surface> {
  const id = await create(
    { kind: 'data', collection: 'authors', type: 'json', name: 'anna' },
    { data: { name: 'Before', email: 'before@example.com' } },
  );
  mountApp(`/data?entry=${id}`);
  await screen.findByDisplayValue('before@example.com');
  return {
    id,
    type: (text) =>
      void fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: `${text}@example.com` } }),
    save: () => saveButton(),
    async parts() {
      const { data } = (await stored(id)).content;
      return { mine: String(data?.email).replace('@example.com', ''), theirs: data?.name };
    },
    teammate: (part, text) =>
      teammateSaves(id, ({ content }) => ({
        content: {
          data: { ...content.data, ...(part === 'mine' ? { email: `${text}@example.com` } : { name: text }) },
        },
      })),
  };
}

/** The text editor on screen; a merged save opens the text in another. */
function openText() {
  const root = document.querySelector<HTMLElement>('[contenteditable="true"]');
  const found = root && getNearestEditorFromDOMNode(root);
  if (!found) throw new Error('the editor did not open');
  return found;
}

async function richText(kind: 'fragment' | 'page'): Promise<Surface> {
  const mdx = 'Their paragraph\n\nMiddle\n\nMy paragraph\n';
  const id =
    kind === 'fragment'
      ? await create({ kind, collection: 'fragments', type: 'mdx', name: 'footer' }, { mdx })
      : await create({ kind, site: 'default', collection: 'pages', type: 'mdx' }, { mdx }, '/guide');
  mountApp(`/${kind}s/${id}`);
  await waitFor(openText);
  return {
    id,
    type: (text) =>
      act(() =>
        openText().update(
          () => {
            $getRoot().getLastDescendant()?.selectStart();
            const selection = $getSelection();
            if ($isRangeSelection(selection)) selection.insertText(text);
          },
          { discrete: true },
        ),
      ),
    save: () => saveButton(kind === 'fragment' ? 'Save edits' : 'Save'),
    async parts() {
      const [theirs, , mine] = ((await stored(id)).content.mdx ?? '').trim().split('\n\n');
      return { mine: mine?.replace(/First|My paragraph/g, ''), theirs };
    },
    teammate: (part, text) =>
      teammateSaves(id, ({ content }) => {
        const [theirs, middle, mine] = (content.mdx ?? '').trim().split('\n\n');
        const next = part === 'mine' ? [theirs, middle, text] : [text, middle, mine];
        return { content: { mdx: `${next.join('\n\n')}\n` } };
      }),
  };
}

const NO_BLOCKS = { content: [], root: { props: {} }, zones: {} };

async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: 'Page settings' }));
  await screen.findByRole('heading', { name: /page metadata/i });
}

async function pageSettings(): Promise<Surface> {
  const id = await create(
    { kind: 'page', site: 'default', collection: 'pages', type: 'puck' },
    { puckData: NO_BLOCKS },
    '/blocks',
  );
  mountApp(`/pages/${id}`);
  await openSettings();
  return {
    id,
    resume: openSettings,
    type: (text) => void fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: text } }),
    save: () => saveButton(),
    async parts() {
      const { meta } = await stored(id);
      return { mine: meta.title, theirs: meta.description };
    },
    teammate: (part, text) =>
      teammateSaves(id, () => ({ meta: part === 'mine' ? { title: text } : { description: text } })),
  };
}

const SURFACES = {
  'a data entry': dataEntry,
  'a fragment': () => richText('fragment'),
  'a text page': () => richText('page'),
  'page settings': pageSettings,
};

/** The first save, sent after a teammate's change to another part, once it is stored and shown as saved. */
async function saveMerged(surface: Surface, duringSave?: string) {
  const { promise, resolve } = Promise.withResolvers<void>();
  surface.type('First');
  await surface.teammate('theirs', 'Teammate');
  readGate = promise;
  surface.save();
  await waitFor(() => expect(writes).toEqual([200]));
  if (duringSave) surface.type(duringSave);
  readGate = undefined;
  resolve();
  expect((await surface.parts()).theirs).toBe('Teammate');
  if (duringSave || !surface.resume) return idle();
  await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
  return surface.resume();
}

/** Until the running save ended, which an editor's status tells, and React Query told its readers on a later task. */
async function idle() {
  await waitFor(() => expect(screen.queryByText(/^Saving/) === null).toBe(true));
  await act(() => Bun.sleep(20));
}

describe.each(Object.entries(SURFACES))("%s saved over a teammate's change to another part", (_, open) => {
  test.each(['after', 'during'])('keeps it through the next save, typed %s the first', async (typed) => {
    const surface = await open();
    await saveMerged(surface, typed === 'during' ? 'Second' : undefined);
    if (typed === 'after') surface.type('Second');
    surface.save();
    await waitFor(() => expect(writes).toEqual([200, 200]));
    expect(await surface.parts()).toEqual({ mine: 'Second', theirs: 'Teammate' });
  });

  test('is still refused when the next save changes what the teammate changed since', async () => {
    const surface = await open();
    await saveMerged(surface);
    await surface.teammate('mine', 'Clash');
    surface.type('Second');
    surface.save();
    await waitFor(() => expect(writes).toEqual([200, 412]));
    expect(await surface.parts()).toEqual({ mine: 'Clash', theirs: 'Teammate' });
  });
});

function blockIds(puckData: { content: { props: { id: string } }[] }) {
  return puckData.content.map(({ props }) => props.id).toSorted();
}

function teammateAddsBlock(id: string, block: string) {
  return teammateSaves(id, ({ content: { puckData } }) => ({
    content: { puckData: { ...puckData, content: [...puckData.content, { type: 'Test', props: { id: block } }] } },
  }));
}

/** The first save of a block page, sent by `save` after a teammate added a block, once it ended. */
async function saveOverNewBlock({ save, duringSave }: { save?: () => void; duringSave?: () => void } = {}) {
  const page = { kind: 'page', site: 'default', collection: 'pages', type: 'puck' } as const;
  const id = await create(page, { puckData: NO_BLOCKS }, '/blocks');
  mountApp(`/pages/${id}`, true);
  // The canvas stand-in's button leaves one block, `changed`, on the page.
  fireEvent.click(await screen.findByTestId('mock-puck-change'));
  await teammateAddsBlock(id, 'teammate');
  const { promise, resolve } = Promise.withResolvers<void>();
  readGate = promise;
  if (save) save();
  else saveButton();
  await waitFor(() => expect(writes).toEqual([200]));
  duringSave?.();
  readGate = undefined;
  resolve();
  await idle();
  return id;
}

/** The author leaves `changed` as the page's only block and saves. */
async function saveOneBlock() {
  fireEvent.click(screen.getByTestId('mock-puck-change'));
  await act(() => flushOpenEditor());
}

const settingsDescription = () => screen.getByLabelText<HTMLInputElement>(/^Description/);
const storedBlocks = async (id: string) => blockIds((await stored(id)).content.puckData);

describe("a block page saved over a teammate's new block", () => {
  test('keeps the open editor, with typing it has not reported yet, and the block through the next save', async () => {
    let editor: HTMLElement | undefined;
    const id = await saveOverNewBlock({
      duringSave: () => {
        editor = screen.getByTestId('mock-puck-editor');
      },
    });
    expect(screen.getByTestId('mock-puck-editor') === editor).toBe(true);
    await saveOneBlock();
    expect(writes).toEqual([200, 200]);
    expect(await storedBlocks(id)).toEqual(['changed', 'teammate']);
  });

  test('keeps it through the next save, changed during the first', async () => {
    const id = await saveOverNewBlock({ duringSave: () => fireEvent.click(screen.getByTestId('mock-puck-change')) });
    expect(isOpenEditorDirty()).toBe(true);
    // Typing took "Saving…" off the status, so the first save may still run: a flush then answers that text is unsaved.
    await waitFor(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
    expect(writes).toEqual([200, 200]);
    expect(await storedBlocks(id)).toEqual(['changed', 'teammate']);
  });

  test.each(['before', 'during'])('keeps what was typed in Page settings %s the save', async (typed) => {
    const type = () => fireEvent.change(settingsDescription(), { target: { value: 'Typed in settings' } });
    const id = await saveOverNewBlock({
      save: () => {
        fireEvent.click(screen.getByRole('button', { name: 'Page settings' }));
        if (typed === 'before') type();
        void flushOpenEditor();
      },
      duringSave: () => {
        if (typed === 'during') type();
      },
    });
    expect(settingsDescription().value).toBe('Typed in settings');

    saveButton();
    await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
    await idle();
    expect((await stored(id)).meta.description).toBe('Typed in settings');
    expect(await storedBlocks(id)).toEqual(['changed', 'teammate']);

    // The canvas never showed the teammate's block, so the next save of the blocks is no removal of it.
    await saveOneBlock();
    expect(writes).toEqual([200, 200, 200]);
    expect(await storedBlocks(id)).toEqual(['changed', 'teammate']);
    expect((await stored(id)).meta.description).toBe('Typed in settings');
  });

  test('removes it when the author does, once the page was opened again on it', async () => {
    const id = await saveOverNewBlock();
    await teammateAddsBlock(id, 'later');
    cleanup();
    mountApp(`/pages/${id}`, true);
    const shown = (await screen.findByTestId('mock-puck-data')).textContent;
    expect(blockIds(JSON.parse(shown ?? ''))).toEqual(['changed', 'later', 'teammate']);
    await saveOneBlock();
    expect(writes).toEqual([200, 200]);
    expect(await storedBlocks(id)).toEqual(['changed']);
  });
});
