/// <reference lib="dom" />
/**
 * Another program changes the file of a text page or a fragment that is open in the local editor. The whole app runs
 * here over the real client, router and files, so what a test expects of a save is read from the file.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { $getRoot, getNearestEditorFromDOMNode } from 'lexical';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { isOpenEditorDirty } from '../src/editor-flush.js';
import { setMdxComponents } from '../src/mdx-components.js';
import { setSiteRender } from '../src/site-render.js';
import { configureUI } from '../src/ui-config.js';

const TEXT = { theirs: 'Their paragraph', mine: 'My paragraph' };

let dir: string;
let files: FileSystemContentAPI;
let file: string;
/** The status of each write the editor sent. */
let writes: number[];
/** While set, the read after a write waits for it. */
let readGate: Promise<void> | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'text-changed-elsewhere-'));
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
});

afterEach(async () => {
  cleanup();
  configureUI({});
  setMdxComponents([]);
  setSiteRender({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

const source = ({ theirs, mine }: typeof TEXT, middle: string) => `${theirs}\n\n${middle}\n\n${mine}\n`;

type Kind = 'page' | 'fragment';

/** Opens a stored text of `kind` in the app, with `middle` between its two paragraphs. */
async function open(kind: Kind, middle = 'Middle') {
  const entry =
    kind === 'page'
      ? ({ kind, site: 'default', collection: 'pages', type: 'mdx' } as const)
      : ({ kind, collection: 'fragments', type: 'mdx', name: 'footer' } as const);
  const { id } = await files.createContent({
    ...entry,
    locales: {
      en: {
        ...(kind === 'page' && { pathname: '/guide' }),
        meta: { title: 'Before' },
        content: { mdx: source(TEXT, middle) },
      },
    },
  });
  if (!id) throw new Error('the entry was not created');
  file = join(dir, 'content', kind === 'page' ? 'default/pages/guide.en.mdx' : 'fragments/fragments/footer.en.mdx');
  const routes = createContentAPIRouter(files);
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    const write = init?.method === 'PUT';
    if (!write && pathname.startsWith('/__cms/api/content/')) await readGate;
    const response = await routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
    if (write) writes.push(response.status);
    return response;
  };
  configureUI({
    contentClient: new ContentAPIClient({
      baseUrl: '/__cms/api',
      fetch: Object.assign(transport, { preconnect() {} }),
    }),
    apiBaseUrl: '/__cms/api',
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: { initialPath: `/${kind}s/${id}`, onNavigate: () => {}, subscribe: () => () => {} },
  });
  render(<CmsSpaApp />);
  await waitFor(() => expect(paragraphs()).toEqual(expect.arrayContaining(Object.values(TEXT))));
}

const editable = () => document.querySelector<HTMLElement>('[contenteditable="true"]');
const paragraphs = () => [...(editable()?.querySelectorAll('p') ?? [])].map((paragraph) => paragraph.textContent);
const shows = ({ theirs, mine }: typeof TEXT) => waitFor(() => expect(paragraphs()).toEqual([theirs, 'Middle', mine]));

/** Makes `text` the last paragraph, as typing over it does. */
function type(text: string) {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no text editor is open');
  act(() => editor.update(() => void $getRoot().getAllTextNodes().at(-1)?.setTextContent(text), { discrete: true }));
}

/** Puts the caret in the table cell that shows `shown`, once it is there. */
async function enterCell(shown: string) {
  const cell = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('td [contenteditable="true"]')].find(
      (editor) => editor.textContent === shown,
    );
    if (!found) throw new Error(`no cell shows ${shown}`);
    return found;
  });
  act(() => cell.focus());
  return cell;
}

/** Types `text` over the cell that shows `shown`, the caret staying in it. */
async function typeInCell(shown: string, text: string) {
  const cell = await enterCell(shown);
  const editor = getNearestEditorFromDOMNode(cell);
  act(() => editor?.update(() => void $getRoot().getAllTextNodes().at(-1)?.setTextContent(text), { discrete: true }));
  expect(cell.contains(document.activeElement)).toBe(true);
}

