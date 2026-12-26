/// <reference lib="dom" />
/**
 * A visual page on local files saves by itself. The whole app runs here over the real client, router and files, so
 * what a test expects of a save is read from the file.
 */
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient, getContentAPIClient } from '@conloca/content-api-client';
import type { Data } from '@puckeditor/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { editorModules } from '../src/components/editor/editor-modules.js';
import * as pageEditor from '../src/components/editor/PageEditor.js';
import { createPutWriter, PUT_WRITER_DEBOUNCE_MS } from '../src/components/editor/put-writer.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { definePageSchema } from '../src/page-schema-define.js';
import { setPageSchemas } from '../src/page-schemas.js';
import { configureUI } from '../src/ui-config.js';
import { authorImageFields, starlightFields } from './fixtures/typia/host-schemas.js';

/** The pause after typing, with room for the save after it. */
const AFTER_PAUSE = { timeout: PUT_WRITER_DEBOUNCE_MS + 3_000 };

let dir: string;
let files: FileSystemContentAPI;
let file: string;
let id: string;
/** The status of each write the editor sent. */
let writes: number[];
/** While set, the server answers a write with this instead. */
let refuse: (() => Response) | undefined;
/** While set, nothing answers: a browser rejects every request to a stopped server. */
let stopped: boolean;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'local-autosave-'));
  await mkdir(join(dir, 'locks'));
  await mkdir(join(dir, 'content'));
  await writeFile(
    join(dir, 'content', 'sites.json'),
    JSON.stringify({ sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
  );
  files = await FileSystemContentAPI.create({ contentRoot: join(dir, 'content'), lockDir: join(dir, 'locks') });
  const created = await files.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    locales: { en: { pathname: '/blocks', meta: { title: 'Before' }, content: { puckData: page('Before') } } },
  });
  if (!created.id) throw new Error('the page was not created');
  id = created.id;
  file = join(dir, 'content', 'default', 'pages', 'blocks.en.vxjson');
  writes = [];
  refuse = undefined;
  stopped = false;
});

afterEach(async () => {
  cleanup();
  configureUI({});
  setPageSchemas({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

/** The page with one block, whose title the canvas stand-in's change takes away. */
function page(title: string, root: Record<string, string> = {}) {
  return { content: [{ type: 'Test', props: { id: 'changed', title } }], root: { props: root }, zones: {} };
}

/** A page file without an id or dates. */
const byHand = (root?: Record<string, string>) =>
  JSON.stringify({ type: 'puck', meta: { title: 'By hand' }, content: { puckData: page('Before', root) } });

async function openPage(config: Parameters<typeof configureUI>[0] = {}) {
  const routes = createContentAPIRouter(files);
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (stopped) throw new TypeError('Failed to fetch');
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    const write = init?.method === 'PUT';
    const response =
      write && refuse ? refuse() : await routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
    if (write) writes.push(response.status);
    return response;
  };
  configureUI({
    ...config,
    contentClient: new ContentAPIClient({
      baseUrl: '/__cms/api',
      fetch: Object.assign(transport, { preconnect() {} }),
    }),
    apiBaseUrl: '/__cms/api',
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: { initialPath: `/pages/${id}`, onNavigate: () => {}, subscribe: () => () => {} },
  });
  render(<CmsSpaApp />);
  await screen.findByTestId('mock-puck-editor');
}

const edit = () => fireEvent.click(screen.getByTestId('mock-puck-change'));
const pressSave = () => fireEvent.keyDown(document, { key: 's', ctrlKey: true });
const goBack = () => fireEvent.click(screen.getByRole('button', { name: /back|exit/i }));
const isEditorOpen = () => screen.queryByTestId('mock-puck-editor') !== null;
const choice = () => screen.findByRole('group', { name: /changed elsewhere/ });

async function onDisk() {
  const { meta, content } = JSON.parse(await readFile(file, 'utf8'));
  return { pageTitle: meta.title, block: content.puckData.content[0].props.title, root: content.puckData.root.props };
}

/** Another program saves the page. */
async function savedElsewhere(title: string, root?: Record<string, string>) {
  const now = await files.getLocalized(id, 'en');
  if (!now) throw new Error('the page is not stored');
  const saved = await files.updateLocalized({
    id,
    locale: 'en',
    etag: now.localized.etag,
    data: { content: { puckData: page(title, root) } },
  });
  expect(saved.success).toBe(true);
}

/** Another program writes the page's settings into the file, and the editor reads the page again. */
async function settingsWrittenElsewhere(meta: Record<string, string>) {
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), meta }));
  // As the dev server's file watcher does.
  await files.reindex([file]);
  await readAgain();
}

