/// <reference lib="dom" />
/**
 * Several lines pasted into a table cell, a component or a list of a text. The whole app runs here over the real client, router
 * and files: what is saved is read from the file, and what a reload shows from the app opened again.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { checkDocumentMdx, defineFragmentComponents } from '@conloca/mdx/render';
import { NestedLexicalEditor } from '@mdxeditor/editor';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $selectAll,
  COPY_COMMAND,
  getNearestEditorFromDOMNode,
  KEY_ENTER_COMMAND,
  type LexicalEditor,
  PASTE_COMMAND,
  type ParagraphNode,
  UNDO_COMMAND,
} from 'lexical';
import type { MdxJsxTextElement } from 'mdast-util-mdx-jsx';
import type { ReactNode } from 'react';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { setMdxComponents } from '../src/mdx-components.js';
import { setSiteRender } from '../src/site-render.js';
import { configureUI } from '../src/ui-config.js';
import { commented, commentList } from './word-agreement.js';

/** `docs` is a documentation page: its components mount their text otherwise than a page's own. */
type Kind = 'page' | 'fragment' | 'docs';
const FILES = {
  page: 'content/default/pages/guide.en.mdx',
  fragment: 'content/fragments/fragments/footer.en.mdx',
  docs: 'docs/guide.mdx',
} satisfies Record<Kind, string>;

const CELL = '| Head  |\n| ----- |\n| Start |';
const ONE_LINE = '<Note>Start</Note>';
const BODY = '<Note>\n\nStart\n\n</Note>';

const Note = ({ children }: { children?: ReactNode }) => <aside>{children}</aside>;

let dir: string;
let files: FileSystemContentAPI;
let file: string;
let id: string;
let writes: number[];
let told: string[];
const listen = (event: Event) => void (event instanceof CustomEvent && told.push(event.detail));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pasted-lines-'));
  await Promise.all(['locks', 'content', 'docs'].map((name) => mkdir(join(dir, name))));
  await writeFile(
    join(dir, 'content', 'sites.json'),
    JSON.stringify({
      sites: { default: { locales: ['en'], defaultLocale: 'en', mdxPages: join(dir, 'docs') } },
      globalLocales: ['en'],
    }),
  );
  files = await FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async (mdx) => checkDocumentMdx(mdx, new Set(['Note']))?.message,
  });
  writes = [];
  told = [];
  window.addEventListener('conloca:toast-error', listen);
  setSiteRender({ vocabulary: defineFragmentComponents({ components: { Note } }) });
  setMdxComponents([{ name: 'Note', kind: 'flow', hasChildren: true }]);
});

