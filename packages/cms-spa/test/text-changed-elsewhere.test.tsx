/// <reference lib="dom" />
/**
 * A text page or a fragment open in the local editor: another program changes its file, and the shortcut saves it with
 * the caret in one of its fields. The whole app runs here over the real client, router and files, so what a test
 * expects of a save is read from the file.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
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
  $isElementNode,
  getNearestEditorFromDOMNode,
  UNDO_COMMAND,
} from 'lexical';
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
  files = await store();
  writes = [];
  readGate = undefined;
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

const store = (options: { mdxPagesRoot?: string } = {}) =>
  FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async () => undefined,
    ...options,
  });

type Kind = 'page' | 'fragment';

/**
 * Opens a stored text of `kind` in the app: `middle` between its two paragraphs, or the text `mdx`. A page of the
 * site's own `documentation` folder shows components as the site renders them.
 */
async function open(kind: Kind, middle = 'Middle', mdx = source(TEXT, middle), documentation = false) {
  if (documentation) files = await store({ mdxPagesRoot: join(dir, 'docs') });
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
        content: { mdx },
      },
    },
  });
  if (!id) throw new Error('the entry was not created');
  file = join(dir, 'content', kind === 'page' ? 'default/pages/guide.en.mdx' : 'fragments/fragments/footer.en.mdx');
  if (documentation) file = join(dir, 'docs', 'guide.mdx');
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
  await waitFor(() => {
    expect(editable() === null).toBe(false);
    for (const text of Object.values(TEXT)) if (mdx.includes(text)) expect(paragraphs()).toContain(text);
  });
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

const write = async (from: string, to: string) => writeFile(file, (await readFile(file, 'utf8')).replace(from, to));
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
  await open(kind, middle, undefined, documentation);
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