/** The editor reads the page again, as after a change the dev server tells it of. */
async function readAgain() {
  const { __QUERY_CLIENT__: client } = window;
  await act(async () => {
    await client?.invalidateQueries();
    // The query client tells the editor of the new version a timer tick later.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function savePageTitle(title: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Page settings' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: title } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
}

function closeTab() {
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  return unload.defaultPrevented;
}

/** Whether the editor would load again for a change another program made, as the dev server tells it of one. */
const loadsAgain = () => window.dispatchEvent(new Event('conloca:changed-elsewhere', { cancelable: true }));

/** Lets fake time pass until `done`; the server reads and writes its files meanwhile. */
async function passTimeUntil(done: () => boolean) {
  while (!done()) {
    jest.advanceTimersByTime(10);
    // oxlint-disable-next-line no-await-in-loop -- a real read each step lets the server's own file work get on.
    await readFile(file);
  }
}

/** Page settings with the image address `/mine.png` typed, while another program writes `theirs` into the file. */
async function typedWhileChanged(theirs: Record<string, string>) {
  setPageSchemas({
    '/': definePageSchema({
      schema: authorImageFields,
      ui: { featuredImage: { control: 'image', label: 'Featured image' } },
    }),
  });
  await openPage();
  fireEvent.click(screen.getByRole('button', { name: 'Page settings' }));
  const dialog = within(await screen.findByRole('dialog'));
  const image = dialog.getByLabelText<HTMLInputElement>('Featured image');
  fireEvent.input(image, { target: { value: '/mine.png' } });
  await settingsWrittenElsewhere({ title: 'Before', ...theirs });
  expect(image.value).toBe('/mine.png');
  fireEvent.blur(image);
  return { dialog, image, save: () => fireEvent.click(dialog.getByRole('button', { name: 'Save' })) };
}

const settingsOnDisk = async () => JSON.parse(await readFile(file, 'utf8')).meta;
const dialogClosed = () => waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));