/** Types `text` in the side panel's Title field of the component in the text, without leaving the field. */
async function typeInPanel(text: string) {
  const block = await waitFor(() => {
    const found = document.querySelector('[data-mdx-block="Note"]');
    if (!found) throw new Error('the component is not there');
    return found;
  });
  fireEvent.mouseDown(block);
  fireEvent.click(block);
  const field = await screen.findByRole('textbox', { name: 'Title' });
  act(() => field.focus());
  fireEvent.change(field, { target: { value: text } });
}

/** Types `text` in the filename field above the code block, the caret staying in it. */
async function typeFilename(text: string) {
  const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Code block filename' });
  act(() => field.focus());
  fireEvent.change(field, { target: { value: text } });
}

/** Opens the link dialog at the end of the text and types `address` in it, without confirming it. */
async function typeInLinkDialog(address: string) {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no text editor is open');
  act(() => {
    root.focus();
    editor.update(() => void $getRoot().getAllTextNodes().at(-1)?.selectEnd(), { discrete: true });
  });
  fireEvent.click(screen.getByRole('button', { name: /^create link/i }));
  await waitFor(() => expect(linkAddress() === null).toBe(false));
  fireEvent.input(linkAddress() ?? document, { target: { value: address } });
}

const linkAddress = () => document.querySelector<HTMLInputElement>('form input[name="url"]');

const save = () => fireEvent.click(screen.getByRole('button', { name: /^Save( edits)?$/ }));

/**
 * Until the running save ended. Save is disabled meanwhile, so a click then does nothing, and the text being saved
 * still counts as unsaved. Only the status says so: the button keeps its name.
 */
const saveEnded = () => waitFor(() => expect(screen.queryByText(/^Saving/) === null).toBe(true));

/** The two paragraphs in the file. */
async function onDisk() {
  const body = (await readFile(file, 'utf8')).replace(/^---\n[\s\S]*?\n---\n/, '');
  const [theirs, , mine] = body.trim().split('\n\n');
  return { theirs, mine };
}

/**
 * Another program changes the file. Answers whether the editor would load again for it, as the dev server tells it of
 * one: that asks the browser's question, and drops what is not saved. An editor that stays reads its content again.
 */