afterEach(async () => {
  cleanup();
  window.removeEventListener('conloca:toast-error', listen);
  configureUI({});
  setMdxComponents([]);
  setSiteRender({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

const NESTED = '[contenteditable="true"] [contenteditable="true"]';

/** The editor of the table cell or the component in the text. */
const field = () =>
  waitFor(() => {
    const inside = document.querySelectorAll(NESTED);
    // The innermost: a component can be in a cell.
    const editor = getNearestEditorFromDOMNode(inside[inside.length - 1] ?? null);
    if (!editor) throw new Error('the text is not open');
    return editor;
  });

async function show(kind: Kind, renderEndpoint = false) {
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
    // Without the site's own render of a component its text stands in the labelled card.
    renderEndpoint,
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: {
      initialPath: `/${kind === 'fragment' ? 'fragments' : 'pages'}/${id}`,
      onNavigate: () => {},
      subscribe: () => () => {},
    },
  });
  render(<CmsSpaApp />);
  return field();
}

/** Stores `mdx` as a text of `kind` and opens it; answers the editor of the cell or component in it. */
async function open(kind: Kind, mdx: string, renderEndpoint?: boolean) {
  const entry =
    kind === 'fragment'
      ? ({ kind, collection: 'fragments', type: 'mdx', name: 'footer' } as const)
      : ({
          kind: 'page',
          site: 'default',
          collection: 'pages',
          type: 'mdx',
          mdxPageSource: kind === 'docs' ? 'external' : 'native',
        } as const);
  const pathname = kind === 'fragment' ? undefined : '/guide';
  const created = await files.createContent({
    ...entry,
    locales: { en: { pathname, meta: { title: 'Guide' }, content: { mdx: `${mdx}\n` } } },
  });
  if (!created.id) throw new Error('the entry was not created');
  id = created.id;
  file = join(dir, FILES[kind]);
  return show(kind, renderEndpoint);
}

/** The list items `editor` shows: the lists around each, and its lines. */
const itemsIn = (editor: LexicalEditor) =>
  [...(editor.getRootElement()?.querySelectorAll('li') ?? [])]
    .filter((item) => !item.querySelector('ul, ol'))
    .map((item) => {
      let depth = 0;
      for (let list = item.closest('ul, ol'); list; list = list.parentElement?.closest('ul, ol') ?? null) depth++;
      return `${depth} ${item.innerHTML.replace(/<br[^>]*>/g, '/').replace(/<[^>]*>/g, '')}`;
    });

/** What a field shows, line by line. The test DOM's `innerText` leaves line breaks out. */
const linesIn = (editor: LexicalEditor) =>
  (editor.getRootElement()?.innerHTML ?? '')
    .replace(/<br data-lexical-managed-linebreak[^>]*>/g, '')
    .replace(/<br[^>]*>|<\/(?:p|li|h\d)>/g, '\n')
    .replace(/<[^>]*>/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** Pastes `data` where `$select` puts the caret: at the end of the text, unless told otherwise. */
async function paste(
  editor: LexicalEditor,
  data: Record<string, string>,
  $select: () => void = () => $getRoot().selectEnd(),
) {
  const clipboardData = new DataTransfer();
  for (const [type, content] of Object.entries(data)) clipboardData.setData(type, content);
  await act(async () => {
    editor.update($select, { discrete: true });
    editor.dispatchCommand(PASTE_COMMAND, new ClipboardEvent('paste', { clipboardData }));
  });
}

/** The text in the file after a save by the shortcut, without what lines up a table's columns. */
async function saved() {
  const before = writes.length;
  fireEvent.keyDown(document, { key: 's', metaKey: true });
  await waitFor(() => expect(writes).toHaveLength(before + 1));
  expect(writes.at(-1)).toBe(200);
  const text = (await readFile(file, 'utf8')).replace(/^---\n[\s\S]*?\n---\n/, '');
  return text.replace(/ +/g, ' ').replace(/-{2,}/g, '-').trim();
}

async function reload(kind: Kind) {
  cleanup();
  return show(kind);
}

const cellWith = (text: string) => `| Head |\n| - |\n| ${text} |`;
const notKept = (place: string, words: string) =>
  `${place} cannot hold everything you pasted. Not kept: ${words}. The text is still there.`;

/** A list item as the Word desktop app copies it: a paragraph with its number as text. */
const wordItem = (number: string, text: string) =>
  `<p class=MsoListParagraph style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]>` +
  `<span style='mso-list:Ignore'>${number}<span>&nbsp;&nbsp;</span></span><![endif]>${text}<o:p></o:p></p>`;
/** The comment in it goes with its text wherever the list is pasted. */
const WORD = {
  'text/html': `<h2>Uno<o:p></o:p></h2>${wordItem('1.', commented(1, 'Dos'))}${wordItem('2.', 'Tres')}${commentList('A comment')}`,
};

const TWO = ['Uno', 'Dos'];
const FIVE = ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco'];

describe.each(['page', 'fragment', 'docs'] as const)('lines pasted in a text (%s)', (kind) => {
  // The save check of a page's own text refuses every HTML tag, `<br />` too.
  const isMarkdownOnly = kind === 'page';

  describe.each<[string, string[], Record<string, string>]>([
    ['two lines of plain text', TWO, { 'text/plain': TWO.join('\n') }],
    ['five lines of plain text', FIVE, { 'text/plain': FIVE.join('\r\n') }],
    ['two paragraphs', TWO, { 'text/html': TWO.map((line) => `<p>${line}</p>`).join('') }],
    ['five lines of HTML', FIVE, { 'text/html': `<div>${FIVE.join('<br>')}</div>` }],
  ])('%s', (_, [first = '', ...rest], data) => {
    test('are all in a table cell after a save and a reload', async () => {
      const cell = await open(kind, CELL);
      await paste(cell, data);
      const lines = [`Start${first}`, ...rest];
      const shown = isMarkdownOnly ? [lines.join(' ')] : lines;
      expect(linesIn(cell)).toEqual(shown);
      expect(await saved()).toBe(cellWith(lines.join(isMarkdownOnly ? ' ' : '<br />')));
      expect(told).toEqual(isMarkdownOnly ? [notKept('Table cells', 'line breaks')] : []);
      expect(linesIn(await reload(kind))).toEqual(shown);
    });

    test.each([
      ['a one-line component', ONE_LINE],
      ['a component', BODY],
    ])('are all in %s after a save and a reload', async (_place, mdx) => {
      const body = await open(kind, mdx);
      await paste(body, data);
      const lines = [`Start${first}`, ...rest];
      expect(linesIn(body)).toEqual(lines);
      // Lines that a `<br>` ends are one paragraph, as on the page they come from.
      const between = mdx === BODY && !data['text/html']?.includes('<br>') ? '\n\n' : '\\\n';
      expect(await saved()).toBe(mdx.replace('Start', lines.join(between)));
      expect(told).toEqual([]);
      expect(linesIn(await reload(kind))).toEqual(lines);
    });
  });

  test.each([
    ['a table cell', CELL],
    ['a one-line component', ONE_LINE],
    ['a component', BODY],
  ])('that look like Markdown stay the same words in %s after a reload', async (_, mdx) => {
    const editor = await open(kind, mdx);
    const lines = ['', '- Uno', '1. Dos', '# Tres', '> Cuatro', '---', '| a | b |', '<b> {x} \\\\', '==='];
    await paste(editor, { 'text/plain': lines.join('\n') });
    const shown = linesIn(editor);
    expect(shown.join(' ')).toBe(
      ['Start', ...lines.slice(1)].join(' ').replace('<b>', '&lt;b&gt;').replace('> C', '&gt; C'),
    );
    await saved();
    expect(linesIn(await reload(kind))).toEqual(shown);
  });

  test('keep bold text and a link, without the empty line between them', async () => {
    const html = '<p>Uno <b>bold</b></p><p></p><p>&nbsp;</p><p>See <a href="https://example.com/a">the<br>link</a></p>';
    const cell = await open(kind, CELL);
    await paste(cell, { 'text/html': html });
    const [gap, inLink] = isMarkdownOnly ? [' ', ' '] : ['<br />', '<br />'];
    expect(await saved()).toBe(cellWith(`StartUno **bold**${gap}See [the${inLink}link](https://example.com/a)`));
  });

  // What the blocks become in a line of text, and what the writer is told of.
  const BLOCKS: [string, string, string[], string | null][] = [
    ['a list', '<ul><li>Uno<ul><li>Dos</li></ul></li><li>Tres</li></ul>', ['Uno', 'Dos', 'Tres'], 'lists'],
    ['a heading', '<h2>Uno</h2><p>Dos</p>', TWO, 'headings'],
    [
      'a picture',
      '<p>Uno</p><p><img src="https://example.com/a.png" alt="Pic"></p>',
      ['Uno', '![Pic](https://example.com/a.png)'],
      null,
    ],
    [
      'a table',
      '<table><tr><td><p>Uno</p></td><td>Dos</td></tr><tr><td><b>Tres</b></td><td></td></tr></table>',
      ['Uno', 'Dos', '**Tres**'],
      'tables',
    ],
    [
      'a quote, code and a divider',
      '<blockquote>Uno</blockquote><hr><pre>Dos\nTres</pre>',
      ['Uno', 'Dos', 'Tres'],
      null,
    ],
  ];

  test.each(BLOCKS)(
    '%s pasted in a table cell keeps its words, and the rest is named',
    async (what, html, lines, lost) => {
      const cell = await open(kind, CELL);
      await paste(cell, { 'text/html': html });
      expect(await saved()).toBe(cellWith(`Start${lines.join(isMarkdownOnly ? ' ' : '<br />')}`));
      const words = [
        what.startsWith('a quote') ? 'quotes, dividers, code blocks' : lost,
        isMarkdownOnly ? 'line breaks' : null,
      ].filter(Boolean);
      expect(told).toEqual(words.length > 0 ? [notKept('Table cells', words.join(', '))] : []);
    },
  );

  test.each(BLOCKS)(
    '%s pasted in a one-line component keeps its words, and the rest is named',
    async (what, html, lines, lost) => {
      const body = await open(kind, ONE_LINE);
      await paste(body, { 'text/html': html });
      expect(await saved()).toBe(ONE_LINE.replace('Start', `Start${lines.join('\\\n')}`));
      const words = what.startsWith('a quote') ? 'quotes, dividers, code blocks' : lost;
      expect(told).toEqual(words ? [notKept('This component', words)] : []);
    },
  );

  test.each([
    ['a table cell', CELL, 'Table cells'],
    ['a one-line component', ONE_LINE, 'This component'],
  ])(
    'a heading and a list from Word pasted in %s keep their words and numbers, and both are named',
    async (_, mdx, place) => {
      const editor = await open(kind, mdx);
      const before = linesIn(editor);
      await paste(editor, WORD);
      const lines = ['StartUno', '1.\u00a0\u00a0Dos', '2.\u00a0\u00a0Tres'];
      const isCell = mdx === CELL;
      expect(await saved()).toBe(
        isCell ? cellWith(lines.join(isMarkdownOnly ? ' ' : '<br />')) : mdx.replace('Start', lines.join('\\\n')),
      );
      expect(told).toEqual([notKept(place, `headings, lists${isCell && isMarkdownOnly ? ', line breaks' : ''}`)]);
      const shown = linesIn(editor);
      await act(async () => void editor.dispatchCommand(UNDO_COMMAND, undefined));
      expect(linesIn(editor)).toEqual(before);
      expect(linesIn(await reload(kind))).toEqual(shown);
    },
  );

  // Written as an HTML tag, which a page's own text refuses anywhere.
  test.if(!isMarkdownOnly)('pictures with a size stay on their lines of a one-line component', async () => {
    const body = await open(kind, ONE_LINE);
    const pasted = '<p><img width="40" height="20" src="https://example.com/a.png" alt="Pic"></p>';
    await paste(body, { 'text/html': `<p>Uno</p>${pasted}<p>Dos</p>${pasted}` });
    const picture = '&#x20;<img height="20" width="40" alt="Pic" src="https://example.com/a.png" />';
    expect(await saved()).toBe(ONE_LINE.replace('Start', ['StartUno', picture, 'Dos', picture].join('\\\n')));
    const again = await reload(kind);
    expect(linesIn(again)).toEqual(['StartUno', 'Dos']);
    expect(JSON.stringify(again.getEditorState()).match(/"type":"image"/g)).toHaveLength(2);
  });

  test.each([
    ['a table cell', cellWith(ONE_LINE)],
    ['a heading', `### ${ONE_LINE}`],
  ])('lines pasted in a one-line component in %s are kept there', async (_, mdx) => {
    const body = await open(kind, mdx);
    await paste(body, { 'text/plain': TWO.join('\n') });
    expect(await saved()).toBe(mdx.replace('Start', `StartUno${isMarkdownOnly ? ' ' : '<br />'}Dos`));
    expect(told).toEqual(isMarkdownOnly ? [notKept('This component', 'line breaks')] : []);
  });

  test.each([
    ['with a text leaves its words, and is named', TWO, 'Dos', [notKept('This component', 'components')]],
    ['without one is kept', [], '&#x20;<Note />', []],
  ])('a component %s, copied in the editor and pasted in a one-line component', async (_, lines, last, message) => {
    const body = await open(kind, ONE_LINE);
    const nodes = [
      { type: 'paragraph', version: 1, children: [{ type: 'text', version: 1, text: 'Cero' }] },
      {
        type: 'jsx',
        version: 1,
        mdastNode: {
          type: 'mdxJsxFlowElement',
          name: 'Note',
          attributes: [],
          children: lines.map((value) => ({ type: 'paragraph', children: [{ type: 'text', value }] })),
        },
      },
    ];
    await paste(body, { 'application/x-lexical-editor': JSON.stringify({ namespace: 'NestedEditor', nodes }) });
    const stored = ['StartCero', ...lines.slice(0, -1), last];
    expect(await saved()).toBe(ONE_LINE.replace('Start', stored.join('\\\n')));
    expect(told).toEqual(message);
    await reload(kind);
    expect(document.querySelector('[data-mdx-block]')?.textContent).toContain(`StartCero${lines.join('')}`);
  });

  test('a heading, a list, a picture and a table pasted on an empty line of a component are kept', async () => {
    const body = await open(kind, BODY);
    act(() => body.update(() => void $getRoot().append($createParagraphNode()), { discrete: true }));
    await paste(body, {
      'text/html':
        '<h2>Uno</h2><ul><li>Dos</li></ul><p><img src="https://example.com/a.png" alt="Pic"></p>' +
        '<table><tr><td>Tres</td></tr><tr><td>Cuatro</td></tr></table><p>Cinco</p>',
    });
    const stored = await saved();
    expect(stored).toBe(
      BODY.replace(
        'Start',
        'Start\n\n## Uno\n\n- Dos\n\n![Pic](https://example.com/a.png)\n\n| Tres |\n| - |\n| Cuatro |\n\nCinco',
      ),
    );
    expect(told).toEqual([]);
  });

  test.each([
    ['a table cell', CELL],
    ['a one-line component', ONE_LINE],
    ['a component', BODY],
  ])('one line pasted in %s is part of the line it is pasted in', async (_, mdx) => {
    const editor = await open(kind, mdx);
    await paste(editor, { 'text/html': '<p>Uno <i>dos</i></p>' });
    const stored = mdx === CELL ? cellWith('StartUno _dos_') : mdx.replace('Start', 'StartUno _dos_');
    expect(await saved()).toBe(stored);
    expect(told).toEqual([]);
  });

  test.each([
    ['a table cell', CELL],
    ['a one-line component', ONE_LINE],
    ['a component', BODY],
  ])('one undo takes five lines out of %s again', async (_, mdx) => {
    const editor = await open(kind, mdx);
    const before = linesIn(editor);
    await paste(editor, { 'text/plain': FIVE.join('\n') });
    expect(linesIn(editor)).not.toEqual(before);
    await act(async () => void editor.dispatchCommand(UNDO_COMMAND, undefined));
    expect(linesIn(editor)).toEqual(before);
    // Something to save: the text is as it was.
    act(() => editor.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true }));
    expect(await saved()).toBe(mdx === CELL ? cellWith('Start!') : mdx.replace('Start', 'Start!'));
  });

  const LIST = '- alpha\n  - beta\n  - gamma\n- delta';

  test.each([
    ['the text', `${LIST}\n\n${ONE_LINE}`],
    ['a component', BODY.replace('Start', LIST)],
  ])('paragraphs pasted at a nested point of a list in %s are saved as they are shown', async (place, mdx) => {
    const inText = place === 'the text';
    const shownIn = (inside: LexicalEditor) => {
      const editor = inText ? getNearestEditorFromDOMNode(document.querySelector('[contenteditable="true"]')) : inside;
      if (!editor) throw new Error('the text is not open');
      return editor;
    };
    const editor = shownIn(await open(kind, mdx));
    const before = itemsIn(editor);
    await paste(editor, { 'text/html': FIVE.map((line) => `<p>${line}</p>`).join('') }, () => {
      const beta = $getRoot()
        .getAllTextNodes()
        .find((node) => node.getTextContent() === 'beta');
      beta?.selectEnd();
    });
    const lines = ['1 alpha', '2 betaUno', '1 Dos//Tres//Cuatro//Cinco', '2 gamma', '1 delta'];
    expect(itemsIn(editor)).toEqual(lines);
    const pasted = '- alpha\n\n  - betaUno\n\n  Dos\n\n  Tres\n\n  Cuatro\n\n  Cinco\n\n  - gamma\n- delta';
    expect(await saved()).toBe(mdx.replace(LIST, pasted).replace(/ +/g, ' '));
    await act(async () => void editor.dispatchCommand(UNDO_COMMAND, undefined));
    expect(itemsIn(editor)).toEqual(before);
    expect(itemsIn(shownIn(await reload(kind)))).toEqual(lines);
  });

  test('Enter in a one-line component starts a line that is saved', async () => {
    const body = await open(kind, ONE_LINE);
    await act(async () => {
      body.update(() => void $getRoot().selectEnd(), { discrete: true });
      body.dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(await saved()).toBe(ONE_LINE.replace('Start', 'Start\\\n&#x20;'));
    act(() => body.update(() => $getRoot().selectEnd().insertText('Uno'), { discrete: true }));
    expect(await saved()).toBe(ONE_LINE.replace('Start', 'Start\\\nUno'));
    expect(linesIn(await reload(kind))).toEqual(['Start', 'Uno']);
  });

  test('Enter in a table cell goes to the next row, and a second block in it is saved all the same', async () => {
    const cell = await open(kind, CELL);
    await act(async () => {
      cell.update(() => void $getRoot().selectEnd(), { discrete: true });
      cell.dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent('keydown', { key: 'Enter' }));
    });
    expect(linesIn(cell)).toEqual(['Start']);
    act(() =>
      cell.update(() => void $getRoot().append($createParagraphNode().append($createTextNode('Uno'))), {
        discrete: true,
      }),
    );
    expect(await saved()).toBe(cellWith(isMarkdownOnly ? 'Start Uno' : 'Start<br />Uno'));
    expect(told).toEqual([]);
  });
});

const THREE = ['Uno', 'Dos', 'Tres'];
const TEN = Array.from({ length: 10 }, (_, index) => `Line ${index + 1}`);
/** As Google Docs copies paragraphs: all in a `<b>` that is not bold, weights in styles. */
const docs = (lines: string[]) =>
  `<b style="font-weight:normal;" id="docs-internal-guid-1">${lines
    .map((line) => `<p dir="ltr"><span style="font-weight:400;white-space:pre-wrap;">${line}</span></p>`)
    .join('')}</b><br class="Apple-interchange-newline">`;

/** Puts the caret in the text node `text`, `offset` characters from its start, or selects from there to `to`. */
const $caret = (text: string, offset: number, to?: [text: string, offset: number]) => {
  const texts = $getRoot().getAllTextNodes();
  const start = texts.find((node) => node.getTextContent() === text);
  const end = to && texts.find((node) => node.getTextContent() === to[0]);
  if (!start || (to && !end)) throw new Error(`no text ${text}`);
  const selection = start.select(offset, offset);
  if (to && end) selection.focus.set(end.getKey(), to[1], 'text');
};
/** Puts the caret between two nodes of the line, where the browser puts it on a line without text. */
const $caretAt = (offset: number) => void $getRoot().getFirstChildOrThrow<ParagraphNode>().select(offset, offset);

/** `|` is where the pasted lines go; what else changes is what was selected. */
const BESIDE_BREAKS: [string, string, () => void, string][] = [
  ['before the break', 'one<br />two', () => $caret('one', 3), 'one|<br />two'],
  ['after the break', 'one<br />two', () => $caret('two', 0), 'one<br />|two'],
  ['in the text after the break', 'one<br />two', () => $caret('two', 1), 'one<br />t|wo'],
  ['after the first of two breaks', 'one<br />two<br />three', () => $caret('two', 0), 'one<br />|two<br />three'],
  ['before the last of three breaks', 'a<br />b<br />c<br />d', () => $caret('c', 1), 'a<br />b<br />c|<br />d'],
  ['on the empty line between two breaks', 'one<br /><br />two', () => $caretAt(2), 'one<br />|<br />two'],
  ['on the empty line at the end', 'one<br />', () => $caretAt(2), 'one<br />|'],
  [
    'before a break with an attribute',
    'one<br class="wide" />two',
    () => $caret('one', 3),
    'one|<br class="wide" />two',
  ],
  [
    'after a link before the break',
    '[one](https://example.com/a)<br />two',
    () => $getRoot().getAllTextNodes()[0]?.getParentOrThrow().selectNext(0, 0),
    '[one](https://example.com/a)|<br />two',
  ],
  [
    'after a picture before the break',
    '![Pic](https://example.com/a.png)<br />two',
    () => $caretAt(1),
    '![Pic](https://example.com/a.png)|<br />two',
  ],
  ['before bold text after the break', 'one<br />**two**', () => $caret('one', 3), 'one|<br />**two**'],
  ['over a selection across a break', 'one<br />two', () => $caret('one', 1, ['two', 1]), 'o|wo'],
  ['over the whole text', 'one<br />two', () => void $selectAll(), '|'],
];

// A page's own text refuses the tag, so it holds no such break.
describe.each([
  ['a table cell', cellWith, '<br />'],
  ['a one-line component', (text: string) => `<Note>${text}</Note>`, '\\\n'],
])('lines pasted in %s that already has a line break', (_place, holding, separator) => {
  test.each(BESIDE_BREAKS)('are all kept %s', async (_, before, $select, after) => {
    const editor = await open('fragment', holding(before));
    const shownBefore = linesIn(editor);
    await paste(editor, { 'text/plain': THREE.join('\n') }, $select);
    const shown = linesIn(editor);
    expect(await saved()).toBe(holding(after.replace('|', THREE.join(separator))));
    await act(async () => void editor.dispatchCommand(UNDO_COMMAND, undefined));
    expect(linesIn(editor)).toEqual(shownBefore);
    expect(linesIn(await reload('fragment'))).toEqual(shown);
  });

  test.each<[string, string[], Record<string, string>]>([
    ['two lines of plain text', TWO, { 'text/plain': TWO.join('\n') }],
    ['ten lines of plain text', TEN, { 'text/plain': TEN.join('\r\n') }],
    ['three paragraphs from Google Docs', THREE, { 'text/html': docs(THREE) }],
    [
      'three paragraphs from Word',
      THREE,
      { 'text/html': THREE.map((line) => `<p class=MsoNormal>${line}<o:p></o:p></p>`).join('\n') },
    ],
  ])('are all kept: %s', async (_, lines, data) => {
    const editor = await open('docs', holding('one<br />two'));
    await paste(editor, data, () => $caret('one', 3));
    expect(linesIn(editor)).toEqual([`one${lines[0]}`, ...lines.slice(1), 'two']);
    expect(await saved()).toBe(holding(`one${lines.join(separator)}<br />two`));
    expect(told).toEqual([]);
  });

  test('do not take in what is typed after a break copied with them', async () => {
    const editor = await open('fragment', holding('one<br />two'));
    const copied = new DataTransfer();
    act(() => {
      editor.update(() => $caret('one', 0, ['two', 0]), { discrete: true });
      editor.dispatchCommand(COPY_COMMAND, new ClipboardEvent('copy', { clipboardData: copied }));
    });
    const type = 'application/x-lexical-editor';
    await paste(editor, { [type]: copied.getData(type) }, () => $caret('two', 0));
    act(() => editor.update(() => $getSelection()?.insertText('Uno '), { discrete: true }));
    expect(await saved()).toBe(holding('one<br />one<br />Uno two'));
  });
});

test.each([
  ['plain text that ends with an empty line', { 'text/plain': 'Uno\nDos\n' }, 'oneUno<br />Dos<br />Tres<br />two'],
  ['paragraphs from Google Docs', { 'text/html': docs(TWO) }, 'oneUno<br />DosTres<br />two'],
])('what is typed after %s goes on where the paste ended', async (_, data, after) => {
  const cell = await open('fragment', cellWith('one<br />two'));
  await paste(cell, data, () => $caret('one', 3));
  act(() => cell.update(() => $getSelection()?.insertText('Tres'), { discrete: true }));
  expect(await saved()).toBe(cellWith(after));
});

test('what is typed between a picture and a line break of a table cell is saved', async () => {
  const cell = await open('fragment', cellWith('![Pic](https://example.com/a.png)<br />two'));
  // As the browser reports the caret there: a place among the line's nodes, right before the tag.
  await act(async () => {
    const line = cell.getRootElement()?.firstElementChild;
    if (!line) throw new Error('the cell is empty');
    cell.getRootElement()?.focus();
    window.getSelection()?.collapse(line, 1);
    document.dispatchEvent(new Event('selectionchange'));
  });
  act(() => cell.update(() => $getSelection()?.insertText('Uno'), { discrete: true }));
  expect(linesIn(cell)).toEqual(['Uno', 'two']);
  expect(await saved()).toBe(cellWith('![Pic](https://example.com/a.png)Uno<br />two'));
});

/** The editor in the text whose own text, without that of the components in it, starts with `text`. */
const child = (text: string) =>
  waitFor(() => {
    const editor = [...document.querySelectorAll(NESTED)]
      .map((element) => getNearestEditorFromDOMNode(element))
      .find((inner) => inner?.read(() => $getRoot().getTextContent().trim().startsWith(text)));
    if (!editor) throw new Error(`no child shows ${text}`);
    return editor;
  });

const typeAtStart = (editor: LexicalEditor) =>
  act(() => editor.update(() => $getRoot().selectStart().insertText('A'), { discrete: true }));

const BLOCKS_IN_BODY = 'One\n\n## Two\n\n- Three\n\n---\n\n> Four\n\n<Note>Five</Note>\n\n<Note>\n\nSix\n\n</Note>';

/**
 * An editor that a site registers for its own component; `block` left out is the library's default. The library types
 * what a body holds as inline content, blocks too.
 */
const ownEditor = (block?: boolean) => () => (
  <NestedLexicalEditor<MdxJsxTextElement>
    block={block}
    getContent={({ children }) => children}
    getUpdatedMdastNode={(node, children) => Object.assign({ ...node }, { children })}
  />
);

describe.each(['fragment', 'docs'] as const)('a body without a name (%s)', (kind) => {
  test.each([
    ['at the top of the text', `<>\n\n${BLOCKS_IN_BODY}\n\n</>`],
    ['in a component', `<Note>\n\n<>\n\n${BLOCKS_IN_BODY}\n\n</>\n\n</Note>`],
  ])('keeps its blocks when one letter is typed in it, %s', async (_, mdx) => {
    await open(kind, mdx);
    typeAtStart(await child('One'));
    expect(await saved()).toBe(mdx.replace('One', 'AOne').replace('---', '-'));
    expect(told).toEqual([]);
  });

  test('keeps the lines, the heading and the list pasted in it', async () => {
    const mdx = '<>\n\nEnd\n\nStart\n\n</>';
    await open(kind, mdx);
    const body = await child('End');
    act(() => body.update(() => void $getRoot().append($createParagraphNode()), { discrete: true }));
    await paste(body, { 'text/html': '<p>Uno</p><h2>Dos</h2><ul><li>Tres</li></ul><p>Cuatro</p>' });
    expect(await saved()).toBe(mdx.replace('Start', 'Start\n\nUno\n\n## Dos\n\n- Tres\n\nCuatro'));
    expect(told).toEqual([]);
  });

  // The first line joins the line of the caret, as on the page.
  describe.each<[string, (() => void) | undefined, string]>([
    ['at the end of a line', undefined, 'StartUno\n\n1. Dos\n2. Tres'],
    ['in the middle of a line', () => $getRoot().getAllTextNodes()[0]?.select(2, 2), 'StUno\n\n1. Dos\n2. Tres\n\nart'],
    [
      'on an empty line',
      () => $getRoot().append($createParagraphNode()).selectEnd(),
      'Start\n\n## Uno\n\n1. Dos\n2. Tres',
    ],
  ])('and a list from Word pasted %s', (_position, $select, text) => {
    test.each([
      ['in it', '<>\n\nStart\n\n</>'],
      ['in a component with a name', BODY],
    ])('is a list %s', async (_place, mdx) => {
      const body = await open(kind, mdx);
      const before = linesIn(body);
      await paste(body, WORD, $select);
      // A list pasted last has an empty line for the caret below it.
      expect((await saved()).replace(/\n{3,}/g, '\n\n')).toBe(mdx.replace('Start', text));
      expect(told).toEqual([]);
      const shown = linesIn(body);
      await act(async () => void body.dispatchCommand(UNDO_COMMAND, undefined));
      expect(linesIn(body)).toEqual(before);
      expect(linesIn(await reload(kind))).toEqual(shown);
    });
  });

  test('keeps the lines pasted in it in one line of text as line breaks', async () => {
    const mdx = 'Before <>Start</> after <Note>End</Note>';
    await open(kind, mdx);
    await paste(await child('Start'), { 'text/html': '<p>Uno</p><h2>Dos</h2>' });
    expect(await saved()).toBe(mdx.replace('Start', 'StartUno\\\nDos'));
    expect(told).toEqual([notKept('This component', 'headings')]);
  });
});

describe.each([
  ['that holds blocks', true],
  ["with the library's default", undefined],
])('a component with an editor of its own %s', (_, block) => {
  beforeEach(() =>
    setMdxComponents([
      { name: 'Note', kind: 'flow', hasChildren: true },
      { name: 'Own', kind: 'flow', hasChildren: true, Editor: ownEditor(block) },
    ]),
  );

  test('keeps its blocks when one letter is typed in it', async () => {
    const mdx = `<Own>\n\n${BLOCKS_IN_BODY}\n\n</Own>`;
    await open('docs', mdx);
    typeAtStart(await child('One'));
    expect(await saved()).toBe(mdx.replace('One', 'AOne').replace('---', '-'));
    expect(told).toEqual([]);
  });

  test('keeps the lines pasted in it', async () => {
    const mdx = '<Own>\n\nEnd\n\nStart\n\n</Own>';
    await open('docs', mdx);
    await paste(await child('End'), { 'text/plain': TWO.join('\n') });
    expect(await saved()).toBe(mdx.replace('Start', 'StartUno\n\nDos'));
    expect(told).toEqual([]);
  });
});

test('a component that the site does not register keeps its blocks when one letter is typed in it', async () => {
  const mdx = `<Other>\n\n${BLOCKS_IN_BODY}\n\n</Other>`;
  await open('docs', mdx);
  typeAtStart(await child('One'));
  expect(await saved()).toBe(mdx.replace('One', 'AOne').replace('---', '-'));
  expect(told).toEqual([]);
});

test('lines pasted in the children of a component that the site renders whole are saved in each', async () => {
  setMdxComponents([{ name: 'Note', kind: 'flow', hasChildren: true, import: { from: './Note.astro' } }]);
  const site = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async () =>
        new Response(
          ['root.0', 'root.1'].map((slot) => `<p><conloca-slot data-slot-id="${slot}"></conloca-slot></p>`).join(''),
        ),
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    const mdx = `<Note>\n\n${ONE_LINE}\n\n${BODY.replace('Start', 'End')}\n\n</Note>`;
    await open('docs', mdx, true);
    await paste(await child('Start'), { 'text/html': '<p>Uno</p><p>Dos</p>' });
    await paste(await child('End'), { 'text/html': '<p>Tres</p><ul><li>Cuatro</li></ul><p>Cinco</p>' });
    expect(await saved()).toBe(mdx.replace('Start', 'StartUno\\\nDos').replace('End', 'EndTres\n\n- Cuatro\n\nCinco'));
  } finally {
    site.mockRestore();
  }
});