describe('a visual page on local files', () => {
  test('has no Save, writes nothing when opened, and saves a change once typing pauses', async () => {
    const before = await readFile(file, 'utf8');
    await openPage();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(await flushOpenEditor()).toEqual({ ok: true });
    expect(await readFile(file, 'utf8')).toBe(before);

    edit();
    await waitFor(() => expect(writes).toEqual([200]), AFTER_PAUSE);
    expect((await onDisk()).block).toBeUndefined();
    await screen.findByText('Saved', { selector: '[role="status"] *' });
  });

  test('opens for typing only once the code that saves it is there, then saves the first change', async () => {
    const code = Promise.withResolvers<typeof pageEditor>();
    const load = spyOn(editorModules, 'pageEditor').mockReturnValue(code.promise);
    try {
      const opened = openPage();
      await waitFor(() => expect(load).toHaveBeenCalled());
      // Long enough for the editor to open if it did not wait.
      await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
      expect(isEditorOpen()).toBe(false);

      code.resolve(pageEditor);
      await opened;
      edit();
      await waitFor(() => expect(writes).toEqual([200]), AFTER_PAUSE);
      expect((await onDisk()).block).toBeUndefined();
    } finally {
      load.mockRestore();
    }
  });

  test('written by hand without an id, it stays as written when opened and saves on under the id of its path', async () => {
    file = join(dir, 'content', 'default', 'pages', 'by-hand.en.vxjson');
    await writeFile(file, byHand());
    const { updated } = await files.reindex([file]);
    id = updated[0]?.id ?? '';
    expect(id).toMatch(/^vx-[\w-]{8}$/);
    await openPage();
    expect(await flushOpenEditor()).toEqual({ ok: true });
    expect(await readFile(file, 'utf8')).toBe(byHand());

    await writeFile(file, byHand({ note: 'Elsewhere' }));
    edit();
    await waitFor(() => expect(writes).toEqual([200]), AFTER_PAUSE);
    expect(await onDisk()).toEqual({ pageTitle: 'By hand', block: undefined, root: { note: 'Elsewhere' } });
    expect(JSON.parse(await readFile(file, 'utf8')).id).toBe(id);
    // The dev server keeps the editor open over it, and its watcher finds the same page.
    expect(files.isOwnWriteFile(file)).toBe(true);
    await files.reindex([file]);

    await savePageTitle('Renamed');
    expect(await onDisk()).toEqual({ pageTitle: 'Renamed', block: undefined, root: { note: 'Elsewhere' } });
    expect(JSON.parse(await readFile(file, 'utf8')).id).toBe(id);
  });

  test('saves at once with Cmd or Ctrl and S', async () => {
    await openPage();
    edit();
    pressSave();
    await waitFor(() => expect(writes).toEqual([200]), { timeout: PUT_WRITER_DEBOUNCE_MS / 2 });
    expect((await onDisk()).block).toBeUndefined();
  });

  test('keeps a change made elsewhere to another field, on disk and in the editor', async () => {
    await openPage();
    await savedElsewhere('Before', { note: 'Elsewhere' });
    edit();
    await act(() => flushOpenEditor());
    expect(await onDisk()).toEqual({ pageTitle: 'Before', block: undefined, root: { note: 'Elsewhere' } });
  });

  test.each([
    ['Yours', undefined],
    ['The other version', 'Elsewhere'],
  ])('asks when the same field changed elsewhere; %s ends on disk', async (answer, stored) => {
    await openPage();
    await savedElsewhere('Elsewhere');
    edit();
    pressSave();
    const picker = await choice();
    const sent = writes.length;
    expect(await flushOpenEditor()).toMatchObject({ ok: false });
    expect(writes).toHaveLength(sent);
    expect((await onDisk()).block).toBe('Elsewhere');

    fireEvent.click(within(picker).getByRole('radio', { name: new RegExp(`^${answer}`) }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Save choice' }));
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false), AFTER_PAUSE);
    expect((await onDisk()).block).toBe(stored);
    expect(screen.queryByRole('group', { name: /changed elsewhere/ }) === null).toBe(true);
  });

  test.each([
    ['before', () => {}],
    ['after', edit],
  ])('keeps Page settings saved %s a change to the blocks', async (_, first) => {
    await openPage();
    first();
    await savePageTitle('Renamed');
    edit();
    await act(() => flushOpenEditor());
    expect(await onDisk()).toMatchObject({ pageTitle: 'Renamed', block: undefined });
  });

  test('open Page settings follow the file until they are edited; then both changes are saved', async () => {
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'Page settings' }));
    const dialog = await screen.findByRole('dialog');
    const field = (name: RegExp) => within(dialog).getByLabelText<HTMLInputElement>(name);
    await settingsWrittenElsewhere({ title: 'Theirs' });
    await waitFor(() => expect(field(/^Title/).value).toBe('Theirs'));

    fireEvent.change(field(/^Title/), { target: { value: 'Mine' } });
    await settingsWrittenElsewhere({ title: 'Theirs', description: 'Also theirs' });
    expect(field(/^Title/).value).toBe('Mine');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
    expect(JSON.parse(await readFile(file, 'utf8')).meta).toEqual({ title: 'Mine', description: 'Also theirs' });
  });

  test('an image address typed while the file changes stays, and is saved beside another setting', async () => {
    const { save } = await typedWhileChanged({ description: 'Theirs' });
    save();
    await dialogClosed();
    expect(writes).toEqual([200]);
    expect(await settingsOnDisk()).toEqual({ title: 'Before', description: 'Theirs', featuredImage: '/mine.png' });
  });

  test.each([
    ['Yours', '/mine.png'],
    ['The other version', '/theirs.png'],
  ])('a setting changed here and in the file is saved as chosen: %s', async (answer, stored) => {
    const theirs = { featuredImage: '/theirs.png', robots: 'noindex' };
    const { dialog, image, save } = await typedWhileChanged(theirs);
    fireEvent.change(dialog.getByLabelText(/^Title/), { target: { value: 'My title' } });
    save();
    const picker = within(await dialog.findByRole('group', { name: 'Featured image, changed elsewhere' }));
    expect(image.value).toBe('/mine.png');
    // Neither the button nor Enter in a field sends the form before the choice.
    expect(dialog.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.submit(image.closest('form') ?? image);
    expect(writes).toEqual([412]);
    expect(await settingsOnDisk()).toEqual({ title: 'Before', ...theirs });

    fireEvent.click(picker.getByRole('radio', { name: new RegExp(`^${answer}`) }));
    fireEvent.click(picker.getByRole('button', { name: 'Save choice' }));
    expect(image.value).toBe(stored);
    save();
    await dialogClosed();
    expect(writes).toEqual([412, 200]);
    expect(await settingsOnDisk()).toEqual({ title: 'My title', robots: 'noindex', featuredImage: stored });
  });

  test('a new page address, refused because another setting changed in the file, is saved with it by the next Save', async () => {
    const { dialog, save } = await typedWhileChanged({ description: 'Theirs' });
    fireEvent.change(dialog.getByLabelText(/^Pathname/), { target: { value: '/moved' } });
    save();
    expect((await dialog.findByRole('alert')).textContent).toContain('Press Save again');
    expect(writes).toEqual([412]);
    save();
    await dialogClosed();
    const moved = await files.getLocalized(id, 'en');
    expect(moved?.localized.pathname).toBe('/moved');
    expect(moved?.localized.meta).toEqual({ title: 'Before', description: 'Theirs', featuredImage: '/mine.png' });
  });

  test.each([
    ['minimal', '/blocks', '/docs/x'],
    ['minimal', '/docs/x', '/blocks'],
    ['none', '/blocks', '/docs/x'],
    ['none', '/docs/x', '/blocks'],
  ] as const)('%s settings under /docs: a page moved from %s to %s is stored as the form shows it', async (...row) => {
    const [mode, from, to] = row;
    setPageSchemas({ '/docs': definePageSchema({ schema: starlightFields, coreFields: { mode } }) });
    const written = async (data: { pathname: string; meta: Record<string, string> }) => {
      const now = await files.getLocalized(id, 'en');
      const result = await files.updateLocalized({ id, locale: 'en', etag: now?.localized.etag ?? '', data });
      expect(result.success).toBe(true);
    };
    await written({ pathname: from, meta: { title: 'Before', description: 'Before' } });
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'Page settings' }));
    const dialog = within(await screen.findByRole('dialog'));
    const field = (name: RegExp) => dialog.getByLabelText<HTMLInputElement>(name, { selector: 'input, textarea' });
    fireEvent.change(field(/^Title/), { target: { value: 'My title' } });
    fireEvent.change(field(/^Description/), { target: { value: 'Mine' } });
    await written({ pathname: to, meta: { title: 'Their title', description: 'Theirs' } });
    await readAgain();
    const save = () => fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    save();
    const choose = async (label: string, answer: RegExp) => {
      const picker = within(await dialog.findByRole('group', { name: `${label}, changed elsewhere` }));
      fireEvent.click(picker.getByRole('radio', { name: answer }));
      fireEvent.click(picker.getByRole('button', { name: 'Save choice' }));
    };
    await choose('Title', /^Yours/);
    await choose('Description', /^The other version/);
    const shown = {
      pathname: field(/^Pathname/).value,
      meta: { title: field(/^Title/).value, description: field(/^Description/).value },
    };
    expect(shown).toEqual({ pathname: to, meta: { title: 'My title', description: 'Theirs' } });
    save();
    await dialogClosed();
    expect((await files.getLocalized(id, 'en'))?.localized).toMatchObject(shown);
  });

  test.each([
    ['right after a save', false],
    ['that asks whether a merged save is still there', true],
  ])('a read %s, answered after ten seconds, still tells of what another program wrote', async (_, merged) => {
    await openPage();
    const stored = JSON.parse(await readFile(file, 'utf8'));
    // Another program writes the page from the copy it had before the change made here.
    const writtenElsewhere = (note: string) =>
      writeFile(file, JSON.stringify({ ...stored, content: { puckData: page('Before', { note }) } }));
    if (merged) await writtenElsewhere('Earlier');
    const client = getContentAPIClient();
    const [update, read] = [client.updateLocalized.bind(client), client.getLocalized.bind(client)];
    const handled = Promise.withResolvers<void>();
    const late = Promise.withResolvers<void>();
    spyOn(client, 'updateLocalized').mockImplementationOnce(async (input) => {
      const answer = await update(input);
      // Not before: the server's file locks wait on the clock.
      jest.useFakeTimers();
      return answer;
    });
    spyOn(client, 'getLocalized').mockImplementation(async (...asked) => {
      if (writes.length !== 1 || (asked[2]?.ownWrite !== undefined) !== merged) return read(...asked);
      await writtenElsewhere('Elsewhere');
      const answer = await read(...asked);
      handled.resolve();
      await late.promise;
      return answer;
    });

    edit();
    await act(async () => {
      pressSave();
      try {
        await handled.promise;
        jest.advanceTimersByTime(10_000);
      } finally {
        // As in data-entry-save.test.tsx: what is queued under fake time would be dropped with it.
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
      }
    });
    // Still open, so leaving the page now asks.
    expect(isOpenEditorDirty()).toBe(true);
    expect(writes).toEqual([200]);

    late.resolve();
    await waitFor(
      async () =>
        expect(await onDisk()).toEqual({ pageTitle: 'Before', block: undefined, root: { note: 'Elsewhere' } }),
      AFTER_PAUSE,
    );
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
  });

  test.each([
    ['a save', false],
    ['the question whether a merged save is still there', true],
  ])('says that the answer to %s is missing, until it comes and the save lost meanwhile is back', async (_, merged) => {
    await openPage();
    const stored = JSON.parse(await readFile(file, 'utf8'));
    // Another program writes the page from the copy it had before the change made here.
    const writtenElsewhere = (note: string) =>
      writeFile(file, JSON.stringify({ ...stored, content: { puckData: page('Before', { note }) } }));
    if (merged) await writtenElsewhere('Earlier');
    const client = getContentAPIClient();
    const read = client.getLocalized.bind(client);
    const late = Promise.withResolvers<void>();
    let overwritten = false;
    spyOn(client, 'getLocalized').mockImplementation(async (...asked) => {
      if (overwritten || writes.length !== 1 || (asked[2]?.ownWrite !== undefined) !== merged) return read(...asked);
      overwritten = true;
      await writtenElsewhere('Elsewhere');
      const answer = await read(...asked);
      await late.promise;
      return answer;
    });

    jest.useFakeTimers();
    try {
      edit();
      const sentAt = Date.now();
      pressSave();
      await act(() => passTimeUntil(() => overwritten && Date.now() >= sentAt + 4_500));
      expect(screen.queryByRole('alert') === null).toBe(true);
      await act(() => passTimeUntil(() => Date.now() >= sentAt + 10_000));
      expect(screen.getByRole('alert').textContent).toBe(
        "Still saving: the last save was sent, but the server hasn't answered yet. Conloca keeps waiting.",
      );
      expect(screen.getByRole('status', { name: 'Save status' }).textContent).toContain('Saving…');
      // Still open, so leaving the page now asks.
      expect(isOpenEditorDirty()).toBe(true);
      expect(writes).toEqual([200]);

      late.resolve();
      await act(() => passTimeUntil(() => !isOpenEditorDirty()));
      expect(screen.queryByRole('alert') === null).toBe(true);
    } finally {
      // As in data-entry-save.test.tsx: what is queued under fake time would be dropped with it.
      act(() => void jest.runOnlyPendingTimers());
      jest.useRealTimers();
    }
    expect(writes).toEqual([200, 200]);
    expect(await onDisk()).toEqual({ pageTitle: 'Before', block: undefined, root: { note: 'Elsewhere' } });
  });

  test('answers a change another program made itself, so that the editor is not loaded again', async () => {
    await openPage();
    expect(loadsAgain()).toBe(false);
    goBack();
    await waitFor(() => expect(isEditorOpen()).toBe(false));
    // The page list does not.
    expect(loadsAgain()).toBe(true);
  });

  test('says why the server refused a save, and Try again sends it once more', async () => {
    await openPage();
    refuse = () => Response.json({ error: { code: 'WRITE_ERROR', message: 'The disk is full' } }, { status: 500 });
    edit();
    pressSave();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByRole('alert').textContent).toContain('Not saved: ');
    expect(writes).toEqual([500]);
    expect(closeTab()).toBe(true);
    expect(writes).toEqual([500]);

    refuse = undefined;
    fireEvent.click(retry);
    await waitFor(() => expect(writes).toEqual([500, 200]));
    expect((await onDisk()).block).toBeUndefined();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' }) === null).toBe(true));
  });

  test('says that the server is not answering and that it keeps trying, until the page is saved', async () => {
    await openPage();
    stopped = true;
    edit();
    pressSave();
    const line = await screen.findByRole('alert');
    expect(line.textContent).toBe("Not saved: the server isn't answering. Conloca keeps trying.");
    // Still there after a second try that nobody asked for.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(screen.getByRole('alert') === line).toBe(true);

    stopped = false;
    await waitFor(() => expect(screen.queryByRole('alert') === null).toBe(true), { timeout: 6_000 });
    expect(writes).toEqual([200]);
    expect((await onDisk()).block).toBeUndefined();
    expect(isOpenEditorDirty()).toBe(false);
  });

  test('says that the server is not answering when it stopped after refusing a save', async () => {
    await openPage();
    refuse = () => Response.json({ error: { code: 'WRITE_ERROR', message: 'The disk is full' } }, { status: 500 });
    edit();
    pressSave();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    refuse = undefined;
    stopped = true;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("the server isn't answering"));
    stopped = false;
    await waitFor(() => expect(writes).toEqual([500, 200]), { timeout: 6_000 });
    expect((await onDisk()).block).toBeUndefined();
  });

  test('names the file it cannot write by its path in the project, and Try again saves it', async () => {
    await openPage();
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      await chmod(dirname(file), 0o555);
      edit();
      pressSave();
      await screen.findByRole('button', { name: 'Try again' });
      expect(screen.getByRole('alert').textContent).toBe(
        `Not saved: Conloca is not allowed to write ${relative(process.cwd(), file)}.Try again`,
      );
      // The server's log keeps all of it.
      expect(String(log.mock.calls.flat())).toContain(`EACCES: permission denied, open '${file}.tmp.`);
      expect((await onDisk()).block).toBe('Before');

      await chmod(dirname(file), 0o755);
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(writes).toEqual([500, 200]));
      expect((await onDisk()).block).toBeUndefined();
      await waitFor(() => expect(screen.queryByRole('alert') === null).toBe(true));
    } finally {
      await chmod(dirname(file), 0o755);
      log.mockRestore();
    }
  });

  test('sends what was typed in the last second while the browser asks about closing the tab', async () => {
    await openPage();
    edit();
    expect(closeTab()).toBe(true);
    await waitFor(() => expect(writes).toEqual([200]), { timeout: PUT_WRITER_DEBOUNCE_MS / 2 });
    expect((await onDisk()).block).toBeUndefined();
  });

  test('keeps the editor open with the text when the page was deleted', async () => {
    await openPage();
    await unlink(file);
    edit();
    pressSave();
    await screen.findByRole('button', { name: 'Try again' });
    expect(isEditorOpen()).toBe(true);
    expect(isOpenEditorDirty()).toBe(true);
  });

  test('leaving right after a change saves it and asks nothing', async () => {
    await openPage();
    edit();
    expect(closeTab()).toBe(true);
    goBack();
    await waitFor(() => expect(isEditorOpen()).toBe(false));
    expect((await onDisk()).block).toBeUndefined();
    expect(closeTab()).toBe(false);
  });

  test('leaving with an open choice asks, and Cancel keeps the editor and the choice', async () => {
    await openPage();
    await savedElsewhere('Elsewhere');
    edit();
    pressSave();
    await choice();
    goBack();
    const dialog = await screen.findByRole('dialog', { name: 'Save changes to Before?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
    expect(isEditorOpen()).toBe(true);
    await choice();
    expect((await onDisk()).block).toBe('Elsewhere');
  });
});

