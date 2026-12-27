/// <reference lib="dom" />
/**
 * A text page or a fragment open in the local editor: another program changes its file, and the shortcut saves it with
 * the caret in one of its fields. The whole app runs here over the real client, router and files, so what a test
 * expects of a save is read from the file.
 */
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EditorView } from '@codemirror/view';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  getNearestEditorFromDOMNode,
  UNDO_COMMAND,
} from 'lexical';
import type { ReactNode } from 'react';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import * as mdxEditor from '../src/components/editor/mdx-editor-bundle.js';
import { isOpenEditorDirty } from '../src/editor-flush.js';
import { setMdxComponents } from '../src/mdx-components.js';
import { setSiteRender } from '../src/site-render.js';
import { configureUI } from '../src/ui-config.js';
import { pressOption } from './test-utils.js';

const TEXT = { theirs: 'Their paragraph', mine: 'My paragraph' };

let dir: string;
let files: FileSystemContentAPI;
let file: string;
/** The status of each write the editor sent. */
let writes: number[];
/** While set, the read after a write waits for it. */
let readGate: Promise<void> | undefined;
/** While set, a write waits for it before it reaches the server. */
let writeGate: Promise<void> | undefined;
/** While set, an answer the server gave to a read waits for it on its way to the editor. */
let answerGate: Promise<void> | undefined;
/** How many answers waited. */
let heldAnswers: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'text-changed-elsewhere-'));
  await mkdir(join(dir, 'locks'));
  await mkdir(join(dir, 'content'));
  await mkdir(join(dir, 'docs'));
  await writeFile(
    join(dir, 'content', 'sites.json'),
    JSON.stringify({
      sites: { default: { locales: ['en', 'ka'], defaultLocale: 'en', mdxPages: join(dir, 'docs') } },
      globalLocales: ['en', 'ka'],
    }),
  );
  files = await store();
  writes = [];
  readGate = undefined;
  writeGate = undefined;
  answerGate = undefined;
  heldAnswers = 0;
});

afterEach(async () => {
  cleanup();
  mock.restore();
  configureUI({});
  setMdxComponents([]);
  setSiteRender({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

const source = ({ theirs, mine }: typeof TEXT, middle: string) => `${theirs}\n\n${middle}\n\n${mine}\n`;

const store = () =>
  FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async () => undefined,
  });

/** `docs` is a documentation page: its components mount their text otherwise than a page's own. */
type Kind = 'page' | 'fragment' | 'docs';
const FILES = {
  page: 'content/default/pages/guide.en.mdx',
  fragment: 'content/fragments/fragments/footer.en.mdx',
  docs: 'docs/guide.mdx',
};

/** Opens a stored text of `kind` in the app: `middle` between its two paragraphs, or the text `mdx`. */
async function open(kind: Kind, middle = 'Middle', mdx = source(TEXT, middle)) {
  const path = kind === 'fragment' ? 'fragments' : 'pages';
  const entry =
    kind === 'fragment'
      ? ({ kind, collection: path, type: 'mdx', name: 'footer' } as const)
      : ({
          kind: 'page',
          site: 'default',
          collection: path,
          type: 'mdx',
          mdxPageSource: kind === 'docs' ? 'external' : 'native',
        } as const);
  const { id } = await files.createContent({
    ...entry,
    locales: {
      en: {
        ...(kind !== 'fragment' && { pathname: '/guide' }),
        meta: { title: 'Before' },
        content: { mdx },
      },
    },
  });
  if (!id) throw new Error('the entry was not created');
  file = join(dir, FILES[kind]);
  const routes = createContentAPIRouter(files);
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    const write = init?.method === 'PUT';
    if (!write && pathname.startsWith('/__cms/api/content/')) await readGate;
    if (write) await writeGate;
    const response = await routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
    if (!write && answerGate) {
      heldAnswers++;
      await answerGate;
    }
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
    memoryRouter: { initialPath: `/${path}/${id}`, onNavigate: () => {}, subscribe: () => () => {} },
  });
  render(<CmsSpaApp />);
  await waitFor(() => {
    expect(editable() === null).toBe(false);
    for (const text of Object.values(TEXT)) if (mdx.includes(text)) expect(paragraphs()).toContain(text);
  });
}

const editable = () => document.querySelector<HTMLElement>('[contenteditable="true"]');
const paragraphs = () => [...(editable()?.querySelectorAll('p') ?? [])].map((paragraph) => paragraph.textContent);
const items = () => [...(editable()?.querySelectorAll('li') ?? [])];
const shows = ({ theirs, mine }: typeof TEXT) => waitFor(() => expect(paragraphs()).toEqual([theirs, 'Middle', mine]));

/** Makes `text` the last paragraph, as typing over it does. */
function type(text: string) {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no text editor is open');
  act(() => editor.update(() => void $getRoot().getAllTextNodes().at(-1)?.setTextContent(text), { discrete: true }));
}

/** Takes back the last change to the text, as Undo does. */
function undo() {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  act(() => void editor?.dispatchCommand(UNDO_COMMAND, undefined));
}

/** Types `text` over the text node that shows `shown`. */
function retype(shown: string, text: string) {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no text editor is open');
  const write = () =>
    $getRoot()
      .getAllTextNodes()
      .find((node) => node.getTextContent() === shown)
      ?.setTextContent(text);
  act(() => editor.update(() => void write(), { discrete: true }));
}

/** Moves the first item of the list in the text to its end. */
function moveFirstItemLast() {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no text editor is open');
  act(() =>
    editor.update(
      () => {
        const list = $getRoot()
          .getChildren()
          .find((node) => node.getType() === 'list');
        const item = $isElementNode(list) && list.getFirstChild();
        if (!item) throw new Error('there is no list');
        list.append(item);
      },
      { discrete: true },
    ),
  );
}

/** Makes the paragraphs `texts` the whole text, as an author who types, adds and deletes some does. */
function typeParagraphs(texts: string[]) {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no text editor is open');
  const write = () =>
    void $getRoot()
      .clear()
      .append(...texts.map((text) => $createParagraphNode().append($createTextNode(text))));
  act(() => editor.update(write, { discrete: true }));
}

/** Puts the caret in the table cell that shows `shown`, once it is there. */
async function enterCell(shown: string, tag = 'td') {
  const cell = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(`${tag} [contenteditable="true"]`)].find(
      (editor) => editor.textContent === shown,
    );
    if (!found) throw new Error(`no cell shows ${shown}`);
    return found;
  });
  act(() => cell.focus());
  return cell;
}

/** Types `text` over the cell that shows `shown`, the caret staying in it. */
async function typeInCell(shown: string, text: string, tag = 'td') {
  const cell = await enterCell(shown, tag);
  const editor = getNearestEditorFromDOMNode(cell);
  act(() => editor?.update(() => void $getRoot().getAllTextNodes().at(-1)?.setTextContent(text), { discrete: true }));
  expect(cell.contains(document.activeElement)).toBe(true);
}

/** Types `text` in the side panel's `label` field of the component in the text, without leaving the field. */
async function typeInPanel(text: string, label = 'Title') {
  const block = await waitFor(() => {
    const found = document.querySelector('[data-mdx-block="Note"]');
    if (!found) throw new Error('the component is not there');
    return found;
  });
  fireEvent.mouseDown(block);
  fireEvent.click(block);
  const field = await screen.findByLabelText(label);
  act(() => field.focus());
  fireEvent.input(field, { target: { value: text } });
}

/** Types `text` in the filename field above the code block, the caret staying in it. */
async function typeFilename(text: string) {
  const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Code block filename' });
  act(() => field.focus());
  fireEvent.input(field, { target: { value: text } });
}

/** Types `text` over the code of the code block, the caret staying in it. */
async function typeCode(text: string) {
  const content = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('.cm-content');
    if (!found) throw new Error('the code block is not there');
    return found;
  });
  const code = EditorView.findFromDOM(content);
  // The text has it a microtask later, before the next key a browser hands over.
  await act(async () => {
    content.focus();
    code?.dispatch({ changes: { from: 0, to: code.state.doc.length, insert: text } });
  });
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

/** Types `text` over `shown` in the site's own rendering of a component, the caret staying in it. */
async function typeInPlace(shown: string, text: string) {
  const field = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[data-conloca-prop], [data-conloca-listitem]')].find(
      (element) => element.textContent?.trim() === shown,
    );
    if (!found) throw new Error(`nothing to type in shows ${shown}`);
    return found;
  });
  act(() => field.focus());
  field.textContent = text;
  fireEvent.input(field);
  expect(document.activeElement).toBe(field);
}

const linkAddress = () => document.querySelector<HTMLInputElement>('form input[name="url"]');

const saveButton = () => screen.getByRole('button', { name: /^Save( edits)?$/ });
const save = () => fireEvent.click(saveButton());

/**
 * Until the editor shows that something is unsaved, or that nothing is: Save can be pressed, or not. What a field holds
 * reaches the editor a timer tick after the key, so right after it the editor still answers for the text before.
 */
const showsUnsaved = (unsaved: boolean) =>
  waitFor(() => expect(saveButton().getAttribute('aria-disabled') !== 'true').toBe(unsaved));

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

/** Another program changes the file, and the dev server's file watcher sees it. */
async function changeFile(change: () => Promise<void>) {
  await change();
  await files.reindex([file], { handleDeletions: true });
}

/**
 * The dev server tells the editor of the change, at once as this is called. Answers whether the editor would load again
 * for it: that asks the browser's question, and drops what is not saved. An editor that stays reads its content again.
 */
