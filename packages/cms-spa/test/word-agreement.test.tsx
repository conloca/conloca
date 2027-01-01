/// <reference lib="dom" />
/**
 * An agreement pasted from Word, and the formatting that a document page and a text fragment hold, saved and opened
 * again: the whole app over the real client, router and files.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { checkDocumentMdx } from '@conloca/mdx/render';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  $getRoot,
  $getSelection,
  $selectAll,
  getNearestEditorFromDOMNode,
  KEY_DOWN_COMMAND,
  type LexicalEditor,
  SELECTION_CHANGE_COMMAND,
} from 'lexical';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { configureUI } from '../src/ui-config.js';
import {
  AGREEMENT,
  AGREEMENT_MARKDOWN,
  COMMENTED_LINE,
  FORMATTED_AGREEMENT,
  FORMATTED_FRAGMENT,
  FORMATTED_PAGE,
  wordClause,
  wordDocument,
  wordLine,
} from './word-agreement.js';

let dir: string;
let files: FileSystemContentAPI;
let told: string[];
const listen = (event: Event) => void (event instanceof CustomEvent && told.push(event.detail));

beforeEach(async () => {
  told = [];
  window.addEventListener('conloca:toast-error', listen);
  dir = await mkdtemp(join(tmpdir(), 'word-agreement-'));
  await mkdir(join(dir, 'locks'));
  await mkdir(join(dir, 'content'));
  await writeFile(
    join(dir, 'content', 'sites.json'),
    JSON.stringify({ sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
  );
  files = await FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async (mdx) => checkDocumentMdx(mdx, new Set())?.message,
  });
});

afterEach(async () => {
  cleanup();
  window.removeEventListener('conloca:toast-error', listen);
  configureUI({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

/** Opens the app and answers its text editor once that shows `text`. */
async function open(text: string): Promise<LexicalEditor> {
  cleanup();
  render(<CmsSpaApp />);
  return waitFor(() => {
    const root = document.querySelector<HTMLElement>('[contenteditable="true"]');
    const editor = root && getNearestEditorFromDOMNode(root);
    if (!editor || !root.textContent?.includes(text)) throw new Error('the text is not open');
    return editor;
  });
}

const typeLast = (editor: LexicalEditor, text: string) =>
  act(() => editor.update(() => void $getRoot().getAllTextNodes().at(-1)?.setTextContent(text), { discrete: true }));

const FILES = {
  page: 'content/default/pages/terms.en.mdx',
  fragment: 'content/fragments/fragments/terms.en.mdx',
};

/** Stores `mdx` as a text of `kind`, for the app to open; answers what saves the open text and reads its file. */
async function store(kind: 'page' | 'fragment', mdx: string) {
  const collection = `${kind}s`;
  const place =
    kind === 'page'
      ? ({ kind, site: 'default', collection, mdxPageSource: 'native' } as const)
      : ({ kind, collection, name: 'terms' } as const);
  const { id } = await files.createContent({
    ...place,
    type: 'mdx',
    locales: {
      en: { ...(kind === 'page' && { pathname: '/terms' }), meta: { title: 'Terms' }, content: { mdx } },
    },
  });
  const writes: number[] = [];
  const routes = createContentAPIRouter(files);
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    const response = await routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
    if (init?.method === 'PUT') writes.push(response.status);
    return response;
  };
  configureUI({
    contentClient: new ContentAPIClient({
      baseUrl: '/__cms/api',
      fetch: Object.assign(transport, { preconnect() {} }),
    }),
    apiBaseUrl: '/__cms/api',
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: { initialPath: `/${collection}/${id}`, onNavigate: () => {}, subscribe: () => () => {} },
  });
  return async () => {
    const button = screen.getByRole('button', { name: /^Save( edits)?$/ });
    await waitFor(() => expect(button.getAttribute('aria-disabled') === 'true').toBe(false));
    const before = writes.length;
    fireEvent.click(button);
    await waitFor(() => expect(writes.slice(before)).toEqual([200]));
    return (await readFile(join(dir, FILES[kind]), 'utf8')).replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  };
}

