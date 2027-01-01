import type { MDXEditorMethods } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef } from 'react';
import { expect, waitFor } from 'storybook/test';
import '../../main.css';
import { pasteInto } from '../../../.storybook/clipboard.js';
import { AGREEMENT, AGREEMENT_MARKDOWN, wordClause, wordDocument, wordLine } from '../../../test/word-agreement.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';

/**
 * Lists pasted from the Word desktop app. Written by hand after the HTML that app is known to write, not a captured
 * clipboard: each item is a paragraph whose level is only in Word's own `mso-list` property, its number or bullet is
 * text in front of it, and a style sheet comes along.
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
a:link, span.MsoHyperlink
	{mso-style-priority:99;
	color:#467886;
	text-decoration:underline;}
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

/** Pasting `html` into the empty editor gives `markdown`, and one undo takes all of it back. */
function pasted(html: string, markdown: string): StoryObj<typeof meta> {
  return {
    play: async ({ canvasElement }) => {
      const { userEvent: real } = await import('vitest/browser');
      const editable = await waitFor(() => {
        const root = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
        if (!root) throw new Error('editor not mounted');
        return root;
      });
      await real.click(editable);
      pasteInto(editable, { 'text/html': html, 'text/plain': 'The plain text of the article' });
      await waitFor(() => expect(editorRef.current?.getMarkdown().trim()).toBe(markdown));

      const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
      await real.keyboard(`{${mod}>}z{/${mod}}`);
      await waitFor(() => expect(editorRef.current?.getMarkdown().trim()).toBe(''));
      // Shown again for a look at the story.
      await real.keyboard(`{${mod}>}{Shift>}z{/Shift}{/${mod}}`);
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

a) Part of step two

b) Other part

- Point in it

Between.

3. Step three

- A list of its own`,
);

/** Even within one Word list, a restart or a return from a detached sub-list starts a separate Markdown list. */
export const Restarts = pasted(
  wordDocument(
    wordClause(2, '1.', 'First'),
    wordClause(2, '2.', 'Second'),
    wordClause(2, '1.', 'Again'),
    wordClause(2, '2.', 'Once more'),
    wordClause(1, '3.', 'Next section'),
  ),
  `1. First
2. Second

1) Again
2) Once more

3. Next section`,
);

/** Markdown cannot number a list 1.1: such a number stays in front of its paragraph, and the lists around it are lists. */
export const Agreement = pasted(AGREEMENT, AGREEMENT_MARKDOWN);

/** Under a numbered heading, in bold, with a word or brackets around the number, and straight after a list below it. */
export const ClauseNumbers = pasted(
  article(
    `<h2 style='mso-list:l0 level1 lfo1'>${marker('9.')}Payment<o:p></o:p></h2>`,
    item(2, `<b>${marker('9.9')}</b>`, '<b>Fees.</b> You pay them.'),
    item(2, `<b>${marker('9.10')}</b>`, 'Taxes.'),
    item(3, marker('9.10.11.'), 'More of them.'),
    item(2, marker('9.11(a)'), 'One marker.'),
    item(2, marker('Section 9.12'), 'A word before it.'),
    item(1, marker('·', 'Symbol'), 'A bullet'),
    item(2, marker('9.13'), 'Below a bullet.'),
  ),
  `## 9.\u00a0\u00a0\u00a0Payment

**9.9 Fees.** You pay them.

**9.10** Taxes.

9.10.11. More of them.

9.11(a) One marker.

Section 9.12 A word before it.

- A bullet

9.13 Below a bullet.`,
);

/** A letter stays as written, whether Word uses it as a letter or as a Roman numeral. */
export const ListsBetweenClauses = pasted(
  wordDocument(
    wordClause(2, '4.1', 'Letters:'),
    wordClause(3, '(h)', 'eighth;'),
    wordLine('A line.'),
    wordClause(3, '(i)', 'ninth.'),
    wordClause(3, '(j)', 'tenth.'),
    wordClause(2, '4.2', 'Numerals:'),
    wordClause(4, '(iv)', 'fourth;'),
    wordClause(3, '(bb)', 'twenty-eighth.'),
    wordClause(1, '5.', 'The next section'),
    wordClause(1, '6.', 'The one after it'),
  ),
  `4.1 Letters:

(h) eighth;

A line.

(i) ninth.

(j) tenth.

4.2 Numerals:

(iv) fourth;

(bb) twenty-eighth.

5. The next section
6. The one after it`,
);

/** `lines` with the number format that Word's style sheet gives each level in `formats`. */
const formatted = (formats: Record<string, string>, ...lines: string[]) =>
  article(...lines).replace(
    '-->',
    `${Object.entries(formats)
      .map(([level, format]) => `@list ${level}\n\t{mso-level-number-format:${format};}`)
      .join('\n')}\n-->`,
  );

/** A level's format decides even when the letter looks like a bullet, or the bullet looks like a letter. */
export const LettersAndBullets = pasted(
  formatted(
    { 'l1:level1': 'alpha-lower', 'l1:level2': 'bullet' },
    item(1, marker('o', 'Courier New'), 'Offer', 1),
    item(2, marker('g', 'Webdings'), 'Point', 1),
    item(1, marker('o'), 'Without a list definition', 2),
  ),
  `o Offer

- Point