async function tellEditor() {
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

async function changedElsewhere(change: () => Promise<void>) {
  await changeFile(change);
  return tellEditor();
}

const write = async (from: string, to: string) => {
  const text = await readFile(file, 'utf8');
  expect(text).toContain(from);
  await writeFile(file, text.replace(from, to));
};
const written = (from: string, to: string) => changedElsewhere(() => write(from, to));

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

  test.each([
    ['deleted', () => type(TEXT.mine)],
    ['undone', undo],
  ])('loads again when nothing was typed, and shows the file once the typed text is %s', async (_, takeBack) => {
    await open(kind);
    expect(await written(TEXT.theirs, TEXT.theirs)).toBe(true);
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    takeBack();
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

/** The text in the file, without its front matter. */
const bodyOnDisk = async () => (await readFile(file, 'utf8')).replace(/^---\n[\s\S]*?\n---\n+/, '');

describe.each(['page', 'fragment'] as const)('text of a %s that the editor writes in a form of its own', (kind) => {
  test.each([
    ['a table', '| Head | Other |\n|---|:-:|\n| Longer cell | Old |'],
    ['a list', '* One\n* Old\n    * Nested'],
    ['an ordered list', '1) One\n1) Old'],
    ['a heading', 'Old\n==='],
    ['emphasis', '_One_ and __Old__\nover two lines'],
    ['a code block', '~~~ts\nconst Old = 1;\n~~~'],
  ])('is not the change of an author who typed elsewhere: %s changed by another program', async (_, middle) => {
    await open(kind, middle);
    type('Mine');
    expect(await written('Old', 'New')).toBe(false);
    save();
    await waitFor(() => expect(writes).toEqual([200]));
    await waitFor(() => expect(notice(kind)).toBeNull());
    expect(await bodyOnDisk()).toBe(source({ ...TEXT, mine: 'Mine' }, middle.replace('Old', 'New')));
    expect(isOpenEditorDirty()).toBe(false);
    await waitFor(() => expect(editable()?.textContent).toContain('New'));

    // The next save starts from what the first one stored.
    type('Mine again');
    expect(await written('New', 'Newer')).toBe(false);
    save();
    await waitFor(() => expect(writes).toEqual([200, 200]));
    expect(await bodyOnDisk()).toBe(source({ ...TEXT, mine: 'Mine again' }, middle.replace('Old', 'Newer')));
  });

  test('is asked about where the author changed it too, and overwriting replaces their version, as it says', async () => {
    await open(kind, '| Head | Other |\n|---|---|\n| Cell | Old |\n\n* One\n* Two');
    await typeInCell('Old', 'Typed');
    await written(TEXT.theirs, 'Elsewhere');
    await written('Old', 'New');
    await written('* Two', '* Two\n* Three');
    save();
    const dialog = await screen.findByRole('dialog', { name: `This ${kind} changed while you were editing` });
    expect(dialog.textContent).toContain('Overwrite theirs replaces their changes with yours.');
    expect(dialog.textContent).not.toContain('their other changes stay');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(writes).toEqual([412, 200]));
    await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
    const table = '| Head | Other |\n| ---- | ----- |\n| Cell | Typed |';
    const shown = source(TEXT, `${table}\n\n* One\n* Two`);
    expect(await bodyOnDisk()).toBe(shown);
    expect(notice(kind)).toBeNull();
    expect(isOpenEditorDirty()).toBe(false);

    type('Mine');
    save();
    await waitFor(() => expect(writes).toEqual([412, 200, 200]));
    expect(await bodyOnDisk()).toBe(shown.replace(TEXT.mine, 'Mine'));
  });

  test('is overwritten with what the author saved before too, where another program had put the old text back', async () => {
    const table = '| Head | Other |\n|---|---|\n| Cell | Old |';
    await open(kind, table);
    const before = await readFile(file, 'utf8');
    type('Mine');
    save();
    await waitFor(() => expect(writes).toEqual([200]));
    await saveEnded();
    await typeInCell('Old', 'Typed');
    await changedElsewhere(() => writeFile(file, before.replace(TEXT.theirs, 'Elsewhere')));
    save();
    const dialog = await screen.findByRole('dialog', { name: `This ${kind} changed while you were editing` });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(writes).toEqual([200, 412, 200]));
    const typed = '| Head | Other |\n| ---- | ----- |\n| Cell | Typed |';
    expect(await bodyOnDisk()).toBe(source({ theirs: 'Elsewhere', mine: 'Mine' }, typed));
  });

  test('keeps the caret and the undo steps over a change to the front matter alone', async () => {
    await open(kind, '| Head | Other |\n|---|---|\n| Cell | Old |');
    const before = editable();
    type('Mine');
    save();
    await waitFor(() => expect(writes).toEqual([200]));
    await saveEnded();
    await typeInCell('Old', 'Typed');
    await written('title: Before', 'title: After');
    expect(editable() === before).toBe(true);
    save();
    await waitFor(() => expect(writes).toEqual([200, 200]));
    await saveEnded();
    expect(await readFile(file, 'utf8')).toMatch(/title: After[\s\S]*Typed[\s\S]*Mine/);
    expect(editable() === before).toBe(true);
  });
});

/** Presses Save, which asks, and overwrites. Answers whether the window says that their other changes stay. */
async function overwrite(kind: Kind) {
  const before = writes.length;
  save();
  const dialog = await screen.findByRole('dialog', { name: `This ${kind} changed while you were editing` });
  const keeps = dialog.textContent.includes('their other changes stay');
  expect(dialog.textContent.includes('Overwrite theirs replaces their changes with yours.')).toBe(!keeps);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
  await waitFor(() => expect(writes.slice(before)).toEqual([412, 200]));
  await waitFor(() => expect(screen.queryByRole('dialog') === null).toBe(true));
  return keeps;
}

const markdown = (texts: string[]) => `${texts.join('\n\n')}\n`;
const editorTable = (cell: string) => `| Head | Other |\n| ---- | ----- |\n| Cell | ${cell} |`;

async function typeAndSave(texts: string[]) {
  const before = writes.length;
  typeParagraphs(texts);
  save();
  await waitFor(() => expect(writes.slice(before)).toEqual([200]));
  await saveEnded();
  expect(await bodyOnDisk()).toBe(markdown(texts));
}

describe.each(['page', 'fragment'] as const)('"Overwrite theirs" in a text %s', (kind) => {
  const [first, second] = ['The first text', 'Another second one'];
  const mine = `${first} of mine`;
  const typedOn = `${mine}, typed on`;
  const [firstTheirs, secondTheirs] = [`${first} of theirs`, `${second} of theirs`];

  test.each<{
    name: string;
    opened: string[];
    saves: string[][];
    shown: string[];
    theirs: string[];
    file: string[];
    /** The window says that it replaces their whole version. */
    whole?: boolean;
  }>([
    {
      name: 'stores the opened wording an author went back to after a save',
      opened: [first, second],
      saves: [[mine, second]],
      shown: [first, second],
      theirs: [firstTheirs, secondTheirs],
      file: [first, secondTheirs],
    },
    {
      name: 'stores the opened wording an author went back to after two saves',
      opened: [first, second],
      saves: [
        [mine, second],
        [typedOn, second],
      ],
      shown: [first, second],
      theirs: [firstTheirs, second, 'Added'],
      file: [first, second, 'Added'],
    },
    {
      name: 'replaces a paragraph that was added, saved and typed on',
      opened: [second],
      saves: [[second, mine]],
      shown: [second, typedOn],
      theirs: [second, firstTheirs],
      file: [second, typedOn],
    },
    {
      name: 'replaces only the clash in a text that was empty when it was opened',
      opened: [],
      saves: [[first, second]],
      shown: [mine, second],
      theirs: [firstTheirs, secondTheirs],
      file: [mine, secondTheirs],
    },
    {
      name: 'keeps a paragraph they added to a text that was empty when it was opened',
      opened: [],
      saves: [[first, second]],
      shown: [mine, second],
      theirs: [firstTheirs, second, 'Added'],
      file: [mine, second, 'Added'],
    },
    {
      name: 'stores a paragraph once that was deleted, saved and put back by both',
      opened: ['Top', first, second],
      saves: [['Top', second]],
      shown: ['Top', first, second],
      theirs: ['Top', first, second, 'Added'],
      file: ['Top', first, second, 'Added'],
    },
    {
      name: 'keeps a paragraph that was deleted, saved and put back beside one they added there',
      opened: ['Top', first, second],
      saves: [['Top', second]],
      shown: ['Top', first, second],
      theirs: ['Top', 'Added', second],
      file: ['Top', first, 'Added', second],
    },
    {
      name: 'replaces only the clash when nothing was saved before',
      opened: [first, second],
      saves: [],
      shown: [mine, second],
      theirs: [firstTheirs, second, 'Added'],
      file: [mine, second, 'Added'],
    },
    {
      name: 'replaces only the clash in a paragraph over two lines',
      opened: [first, `${second}\nover two lines`],
      saves: [],
      shown: [first, `${second} of mine\nover two lines`],
      theirs: [firstTheirs, `${secondTheirs}\nover two lines`],
      file: [firstTheirs, `${second} of mine\nover two lines`],
    },
    {
      name: 'stores a saved paragraph again that they set back to its opened wording',
      opened: [first, second, 'Last'],
      saves: [[mine, second, 'Last']],
      shown: [mine, second, 'Last of mine'],
      theirs: [first, secondTheirs, 'Last'],
      file: [mine, secondTheirs, 'Last of mine'],
    },
    {
      name: 'stores the whole text, and says so, when they changed what the author only had saved',
      opened: [second, 'Last'],
      saves: [[first, second, 'Last']],
      shown: [first, second, 'Last of mine'],
      theirs: [firstTheirs, second, 'Last', 'Added'],
      file: [first, second, 'Last of mine'],
      whole: true,
    },
    {
      name: 'stores the whole text, and says so, when they put a deleted paragraph back',
      opened: ['Top', first, second],
      saves: [['Top', second]],
      shown: ['Top of mine', second],
      theirs: ['Top', first, second],
      file: ['Top of mine', second],
      whole: true,
    },
    {
      name: 'stores the whole text, and says so, when they split the paragraph the author changed',
      opened: [first, second],
      saves: [],
      shown: [mine, second],
      theirs: [firstTheirs, 'Added', second],
      file: [mine, second],
      whole: true,
    },
    {
      name: 'stores the whole text, and says so, when they moved another paragraph in place of the changed one',
      opened: [second, 'Middle', 'Last', first],
      saves: [],
      shown: [second, 'Middle', 'Last', mine],
      theirs: ['Middle', 'Last', second],
      file: [second, 'Middle', 'Last', mine],
      whole: true,
    },
  ])('$name', async ({ opened, saves, shown, theirs, file: stored, whole = false }) => {
    await open(kind, undefined, markdown(opened));
    // oxlint-disable-next-line no-await-in-loop -- each save is made over the one before.
    for (const texts of saves) await typeAndSave(texts);
    typeParagraphs(shown);
    await changedElsewhere(async () => {
      const text = await readFile(file, 'utf8');
      await writeFile(file, text.replace(/(?<=^---\n[\s\S]*?\n---\n)[\s\S]*/, `\n${markdown(theirs)}`));
    });
    expect(await overwrite(kind)).toBe(!whole);
    expect(await bodyOnDisk()).toBe(markdown(stored));
    await waitFor(() => expect(paragraphs()).toEqual(stored));
    expect(isOpenEditorDirty()).toBe(false);
  });

  test('stores the whole text, and says so, with a table cell put back to the opened wording after a save', async () => {
    await open(kind, '| Head | Other |\n|---|---|\n| Cell | Old |');
    await typeInCell('Old', 'Typed');
    save();
    await waitFor(() => expect(writes).toEqual([200]));
    await saveEnded();
    expect(await bodyOnDisk()).toBe(source(TEXT, editorTable('Typed')));
    await typeInCell('Typed', 'Old');
    await written(TEXT.theirs, 'Elsewhere');
    await written('Typed', 'New');
    expect(await overwrite(kind)).toBe(false);
    expect((await bodyOnDisk()).replace(/ +/g, ' ')).toBe(source(TEXT, editorTable('Old')).replace(/ +/g, ' '));
  });

  test('keeps their table and list when the clash is in a paragraph', async () => {
    const middle = '| Head | Other |\n|---|---|\n| Cell | Old |\n\n* One\n* Two';
    await open(kind, middle);
    type('Mine');
    await written(TEXT.mine, 'Elsewhere');
    await written('Old', 'New');
    await written('* Two', '* Two\n* Three');
    expect(await overwrite(kind)).toBe(true);
    const theirs = middle.replace('Old', 'New').replace('* Two', '* Two\n* Three');
    expect(await bodyOnDisk()).toBe(source({ ...TEXT, mine: 'Mine' }, theirs));
    await enterCell('New');
  });

  test.each<{
    name: string;
    middle: string;
    change: () => Promise<void> | void;
    from: string;
    to: string;
    stored: string;
  }>([
    {
      name: 'another item of a list',
      middle: '* One\n* Two',
      change: () => retype('One', 'One of mine'),
      from: '* Two',
      to: '* Two\n* Three',
      stored: '* One of mine\n* Two',
    },
    {
      name: 'the item of a list that the author moved',
      middle: '* One\n* Two\n* Three',
      change: moveFirstItemLast,
      from: '* One',
      to: '* One of theirs',
      stored: '* Two\n* Three\n* One',
    },
    {
      name: 'the only item of a list',
      middle: '* One',
      change: () => retype('One', 'One of mine'),
      from: '* One',
      to: '* One of theirs',
      stored: '* One of mine',
    },
    {
      name: 'another cell of a table',
      middle: '| Head | One |\n|---|---|\n| Cell | Two |',
      change: () => typeInCell('One', 'One of mine', 'th'),
      from: 'Two',
      to: 'Changed',
      stored: '| Head | One of mine |\n| ---- | ----------- |\n| Cell | Two         |',
    },
    {
      name: 'the equal cell beside the one the author changed',
      middle: '| Feature | Basic | Pro |\n|---|---|---|\n| Support | Yes | Yes |',
      change: () => typeInCell('Yes', 'No'),
      from: 'Yes | Yes',
      to: 'Yes | No',
      stored: '| Feature | Basic | Pro |\n| ------- | ----- | --- |\n| Support | No    | Yes |',
    },
    {
      name: 'another paragraph of a quote',
      middle: '> One\n>\n> Two',
      change: () => retype('One', 'One of mine'),
      from: '> Two',
      to: '> Two of theirs',
      stored: '> One of mine\n>\n> Two',
    },
    {
      name: 'the paragraph the author changed into a list',
      middle: 'One',
      change: () => retype('One', 'One of mine'),
      from: 'One',
      to: '* One\n* Two',
      stored: 'One of mine',
    },
  ])('stores the whole text, and says so, when they changed $name', async ({ middle, change, from, to, stored }) => {
    await open(kind, middle);
    await change();
    await written(from, to);
    await written(TEXT.theirs, 'Elsewhere');
    expect(await overwrite(kind)).toBe(false);
    expect(await bodyOnDisk()).toBe(source(TEXT, stored));
  });

  test('stores what was saved with a change of theirs, and what is typed after it', async () => {
    await open(kind, undefined, markdown([first, second, 'Last']));
    typeParagraphs([mine, second, 'Last']);
    await written(second, secondTheirs);
    save();
    await waitFor(() => expect(paragraphs()).toEqual([mine, secondTheirs, 'Last']));
    expect(writes).toEqual([200]);
    await saveEnded();
    typeParagraphs([mine, secondTheirs, 'Last of mine']);
    await written(mine, first);
    await written('Last', 'Last\n\nAdded');
    expect(await overwrite(kind)).toBe(true);
    expect(await bodyOnDisk()).toBe(markdown([mine, secondTheirs, 'Last of mine', 'Added']));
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

  test('shows what another program made of its component, after a save of other text', async () => {
    await open(kind, '<Note title="Old" />');
    await typeInPanel('Old');
    type('Mine');
    expect(await written('title="Old"', 'title="Theirs"')).toBe(false);
    save();
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Title' }).value).toBe('Theirs'));
    expect(await readFile(file, 'utf8')).toMatch(/title="Theirs"[\s\S]*Mine/);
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
    expect(isOpenEditorDirty()).toBe(true);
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
    test('is saved by the shortcut with what another program wrote', async () => {
      await open(kind, CODE);
      type('Mine');
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
      await typeFilename('app.ts');
      fireEvent.keyDown(document.activeElement ?? document, { key: 's', metaKey: true });
      await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
      expect(writes).toEqual([200]);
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
      await showsUnsaved(typed !== '');
      await typeFilename('');
      await showsUnsaved(false);
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(true);
      expect(isOpenEditorDirty()).toBe(false);
    });
  },
);

describe.each(['page', 'fragment'] as const)('a link address not confirmed yet in a text %s', (kind) => {
  test('is saved by the shortcut with what another program wrote', async () => {
    await open(kind);
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await typeInLinkDialog('https://example.com/');
    fireEvent.keyDown(document.activeElement ?? document, { key: 's', metaKey: true });
    await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
    expect(writes).toEqual([200]);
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

/** Whether the browser asks before the page is reloaded or closed. */
function asksOnReload() {
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  return unload.defaultPrevented;
}

const LINK = 'https://example.com/';
const pressSave = () => fireEvent.keyDown(document.activeElement ?? document, { key: 's', metaKey: true });
const saveBadge = () => screen.getByRole('status', { name: 'Save status' }).textContent;
const PANEL = '<Note title="Old" size={1} tags={["one"]} />';
const typePanelItem = async (text: string) => {
  await typeInPanel('Old');
  const item = await waitFor(() => {
    const found = document.querySelector<HTMLInputElement>('[data-conloca-panel-prop="tags"] input');
    if (!found) throw new Error('the list has no field');
    return found;
  });
  act(() => item.focus());
  fireEvent.input(item, { target: { value: text } });
};

/** A field, the text it is in, how `text` is typed in it, what the file then has, and what the field holds before. */
const FIELDS: [
  string,
  string,
  (text: string) => Promise<void>,
  (text: string) => string,
  (Kind | 'documentation')[],
  string,
][] = [
  [
    'the filename above a code block',
    CODE,
    typeFilename,
    (text) => `\`\`\`ts title="${text}"\nconst a = 1;`,
    ['page', 'fragment'],
    '',
  ],
  ['the code of a code block', CODE, typeCode, (text) => `\`\`\`ts\n${text}\n`, ['page', 'fragment'], 'const a = 1;'],
  [
    'a table cell',
    TABLE,
    (text) => typeInCell('Old', text),
    (text) => `| Cell | ${text} |`,
    ['page', 'fragment'],
    'Old',
  ],
  ['a text field of a component', PANEL, typeInPanel, (text) => `title="${text}"`, ['page', 'fragment'], 'Old'],
  [
    'a number field of a component',
    PANEL,
    () => typeInPanel('27', 'Size'),
    () => 'size={27}',
    ['page', 'fragment'],
    '1',
  ],
  ['a list field of a component', PANEL, typePanelItem, (text) => `tags={["${text}"]}`, ['page', 'fragment'], 'one'],
  [
    'a component text typed in place',
    '<Card title="Old" />',
    (text) => typeInPlace('Old', text),
    (text) => `title="${text}"`,
    ['documentation'],
    'Old',
  ],
  [
    'a component list item typed in place',
    '<Steps>\n\n1. Old\n\n</Steps>',
    (text) => typeInPlace('Old', text),
    (text) => `1. ${text}`,
    ['documentation'],
    'Old',
  ],
  [
    'a link address not confirmed yet',
    'Middle',
    () => typeInLinkDialog(LINK),
    () => `${TEXT.mine}[${LINK}](${LINK})`,
    ['page', 'fragment'],
    '',
  ],
];

/** Opens a stored text, as `open` does, on a site whose components have fields in the side panel and in place. */
async function openWithComponents(kind: Kind, middle: string, documentation: boolean) {
  setSiteRender({ vocabulary: defineFragmentComponents({ components: { Note: () => <hr /> } }) });
  const from = { from: '~/components.astro' };
  setMdxComponents([
    {
      name: 'Note',
      kind: 'flow',
      props: [
        { name: 'title', label: 'Title', type: 'string' },
        { name: 'size', label: 'Size', type: 'number' },
        { name: 'tags', label: 'Tags', type: 'list', of: { type: 'string' } },
      ],
    },
    { name: 'Card', kind: 'flow', import: from, props: [{ name: 'title', type: 'string' }] },
    { name: 'Steps', kind: 'flow', import: from, props: [], hasChildren: true },
  ]);
  // The site's own rendering of a component, as its dev server answers it.
  const outside = globalThis.fetch;
  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    if (!pathname.endsWith('/api/render') || typeof init?.body !== 'string') return outside(input, init);
    const { tree } = JSON.parse(init.body);
    // Another list around it: sanitizing takes the outer one off in happy-dom.
    const list = tree.bodyHtml ? `<ol>${tree.bodyHtml}</ol>` : '';
    return new Response(`<article><h3>${tree.props.title ?? ''}</h3>${list}</article>`);
  };
  spyOn(globalThis, 'fetch').mockImplementation(Object.assign(answer, { preconnect() {} }));
  await open(documentation ? 'docs' : kind, middle);
}

/** Types `text` over what `field` holds. */
function typeOver(field: HTMLElement, text: string) {
  if (field instanceof HTMLInputElement) fireEvent.input(field, { target: { value: text } });
  else {
    field.textContent = text;
    fireEvent.input(field);
  }
}

/**
 * What `field` holds, whether it has focus, and how far the caret is in it. A number field does not tell that; for text
 * typed in place, whose caret happy-dom does not follow, the `ShortcutKeepsTheCaretInAComponentField` story does.
 */
const typing = (field: HTMLElement) => [
  field instanceof HTMLInputElement ? field.value : field.textContent,
  document.activeElement === field,
  field instanceof HTMLInputElement ? field.selectionStart : null,
];

/** Puts the caret after the first letter in `field`. */
function putCaret(field: HTMLElement) {
  if (field instanceof HTMLInputElement && field.type !== 'number') field.setSelectionRange(1, 1);
  // As a browser does, which happy-dom leaves out: the page's selection leaves the text for the field.
  document.getSelection()?.removeAllRanges();
}

describe.each(
  FIELDS.flatMap(([name, middle, typeIn, stored, kinds]) =>
    kinds.map((text) => ({ name, middle, typeIn, stored, text })),
  ),
)('$name of a $text, the caret in it', ({ middle, typeIn, stored, text }) => {
  const kind = text === 'fragment' ? text : 'page';

  beforeEach(() => openWithComponents(kind, middle, text === 'documentation'));

  test('is unsaved text: reloading and going back ask, and the answer Save stores it', async () => {
    expect(asksOnReload()).toBe(false);
    expect(isOpenEditorDirty()).toBe(false);
    await typeIn('typed.ts');
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    expect(asksOnReload()).toBe(true);
    expect(await readFile(file, 'utf8')).not.toContain(stored('typed.ts'));

    fireEvent.click(screen.getByRole('button', { name: `Back to ${kind}s` }));
    const dialog = await screen.findByRole('dialog', { name: /^Save changes/ });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Save/ }));
    await waitFor(() => expect(writes).toEqual([200]));
    expect(await readFile(file, 'utf8')).toContain(stored('typed.ts'));
  });

  test('is saved by the shortcut, and only then called saved', async () => {
    await typeIn('typed.ts');
    const field = document.activeElement;
    const held = kind === 'page' ? { metaKey: true } : { ctrlKey: true };
    fireEvent.keyDown(field ?? document, { key: 's', ...held });
    await waitFor(() => expect(writes).toEqual([200]));
    expect(await readFile(file, 'utf8')).toContain(stored('typed.ts'));
    await waitFor(() => expect(saveBadge()).toBe('Saved'));
    expect(isOpenEditorDirty()).toBe(false);
    expect(asksOnReload()).toBe(false);
  });
});

describe.each(
  // The code of a code block and a table cell keep nothing back: each key goes to the text as it is typed.
  FIELDS.filter(([, middle, typeIn]) => middle !== TABLE && typeIn !== typeCode).flatMap(
    ([name, middle, typeIn, stored, kinds, untyped]) =>
      kinds.map((text) => ({ name, middle, typeIn, stored, untyped, text })),
  ),
)('$name of a $text, half typed', ({ middle, typeIn, stored, untyped, text }) => {
  const kind = text === 'fragment' ? text : 'page';
  beforeEach(() => openWithComponents(kind, middle, text === 'documentation'));

  test('stays as typed, with its caret, each time another program changes the file, and is saved whole', async () => {
    await typeIn('my file.ts');
    const field = document.activeElement;
    if (!(field instanceof HTMLElement)) throw new Error('no field has the caret');
    const isNumber = field instanceof HTMLInputElement && field.type === 'number';
    const isAddress = field === linkAddress();
    // Half a name ends in a space, half an address in no host.
    const [half, whole] = isNumber ? ['2', '27'] : isAddress ? ['https://exa', LINK] : ['my ', 'my file.ts'];
    typeOver(field, half);
    putCaret(field);
    const before = typing(field);
    expect(before.slice(0, 2)).toEqual([half, true]);
    // Before the editor knows of the key: the field is asked whether it holds any.
    expect(window.dispatchEvent(new Event('conloca:changed-elsewhere', { cancelable: true }))).toBe(false);
    expect(typing(field)).toEqual(before);
    let theirs = TEXT.theirs;
    for (const next of ['Elsewhere', 'Elsewhere again']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one change after the other
      expect(await written(theirs, next)).toBe(false);
      theirs = next;
      expect(typing(field)).toEqual(before);
    }
    typeOver(field, whole);
    pressSave();
    await waitFor(() => expect(writes).toEqual([200]));
    const saved = await readFile(file, 'utf8');
    for (const part of [theirs, stored(whole)]) expect(saved).toContain(part);
  });

  // The browser hands a field's Undo over as it does deleting: an input event with the text before.
  test.each(['the typing', 'the taking back'])(
    'taken back is as never typed, told of another change to the file in the same moment as %s',
    async (moment) => {
      await changeFile(() => write(TEXT.theirs, 'Elsewhere'));
      const theirs = await readFile(file, 'utf8');
      await typeIn('typed.ts');
      const field = document.activeElement;
      if (!(field instanceof HTMLElement)) throw new Error('no field has the caret');
      putCaret(field);
      if (moment === 'the typing') expect(await tellEditor()).toBe(false);
      await showsUnsaved(true);
      typeOver(field, untyped);
      // Either way the author gets the file's text: the editor loads again, or stays and shows it.
      const loadsAgain = moment === 'the taking back' && (await tellEditor());
      if (!loadsAgain) await waitFor(() => expect(paragraphs()).toContain('Elsewhere'));
      await showsUnsaved(false);
      expect([asksOnReload(), isOpenEditorDirty(), notice(kind)]).toEqual([false, false, null]);
      expect(writes).toEqual([]);
      expect(await readFile(file, 'utf8')).toBe(theirs);
    },
  );
});

test.each(['page', 'fragment'] as const)(
  'a file name of a text %s emptied to type another stays empty, though a comment in the code has one',
  async (kind) => {
    await open(kind, '```ts title="one.ts"\n// old.ts\nconst a = 1;\n```');
    await typeFilename('');
    expect(window.dispatchEvent(new Event('conloca:changed-elsewhere', { cancelable: true }))).toBe(false);
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Code block filename' });
    expect([field.value, document.activeElement === field]).toEqual(['', true]);
    await typeFilename('two.ts');
    pressSave();
    await waitFor(() => expect(writes).toEqual([200]));
    expect(await readFile(file, 'utf8')).toContain('```ts title="two.ts"\n');
  },
);

test.each(['page', 'fragment'] as const)(
  'a text %s stops saying Saved as soon as a field holds new text, and the next shortcut saves that too',
  async (kind) => {
    await open(kind, CODE);
    await typeFilename('one.ts');
    pressSave();
    await waitFor(() => expect(saveBadge()).toBe('Saved'));
    const field = document.activeElement;
    await typeFilename('two.ts');
    // Together with Save, not once the badge goes by itself.
    await showsUnsaved(true);
    expect(saveBadge()).toBe('');
    expect(isOpenEditorDirty()).toBe(true);
    pressSave();
    await waitFor(() => expect(writes).toEqual([200, 200]));
    expect(await readFile(file, 'utf8')).toContain('title="two.ts"');
    expect(document.activeElement).toBe(field);
  },
);

/** A table that the editor would write in a form of its own. */
const LOOSE_TABLE = '| Head | Other |\n|---|:-:|\n| Longer cell | Old |';
const NAMED = CODE.replace('```ts', '```ts title="app.ts"');
/** That table between a paragraph and a list. */
const aboveList = (first: string, last: string) => markdown([first, LOOSE_TABLE, `* One\n* ${last}`]);

describe.each(['page', 'fragment'] as const)('a table of a text %s changed by another program', (kind) => {
  test('is stored by the shortcut with the file name being typed above a code block, without a question', async () => {
    await open(kind, `${LOOSE_TABLE}\n\n${CODE}`);
    await typeFilename('app.ts');
    const field = document.activeElement;
    expect(await written('Old', 'New')).toBe(false);
    expect(document.activeElement === field).toBe(true);
    pressSave();
    await waitFor(() => expect(writes).toEqual([200]));
    expect(await bodyOnDisk()).toBe(source(TEXT, `${LOOSE_TABLE.replace('Old', 'New')}\n\n${NAMED}`));
    await enterCell('New');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isOpenEditorDirty()).toBe(false);
  });

  test('stays when the author overwrites a clash in a paragraph, and the file name being typed is stored', async () => {
    await open(kind, `${LOOSE_TABLE}\n\n${CODE}`);
    type('Mine');
    await typeFilename('app.ts');
    await written('Old', 'New');
    await written(TEXT.mine, 'Elsewhere');
    pressSave();
    const dialog = await screen.findByRole('dialog', { name: `This ${kind} changed while you were editing` });
    expect(dialog.textContent).toContain('their other changes stay');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(writes).toEqual([412, 200]));
    const middle = `${LOOSE_TABLE.replace('Old', 'New')}\n\n${NAMED}`;
    expect(await bodyOnDisk()).toBe(source({ ...TEXT, mine: 'Mine' }, middle));
  });

  test('is asked about at the shortcut while the caret is in another of its cells', async () => {
    await open(kind, LOOSE_TABLE);
    await typeInCell('Old', 'Typed');
    await written('Longer cell', 'Theirs');
    const theirs = await bodyOnDisk();
    pressSave();
    const dialog = await screen.findByRole('dialog', { name: `This ${kind} changed while you were editing` });
    expect(writes).toEqual([412]);
    expect(await bodyOnDisk()).toBe(theirs);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(writes).toEqual([412, 200]));
    expect(await bodyOnDisk()).toMatch(/\| Longer cell \| +Typed +\|/);
  });

  /** Has a clash in the first paragraph refuse a save, and types a link in the last one before the question is there. */
  async function typeWhileRefused() {
    retype(TEXT.theirs, 'Mine');
    await written(TEXT.theirs, 'Elsewhere');
    const { promise, resolve } = Promise.withResolvers<void>();
    readGate = promise;
    pressSave();
    await waitFor(() => expect(writes).toEqual([412]));
    await typeInLinkDialog(LINK);
    readGate = undefined;
    resolve();
    const dialog = await screen.findByRole('dialog', { name: `This ${kind} changed while you were editing` });
    expect(dialog.textContent).toContain('their other changes stay');
    return dialog;
  }

  test('stays when the author overwrites, with what they typed in a field after the refused save', async () => {
    await open(kind, LOOSE_TABLE);
    await written('Old', 'New');
    const dialog = await typeWhileRefused();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(writes).toEqual([412, 200]));
    expect(await bodyOnDisk()).toBe(
      source({ theirs: 'Mine', mine: `${TEXT.mine}[${LINK}](${LINK})` }, LOOSE_TABLE.replace('Old', 'New')),
    );
  });

  test('is not dropped against the promise when text typed after the refused save rules out keeping it', async () => {
    await open(kind, undefined, aboveList(TEXT.theirs, 'Two'));
    await written('Old', 'New');
    await written('* One', '* One of theirs');
    const theirs = (await bodyOnDisk()).replace(TEXT.theirs, 'Elsewhere');
    const dialog = await typeWhileRefused();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(dialog.textContent).toContain('Overwrite theirs replaces their changes with yours.'));
    expect(dialog.textContent).toContain('their other changes cannot stay');
    expect(writes).toEqual([412]);
    expect(await bodyOnDisk()).toBe(theirs);

    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Overwrite theirs' }).getAttribute('aria-disabled')).toBeNull(),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await waitFor(() => expect(writes).toEqual([412, 200]));
    expect(await bodyOnDisk()).toBe(aboveList('Mine', `Two[${LINK}](${LINK})`));
  });
});