/** Pastes `copied`, HTML or what a copy put on the clipboard, over all of the text. */
function pasteOver(editor: LexicalEditor, copied: string | DataTransfer): void {
  const clipboardData = copied instanceof DataTransfer ? copied : new DataTransfer();
  if (typeof copied === 'string') clipboardData.setData('text/html', copied);
  act(() => {
    editor.update(() => $getRoot().select(0, $getRoot().getChildrenSize()), { discrete: true });
    editor
      .getRootElement()
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
}

test.each(['page', 'fragment'] as const)(
  'a %s keeps Word labels and restarts when a sub-item is added',
  async (kind) => {
    const save = await store(kind, 'Old\n');
    const editor = await open('Old');
    pasteOver(
      editor,
      wordDocument(
        wordClause(1, 'ARTICLE I', 'Terms'),
        wordClause(1, 'Article I.', 'Scope'),
        wordClause(1, 'Schedule 2 (a)', 'Prices'),
        wordClause(1, '§ 5', 'Fees'),
        wordClause(3, 'a)', 'First'),
        wordClause(4, '(iv)', 'Fourth'),
        wordClause(1, '·', 'Point'),
        wordClause(1, '1.', 'Start'),
        wordClause(1, '2.', 'Next'),
        wordClause(1, '1.', 'Restart').replace('lfo1', 'lfo2'),
        wordLine('Between'),
        wordClause(1, '2.', 'Continue').replace('lfo1', 'lfo2'),
        wordClause(2, '1.1', 'Clause'),
        wordClause(2, '2.3(a)', 'Duties'),
        wordClause(3, '(a)', 'Pay'),
        wordClause(3, '(b)', 'Deliver'),
        wordClause(1, '3.', 'End'),
      ),
    );
    act(() => {
      editor.update(
        () => {
          const second = $getRoot()
            .getAllTextNodes()
            .find((node) => node.getTextContent().endsWith('Deliver'));
          second?.selectEnd().insertParagraph();
          $getSelection()?.insertText('(c) Check');
        },
        { discrete: true },
      );
    });
    expect(await save()).toBe(`ARTICLE I Terms

Article I. Scope

Schedule 2 (a) Prices

§ 5 Fees

a) First

(iv) Fourth

- Point

1. Start
2. Next

1) Restart

Between

2. Continue

1.1 Clause

2.3(a) Duties

(a) Pay

(b) Deliver

(c) Check

3. End`);
  },
);

const item = (level: number, marker: string, text: string, font = 'Aptos') =>
  wordClause(level, marker, text).replace('mso-fareast-font-family:Aptos', `font-family:${font}`);

test.each(['page', 'fragment'] as const)('a %s distinguishes Word letters from custom bullets', async (kind) => {
  const save = await store(kind, 'Old\n');
  pasteOver(
    await open('Old'),
    `<style><!--
@list l0:level1 {mso-level-number-format:alpha-lower;}
@list l0:level2 {font-family:Webdings; mso-level-number-format: bullet;}
@list l1:level1 {mso-level-number-format:bullet;}
--></style>` +
      item(1, 'n', 'Notice') +
      item(1, 'o', 'Offer') +
      item(1, 'p', 'Payment') +
      item(2, 'g', 'Point', 'Webdings') +
      wordLine('Other lists') +
      item(1, 'q', 'Custom').replace('l0 level1', 'l1 level1') +
      item(3, '·', 'Solid', 'Symbol') +
      item(4, 'o', 'Hollow', 'Courier New') +
      item(5, 'v', 'Diamond', 'Wingdings') +
      wordLine('End'),
  );
  const markdown = `n Notice

o Offer

p Payment

- Point

Other lists

- Custom
  - Solid
    - Hollow
      - Diamond

End`;
  expect(await save()).toBe(markdown);
  typeLast(await open('End'), 'Changed');
  expect(await save()).toBe(markdown.replace('End', 'Changed'));
});

test.each(['page', 'fragment'] as const)('a %s keeps the clause numbers of an agreement', async (kind) => {
  const save = await store(kind, 'Old\n');
  pasteOver(await open('Old'), AGREEMENT);
  expect(await save()).toBe(AGREEMENT_MARKDOWN);

  // The last line changes and changes back: each save writes the whole text anew.
  const last = AGREEMENT_MARKDOWN.split('\n').at(-1) ?? '';
  const reopened = await open(last);
  typeLast(reopened, 'Changed.');
  expect(await save()).toBe(AGREEMENT_MARKDOWN.replace(last, 'Changed.'));
  typeLast(await open('Changed.'), last);
  expect(await save()).toBe(AGREEMENT_MARKDOWN);
});

test.each([
  [
    'page',
    FORMATTED_PAGE,
    'This page cannot hold everything you pasted. Not kept: underlined text, alignment, raised text, lowered text, picture sizes. The text is still there.',
  ],
  ['fragment', FORMATTED_FRAGMENT, undefined],
] as const)(
  'a %s keeps the text of a formatted agreement, what it can of the formatting, and names the rest once',
  async (kind, markdown, lost) => {
    const save = await store(kind, 'Old\n');
    pasteOver(await open('Old'), FORMATTED_AGREEMENT);
    expect(await save()).toBe(markdown);
    expect(told).toEqual(lost ? [lost] : []);

    typeLast(await open('The end.'), 'The end, typed on.');
    expect(await save()).toBe(markdown.replace('The end.', 'The end, typed on.'));
  },
);

test('a page takes the words around pictures that are only files on the computer, one of them linked', async () => {
  const save = await store('page', 'Old\n');
  const picture = '<img width=40 height=20 src="file:///C:/Temp/image001.png">';
  const pictures = `<a href="https://example.com/">${picture}</a>${picture}`;
  pasteOver(await open('Old'), wordDocument(wordLine('Before.'), wordLine(pictures), wordLine(`${pictures}After.`)));
  expect(await save()).toBe('Before.\n\nAfter.');
  expect(told).toEqual([
    'This page cannot hold everything you pasted. Not kept: pictures missing from the clipboard. The text is still there.',
  ]);
});

test('a page takes what is copied from a fragment, in a table too', async () => {
  await store(
    'fragment',
    `<u>One</u> and<br />two <kbd>K</kbd>

<div align="center">
  ## Middle
</div>

| <u>Head **<sub>low</sub>**</u><br />x |
| - |
| m<sup>2</sup> <img src="https://example.com/a.png" width="4" alt="A" /> |
`,
  );
  const fragment = await open('One');
  const copied = new DataTransfer();
  act(() => {
    fragment.update(() => void $selectAll(), { discrete: true });
    fragment
      .getRootElement()
      ?.dispatchEvent(new ClipboardEvent('copy', { clipboardData: copied, bubbles: true, cancelable: true }));
  });

  const save = await store('page', 'Old\n');
  pasteOver(await open('Old'), copied);
  expect((await save()).replace(/ +/g, ' ').replace(/-{2,}/g, '-')).toBe(`One and\\
two K

## Middle

| Head **low** x |
| - |
| m2 ![A](https://example.com/a.png) |`);
  expect(told).toEqual([
    'This page cannot hold everything you pasted. Not kept: underlined text, other formatting, alignment, lowered text, line breaks, raised text, picture sizes. The text is still there.',
  ]);
});

/** What each button of the toolbar makes of a word, and its shortcut; those a document page would refuse come last. */
const BUTTONS = [
  ['Bold', 'b', '**Word on**'],
  ['Italic', 'i', '_Word on_'],
  ['Strikethrough', null, '~~Word on~~'],
  ['Highlight', null, '==Word on=='],
  ['Bulleted list', null, '- Word on'],
  ['Numbered list', null, '1. Word on'],
  ['Check list', null, '- [ ] Word on'],
  ['Underline', 'u', '<u>Word on</u>'],
  ['Superscript', null, '<sup>Word on</sup>'],
  ['Subscript', null, '<sub>Word on</sub>'],
] as const;
const ONLY_IN_FRAGMENTS = ['Underline', 'Superscript', 'Subscript', 'Text alignment'];

const pressKey = (editor: LexicalEditor, key: string) =>
  editor.dispatchCommand(
    KEY_DOWN_COMMAND,
    new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, ctrlKey: true }),
  );

