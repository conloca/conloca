import { EditorView } from '@codemirror/view';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import * as Y from 'yjs';
import '../../main.css';
import { pasteInto } from '../../../.storybook/clipboard.js';
import { TABLE_MARKDOWN, TABLE_RUNS, tableRuns, WORD_TABLE } from '../../../test/word-table.js';
import { markdownLivePlugin } from '../../live/markdown-live-plugin.js';
import { Toaster, toast } from '../toast.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';
import { checkDocumentSave } from './fragment-save-check.js';

/**
 * A whole article pasted from Word for the web into a co-edited fragment. The markup is what Word web puts on the
 * clipboard, shortened: aligned paragraphs that end in a space for the paragraph mark, each list item in a list of its
 * own, styles on the outer of two spans, headings and the title as paragraphs, a picture as image data.
 */

const run = (text: string, style = '') =>
  `<span class="TextRun" style="${style}"><span class="NormalTextRun">${text}</span></span>`;
const paragraph = (content: string, attributes = '') =>
  `<p class="Paragraph" paraid="1" ${attributes} style="font-weight: normal; font-style: normal; text-align: left;">` +
  `${content}<span class="EOP" data-ccp-props="{}">&nbsp;</span></p>`;
const block = (content: string) => `<div class="OutlineElement" style="white-space: pre-wrap;">${content}</div>`;
const heading = (level: number, text: string) => block(paragraph(run(text), `role="heading" aria-level="${level}"`));
const item = (tag: 'ul' | 'ol', level: number, text: string, start = 1) =>
  `<div class="ListContainerWrapper" style="white-space: pre-wrap;"><${tag} role="list" start="${start}">` +
  `<li data-aria-level="${level}" role="listitem">${paragraph(run(text))}</li></${tag}></div>`;
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const picture =
  '<span class="WACImageContainer NoPadding" role="presentation"><img class="WACImage" unselectable="on" ' +
  `alt="Blue test picture" src="data:image/png;base64,${PIXEL}" style="border: medium; white-space: pre !important;"></span>`;
const cell = (...paragraphs: string[]) =>
  `<td><div class="TableCellContent">${paragraphs.map((content) => block(paragraph(content))).join('')}</div></td>`;
const table = (...rows: string[]) =>
  `<div class="TableContainer"><table><tbody>${rows.map((row) => `<tr>${row}</tr>`).join('')}</tbody></table></div>`;

const ARTICLE = [
  block(paragraph('<span class="TextRun"><span data-ccp-parastyle="Title">A complete article</span></span>')),
  block(
    paragraph(
      `${run('Text with ')}${run('bold', 'font-weight: bold;')}${run(', ')}${run('a line', 'text-decoration: underline;')}` +
        `${run(' and ', 'text-decoration: none;')}<a href="https://example.com/guide" style="text-decoration: none;">` +
        `${run('a link', 'text-decoration: underline;')}</a>${run('.')}`,
    ),
  ),
  heading(1, 'First section'),
  item('ul', 1, 'First point'),
  item('ul', 1, 'Second point'),
  item('ul', 2, 'Nested point'),
  item('ul', 3, 'Deepest point'),
  item('ul', 1, 'Third point'),
  heading(2, 'Smaller section'),
  item('ol', 1, 'Step one'),
  item('ol', 1, 'Step two'),
  item('ol', 2, 'Part of step two'),
  item('ol', 1, 'Step three', 3),
  table(cell(run('Plan')) + cell(run('Seats')), cell(run('Small')) + cell(run('3'))),
  block(paragraph(picture)),
  block(paragraph(run('Closing words.'))),
].join('');

const MARKDOWN = `A complete article

Text with **bold**, <u>a line</u> and [a link](https://example.com/guide).

## First section

- First point
- Second point
  - Nested point
    - Deepest point
- Third point

### Smaller section

1. Step one
2. Step two
   1. Part of step two
3. Step three

| Plan  | Seats |
| ----- | ----- |
| Small | 3     |

![Blue test picture](/assets/blue-test-picture.png)

Closing words.`;

/** Pastes `html` into the empty editor; answers the editor. */
async function pasteWord(canvasElement: HTMLElement, html: string): Promise<HTMLElement> {
  const { userEvent: real } = await import('vitest/browser');
  const editable = await waitFor(() => {
    const root = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!root) throw new Error('editor not mounted');
    return root;
  });
  await real.click(editable);
  pasteInto(editable, { 'text/html': html });
  return editable;
}