const codeOf = (field: Element) =>
  field instanceof HTMLElement && field.matches('.cm-content') ? EditorView.findFromDOM(field) : null;

/** Selects `text`, or puts the caret after its first `at` characters, where the text or a field in it shows it. */
async function select(text: string, at?: number) {
  const field = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[contenteditable="true"]')].findLast((element) =>
      element.textContent.includes(text),
    );
    if (!found) throw new Error(`nothing to type in shows ${text}`);
    return found;
  });
  const code = codeOf(field);
  act(() => {
    field.focus();
    if (code) {
      const from = code.state.doc.toString().indexOf(text);
      code.dispatch({ selection: { anchor: from + (at ?? 0), head: from + (at ?? text.length) } });
      return;
    }
    getNearestEditorFromDOMNode(field)?.update(
      () => {
        const node = $getRoot()
          .getAllTextNodes()
          .find((candidate) => candidate.getTextContent().includes(text));
        const from = node?.getTextContent().indexOf(text) ?? 0;
        node?.select(from + (at ?? 0), from + (at ?? text.length));
      },
      { discrete: true },
    );
  });
}

/**
 * What the browser's next keys do: they go to the caret of whatever holds the focus, and nowhere without one. Answers
 * whether they went into a text.
 */
function press(text: string): boolean {
  const field = document.activeElement;
  const code = field && codeOf(field);
  if (code) {
    code.dispatch(code.state.replaceSelection(text));
    return true;
  }
  let typed = false;
  getNearestEditorFromDOMNode(field)?.update(
    () => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return;
      selection.insertText(text);
      typed = true;
    },
    { discrete: true },
  );
  return typed;
}

