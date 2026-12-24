import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef } from 'react';
import { expect, waitFor } from 'storybook/test';
import * as Y from 'yjs';
import '../../main.css';
import { markdownLivePlugin } from '../../live/markdown-live-plugin.js';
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
const cell = (text: string) => `<td><div class="TableCellContent">${block(paragraph(run(text)))}</div></td>`;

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
  `<table><tbody><tr>${cell('Plan')}${cell('Seats')}</tr><tr>${cell('Small')}${cell('3')}</tr></tbody></table>`,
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

function copyArticle(event: ClipboardEvent) {
  event.preventDefault();
  event.clipboardData?.setData('text/html', ARTICLE);
}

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
    return () => setContentAPIClient(client);
  },
  render: () => {
    text = new Y.Doc().getText('body');
    return (
      <QueryClientProvider client={queryClient}>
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
    const editable = await waitFor(() => {
      const root = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
      if (!root) throw new Error('editor not mounted');
      return root;
    });
    await real.click(editable);
    document.addEventListener('copy', copyArticle, { once: true });
    await real.copy();
    await real.paste();
    await waitFor(() => expect(text.toJSON().trim()).toBe(MARKDOWN));

    // A teammate's edit makes the editor read the text again: what it shows and would save stays the same article.
    const teammate = new Y.Doc();
    Y.applyUpdate(teammate, Y.encodeStateAsUpdate(text.doc ?? new Y.Doc()));
    teammate.getText('body').insert(0, 'Hello.\n\n');
    Y.applyUpdate(text.doc ?? new Y.Doc(), Y.encodeStateAsUpdate(teammate));
    await waitFor(() => expect(editorRef.current?.getMarkdown().trim()).toBe(`Hello.\n\n${MARKDOWN}`));
    await expect(editable.querySelectorAll('ul ul ul li')).toHaveLength(1);

    const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
    await real.keyboard(`{${mod}>}z{/${mod}}`);
    await waitFor(() => expect(text.toJSON().trim()).toBe('Hello.'));
  },
};