/** Puts `words` before the shared text from another copy of it, which makes the editor read the text again. */
function teammateWrites(words: string): void {
  const teammate = new Y.Doc();
  Y.applyUpdate(teammate, Y.encodeStateAsUpdate(text.doc ?? new Y.Doc()));
  teammate.getText('body').insert(0, words);
  Y.applyUpdate(text.doc ?? new Y.Doc(), Y.encodeStateAsUpdate(teammate));
}

/** `markdown` without the spaces and dashes that line up a table's columns. */
const unaligned = (markdown: string) => markdown.trim().replace(/ +/g, ' ').replace(/-{2,}/g, '-');
const shownToasts = () => Array.from(document.querySelectorAll('[data-sonner-toast]'), (shown) => shown.textContent);

/** The server: it stores what is uploaded under the picture's name. */
const store = async () => Response.json({ filename: 'blue-test-picture.png', folder: '/' });
/** Waits until every pasted picture has its stored address instead of its temporary one: a slow machine needs longer. */
const picturesStored = () =>
  waitFor(
    async () => {
      await expect(text.toJSON()).toContain('/assets/blue-test-picture.png');
      await expect(text.toJSON()).not.toContain('pasted-picture-');
    },
    { timeout: 5000 },
  );

const queryClient = new QueryClient();
const editorRef = createRef<MDXEditorMethods>();
let text: Y.Text;

const meta = {
  title: 'Editor/WordPaste',
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    const client = getContentAPIClient();
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(store, { preconnect: fetch.preconnect }) }));
    return () => {
      setContentAPIClient(client);
      toast.dismiss();
    };
  },
  render: () => {
    text = new Y.Doc().getText('body');
    return (
      <QueryClientProvider client={queryClient}>
        <Toaster />
        <CMSMDXEditor
          ref={editorRef}
          value=""
          onChange={() => {}}
          fragment
          extraPlugins={[markdownLivePlugin({ text, undoScope: [text], onSelectionBlock() {} })]}
        />
      </QueryClientProvider>
    );
  },
} satisfies Meta;

export default meta;

/** The article keeps its structure in the shared text, through a teammate's edit; one undo takes back all of it. */
export const WholeArticle: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const editable = await pasteWord(canvasElement, ARTICLE);
    await picturesStored();
    await waitFor(() => expect(text.toJSON().trim()).toBe(MARKDOWN));

    // What the editor shows and would save after a teammate's edit stays the same article.
    teammateWrites('Hello.\n\n');
    await waitFor(() => expect(editorRef.current?.getMarkdown().trim()).toBe(`Hello.\n\n${MARKDOWN}`));
    await expect(editable.querySelectorAll('ul ul ul li')).toHaveLength(1);

    const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
    await real.keyboard(`{${mod}>}z{/${mod}}`);
    await waitFor(() => expect(text.toJSON().trim()).toBe('Hello.'));
  },
};

const checkDocument = (markdown: string) => checkDocumentSave(markdown)?.message ?? null;