const heading = (title: string, name = 'a') => ({ type: 'Test', props: { id: name, title } });

/** A section whose slot holds `items`, with the blocks `beside` after it. */
const withSection = (items: Data['content'], beside: Data['content'] = []): Data => ({
  content: [{ type: 'Section', props: { id: 's', items } }, ...beside],
  root: { props: {} },
  zones: {},
});

async function readPage() {
  const entry = await files.getLocalized(id, 'en');
  const data = entry?.localized.content.puckData;
  if (!entry || !data) throw new Error('the page is not stored');
  return { etag: entry.localized.etag, data, lostWrite: false };
}

const writePage = (puckData: Data, etag: string) =>
  files.updateLocalized({ id, locale: 'en', etag, data: { content: { puckData } } });

/** A writer for the page as stored. Without the app: its canvas stand-in can move no block. */
async function openWriter() {
  const initial = await readPage();
  return createPutWriter({
    initial,
    read: readPage,
    prepare: (data) => data,
    goneMessage: '',
    async write(puckData, etag) {
      const saved = await writePage(puckData, etag);
      return saved.success && saved.etag ? { kind: 'landed', etag: saved.etag, merged: false } : { kind: 'stale' };
    },
  });
}

test.each([
  ['theirs', 'Theirs'],
  [{ kind: 'value', value: 'Both' }, 'Both'],
] as const)('the choice %p for a block also moved elsewhere ends in the file', async (picked, title) => {
  await writePage(withSection([], [heading('Base')]), (await readPage()).etag);
  const writer = await openWriter();
  writer.change(withSection([], [heading('Mine')]), true);
  expect(await writePage(withSection([heading('Theirs')]), (await readPage()).etag)).toMatchObject({ success: true });
  expect(await writer.flush()).toBe(false);
  const [open] = writer.state().conflicts;
  writer.resolve(open?.anchor ?? '', picked);
  expect(await writer.flush()).toBe(true);
  writer.dispose();
  const { content } = JSON.parse(await readFile(file, 'utf8'));
  expect(content.puckData.content).toEqual(withSection([heading(title)]).content);
});