o Without a list definition`,
);

/** Words before or after the number are part of the label. */
export const NumbersWithWords = pasted(
  formatted(
    {
      'l1:level1': 'roman-upper',
      'l1:level3': 'alpha-lower',
      'l2:level1': 'alpha-upper',
      'l3:level1': 'roman-upper',
      'l4:level1': 'alpha-upper',
    },
    item(1, marker('Article I.'), 'Definitions', 1),
    item(2, marker('Section 1.01'), 'The service.', 1),
    item(1, marker('ARTICLE II.'), 'Services', 1),
    item(2, marker('Section 2.01'), 'We must:', 1),
    item(3, marker('Item (a)'), 'answer;', 1),
    item(3, marker('Item (b)'), 'fix errors.', 1),
    item(1, marker('Article XIV.'), 'Closing terms', 1),
    line('Exhibits.'),
    item(1, marker('Exhibit A.'), 'Prices', 2),
    line('A line.'),
    item(1, marker('Exhibit B.'), 'Places', 2),
    line('A line.'),
    item(1, marker('Exhibit No. CC.'), 'People', 2),
    line('The word comes after.'),
    item(1, marker('IV. Teil'), 'Fourth', 3),
    line('A line.'),
    item(1, marker('C. Teil'), 'Third', 4),
    line('Digits.'),
    item(1, marker('Chapter 7.'), 'Seventh', 5),
  ),
  `Article I. Definitions

Section 1.01 The service.

ARTICLE II. Services

Section 2.01 We must:

Item (a) answer;

Item (b) fix errors.

Article XIV. Closing terms

Exhibits.

Exhibit A. Prices

A line.

Exhibit B. Places

A line.

Exhibit No. CC. People

The word comes after.

IV. Teil Fourth

A line.

C. Teil Third

Digits.

Chapter 7. Seventh`,
);

/** Numbers in words and letters of another alphabet keep their spelling. */
export const NumbersInWords = pasted(
  formatted(
    { 'l1:level1': 'cardinal-text', 'l2:level3': 'russian-lower' },
    item(1, marker('Article One.'), 'Definitions', 1),
    item(2, marker('1.01'), 'The service.', 1),
    item(1, marker('Article Two.'), 'Services', 1),
    item(2, marker('2.01'), 'You pay.', 1),
    item(1, marker('Article Three.'), 'Closing terms', 1),
    line('Letters of another alphabet.'),
    item(2, marker('3.1'), 'We must:', 2),
    item(3, marker('а)'), 'answer;', 2),
    line('A line.'),
    item(3, marker('б)'), 'fix errors.', 2),
    item(2, marker('3.2'), 'You must:', 2),
    item(3, marker('а)'), 'pay.', 2),
    `<h2 style='mso-list:l2 level1 lfo3'>${marker('4.')}Payment<o:p></o:p></h2>`,
    item(3, marker('а)'), 'on time.', 2),
    line('A list that counts anew.'),
    item(3, marker('а)'), 'in full.', 2).replace('lfo3', 'lfo4'),
  ),
  `Article One. Definitions

1.01 The service.

Article Two. Services

2.01 You pay.

Article Three. Closing terms

Letters of another alphabet.

3.1 We must:

а) answer;

A line.

б) fix errors.

3.2 You must:

а) pay.

## 4.\u00a0\u00a0\u00a0Payment

а) on time.

A list that counts anew.

а) in full.`,
);

/** What Word marks for its contents list and cross-references is text, and so is a link to it; other links stay. */
export const Bookmarks = pasted(
  article(
    '<h2><a name="_Toc101">Whole heading</a><o:p></o:p></h2>',
    '<h2>Part <a name="_Toc102">of a <i>heading</i></a><o:p></o:p></h2>',
    item(2, `<a name="_Ref456">${marker('1.1')}`, 'Plain.</a>'),
    item(1, marker('·', 'Symbol'), '<a name="_Ref457">A point</a>'),
    line('<a name="_GoBack"></a>Empty<a name="_Hlk1"><span></span></a> ones.'),
    line(`<a name="_Toc103"></a><a name="_Toc104"><span style='mso-bookmark:_Toc103'>Two at once.</span></a>`),
    line('<a name="_Ref1">One <a name="_Ref2">in</a> another.</a>'),
    line(
      '<a name="_Ref3">Read <b>all</b>,<br>\nthen <u>this</u> and </a><a href="https://example.com/guide">' +
        "<span style='mso-bookmark:_Ref3'>the guide</span></a><span style='mso-bookmark:_Ref3'> again.</span>",
    ),
    line('<a name="_Ref4">Read <a href="https://example.com/guide">the guide</a> again.</a>'),
    line('See <a href="#_Ref456">clause 1.1</a> and <a href="#_Ref457"><span class=MsoHyperlink>the point</span></a>.'),
    line('<a href="mailto:team@example.com">Write</a> or go to <a href="#section">the section</a>.'),
  ),
  `## Whole heading

## Part of a _heading_

1.1 Plain.

- A point

Empty ones.

Two at once.

One in another.

Read **all**,\\
then <u>this</u> and [the guide](https://example.com/guide) again.

Read [the guide](https://example.com/guide) again.

See clause 1.1 and the point.

[Write](mailto:team@example.com) or go to [the section](#section).`,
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