/** On a document page all of a paste and what is typed after it is saved; a refused tag then holds each edit as a step. */
export const DocumentPage: StoryObj<typeof meta> = {
  render: () => {
    text = new Y.Doc().getText('body');
    return (
      <QueryClientProvider client={queryClient}>
        <Toaster />
        <CMSMDXEditor
          ref={editorRef}
          value=""
          onChange={() => {}}
          nativeDocument
          extraPlugins={[
            markdownLivePlugin({
              text,
              undoScope: [text],
              onSelectionBlock() {},
              check: checkDocument,
              nativeDocument: true,
            }),
          ]}
        />
      </QueryClientProvider>
    );
  },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const canvas = within(canvasElement);
    const editable = await pasteWord(canvasElement, ARTICLE.replaceAll('text-align: left', 'text-align: justify'));
    const markdown = MARKDOWN.replace('<u>a line</u>', 'a line');
    await picturesStored();
    await waitFor(() => expect(text.toJSON().trim()).toBe(markdown));
    await real.keyboard(' More.');
    await waitFor(() => expect(text.toJSON().trim()).toBe(`${markdown} More.`));
    await expect(canvas.queryByRole('alert')).toBeNull();
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        'This page cannot hold everything you pasted. Not kept: alignment, underlined text. The text is still there.',
      ]),
    );
    const offered = ['Bold', 'Underline', 'Superscript', 'Subscript', 'Text alignment'].filter((name) =>
      canvas.queryByLabelText(name),
    );
    await expect(offered).toEqual(['Bold']);

    await real.click(await canvas.findByLabelText('Source mode'));
    const source = await waitFor(() => {
      const content = canvasElement.querySelector<HTMLElement>('.cm-content');
      const view = content && EditorView.findFromDOM(content);
      if (!view) throw new Error('Source view not mounted');
      return view;
    });
    source.dispatch({ changes: { from: 0, insert: '<OnlyInDocs />\n\n' } });
    await waitFor(() => expect(canvas.getByRole('alert')).toHaveTextContent("can't use <OnlyInDocs>"));
    await real.click(canvas.getByLabelText('Rich text'));
    const last = await waitFor(() => {
      const words = Array.from(editable.querySelectorAll('p')).at(-1);
      if (!words?.textContent?.startsWith('Closing words.')) throw new Error('the text is not shown');
      return words;
    });
    await real.click(last);
    await real.keyboard('{End}');

    const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
    const undo = `{${mod}>}z{/${mod}}`;
    const redo = `{${mod}>}{Shift>}z{/Shift}{/${mod}}`;
    // Undo and redo each end a step, so what is typed after one is a step of its own however fast it comes.
    for (const [keys, shown, held] of [
      [undo, '', false],
      [redo, '', true],
      [' One.', ' One.', true],
      [undo, '', true],
      [redo, ' One.', true],
      [' Two.', ' One. Two.', true],
      [undo, ' One.', true],
      [redo, ' One. Two.', true],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one key after another.
      await real.keyboard(keys);
      // oxlint-disable-next-line no-await-in-loop -- each step is shown before the next.
      await waitFor(() => {
        void expect(Array.from(editable.querySelectorAll('p')).at(-1)?.textContent).toBe(
          `Closing words. More.${shown}`,
        );
        void expect(canvas.queryAllByRole('alert')).toHaveLength(held ? 1 : 0);
      });
    }
    await expect(text.toJSON().trim()).toBe(`${markdown} More.`);
  },
};

/**
 * An item of a multilevel list. Word web copies the pattern of its number (`%1.%2`), its level and how far that level
 * has counted, but not the number itself.
 */
const clause = (level: number, count: number, pattern: string, words: string, style = 'decimal', list = 1) =>
  `<div class="ListContainerWrapper" style="white-space: pre-wrap;"><ol role="list" start="${count}" style="list-style-type: ${style};">` +
  `<li data-leveltext="${pattern}" data-listid="${list}" data-aria-posinset="${count}" data-aria-level="${level}" role="listitem">` +
  `${words.startsWith('<p') ? words : paragraph(run(words))}</li></ol></div>`;

/** Clause numbers are put together from what Word web copies; a clause copied without the one it is in stays an item. */
export const ClauseNumbers: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    await pasteWord(
      canvasElement,
      [
        clause(2, 7, '%1.%2', 'Its section is not copied', 'decimal', 3),
        block(paragraph(run('Terms'))),
        clause(1, 1, '%1.', 'Definitions'),
        clause(2, 1, '%1.%2', 'The service.'),
        clause(2, 2, '%1.%2', 'The team.'),
        clause(3, 1, '%1.%2.%3', 'Its members.'),
        clause(1, 10, '%1.', 'Services'),
        clause(2, 11, '%1.%2.', paragraph(run('Ours'), 'role="heading" aria-level="2"')),
        block(paragraph(run('A line between.'))),
        clause(3, 1, '(%3)', 'answer', 'lower-alpha'),
        clause(3, 2, '(%3)', 'fix', 'lower-alpha'),
        clause(1, 5, '%1.', 'Another list', 'decimal', 2),
        clause(2, 12, '%1.%2.', 'Yours.'),
        clause(3, 2, '%1.%2(%3)', 'One marker.', 'lower-alpha'),
        clause(4, 1, '%1.%2.%4', 'A level that counts on.'),
      ].join(''),
    );
    const markdown = `7. Its section is not copied

Terms

1. Definitions

1.1 The service.

1.2 The team.

1.2.1 Its members.

10. Services

## 10.11. Ours

A line between.

1. answer
2. fix

5) Another list

10.12. Yours.

10.12(b) One marker.

10.12.1 A level that counts on.`;
    await waitFor(() => expect(text.toJSON().trim()).toBe(markdown));

    teammateWrites('Hello.\n\n');
    await waitFor(() => expect(editorRef.current?.getMarkdown().trim()).toBe(`Hello.\n\n${markdown}`));
  },
};