async function changedElsewhere(change: () => Promise<void>) {
  await change();
  // As the dev server's file watcher does.
  await files.reindex([file], { handleDeletions: true });
  const loadsAgain = window.dispatchEvent(new Event('conloca:changed-elsewhere', { cancelable: true }));
  if (!loadsAgain) {
    const { __QUERY_CLIENT__: client } = window;
    await act(async () => {
      await client?.invalidateQueries({ queryKey: ['content'] });
      // The query client tells the editor of the new version a timer tick later.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return loadsAgain;
}

const written = (from: string, to: string) =>
  changedElsewhere(async () => writeFile(file, (await readFile(file, 'utf8')).replace(from, to)));

const notice = (kind: Kind) => screen.queryByText(new RegExp(`^This ${kind} changed elsewhere`));

describe.each(['page', 'fragment'] as const)('a text %s open while another program changes its file', (kind) => {
  test('stays with its unsaved text and says so; a save stores both changes, and the editor shows both', async () => {
    await open(kind);
    expect(notice(kind)).toBeNull();
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await shows({ ...TEXT, mine: 'Mine' });
    expect(notice(kind)).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();

    save();
    await shows({ theirs: 'Elsewhere', mine: 'Mine' });
    expect(writes).toEqual([200]);
    expect(await onDisk()).toEqual({ theirs: 'Elsewhere', mine: 'Mine' });
    expect(notice(kind)).toBeNull();
    expect(isOpenEditorDirty()).toBe(false);

    type('Mine again');
    save();
    await waitFor(() => expect(writes).toEqual([200, 200]));
    expect(await onDisk()).toEqual({ theirs: 'Elsewhere', mine: 'Mine again' });
  });

  test('asks at the save when both changed the same paragraph, and writes nothing before the answer', async () => {
    await open(kind);
    type('Mine');
    expect(await written(TEXT.mine, 'Elsewhere')).toBe(false);
    await shows({ ...TEXT, mine: 'Mine' });

    save();
    const dialog = await screen.findByRole('dialog', { name: /changed while you were editing/ });
    expect(await onDisk()).toEqual({ ...TEXT, mine: 'Elsewhere' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(writes).toEqual([412, 200]));
    await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
    expect(await onDisk()).toEqual({ ...TEXT, mine: 'Mine' });
    await shows({ ...TEXT, mine: 'Mine' });
    expect(notice(kind)).toBeNull();
  });

  test('keeps what is typed while a save stores both, and shows both after the next save', async () => {
    await open(kind);
    type('Mine');
    await written(TEXT.theirs, 'Elsewhere');
    const { promise, resolve } = Promise.withResolvers<void>();
    readGate = promise;
    save();
    await waitFor(() => expect(writes).toEqual([200]));
    type('Mine again');
    readGate = undefined;
    resolve();
    await saveEnded();
    await shows({ ...TEXT, mine: 'Mine again' });

    save();
    await shows({ theirs: 'Elsewhere', mine: 'Mine again' });
    expect(await onDisk()).toEqual({ theirs: 'Elsewhere', mine: 'Mine again' });
  });

  test('loads again when nothing was typed, and shows the file once the typed text is taken back', async () => {
    await open(kind);
    expect(await written(TEXT.theirs, TEXT.theirs)).toBe(true);
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    type(TEXT.mine);
    await shows({ ...TEXT, theirs: 'Elsewhere' });
    expect(notice(kind)).toBeNull();
    expect(isOpenEditorDirty()).toBe(false);
    expect(writes).toEqual([]);
  });

  test('keeps the unsaved text while the file is gone, and stores both changes once it is back', async () => {
    await open(kind);
    type('Mine');
    const before = await readFile(file, 'utf8');
    expect(await changedElsewhere(() => unlink(file))).toBe(false);
    await shows({ ...TEXT, mine: 'Mine' });
    expect(await changedElsewhere(() => writeFile(file, before.replace(TEXT.theirs, 'Elsewhere')))).toBe(false);
    save();
    await shows({ theirs: 'Elsewhere', mine: 'Mine' });
    expect(await onDisk()).toEqual({ theirs: 'Elsewhere', mine: 'Mine' });
  });
});

const TABLE = '| Head | Other |\n| ---- | ----- |\n| Cell | Old |';

describe.each(['page', 'fragment'] as const)('a table cell of a text %s, the caret still in it', (kind) => {
  test('is saved by the shortcut with what another program wrote', async () => {
    await open(kind, TABLE);
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await typeInCell('Old', 'Typed');
    fireEvent.keyDown(document.activeElement ?? document, { key: 's', metaKey: true });
    await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
    await enterCell('Typed');
    const stored = await readFile(file, 'utf8');
    for (const text of ['Elsewhere', 'Typed', 'Mine']) expect(stored).toContain(text);
    expect(isOpenEditorDirty()).toBe(false);
  });

  test('is unsaved text of its own: the editor stays, says so, and a save stores both', async () => {
    await open(kind, TABLE);
    await typeInCell('Old', 'Typed');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    expect(notice(kind)).not.toBeNull();
    expect(isOpenEditorDirty()).toBe(true);
    await enterCell('Typed');

    save();
    await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
    await enterCell('Typed');
    expect(await readFile(file, 'utf8')).toMatch(/Elsewhere[\s\S]*Typed/);
  });

  test('changes nothing while nothing is typed in it', async () => {
    await open(kind, TABLE);
    await enterCell('Old');
    expect(isOpenEditorDirty()).toBe(false);
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(true);
  });
});

describe.each(['page', 'fragment'] as const)('a side-panel field of a text %s, the caret still in it', (kind) => {
  beforeEach(() => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Note: () => <hr /> } }) });
    setMdxComponents([{ name: 'Note', kind: 'flow', props: [{ name: 'title', label: 'Title', type: 'string' }] }]);
  });

  test('holds unsaved text: the editor stays, says so, and a save stores both', async () => {
    await open(kind, '<Note title="Old" />');
    await typeInPanel('Typed');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await waitFor(() => expect(notice(kind)).not.toBeNull());

    save();
    await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
    expect(await readFile(file, 'utf8')).toMatch(/Elsewhere[\s\S]*title="Typed"/);
  });

  test('keeps what is typed in it while a save stores both changes', async () => {
    await open(kind, '<Note title="Old" />');
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    const { promise, resolve } = Promise.withResolvers<void>();
    readGate = promise;
    save();
    await waitFor(() => expect(writes).toEqual([200]));
    await typeInPanel('Typed');
    readGate = undefined;
    resolve();
    await saveEnded();
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));

    save();
    await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
    const stored = await readFile(file, 'utf8');
    for (const text of ['Elsewhere', 'title="Typed"', 'Mine']) expect(stored).toContain(text);
  });
});