test('the second choice for a field ends in the file while a question about a moved block is open', async () => {
  await writePage(withSection([], [heading('Base'), heading('Base', 'b')]), (await readPage()).etag);
  const writer = await openWriter();
  const otherTabSaves = async (a: string, b: string) => {
    await writePage(withSection([], [heading(a), heading(b, 'b')]), (await readPage()).etag);
    writer.observe((await readPage()).etag);
    await waitFor(() => expect(writer.state().conflicts).toContainEqual(expect.objectContaining({ theirs: a })));
  };
  const pick = (picked: Parameters<typeof writer.resolve>[1], field: string) => {
    const question = writer.state().conflicts.find(({ anchor }) => anchor.endsWith(`[id=${field}].props.title`));
    writer.resolve(question?.anchor ?? '', picked);
    writer.take();
  };
  writer.change(withSection([heading('Mine', 'b')], [heading('Mine')]), true);
  await otherTabSaves('Theirs', 'Theirs');
  pick({ kind: 'value', value: 'Both' }, 'a');
  await otherTabSaves('Theirs again', 'Theirs');
  pick('theirs', 'a');
  pick('mine', 'b');
  expect(await writer.flush()).toBe(true);
  writer.dispose();
  const { content } = JSON.parse(await readFile(file, 'utf8'));
  expect(content.puckData.content).toEqual(withSection([heading('Mine', 'b')], [heading('Theirs again')]).content);
});