/** An anchor without an address, and a link to a bookmark of Word, are text, in a table too; other links stay. */
export const Bookmarks: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const underlined = 'text-decoration: underline;';
    await pasteWord(
      canvasElement,
      [
        block(paragraph(`<a name="_Toc1">${run('Bold', 'font-weight: bold;')}${run(' words')}</a>`)),
        block(paragraph(`${run('See ')}<a href="#_Ref1">${run('clause 2.1', underlined)}</a>${run('.')}`)),
        table(
          cell(run('Clause')) + cell(run('Notes')),
          `<td><a name="_Ref1"><p>One.</p><p>Two.</p></a></td>` +
            cell(`${run('See ')}<a href="#_Ref1">${run('clause 2.1', underlined)}</a>`),
        ),
        // A web page.
        '<h2><a id="intro"></a>Introduction</h2>',
        '<p>Read <a id="top" name="top" href="https://example.com/guide">the guide</a>, ' +
          '<a href="mailto:team@example.com">write</a> or go to <a href="#section">the section</a>.</p>',
        '<p><a name="section">The section</a> is <a href="">here</a>.</p>',
      ].join(''),
    );
    const markdown = `**Bold** words

See clause 2.1.

| Clause | Notes |
| - | - |
| One.<br />Two. | See clause 2.1 |

## Introduction

Read [the guide](https://example.com/guide), [write](mailto:team@example.com) or go to [the section](#section).

The section is here.`;
    await waitFor(() => expect(unaligned(text.toJSON())).toBe(markdown));
    await expect(shownToasts()).toEqual([]);

    teammateWrites('Hello.\n\n');
    await waitFor(() => expect(unaligned(editorRef.current?.getMarkdown() ?? '')).toBe(`Hello.\n\n${markdown}`));
  },
};

/** A cell's weight applies only where the writer did not choose another weight. */
export const CellWeight: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const editable = await pasteWord(canvasElement, WORD_TABLE);
    await waitFor(() => expect(tableRuns(editable)).toHaveLength(TABLE_RUNS.length));
    await expect({ runs: tableRuns(editable), markdown: text.toJSON().trim(), warnings: shownToasts() }).toEqual({
      runs: TABLE_RUNS,
      markdown: TABLE_MARKDOWN,
      warnings: [],
    });
  },
};

/** A table's cells keep their links, bold text, pictures and separate paragraphs, and are edited like any other. */
export const TableCells: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const link = `<a href="https://example.com/guide">${run('the guide')}</a>`;
    const editable = await pasteWord(
      canvasElement,
      table(
        cell(run('Plan')) + cell(run('Notes')),
        cell(`${run('A ')}${run('bold', 'font-weight: bold;')}${run(' word, ')}${link}${run(' and 1 | 2')}`) +
          cell(run('First paragraph.'), run(''), run('Second paragraph.')),
        cell(picture) + cell(run('')),
        cell(picture.replace('<img', '<img width="40" height="20"')) + cell(run('Sized')),
      ),
    );
    const rows = `| Plan | Notes |
| - | - |
| A **bold** word, [the guide](https://example.com/guide) and 1 \\| 2 | First paragraph.<br />Second paragraph. |
| ![Blue test picture](/assets/blue-test-picture.png) | |
| <img height="20" width="40" alt="Blue test picture" src="/assets/blue-test-picture.png" /> | Sized |`;
    await picturesStored();
    await waitFor(() => expect(unaligned(text.toJSON())).toBe(rows));
    await expect(shownToasts()).toEqual([]);

    teammateWrites('Hello.\n\n');
    await waitFor(() => expect(unaligned(editorRef.current?.getMarkdown() ?? '')).toBe(`Hello.\n\n${rows}`));
    const cells = await waitFor(() => {
      const found = editable.querySelectorAll<HTMLElement>('td:not([data-tool-cell]) [contenteditable="true"]');
      if (found.length !== 6) throw new Error(`${found.length} cells`);
      return found;
    });
    await expect(cells[0].querySelector('strong')?.textContent).toBe('bold');
    await expect(cells[0].querySelector('a')?.getAttribute('href')).toBe('https://example.com/guide');
    await expect(cells[1].innerText).toBe('First paragraph.\nSecond paragraph.');

    // In the last line: the caret goes to the end of the line that is clicked.
    await real.click(cells[1], { position: { x: 8, y: cells[1].getBoundingClientRect().height - 12 } });
    await real.keyboard('{End}!');
    const typed = rows.replace('Second paragraph.', 'Second paragraph.!');
    await waitFor(() => expect(unaligned(text.toJSON())).toBe(`Hello.\n\n${typed}`));
  },
};