const CODE = '```ts\nconst a = 1;\n```';

describe.each(['page', 'fragment'] as const)(
  'the filename above a code block of a text %s, the caret in it',
  (kind) => {
    test('stays, unsaved, when the shortcut stores what another program wrote, and the next save stores it', async () => {
      await open(kind, CODE);
      type('Mine');
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
      await typeFilename('app.ts');
      fireEvent.keyDown(document.activeElement ?? document, { key: 's', metaKey: true });
      await waitFor(() => expect(writes).toEqual([200]));
      await saveEnded();
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Code block filename' }).value).toBe('app.ts');
      expect(isOpenEditorDirty()).toBe(true);

      save();
      await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
      const stored = await readFile(file, 'utf8');
      for (const text of ['Elsewhere', '```ts title="app.ts"\nconst a = 1;\n```', 'Mine'])
        expect(stored).toContain(text);
      expect(isOpenEditorDirty()).toBe(false);
    });

    test('is unsaved text of its own: the editor stays, says so, and a save stores both', async () => {
      await open(kind, CODE);
      await typeFilename('app.ts');
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
      await waitFor(() => expect(notice(kind)).not.toBeNull());

      save();
      await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
      expect(await readFile(file, 'utf8')).toMatch(/Elsewhere[\s\S]*title="app\.ts"/);
    });

    test.each([
      ['nothing is typed in it', ''],
      ['what was typed is taken back', 'app.ts'],
    ])('changes nothing while %s', async (_, typed) => {
      await open(kind, CODE);
      await typeFilename(typed);
      await typeFilename('');
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(true);
      expect(isOpenEditorDirty()).toBe(false);
    });
  },
);

describe.each(['page', 'fragment'] as const)('a link address not confirmed yet in a text %s', (kind) => {
  test('stays when the shortcut stores what another program wrote, and is stored once confirmed', async () => {
    await open(kind);
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await typeInLinkDialog('https://example.com/');
    fireEvent.keyDown(document.activeElement ?? document, { key: 's', metaKey: true });
    await waitFor(() => expect(writes).toEqual([200]));
    await saveEnded();
    expect(linkAddress()?.value).toBe('https://example.com/');

    fireEvent.submit(linkAddress()?.form ?? document);
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    save();
    await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
    const stored = await readFile(file, 'utf8');
    for (const text of ['Elsewhere', 'Mine[https://example.com/](https://example.com/)'])
      expect(stored).toContain(text);
  });

  test('keeps the editor open when it is all that is typed', async () => {
    await open(kind);
    await typeInLinkDialog('https://example.com/');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    expect(linkAddress()?.value).toBe('https://example.com/');
  });
});

test('unsaved Page settings of a text page stay too, and the page shows the file once they are saved', async () => {
  await open('page');
  fireEvent.click(screen.getByRole('button', { name: 'Page settings' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: 'My title' } });
  expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
  expect(within(dialog).getByLabelText<HTMLInputElement>(/^Title/).value).toBe('My title');

  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
  await shows({ ...TEXT, theirs: 'Elsewhere' });
  expect(await readFile(file, 'utf8')).toMatch(/title: My title[\s\S]*Elsewhere/);
});