test.each([
  ['another block', 'Base', 'Typed'],
  ['the moved block', 'Typed', 'Base'],
])('typing in %s ends in the file with the sections regrouped in another tab', async (_where, a, b) => {
  const beside = (title: string) => heading(title, 'b');
  await writePage(withSection([heading('Base')], [beside('Base')]), (await readPage()).etag);
  const writer = await openWriter();
  writer.change(withSection([heading(a)], [beside(b)]), true);
  const regrouped = (title: string, other: string): Data => ({
    ...withSection([]),
    content: [{ type: 'Section', props: { id: 'n', items: [heading(title)] } }, beside(other)],
  });
  expect(await writePage(regrouped('Base', 'Base'), (await readPage()).etag)).toMatchObject({ success: true });
  expect(await writer.flush()).toBe(true);
  writer.dispose();
  const { content } = JSON.parse(await readFile(file, 'utf8'));
  expect(content.puckData.content).toEqual(regrouped(a, b).content);
});

test('the blocks two tabs moved out of the same section are both in the file', async () => {
  const [a, x, b] = [heading('Mine'), heading('Theirs', 'x'), heading('Beside', 'b')];
  const regrouped = (...sections: [id: string, inside: typeof a][]): Data => ({
    ...withSection([]),
    content: [...sections.map(([n, inside]) => ({ type: 'Section', props: { id: n, items: [inside] } })), b],
  });
  await writePage(withSection([a, x], [b]), (await readPage()).etag);
  const writer = await openWriter();
  writer.change(regrouped(['n1', a]), true);
  expect(await writePage(regrouped(['n2', x]), (await readPage()).etag)).toMatchObject({ success: true });
  // The editor reads that version before it saves, so it merges the two itself.
  writer.observe((await readPage()).etag);
  expect(await writer.flush()).toBe(true);
  writer.dispose();
  const { content } = JSON.parse(await readFile(file, 'utf8'));
  expect(content.puckData.content).toEqual(regrouped(['n1', a], ['n2', x]).content);
});

test.each([{ hosted: true }, { hideEditorSave: true }])(
  'a page opened with %p is saved only when told',
  async (config) => {
    await openPage(config);
    expect(screen.queryByRole('button', { name: 'Save' }) !== null).toBe(!('hideEditorSave' in config));
    edit();
    expect(closeTab()).toBe(true);
    expect(writes).toEqual([]);
    await act(() => flushOpenEditor());
    expect(writes).toEqual([200]);
  },
);