/** A table from elsewhere, as a web page or a spreadsheet writes it. */
export const TableFromElsewhere: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    await pasteWord(
      canvasElement,
      `<table>
        <thead><tr><th>Name</th><th>Size</th></tr></thead>
        <tbody>
          <tr>
            <td><a href="https://example.com/a"><div>Card</div><div>title</div></a></td>
            <td>10 cm<br>20 <i>cm</i><br></td>
          </tr>
          <tr><td><b>  </b></td><td>{x} &lt; 3 *</td></tr>
        </tbody>
      </table>`,
    );
    await waitFor(() =>
      expect(unaligned(text.toJSON())).toBe(`| Name | Size |
| - | - |
| [Card title](https://example.com/a) | 10 cm<br />20 _cm_ |
| | \\{x} \\< 3 \\* |`),
    );
    await expect(shownToasts()).toEqual([]);
  },
};

const HEADINGS = '<tr><td>Group</td><td>Item</td><td>Quantity</td></tr>';
const HEADING_ROWS = '| Group | Item | Quantity |\n| - | - | - |';

/** Each table's rows as pasted, and the Markdown rows its values must be in: every one under its own heading. */
const MERGED_ROWS: readonly [rows: string, markdown: string][] = [
  // Two rows and three rows.
  [
    `${HEADINGS}<tr><td rowspan="2">Fruit</td><td>plum</td><td>34</td></tr><tr><td>kiwi</td><td>45</td></tr>`,
    `${HEADING_ROWS}\n| Fruit | plum | 34 |\n| | kiwi | 45 |`,
  ],
  [
    `${HEADINGS}<tr><td rowspan="3">Fruit</td><td>plum</td><td>34</td></tr><tr><td>kiwi</td><td>45</td></tr>` +
      '<tr><td>fig</td><td>56</td></tr><tr><td>Root</td><td>beet</td><td>67</td></tr>',
    `${HEADING_ROWS}\n| Fruit | plum | 34 |\n| | kiwi | 45 |\n| | fig | 56 |\n| Root | beet | 67 |`,
  ],
  // In the middle, in the last column, and both ends of one row.
  [
    `${HEADINGS}<tr><td>Fruit</td><td rowspan="2">plum</td><td>34</td></tr><tr><td>Stone</td><td>45</td></tr>`,
    `${HEADING_ROWS}\n| Fruit | plum | 34 |\n| Stone | | 45 |`,
  ],
  [
    `${HEADINGS}<tr><td>Fruit</td><td>plum</td><td rowspan="2">34</td></tr><tr><td>Stone</td><td>kiwi</td></tr>`,
    `${HEADING_ROWS}\n| Fruit | plum | 34 |\n| Stone | kiwi | |`,
  ],
  [
    `${HEADINGS}<tr><td rowspan="2">Fruit</td><td>plum</td><td rowspan="2">34</td></tr><tr><td>kiwi</td></tr>`,
    `${HEADING_ROWS}\n| Fruit | plum | 34 |\n| | kiwi | |`,
  ],
  // Over columns too, and beside a cell that claims more columns than there are.
  [
    `${HEADINGS}<tr><td rowspan="2" colspan="2">Fruit</td><td>34</td></tr><tr><td>45</td></tr>`,
    `${HEADING_ROWS}\n| Fruit | | 34 |\n| | | 45 |`,
  ],
  [
    `${HEADINGS}<tr><td rowspan="2">Fruit</td><td colspan="2">plum</td></tr><tr><td>kiwi</td><td>45</td></tr>` +
      '<tr><td colspan="100">Total</td></tr>',
    `${HEADING_ROWS}\n| Fruit | plum | |\n| | kiwi | 45 |\n| Total | | |`,
  ],
  // More rows than there are, all rows that are left, and no further than the group of rows the cell is in.
  [
    `${HEADINGS}<tr><td rowspan="9">Fruit</td><td>plum</td><td>34</td></tr><tr><td>kiwi</td><td>45</td></tr>`,
    `${HEADING_ROWS}\n| Fruit | plum | 34 |\n| | kiwi | 45 |`,
  ],
  [
    `${HEADINGS}<tr><td rowspan="0">Fruit</td><td>plum</td><td>34</td></tr><tr><td>kiwi</td><td>45</td></tr>` +
      '<tr><td>fig</td><td>56</td></tr>',
    `${HEADING_ROWS}\n| Fruit | plum | 34 |\n| | kiwi | 45 |\n| | fig | 56 |`,
  ],
  [
    '<thead><tr><th rowspan="5">Group</th><th>Item</th><th>Quantity</th></tr></thead>' +
      '<tbody><tr><td>Fruit</td><td>plum</td><td>34</td></tr></tbody>',
    `${HEADING_ROWS}\n| Fruit | plum | 34 |`,
  ],
  // Merged over columns alone: read as it always was.
  [
    `${HEADINGS}<tr><td>Fruit</td><td colspan="2">plum</td></tr><tr><td colspan="2">Total</td><td>79</td></tr>`,
    `${HEADING_ROWS}\n| Fruit | plum | |\n| Total | 79 | |`,
  ],
];