/** {@link press}, and what follows from it: a code block writes to the text a microtask later. */
const typeOn = (text: string) => act(async () => void press(text));

/** Presses the save shortcut, and waits as long as an author does before typing on. */
async function saveByShortcut() {
  const before = writes.length;
  // Pressed where the caret is: the editor hears it there too, also in a code block, which keeps its other keys.
  pressSave();
  await waitFor(() => expect(writes).toHaveLength(before + 1));
  await saveEnded();
  await act(() => Bun.sleep(30));
}

/**
 * Saves by the shortcut, and presses `text` once the page counts the newer version as loaded, at the first moment that a
 * browser lets a key in: after the microtasks, and before the next task of React, which `act` would run first. Answers
 * whether the key went into a text.
 */
async function saveAndPressMeanwhile(text: string): Promise<boolean> {
  const { storedAfterReload } = mdxEditor;
  let typed: boolean | undefined;
  const loaded = spyOn(mdxEditor, 'storedAfterReload').mockImplementationOnce((...version) => {
    setImmediate(() => {
      typed = press(text);
    });
    return storedAfterReload(...version);
  });
  try {
    fireEvent.keyDown(document, { key: 's', metaKey: true });
    // Not in `act`: React runs its tasks as in a browser.
    await waitFor(() => expect(typed).toBeDefined());
  } finally {
    loaded.mockRestore();
  }
  await saveEnded();
  await act(() => Bun.sleep(30));
  return typed === true;
}

/** Presses Enter where the caret is. */
const enter = () =>
  act(async () =>
    getNearestEditorFromDOMNode(document.activeElement)?.update(
      () => {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertParagraph();
      },
      { discrete: true },
    ),
  );

/** Opens the Source or Diff view. */
async function openView(view: string) {
  fireEvent.click(await screen.findByRole('radio', { name: new RegExp(`^${view} mode`) }));
  await waitFor(() => expect(codeView()).not.toBeNull());
}

/** What the open Source or Diff view types into: the last code field, as Diff shows the saved text before it. */
const codeView = () => [...document.querySelectorAll('.cm-content')].map(codeOf).at(-1) ?? null;

const body = async () => (await readFile(file, 'utf8')).replace(/^---\n[\s\S]*?\n---\n/, '').trim();

