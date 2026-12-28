import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef } from 'react';
import { expect, waitFor } from 'storybook/test';
import * as Y from 'yjs';
import '../../main.css';
import { TABLE_MARKDOWN, TABLE_RUNS, tableRuns, WORD_TABLE } from '../../../test/word-table.js';
import { markdownLivePlugin } from '../../live/markdown-live-plugin.js';
import { Toaster, toast } from '../toast.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';

/**
 * A whole article pasted from Word for the web into a co-edited fragment, with the browser's own copy and paste. The
 * markup is what Word web puts on the clipboard, shortened: aligned paragraphs that end in a space for the paragraph
 * mark, each list item in a list of its own, styles on the outer of two spans, headings and the title as paragraphs, a
 * picture as image data.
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

/** Copies `html` and pastes it into the empty editor, both with the browser's own keys; answers the editor. */
async function pasteWord(canvasElement: HTMLElement, html: string): Promise<HTMLElement> {
  const { userEvent: real } = await import('vitest/browser');
  const editable = await waitFor(() => {
    const root = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!root) throw new Error('editor not mounted');
    return root;
  });
  await real.click(editable);
  const copy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.clipboardData?.setData('text/html', html);
  };
  document.addEventListener('copy', copy, { once: true });
  await real.copy();
  await real.paste();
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

/** What a cell cannot hold leaves its words behind, and the writer is told once what it was. */
export const TableCellsNotKept: StoryObj<typeof meta> = {
  play: async ({ canvasElement }) => {
    const lost = '<img alt="Lost" src="file:///C:/Temp/image001.png">';
    await pasteWord(
      canvasElement,
      table(
        cell(run('Wide')).replace('<td', '<td colspan="2"'),
        `<td>${heading(1, 'Part')}${item('ul', 1, 'Point')}${item('ul', 2, 'Deeper')}</td>` +
          `<td>${table(cell(run('Inner one')) + cell(run('Inner two')))}</td>`,
        cell(run('Photo') + lost) + cell(run('End')),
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
        'Table cells cannot hold everything you pasted. Not kept: merged cells, headings, lists, tables inside a cell, pictures missing from the clipboard. The text is still there.',
      ]),
    );
  },
};