test.each(['page', 'fragment'] as const)(
  'a %s is saved with each button and shortcut its toolbar has',
  async (kind) => {
    const save = await store(kind, 'Word\n');
    /** What is saved once `press` was done to the word and more was typed; the plain word is saved again after. */
    const savedAfter = async (press: (editor: LexicalEditor) => void) => {
      const editor = await open('Word');
      act(() => {
        editor.update(() => void $selectAll(), { discrete: true });
        editor.dispatchCommand(SELECTION_CHANGE_COMMAND, undefined);
      });
      act(() => press(editor));
      typeLast(editor, 'Word on');
      const saved = await save();
      pasteOver(editor, '<p>Word</p>');
      expect(await save()).toBe('Word');
      return saved;
    };
    await open('Word');
    for (const name of ONLY_IN_FRAGMENTS)
      expect(screen.queryAllByLabelText(name)).toHaveLength(kind === 'page' ? 0 : 1);

    for (const [name, key, markdown] of BUTTONS) {
      const isOffered = kind === 'fragment' || !ONLY_IN_FRAGMENTS.includes(name);
      if (isOffered)
        // oxlint-disable-next-line no-await-in-loop -- one after another, each from the plain word.
        expect(await savedAfter(() => fireEvent.click(screen.getByLabelText(name)))).toBe(markdown);
      if (key)
        // oxlint-disable-next-line no-await-in-loop -- one after another, each from the plain word.
        expect(await savedAfter((editor) => pressKey(editor, key))).toBe(isOffered ? markdown : 'Word on');
    }
  },
);

/** The editor of the last cell of the table in `editor`. */
const cellOf = (editor: LexicalEditor) =>
  waitFor(() => {
    const cells = editor.getRootElement()?.querySelectorAll('td [contenteditable="true"]') ?? [];
    const inside = getNearestEditorFromDOMNode(cells[cells.length - 1] ?? null);
    if (!inside) throw new Error('the cell is not open');
    return inside;
  });

test('the shortcut for underlined text leaves a table cell of a page as it is', async () => {
  const save = await store('page', '| Head |\n| ---- |\n| Cell |\n');
  const editor = await open('Head');
  const cell = await cellOf(editor);
  act(() => {
    cell.getRootElement()?.focus();
    cell.update(() => void $selectAll(), { discrete: true });
    pressKey(cell, 'u');
    cell.update(() => $getRoot().selectEnd().insertText('s'), { discrete: true });
  });
  expect(await save()).toBe('| Head  |\n| ----- |\n| Cells |');
});

test('a comment pasted into a table cell leaves only the words it is about', async () => {
  const save = await store('page', '| Head |\n| ---- |\n| Cell |\n');
  pasteOver(await cellOf(await open('Head')), COMMENTED_LINE);
  expect(await save()).toBe('| Head            |\n| --------------- |\n| Pay in advance. |');
});