const NOTE = '<Note>\n\nInside words\n\n</Note>';
/** Where the caret is: what stands between the two paragraphs, and the words there it is put in. */
const PLACES = {
  'a paragraph': { middle: 'Middle words', words: 'Middle words' },
  'a table cell': { middle: '| Head | Other     |\n| ---- | --------- |\n| Cell | Old words |', words: 'Old words' },
  "a component's text": { middle: NOTE, words: 'Inside words' },
  'a code block': { middle: '```ts\nconst words = 1;\n```', words: 'const words = 1;' },
};
/** What another program makes of the first paragraph. */
const ELSEWHERE = {
  longer: `Elsewhere, ${'and a good deal more, '.repeat(20)}\n\n## With a heading\n\nand a paragraph`,
  shorter: 'It',
};

const Note = ({ children }: { children?: ReactNode }) => <aside>{children}</aside>;

/** Undoes where the caret is, as the shortcut does. */
const undoAtCaret = () =>
  act(async () => {
    getNearestEditorFromDOMNode(document.activeElement)?.dispatchCommand(UNDO_COMMAND, undefined);
    await Bun.sleep(10);
  });

const noteInTheSite = () => {
  setSiteRender({ vocabulary: defineFragmentComponents({ components: { Note } }) });
  setMdxComponents([{ name: 'Note', kind: 'flow', hasChildren: true }]);
};

const COMPONENT = (...lines: string[]) => `<Note>\n\n${lines.join('\n\n')}\n\n</Note>`;
const QUOTE = (...lines: string[]) => `> ${lines.join('\n>\n> ')}`;

/** Waits until the newer text is shown and the caret is back, or lost for good. Answers whether it is back. */
async function caretBack(): Promise<boolean> {
  await act(() => Bun.sleep(20));
  await waitFor(() => expect(document.activeElement).not.toBe(document.body), { timeout: 400 }).catch(() => {});
  return document.activeElement !== document.body;
}

/** Makes a new, empty paragraph above the one with the caret, and puts the caret in it. */
const enterAbove = () =>
  act(async () =>
    getNearestEditorFromDOMNode(document.activeElement)?.update(
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        const paragraph = $createParagraphNode();
        selection.anchor.getNode().getParentOrThrow().insertBefore(paragraph);
        paragraph.select();
      },
      { discrete: true },
    ),
  );

describe.each(['page', 'fragment', 'docs'] as const)(
  'what is saved from a text (%s) once the caret is back',
  (kind) => {
    beforeEach(noteInTheSite);

    test.each(['typed on', 'left without typing'])(
      'holds what another program put in the empty cell with the caret, %s',
      async (how) => {
        await open(kind, '| Head | Other |\n| ---- | ----- |\n| Cell |       |');
        await select(TEXT.theirs, 5);
        await typeOn('A');
        await enterCell('');
        expect(await written('| Cell |       |', '| Cell | Done  |')).toBe(false);
        await saveByShortcut();
        expect(await caretBack()).toBe(true);
        expect(document.activeElement?.textContent).toBe('Done');
        if (how === 'typed on') await typeOn('X');
        await select(TEXT.mine, 2);
        await typeOn('Y');
        await saveByShortcut();
        const stored = (await body()).replace(/ +/g, ' ').replace(/-+/g, '-');
        const cell = how === 'typed on' ? 'DoneX' : 'Done';
        expect(stored).toBe(`TheirA paragraph\n\n| Head | Other |\n| - | - |\n| Cell | ${cell} |\n\nMyY paragraph`);
      },
    );

    test.each([
      ['below', 'a component', COMPONENT],
      ['above', 'a component', COMPONENT],
      ['below', 'a quote', QUOTE],
      ['above', 'a quote', QUOTE],
    ] as const)(
      'holds a new paragraph %s the other text of %s that another program changed',
      async (place, _, inside) => {
        await open(kind, inside('Inside words', 'Last words'));
        await select('Inside words', place === 'below' ? 12 : 0);
        await typeOn('A');
        await (place === 'below' ? enter() : enterAbove());
        await saveByShortcut();
        expect(await written('Last words', 'Last words, elsewhere')).toBe(false);
        expect(await caretBack()).toBe(true);
        await typeOn('New one');
        await saveByShortcut();
        const lines = place === 'below' ? ['Inside wordsA', 'New one'] : ['New one', 'AInside words'];
        expect((await body()).replace(/\n{3,}/g, '\n\n')).toBe(
          `${TEXT.theirs}\n\n${inside(...lines, 'Last words, elsewhere')}\n\n${TEXT.mine}`,
        );
      },
    );

    // The author's own save wrote the empty paragraph as blank lines, which a save of other text leaves as they are.
    test.each([
      ['a component', COMPONENT, '\n\n\n\n'],
      ['a quote', QUOTE, '\n>\n>\n>\n> '],
    ] as const)('stays as it was when a new paragraph in %s is left without typing', async (_, inside, between) => {
      await open(kind, inside('Inside words', 'Last words'));
      await select('Inside words', 12);
      await typeOn('A');
      await enter();
      await saveByShortcut();
      expect(await written('Last words', 'Last words, elsewhere')).toBe(false);
      expect(await caretBack()).toBe(true);
      await select(TEXT.mine, 2);
      expect(isOpenEditorDirty()).toBe(false);
      await typeOn('Y');
      await saveByShortcut();
      const stored = inside('Inside wordsA', 'Last words, elsewhere').replace(/(?<=wordsA)[\s>]+/, between);
      expect(await body()).toBe(`${TEXT.theirs}\n\n${stored}\n\nMyY paragraph`);
    });

    test('holds a new item in the list that another program changed, and joins no other once its own is gone', async () => {
      await open(kind, '- one\n- three');
      await select('one', 3);
      await typeOn('A');
      await enter();
      await saveByShortcut();
      expect(await written('three', 'three, elsewhere')).toBe(false);
      expect(await caretBack()).toBe(true);
      await typeOn('two');
      await saveByShortcut();
      expect(await body()).toBe(`${TEXT.theirs}\n\n- oneA\n- two\n- three, elsewhere\n\n${TEXT.mine}`);

      await enter();
      await saveByShortcut();
      expect(await written('- two\n-\n', '- two\n')).toBe(false);
      if (await caretBack()) await typeOn('X');
      await saveByShortcut();
      expect(await body()).toContain('\n\n- oneA\n- two\n- three, elsewhere\n\n');
    });
  },
);

