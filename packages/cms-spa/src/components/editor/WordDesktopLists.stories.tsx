import type { MDXEditorMethods } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef } from 'react';
import { expect, waitFor } from 'storybook/test';
import '../../main.css';
import { CMSMDXEditor } from './CMSMDXEditor.js';

/**
 * Lists pasted from the Word desktop app, with the browser's own copy and paste. Written by hand after the HTML that
 * app is known to write, not a captured clipboard: each item is a paragraph whose level is only in Word's own
 * `mso-list` property, its number or bullet is text in front of it, and a style sheet comes along.
 */

const STYLES = `<style>
<!--
 /* Style Definitions */
 p.MsoNormal, li.MsoNormal, div.MsoNormal
	{mso-style-parent:"";
	margin:0cm;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;}
p.MsoListParagraph, li.MsoListParagraph, div.MsoListParagraph
	{mso-style-priority:34;
	margin-left:36.0pt;
	mso-add-space:auto;
	font-size:12.0pt;
	font-family:"Aptos",sans-serif;}
 /* List Definitions */
 @list l0
	{mso-list-id:1;
	mso-list-type:hybrid;}
@list l0:level1
	{mso-level-number-format:bullet;
	font-family:Symbol;}
-->
</style>`;

const article = (...lines: string[]) =>
  `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">
<head><meta name=Generator content="Microsoft Word 15">${STYLES}</head>
<body lang=EN-US style='tab-interval:36.0pt'><!--StartFragment-->

${lines.join('\n\n')}

<!--EndFragment--></body></html>`;

const line = (text: string) => `<p class=MsoNormal>${text}<o:p></o:p></p>`;
const marker = (text: string, font = 'Aptos') =>
  `<![if !supportLists]><span style='font-family:"${font}";mso-fareast-font-family:"${font}"'><span
style='mso-list:Ignore'>${text}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;</span></span></span><![endif]>`;
const item = (level: number, before: string, text: string, list = 0) =>
  `<p class=MsoListParagraph style='margin-left:${36 * level}.0pt;mso-add-space:auto;text-indent:-18.0pt;
mso-list:l${list} level${level} lfo${list + 1}'>${before}${text}<o:p></o:p></p>`;

const queryClient = new QueryClient();
const editorRef = createRef<MDXEditorMethods>();

const meta = {
  title: 'Editor/WordDesktopLists',
  parameters: { layout: 'fullscreen' },
  render: () => (
    <QueryClientProvider client={queryClient}>
      <CMSMDXEditor ref={editorRef} value="" onChange={() => {}} fragment />
    </QueryClientProvider>
  ),
} satisfies Meta;

export default meta;

/** Pasting `html` into the empty editor gives `markdown`. */
function pasted(html: string, markdown: string): StoryObj<typeof meta> {
  const copy = (event: ClipboardEvent) => {
    event.preventDefault();
    event.clipboardData?.setData('text/html', html);
    event.clipboardData?.setData('text/plain', 'The plain text of the article');
  };
  return {
    play: async ({ canvasElement }) => {
      const { userEvent: real } = await import('vitest/browser');
      const editable = await waitFor(() => {
        const root = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
        if (!root) throw new Error('editor not mounted');
        return root;
      });
      await real.click(editable);
      document.addEventListener('copy', copy, { once: true });
      await real.copy();
      await real.paste();
      await waitFor(() => expect(editorRef.current?.getMarkdown().trim()).toBe(markdown));
    },
  };
}

export const Bulleted = pasted(
  article(
    line('Before.'),
    item(1, marker('·', 'Symbol'), 'First\npoint'),
    item(1, marker('·', 'Symbol'), '<b>Second</b> <a href="https://example.com/guide">point</a>'),
    item(2, marker('o', 'Courier New'), 'Nested point'),
    item(3, marker('§', 'Wingdings'), 'Deepest point'),
    item(1, marker('<img width=11 height=11 src="file:///C:/Temp/image001.png" alt="*">'), 'Third point'),
    line('After.'),
  ),
  `Before.

- First point
- **Second** [point](https://example.com/guide)
  - Nested point
    - Deepest point
- Third point

After.`,
);

/** A numbered list goes on with its own number after a paragraph between its items. */
export const Numbered = pasted(
  article(
    item(1, marker('1.'), 'Step one', 1),
    item(1, `<b>${marker('2.')}</b>`, 'Step two', 1),
    item(2, marker('a)'), 'Part of step two', 1),
    item(2, marker('b)'), 'Other part', 1),
    item(3, marker('·', 'Symbol'), 'Point in it', 1),
    line('Between.'),
    item(1, marker('3.'), 'Step three', 1),
    item(1, marker('·', 'Symbol'), 'A list of its own'),
  ),
  `1. Step one
2. Step two
   1. Part of step two
   2. Other part
      - Point in it

Between.

3. Step three

- A list of its own`,
);

/** Unchanged: a numbered heading, a list paragraph without a marker, an item in a table, lists written as real lists. */
export const NotDesktopLists = pasted(
  article(
    `<h2 style='mso-list:l2 level1 lfo3'>${marker('1.')}Numbered heading<o:p></o:p></h2>`,
    item(1, '', 'More of the same item'),
    `<table><tr><td>${line('Plan')}</td><td>${line('Steps')}</td></tr>
<tr><td>${line('Small')}</td><td>${item(1, marker('1.'), 'One', 1)}</td></tr></table>`,
    `<ul type=disc><li class=MsoNormal style='mso-list:l0 level1 lfo1'>Real item<o:p></o:p></li>
<ul type=circle><li class=MsoNormal style='mso-list:l0 level2 lfo1'>Real nested item<o:p></o:p></li></ul></ul>`,
  ),
  `## 1.\u00a0\u00a0\u00a0Numbered heading

More of the same item

| Plan  | Steps    |
| ----- | -------- |
| Small | 1.\u00a0\u00a0\u00a0One |

- Real item
  - Real nested item`,
);
