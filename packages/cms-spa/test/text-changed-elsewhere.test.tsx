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
import { $createParagraphNode, $createTextNode, $getRoot, $isElementNode, getNearestEditorFromDOMNode } from 'lexical';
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

/** Opens a stored text of `kind` in the app: `middle` between its two paragraphs, or the text `mdx`. */
async function open(kind: Kind, middle = 'Middle', mdx = source(TEXT, middle)) {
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