const REFERENCE = /(?<!\\)\[([^\][]+)\](?:\[([^\]]*)\])?(?![:(])/g;

/** The address and title of each link definition in `text`, by its label: of two with one label the first counts. */
function definitionsIn(text: string): Map<string, string> {
  const found = [...text.matchAll(/^(?:> )?\[([^\]]+)\]: (\S+(?: "[^"]*")?)$/gm)];
  return new Map(found.toReversed().map(([, label = '', target = '']) => [label, target]));
}

/** `text` with its references written as links, as a cell or a component's text writes them. */
const inlined = (text: string, definitions = definitionsIn(text)) =>
  text.replace(REFERENCE, (all, shown: string, label?: string) => {
    const target = definitions.get(label || shown);
    return target === undefined ? all : `[${shown}](${target})`;
  });

/** What `text` says and where its links lead, however they are written. */
const meaning = (text: string) => plainText(inlined(text).replaceAll('\\', ''));

/** A table cell with `reference` to Shop, and a component whose text has one to Store. */
const using = (reference: (name: string) => string) =>
  `| Head | Other |\n| ---- | ----- |\n| Cell | ${reference('Shop')} |\n\n${COMPONENT(reference('Store'))}`;
const link = (name: string) => `[${name}][shop]`;

/** Whether the editor says that it cannot show the text, as it does for a picture by reference. */
const cannotShow = () => screen.queryByText(/You can fix the errors in source mode/) !== null;

describe.each(['page', 'fragment', 'docs'] as const)(
  'a table cell and a component that use something from elsewhere in a text (%s)',
  (kind) => {
    beforeEach(noteInTheSite);

    describe.each([
      ['the address of a definition', link, ['[shop]: https://old.example', '[shop]: https://new.example']],
      ['only its title', link, ['[shop]: https://a.example "Old"', '[shop]: https://a.example "New"']],
      ['that it is gone', link, ['[shop]: https://old.example', 'No more']],
      ['that it is there again', link, ['[shop]: https://old.example', 'No more', '[shop]: https://new.example']],
      [
        'another definition before it',
        link,
        ['[shop]: https://old.example', '[shop]: https://new.example\n[shop]: https://old.example'],
      ],
      ['a definition in a quote', link, ['> [shop]: https://old.example', '> [shop]: https://new.example']],
      [
        'a definition in a component',
        link,
        ['<Note>\n\n[shop]: https://old.example\n\n</Note>', '<Note>\n\n[shop]: https://new.example\n\n</Note>'],
      ],
      ['a footnote', (name: string) => `${name}[^1]`, ['[^1]: Old note', '[^1]: New note']],
      ['a footnote of one word, read as a definition', (name: string) => `${name}[^1]`, ['[^1]: old', '[^1]: new']],
      [
        'a definition that nothing uses',
        link,
        [
          '[shop]: https://a.example\n[other]: https://old.example',
          '[shop]: https://a.example\n[other]: https://b.example',
        ],
      ],
    ] as const)('when another program changes %s', (_, reference, [first, ...later]) => {
      test.each([
        ['Shop', 'Store'],
        ['Store', 'Shop'],
      ])('keep it with %s typed in and %s left without typing', async (typed, left) => {
        await open(kind, `${using(reference)}\n\n${first}`);
        await select(TEXT.theirs, 5);
        await typeOn('A');
        await saveByShortcut();
        await select(typed, 2);
        let now: string = first;
        for (const next of later) {
          // oxlint-disable-next-line no-await-in-loop -- One change after another.
          expect(await written(now, next)).toBe(false);
          // oxlint-disable-next-line no-await-in-loop -- As above.
          await caretBack();
          now = next;
        }
        expect(isOpenEditorDirty()).toBe(false);
        await select(left, 2);
        await select(typed, 2);
        await typeOn('X');
        await select(TEXT.mine, 2);
        await typeOn('Y');
        await saveByShortcut();
        const middle = `${using(reference)}\n\n${now}`.replace(typed, typed.replace(/^../, '$&X'));
        expect(meaning(await body())).toBe(
          meaning(source({ theirs: 'TheirA paragraph', mine: 'MyY paragraph' }, middle)),
        );
      });
    });

    test.each(['Shop', 'Store'])(
      'keep the caret in %s when another program changes only words elsewhere',
      async (name) => {
        await open(kind, `${using(link)}\n\n[shop]: https://a.example "Title"`);
        await select(TEXT.mine, 2);
        await typeOn('Y');
        await saveByShortcut();
        await select(name, 2);
        const field = document.activeElement;
        expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
        await waitFor(() => expect(paragraphs()[0]).toBe('Elsewhere'));
        expect(document.activeElement === field).toBe(true);
        await typeOn('X');
        await saveByShortcut();
        expect(await body()).toContain(`[${name.slice(0, 2)}X${name.slice(2)}](https://a.example "Title")`);
      },
    );

    test('lose nothing when a picture by reference, which the editor cannot show, comes and goes beside them', async () => {
      await open(kind, `${using((name) => name)}\n\nPlain\n\n[pic]: https://old.example/a.png`);
      await select('Shop', 2);
      await typeOn('X');
      await saveByShortcut();
      const shown = await body();
      expect(await written('Plain', 'Plain ![Pic][pic]')).toBe(false);
      await waitFor(() => expect(cannotShow()).toBe(true));
      expect(await written('old.example', 'new.example')).toBe(false);
      await act(() => Bun.sleep(20));
      expect(cannotShow()).toBe(true);
      expect(isOpenEditorDirty()).toBe(false);
      expect(await written(' ![Pic][pic]', '')).toBe(false);
      await waitFor(() => expect(cannotShow()).toBe(false));
      await select('Store', 2);
      await typeOn('Z');
      await saveByShortcut();
      expect(await body()).toBe(shown.replace('old.example', 'new.example').replace('Store', 'StZore'));
    });

    // On a documentation page, and in a cell, a picture by reference has always broken the editor.
    test.if(kind !== 'docs')(
      'keep a picture by reference in the component when its definition is changed',
      async () => {
        const middle = `${COMPONENT('Store ![Pic][pic]')}\n\n[pic]: https://old.example/a.png`;
        await open(kind, middle);
        await select(TEXT.theirs, 5);
        await typeOn('A');
        await saveByShortcut();
        expect(await written('old.example', 'new.example')).toBe(false);
        await caretBack();
        await select(TEXT.mine, 2);
        await typeOn('Y');
        await saveByShortcut();
        const both = source({ theirs: 'TheirA paragraph', mine: 'MyY paragraph' }, middle);
        expect(await body()).toBe(both.replace('old.example', 'new.example').trim());
      },
    );
  },
);

describe.each(['page', 'fragment'] as const)('the caret in a text %s', (kind) => {
  beforeEach(noteInTheSite);

  describe.each(Object.entries(PLACES))('in %s', (_, { middle, words }) => {
    test.each(Object.entries(ELSEWHERE))(
      'is where it was after a save that stored a %s text before it',
      async (_length, theirs) => {
        await open(kind, middle);
        await select(words, 5);
        const field = document.activeElement;
        await typeOn('A');
        expect(await written(TEXT.theirs, theirs)).toBe(false);
        await saveByShortcut();
        expect(paragraphs()[0]).toBe(theirs.split('\n')[0]?.trim());
        // Nobody else changed the block, so it was not built again.
        expect(document.activeElement === field).toBe(true);
        await typeOn('B');
        await saveByShortcut();
        const typed = middle.replace(words, `${words.slice(0, 5)}AB${words.slice(5)}`);
        const stored = (await body()).replace(/ +\|/g, ' |').replace(/-+ \|/g, '- |');
        expect(stored).toContain(theirs.split('\n')[0]?.trim() ?? theirs);
        expect(stored).toContain(typed.replace(/ +\|/g, ' |').replace(/-+ \|/g, '- |'));
      },
    );

    test('keeps the words selected, and typing replaces them', async () => {
      await open(kind, middle);
      type('Mine');
      await select(words);
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
      await saveByShortcut();
      await typeOn('Typed over');
      await saveByShortcut();
      const stored = await body();
      expect(stored).toStartWith('Elsewhere\n');
      expect(stored).toContain('Typed over');
      expect(stored).not.toContain(words);
    });
  });

  test('stands where it was in a paragraph that another program changed', async () => {
    await open(kind, 'One two three four');
    type('Mine');
    await select('three', 2);
    expect(await written('One two three four', 'New: one two, three and four')).toBe(false);
    await saveByShortcut();
    await typeOn('X');
    await saveByShortcut();
    expect(await body()).toBe(`${TEXT.theirs}\n\nNew: one two, thXree and four\n\nMine`);
  });

  test.each([
    ['a table', PLACES['a table cell'], ['Cell', 'Them']],
    ['a component', PLACES["a component's text"], ['</Note>', 'More\n\n</Note>']],
    ['a code block', PLACES['a code block'], ['```ts\n', '```ts\nimport "x";\n']],
  ] as const)('stands where it was in %s that another program changed', async (_, { middle, words }, [from, to]) => {
    await open(kind, middle);
    type('Mine');
    await select(words, 5);
    expect(await written(from, to)).toBe(false);
    await saveByShortcut();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    await typeOn('X');
    await saveByShortcut();
    const stored = await body();
    expect(stored).toContain(to.trim());
    expect(stored).toContain(`${words.slice(0, 5)}X${words.slice(5)}`);
  });

  test.each([
    ['a paragraph', 'Doomed', 'Doomed'],
    ['a component', NOTE, 'Inside words'],
    ['a code block', PLACES['a code block'].middle, 'const words = 1;'],
  ])('goes beside the place of %s that another program removed', async (_, block, words) => {
    await open(kind, `Before it\n\n${block}\n\nAfter it\n\nFar away`);
    type('Mine');
    await select(words, 2);
    expect(await written(`${block}\n\n`, '')).toBe(false);
    await saveByShortcut();
    await typeOn('X');
    await saveByShortcut();
    expect(await body()).toBe(`${TEXT.theirs}\n\nBefore it\n\nXAfter it\n\nFar away\n\nMine`);
  });

  test('stays in a new, still empty paragraph', async () => {
    await open(kind, 'Middle');
    await select('Middle', 6);
    await typeOn(' typed');
    await enter();
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await saveByShortcut();
    await typeOn('New one');
    await saveByShortcut();
    expect(await body()).toBe(`Elsewhere\n\nMiddle typed\n\nNew one\n\n${TEXT.mine}`);
  });

  test('stays in a new, still empty list item', async () => {
    await open(kind, 'Middle');
    await select('Middle', 6);
    await enter();
    // A list made in the editor, as an author types one.
    await typeOn('-');
    await typeOn(' ');
    await typeOn('one');
    await enter();
    expect(items().map((item) => item.textContent)).toEqual(['one', '']);
    const [first] = items();
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await saveByShortcut();
    expect(items()[0] === first).toBe(true);
    await typeOn('two');
    await saveByShortcut();
    expect(await body()).toBe(`Elsewhere\n\nMiddle\n\n- one\n- two\n\n${TEXT.mine}`);
  });

  test.each([
    ['is not changed', TEXT.theirs, 'Elsewhere'],
    ['is changed by another program', 'one', 'one, elsewhere'],
  ])(
    'stays at the start of the second item of a list that %s, and so does a selection from there',
    async (_, from, to) => {
      await open(kind, '- one\n- two words\n- three');
      type('Mine');
      await select('two', 0);
      expect(await written(from, to)).toBe(false);
      await saveByShortcut();
      await typeOn('A');
      const list = `- ${from === 'one' ? to : 'one'}`;
      await saveByShortcut();
      expect(await body()).toEndWith(`${list}\n- Atwo words\n- three\n\nMine`);

      await select('Atwo', 0);
      await select('Atwo');
      expect(await written(to, `${to} again`)).toBe(false);
      await act(() => Bun.sleep(30));
      await typeOn('Second');
      await saveByShortcut();
      const again = from === 'one' ? `${list} again` : list;
      expect(await body()).toEndWith(`${again}\n- Second words\n- three\n\nMine`);
    },
  );

  test.each([
    ['is not changed', TEXT.theirs, 'Elsewhere'],
    ['is not changed, but the end of the file is', TEXT.mine, `${TEXT.mine}\n\n`],
    ['is changed by another program', '</Note>', 'More of theirs\n\n</Note>'],
  ])("stays in a new, still empty paragraph of a component's text that %s", async (_, from, to) => {
    await open(kind, '<Note>\n\nInside words\n\nLast words\n\n</Note>');
    await select('Inside words', 12);
    await typeOn(' typed');
    await enter();
    const field = document.activeElement;
    await saveByShortcut();
    expect(await written(from, to)).toBe(false);
    await waitFor(() => expect(editable()?.textContent).toContain(to.split('\n')[0]));
    if (from !== '</Note>') expect(document.activeElement === field).toBe(true);
    else await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(isOpenEditorDirty()).toBe(false);
    await typeOn('New one');
    await saveByShortcut();
    const stored = await body();
    expect(stored).toContain('Inside words typed\n\nNew one\n\nLast words');
    expect(stored).toContain(to.trim());
  });

  test('stays after a space typed at the end of a paragraph', async () => {
    await open(kind, 'Middle');
    await select('Middle', 6);
    await typeOn(' typed ');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await saveByShortcut();
    await typeOn('on');
    await saveByShortcut();
    expect(await body()).toBe(`Elsewhere\n\nMiddle typed on\n\n${TEXT.mine}`);
  });

  test.each([
    ['a paragraph', 'Middle', 'Middle'],
    ["a component's text", NOTE, 'Inside words'],
  ])(
    'keeps undo in %s to what was typed since the save, never what the other program wrote',
    async (_, middle, words) => {
      await open(kind, middle);
      await select(words, words.length);
      await typeOn(' first');
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
      await saveByShortcut();
      const saved = [...paragraphs()];
      expect(saved).toEqual(['Elsewhere', `${words} first`, TEXT.mine]);
      await typeOn(' second');
      await undoAtCaret();
      expect(paragraphs()).toEqual(saved);
      await undoAtCaret();
      expect(paragraphs()).toEqual(saved);
      expect(isOpenEditorDirty()).toBe(false);
    },
  );

  test('stays when the change is told of again after the save, and when the saved text changes elsewhere again', async () => {
    await open(kind);
    await select(TEXT.mine, 2);
    await typeOn('A');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await saveByShortcut();
    expect(await changedElsewhere(async () => {})).toBe(false);
    expect(await written('Elsewhere', 'Elsewhere again')).toBe(false);
    await shows({ theirs: 'Elsewhere again', mine: 'MyA paragraph' });
    expect(isOpenEditorDirty()).toBe(false);
    await typeOn('B');
    await saveByShortcut();
    expect(await onDisk()).toEqual({ theirs: 'Elsewhere again', mine: 'MyAB paragraph' });
  });

  test('stays where it is when another program changes only how the file is written', async () => {
    await open(kind, '<Note title="Old">\n\nInside words\n\n</Note>');
    await select('Inside words', 6);
    await typeOn('A');
    await saveByShortcut();
    expect(await written('<Note title="Old">', '<Note\n  title="Old"\n>')).toBe(false);
    await act(() => Bun.sleep(30));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    await typeOn('B');
    await saveByShortcut();
    expect(await body()).toContain('<Note\n  title="Old"\n>\n\nInsideAB words\n\n</Note>');
  });

  describe.each(['Source', 'Diff'])('in the %s view', (view) => {
    test('stands in the text of the file, once another program took back what was saved', async () => {
      await open(kind);
      const before = await readFile(file, 'utf8');
      await openView(view);
      await select(TEXT.mine, 2);
      await typeOn('A');
      await saveByShortcut();
      expect(await onDisk()).toEqual({ ...TEXT, mine: 'MyA paragraph' });

      expect(await changedElsewhere(() => writeFile(file, before))).toBe(false);
      await waitFor(() => expect(codeView()?.state.doc.toString()).toBe(source(TEXT, 'Middle').trim()));
      expect(isOpenEditorDirty()).toBe(false);
      await select(TEXT.theirs, 5);
      await typeOn('B');
      await saveByShortcut();
      expect(await body()).toBe(`TheirB paragraph\n\nMiddle\n\n${TEXT.mine}`);
    });

    test('stays, focused, when only the formatting of the file changes', async () => {
      await open(kind);
      await openView(view);
      await select(TEXT.mine, 2);
      await typeOn('A');
      await saveByShortcut();
      const field = document.activeElement;
      expect(await written('Middle', '\n\nMiddle')).toBe(false);
      await waitFor(() => expect(codeView()?.state.doc.toString()).toContain('\n\n\n\nMiddle'));
      expect(document.activeElement === field).toBe(true);
      await typeOn('B');
      await saveByShortcut();
      expect(await body()).toBe(`${TEXT.theirs}\n\n\n\nMiddle\n\nMyAB paragraph`);
    });

    test('gives way to the text shown anew when the view cannot show it as the file has it', async () => {
      await open(kind);
      await openView(view);
      await select(TEXT.mine, 2);
      await typeOn('A');
      await saveByShortcut();
      // The view holds no other line ending than its own.
      expect(await written(`${TEXT.theirs}\n\nMiddle`, 'Elsewhere\r\n\r\nMiddle')).toBe(false);
      await shows({ theirs: 'Elsewhere', mine: 'MyA paragraph' });
      expect(codeView()).toBeNull();
      expect(isOpenEditorDirty()).toBe(false);
      type('Mine');
      await saveByShortcut();
      expect((await body()).replaceAll('\r', '')).toBe('Elsewhere\n\nMiddle\n\nMine');
    });

    // A page with an import opens as its source, in a field of its own.
    test.if(kind === 'fragment')('gives way to the text shown anew when what the file imports changes', async () => {
      await open(kind);
      await openView(view);
      await select(TEXT.mine, 2);
      await typeOn('A');
      await saveByShortcut();
      expect(await written(TEXT.theirs, `import { x } from './x.js'\n\nElsewhere`)).toBe(false);
      await shows({ theirs: 'Elsewhere', mine: 'MyA paragraph' });
      expect(codeView()).toBeNull();
      expect(isOpenEditorDirty()).toBe(false);
    });
  });

  test.each(['Source', 'Diff'])('stays in the %s view', async (view) => {
    await open(kind);
    await openView(view);
    await select(TEXT.mine, 2);
    await typeOn('A');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    await saveByShortcut();
    // The text that Diff compares with, on the left, is the newer one too.
    const [first] = [...document.querySelectorAll('.cm-content')].map(codeOf);
    expect(first?.state.doc.toString()).toStartWith('Elsewhere');
    await typeOn('B');
    await saveByShortcut();
    expect(await onDisk()).toEqual({ theirs: 'Elsewhere', mine: 'MyAB paragraph' });
  });

  // A fragment is not locked while its next language loads.
  test.if(kind === 'page')(
    'leaves the text of the file in the Source view after another language did not load',
    async () => {
      await open(kind);
      await openView('Source');
      await select(TEXT.mine, 2);
      await typeOn('A');
      await saveByShortcut();
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
      await waitFor(() => expect(codeView()?.state.doc.toString()).toStartWith('Elsewhere'));

      readGate = Promise.reject(new Error('offline'));
      readGate.catch(() => {});
      fireEvent.keyDown(screen.getByRole('combobox', { name: 'Locale' }), { key: 'ArrowDown' });
      pressOption(await screen.findByTestId('locale-option-ka'));
      expect((await screen.findByRole('alert')).textContent).toStartWith('Could not load ka: ');
      readGate = undefined;
      await waitFor(() => expect(codeView()?.state.doc.toString()).toStartWith('Elsewhere'));
      await select('Middle', 6);
      await typeOn('B');
      await saveByShortcut();
      expect(await body()).toBe('Elsewhere\n\nMiddleB\n\nMyA paragraph');
    },
  );

  test('leaves the focus on the Save button that was clicked', async () => {
    await open(kind);
    type('Mine');
    expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
    const button = screen.getByRole('button', { name: /^Save( edits)?$/ });
    act(() => button.focus());
    save();
    await shows({ theirs: 'Elsewhere', mine: 'Mine' });
    await act(() => Bun.sleep(30));
    expect(editable()?.contains(document.activeElement)).toBe(false);
  });
});

describe.each(['page', 'fragment'] as const)('two saves of a text %s', (kind) => {
  describe.each<[where: string, place: { middle: string; words: string }, view?: string]>([
    ...Object.entries(PLACES),
    ['the Source view', PLACES['a paragraph'], 'Source'],
  ])('with the caret in %s', (_, { middle, words }, view) => {
    const typed = (letters: string) => `${words.slice(0, 2)}${letters}${words.slice(2)}`;
    /** Both sides in the file and nothing asked, after `count` writes. */
    const storesBoth = async (letters: string, count: number) => {
      await waitFor(() => expect(writes).toHaveLength(count));
      await saveEnded();
      await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(writes).toEqual(Array.from({ length: count }, () => 200));
      expect(await body()).toStartWith('Elsewhere\n\n');
      expect(await body()).toContain(typed(letters));
    };
    beforeEach(async () => {
      noteInTheSite();
      await open(kind, middle);
      if (view) await openView(view);
      await select(words, 2);
      await typeOn('A');
    });

    test('store both letters when a read from before the first one arrives after it', async () => {
      expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
      const { promise, resolve } = Promise.withResolvers<void>();
      answerGate = promise;
      // The dev server tells of one change several times.
      const { __QUERY_CLIENT__: client } = window;
      void client?.invalidateQueries({ queryKey: ['content'] });
      await waitFor(() => expect(heldAnswers).toBeGreaterThan(0));
      answerGate = undefined;
      await saveByShortcut();
      resolve();
      await act(() => Bun.sleep(30));
      expect(document.activeElement?.textContent).toContain(typed('A'));

      await typeOn('B');
      pressSave();
      await storesBoth('AB', 2);
    });

    test.each(['before', 'during'])(
      'store both letters when the second starts while the first runs, the text changed elsewhere %s it',
      async (when) => {
        if (when === 'before') expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
        const { promise, resolve } = Promise.withResolvers<void>();
        writeGate = promise;
        pressSave();
        if (when === 'during') expect(await written(TEXT.theirs, 'Elsewhere')).toBe(false);
        await typeOn('B');
        pressSave();
        // Pressed once more with nothing typed since: there is nothing to write.
        pressSave();
        writeGate = undefined;
        resolve();
        await storesBoth('AB', 2);
        await act(() => Bun.sleep(30));
        await typeOn('C');
        pressSave();
        await storesBoth('ABC', 3);
      },
    );
  });
});

/** xorshift32: the same seed gives the same run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

interface Line {
  id: number;
  text: string;
  /** What is written around the text: a reference that it is the words of, or that follows it. */
  before?: string;
  after?: string;
}

/** A block of a random text. A table has two cells in a row; its first two are the head. */
interface Block {
  id: number;
  shape: 'text' | 'list' | 'quote' | 'table' | 'note' | 'noted list' | 'definition';
  lines: Line[];
  /** Of a definition, whose line is the address. */
  label?: string;
  title?: string;
}

const AROUND: [before: string, after: string][] = [
  ['[', '][d1]'],
  ['[', '][d2]'],
  ['', ' [see it][d1]'],
  ['', ' [see it][d2]'],
  ['', ' [d1][]'],
  ['', ' [d2]'],
  ['', ' [see it][^1]'],
  ['', ' [^1]'],
  ['', ' [^2]'],
];
/** Only outside cells and components: in some of those the editor fails on it, as it always has. */
const PICTURE_AFTER: [before: string, after: string] = ['', ' ![pic][p1]'];
/** What most texts define. None defines the picture at first; a footnote of more than a word (`^2`) is text to the editor. */
const DEFINED = ['d1', 'd2', '^1'];

const rowOf = (left: string, right: string) => `| ${left} | ${right} |`;

function sourceOf({ id, shape, lines, label, title }: Block): string {
  const texts = lines.map(({ text, before = '', after = '' }) => text && `${before}${text}${after}`);
  if (shape === 'definition') return `[${label}]: ${texts[0]}${title ? ` "${title}"` : ''}`;
  // Most lists next to each other stay two.
  const list = texts.map((text) => `${'-*+'[id % 3]} ${text}`.trim()).join('\n');
  if (shape === 'list') return list;
  if (shape === 'quote') return texts.map((text) => `> ${text}`).join('\n>\n');
  if (shape === 'note') return `<Note>\n\n${texts.join('\n\n')}\n\n</Note>`;
  if (shape === 'noted list') return `<Note>\n\n${list}\n\n</Note>`;
  if (shape === 'text') return texts.join('\n\n');
  // As the editor writes it, so that saving another block leaves it as it is.
  const wide = (column: number) => Math.max(...texts.filter((_, i) => i % 2 === column).map((text) => text.length));
  const rows = texts.flatMap((text, i) =>
    i % 2 ? [] : [rowOf(text.padEnd(wide(0)), (texts[i + 1] ?? '').padEnd(wide(1)))],
  );
  return rows.toSpliced(1, 0, rowOf('-'.repeat(wide(0)), '-'.repeat(wide(1)))).join('\n');
}

const imported = (name: string) => `import { x } from './${name}.js'\n\n`;

/** As the editor writes it: with no blank line between definitions. */
const rendered = (blocks: Block[]) =>
  blocks.reduce((text, block, i) => {
    const close = block.shape === 'definition' && blocks[i - 1]?.shape === 'definition';
    return `${text}${i === 0 ? '' : close ? '\n' : '\n\n'}${sourceOf(block)}`;
  }, '');

/** Writes the references around `line` as the editor does: links in a line it `took`, text where nothing is defined. */
function writeAround(line: Line, took: boolean, definitions: Map<string, string>): void {
  const { before = '', after = '' } = line;
  const links = took ? inlined(`${before}\0${after}`, definitions) : `${before}\0${after}`;
  const text = links.replace(REFERENCE, (all, shown: string, label?: string) =>
    definitions.has(label || shown) ? all : all.replaceAll('[', '\\['),
  );
  [line.before, line.after] = text.split('\0');
}

/**
 * A text without what a new paragraph or a longer cell adds to it: white space, quote marks and wider columns. The editor
 * writes a component's list with another mark when the list before it has the same.
 */
const plainText = (text: string) =>
  text
    .replace(/-{2,}/g, '-')
    .replace(/^[*+](?= |$)/gm, '-')
    .replace(/^>/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Puts the caret in line `index` of `block`, which may be empty unless it is the first. */
async function selectLine({ shape, lines }: Block, index: number, at: number): Promise<void> {
  const first = lines[0]?.text ?? '';
  const text = lines[index]?.text;
  if (text) return select(text, at);
  if (shape === 'table') {
    // Never by way of another cell, which would write its references as links once left.
    const table = [...document.querySelectorAll('table')].find((each) => each.textContent.includes(first));
    act(() => table?.querySelectorAll<HTMLElement>('[contenteditable="true"]')[index]?.focus());
    return;
  }
  await select(first, 0);
  const field = document.activeElement;
  act(() =>
    getNearestEditorFromDOMNode(field)?.update(
      () => {
        const texts = $getRoot().getAllTextNodes();
        // Two lists with the same mark next to each other are one, so the item is counted from this list's first.
        const top = texts
          .find((node) => node.getTextContent().includes(first))
          ?.getParents()
          .find((node) => node.getType() === 'listitem');
        const item = top?.getParent()?.getChildAtIndex(top.getIndexWithinParent() + index);
        if (!$isElementNode(item) || !item.isEmpty()) throw new Error('the empty item is not there');
        item.select();
      },
      { discrete: true },
    ),
  );
}

describe.each<{ kind: Kind; what: string; mdx: string; changes: [from: string, to: string][] }>([
  ...(['page', 'fragment', 'docs'] as const).flatMap((kind) => [
    { kind, what: 'a paragraph', mdx: source(TEXT, 'Middle'), changes: [] },
    {
      kind,
      what: 'an address',
      mdx: source(TEXT, 'Middle [shop][]\n\n[shop]: https://old.example'),
      changes: [['old.example', 'new.example']] satisfies [string, string][],
    },
  ]),
  // Neither a page nor a fragment is saved with an import.
  {
    kind: 'docs',
    what: 'an import',
    mdx: imported('x') + source(TEXT, 'Middle'),
    changes: [['./x.js', './z.js']],
  },
])('a key pressed while a text ($kind) takes in $what that another program changed', ({ kind, mdx, changes }) => {
  test.each(['Rich text', 'Source', 'Diff'])('never brings the old text back (%s)', async (view) => {
    await open(kind, undefined, mdx);
    if (view !== 'Rich text') await openView(view);
    await select(TEXT.mine, 2);
    await typeOn('A');
    let stored = mdx;
    for (const [from, to] of [[TEXT.theirs, 'Elsewhere'] as const, ...changes]) {
      // oxlint-disable-next-line no-await-in-loop -- One change after another.
      expect(await written(from, to)).toBe(false);
      stored = stored.replace(from, to);
    }
    // Only where the text opens again is there none for a moment to take the key.
    const typed = await saveAndPressMeanwhile('K');
    if (changes.length === 0) expect(typed).toBe(true);
    const mine = typed ? 'MyAK paragraph' : 'MyA paragraph';
    await select(mine, mine.length);
    await typeOn('!');
    await saveByShortcut();
    expect(await body()).toBe(stored.replace(TEXT.mine, `${mine}!`).trim());
    expect(isOpenEditorDirty()).toBe(false);
  });
});

/** Set to run more of them. */
const SEEDS = Number(process.env.CARET_SEEDS ?? 60);

describe('a random text that another program changes anywhere', () => {
  beforeEach(noteInTheSite);
  // How many ended with the question which change to keep, and how many without a caret.
  let asked = 0;
  let lost = 0;
  afterAll(() => {
    expect(asked).toBeLessThan(SEEDS * 0.3);
    expect(lost).toBeLessThan(SEEDS * 0.05);
  });

  test.each(Array.from({ length: SEEDS }, (_, i) => i + 1))(
    'holds both sides and the next key once (%i)',
    async (seed) => {
      const next = random(seed * 7919);
      const below = (count: number) => Math.floor(next() * count);
      const pick = <T,>(from: readonly T[]): T => {
        const picked = from[below(from.length)];
        if (picked === undefined) throw new Error('nothing to pick from');
        return picked;
      };
      let ids = 0;
      const line = (shape: Block['shape'], text = `w${ids + 1} words`): Line => {
        const outside = shape === 'text' || shape === 'list' || shape === 'quote';
        const [before, after] = text && next() < 0.35 ? pick(outside ? [...AROUND, PICTURE_AFTER] : AROUND) : ['', ''];
        return { id: ++ids, text, before, after };
      };
      const define = (label: string): Block => ({
        id: ++ids,
        shape: 'definition',
        lines: [{ id: ids, text: `https://e.example/z${ids}` }],
        label,
        ...(next() < 0.4 && { title: `title ${ids}` }),
      });
      const make = (shape: Block['shape']): Block => {
        const full = shape === 'table' ? 2 : shape === 'list' || shape === 'noted list' ? 1 : 3;
        const count = shape === 'text' ? 1 : shape === 'table' ? 4 + 2 * below(2) : 1 + below(3);
        const lines = Array.from({ length: count }, (_, i) => line(shape, i >= full && next() < 0.4 ? '' : undefined));
        return { id: ++ids, shape, lines };
      };
      const kind = pick(['page', 'fragment', 'docs'] as const);
      const middle = Array.from({ length: 2 + below(4) }, () =>
        make(pick(['text', 'list', 'quote', 'table', 'note', 'noted list'] as const)),
      );
      for (const label of DEFINED) if (next() < 0.7) middle.splice(below(middle.length + 1), 0, define(label));
      if (next() < 0.4) {
        const note: Line = { id: ++ids, text: `w${ids} words`, before: '[^2]: ', after: ' of it' };
        middle.splice(below(middle.length + 1), 0, { id: ids, shape: 'text', lines: [note] });
      }
      const plain = (text: string): Block => ({ id: ++ids, shape: 'text', lines: [{ id: ids, text }] });
      const blocks: Block[] = [plain(TEXT.theirs), ...middle, plain(TEXT.mine)];
      // Neither a page nor a fragment is saved with an import.
      let head = kind === 'docs' && next() < 0.5 ? imported('x') : '';
      await open(kind, undefined, head + source(TEXT, rendered(middle)));
      const front = /^---\n[\s\S]*?\n---\n/.exec(await readFile(file, 'utf8'))?.[0] ?? '';
      const opened = structuredClone(blocks);

      // The author types a letter somewhere, and puts the caret anywhere, or in a new line of its own.
      const own = () => blocks.filter(({ shape }) => shape !== 'definition');
      // At the ends of a link a key goes beside it.
      const offsetIn = ({ text, before }: Line) =>
        before === '[' ? 1 + below(text.length - 1) : below(text.length + 1);
      const typed = pick(own());
      const letters = pick(typed.lines.filter(({ text }) => text));
      const split = offsetIn(letters);
      await selectLine(typed, typed.lines.indexOf(letters), split);
      await typeOn('A');
      letters.text = `${letters.text.slice(0, split)}A${letters.text.slice(split)}`;
      // Half of the time where a cell or a component's text has a reference: what that leads to is written elsewhere.
      const refers = own().filter(
        ({ shape, lines }) =>
          !['text', 'list', 'quote'].includes(shape) && lines.some((each) => each.before || each.after),
      );
      const at = pick(refers.length > 0 && next() < 0.5 ? refers : own());
      const empty = at.lines.findIndex((candidate) => candidate.text === '');
      const referring = at.lines.flatMap((each, i) => (each.before || each.after ? [i] : []));
      const index =
        empty >= 0 && next() < 0.5
          ? empty
          : referring.length > 0 && next() < 0.5
            ? pick(referring)
            : below(at.lines.length);
      const startLine = at.lines[index] ?? line(at.shape, '');
      const { text } = startLine;
      const inList = at.shape === 'list' || at.shape === 'noted list';
      const move =
        text === '' || at.shape === 'table' || startLine.before || startLine.after
          ? 'stay'
          : pick(inList ? ['stay', 'below'] : ['stay', 'below', 'above']);
      await selectLine(at, index, move === 'below' ? text.length : move === 'above' ? 0 : offsetIn(startLine));
      if (move === 'below') await enter();
      if (move === 'above') await enterAbove();
      if (move === 'below' && inList) at.lines.splice(index + 1, 0, line(at.shape, ''));
      const caret = at.lines[move === 'below' && inList ? index + 1 : index]?.id;

      // Another program changes any part of what is saved, but not what the author has yet to save.
      const unsaved = next() < 0.4;
      if (!unsaved && isOpenEditorDirty()) await saveByShortcut();
      const free = blocks.filter((block) => !unsaved || (block !== typed && (block !== at || move === 'stay')));
      const theirs = unsaved ? opened : structuredClone(blocks);
      const before = head + rendered(theirs);
      if (unsaved) {
        const definitions = definitionsIn(before);
        for (const block of own()) {
          const inBody = block.shape === 'note' || block.shape === 'noted list';
          const tookBody = inBody && (block === typed || (block === at && move !== 'stay'));
          for (const each of block.lines)
            writeAround(each, tookBody || (block.shape === 'table' && each === letters), definitions);
        }
      }
      const outside = () => head + theirs.filter(({ shape }) => shape === 'definition').map(sourceOf);
      const outsideBefore = outside();
      if (head && next() < 0.3) head = imported('z');
      if (next() < 0.3) {
        const label = pick([...DEFINED, 'p1']);
        const added = define(label);
        const place = below(theirs.length);
        const above = theirs[place]?.id;
        for (const all of [blocks, theirs]) {
          const now = all.findIndex(({ id }) => id === above);
          if (now >= 0) all.splice(now, 0, structuredClone(added));
        }
      }
      // The definition of what the caret's line refers to.
      const used = free.find(({ label }) => label && `${startLine.before}${startLine.after}`.includes(`[${label}]`));
      for (let changes = 1 + below(3); changes > 0 && free.length > 0; changes--) {
        // Where the caret is, a change is the hardest to show: half of them are in its block, and half of those in its line.
        const near = free.includes(at) && next() < 0.5;
        const { id, shape, lines } = near ? at : used && next() < 0.7 ? used : pick(free);
        const target = near && next() < 0.5 ? caret : pick(lines).id;
        const word = `z${++ids}`;
        const row = [line(shape, word), line(shape, '')];
        const deed = pick(['change', 'replace', 'insert', 'remove', 'new block', 'remove block']);
        for (const all of [blocks, theirs]) {
          const place = all.findIndex((block) => block.id === id);
          const block = all[place];
          if (!block) continue;
          const spot = block.lines.findIndex((candidate) => candidate.id === target);
          const found = block.lines[spot];
          const inRow = shape === 'table' ? spot - (spot % 2) : spot;
          if (deed === 'new block') all.splice(place, 0, { id: ids, shape: 'text', lines: [{ id: ids, text: word }] });
          else if (deed === 'remove block') {
            if (shape === 'definition' || all.filter((other) => other.shape !== 'definition').length > 2)
              all.splice(place, 1);
          } else if (!found) continue;
          else if (shape === 'definition') {
            if (deed === 'change') found.text = `${found.text}/${word}`;
            else if (deed === 'replace') found.text = `https://e.example/${word}`;
            else block.title = deed === 'insert' ? word : '';
          } else if (deed === 'change') found.text = `${found.text} ${word}`.trim();
          else if (deed === 'replace') found.text = word;
          else if (deed === 'insert') {
            if (shape === 'table') block.lines.splice(Math.max(2, inRow), 0, ...structuredClone(row));
            else block.lines.splice(spot, 0, ...structuredClone(row.slice(0, 1)));
          } else if (shape !== 'table') block.lines.splice(spot, block.lines.length > 1 ? 1 : 0);
          else if (inRow >= 2 && block.lines.length > 4) block.lines.splice(inRow, 2);
        }
      }
      const story = `${kind}, ${unsaved ? 'unsaved' : 'saved'}, the caret ${move} at "${text}" of\n${before}\n\n=>\n${head}${rendered(theirs)}`;
      const all = head + rendered(blocks);
      expect(await changedElsewhere(() => writeFile(file, `${front}${head}${rendered(theirs)}\n`))).toBe(false);
      if (unsaved) {
        await saveByShortcut();
        // Both changed one place: the author is asked, and nothing is written before the answer.
        if (writes.at(-1) === 412) {
          asked++;
          return;
        }
      }
      const back = await caretBack();
      if (cannotShow()) {
        expect(`${story}\n\n${inlined(all)}`).toContain('![pic](');
        expect(`${story}\n\n${meaning(await body())}`).toBe(`${story}\n\n${meaning(all)}`);
        return;
      }
      // The caret may be lost where something that other blocks can use has changed, and only there.
      if (!back && outside() === outsideBefore) lost++;
      const leaves = !back || next() < 0.2;
      if (leaves) {
        const other = pick(own().flatMap(({ lines }) => lines.filter((candidate) => candidate.text)));
        await select(other.text, offsetIn(other));
        // A cell or a component's text writes its references as links once it is left.
        const rewrites =
          !['text', 'list', 'quote'].includes(at.shape) && at.lines.some((each) => each.before || each.after);
        if (!back || !rewrites) expect(`${story}\n\nunsaved: ${isOpenEditorDirty()}`).toEndWith('unsaved: false');
      }
      await typeOn('K');
      expect(`${story}\n\nunsaved: ${isOpenEditorDirty()}`).toEndWith('unsaved: true');
      await saveByShortcut();
      const stored = await body();
      expect(`${story}\n\n${stored}\n\n${stored.split('K').length - 1} K`).toEndWith('\n\n1 K');
      expect(`${story}\n\n${meaning(stored.replace('K', ''))}`).toBe(`${story}\n\n${meaning(all)}`);
      // From a line that was empty it joins no other item of a list.
      if (!leaves && (text === '' || move !== 'stay'))
        expect(`${story}\n\n${stored}`).not.toMatch(/^[-*+] (?=.*K).{2,}$/m);
    },
  );
});