/** Below a cell merged over several rows the other values stay under their headings, with an empty cell in its place. */
export const MergedRows: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    await pasteWord(canvasElement, MERGED_ROWS.map(([rows]) => `<table>${rows}</table>`).join(''));
    const markdown = MERGED_ROWS.map(([, rows]) => rows).join('\n\n');
    await waitFor(() => expect(unaligned(text.toJSON())).toContain('| Total | 79 | |'));
    await expect(unaligned(text.toJSON())).toBe(markdown);
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        'Table cells cannot hold everything you pasted. Not kept: merged cells. The text is still there.',
      ]),
    );

    teammateWrites('Hello.\n\n');
    await waitFor(() => expect(unaligned(editorRef.current?.getMarkdown() ?? '')).toBe(`Hello.\n\n${markdown}`));
  },
};

/** A divider in a cell is lost, which the writer is told; the paragraphs around it stay on lines of their own. */
export const DividerInCell: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const editable = await pasteWord(
      canvasElement,
      '<table><tr><td>Notes</td></tr><tr><td><p>Above.</p><hr><p>Below.</p></td></tr></table>',
    );
    const rows = '| Notes |\n| - |\n| Above.<br />Below. |';
    await waitFor(() => expect(unaligned(text.toJSON())).toBe(rows));
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        'Table cells cannot hold everything you pasted. Not kept: dividers. The text is still there.',
      ]),
    );

    teammateWrites('Hello.\n\n');
    await waitFor(() => expect(unaligned(editorRef.current?.getMarkdown() ?? '')).toBe(`Hello.\n\n${rows}`));
    await waitFor(() =>
      expect(editable.querySelector<HTMLElement>('td:not([data-tool-cell]) [contenteditable="true"]')?.innerText).toBe(
        'Above.\nBelow.',
      ),
    );
  },
};

/** What a cell cannot hold leaves its words behind, and the writer is told once what it was. */
export const TableCellsNotKept: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const lost = '<img alt="Lost" src="file:///C:/Temp/image001.png">';
    await pasteWord(
      canvasElement,
      table(
        cell(run('Wide')).replace('<td', '<td colspan="2"'),
        `<td>${heading(1, 'Part')}<hr>${item('ul', 1, 'Point')}${item('ul', 2, 'Deeper')}</td>` +
          `<td>${table(cell(run('Inner one')) + cell(run('Inner two')))}</td>`,
        cell(run('Photo') + lost) + cell(run('End')).replace('</td>', '<hr></td>'),
      ) + table(`<td>${item('ol', 1, 'Step')}</td>`),
    );
    await waitFor(() =>
      expect(unaligned(text.toJSON())).toBe(`| Wide | |
| - | - |
| Part<br />Point<br />Deeper | Inner one<br />Inner two |
| Photo | End |

| Step |
| - |`),
    );
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        'Table cells cannot hold everything you pasted. Not kept: merged cells, headings, lists, dividers, tables inside a cell, pictures missing from the clipboard. The text is still there.',
      ]),
    );
  },
};
