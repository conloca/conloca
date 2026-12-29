/**
 * An agreement as the Word desktop app copies it, written by hand after the HTML that app is known to write: each
 * numbered paragraph has its number as text and its level only in `mso-list`; the style sheet has each level's format.
 */

const STYLES = `<style><!--
 p.MsoNormal {margin:0cm; font-size:12.0pt;}
 p.MsoListParagraph {margin-left:36.0pt; font-size:12.0pt;}
 a:link, span.MsoHyperlink {color:#467886; text-decoration:underline;}
@list l0
	{mso-list-id:1;
	mso-list-type:multilevel;}
@list l0:level3
	{mso-level-number-format:alpha-lower;
	mso-level-text:"\\(%3\\)";}
@list l0:level4
	{mso-level-number-format:roman-lower;
	mso-level-text:"\\(%4\\)";}
--></style>`;

export const wordLine = (text: string) => `<p class=MsoNormal>${text}<o:p></o:p></p>`;

export const wordClause = (level: number, number: string, text: string) =>
  `<p class=MsoListParagraph style='margin-left:${36 * level}.0pt;text-indent:-18.0pt;mso-list:l0 level${level} lfo1'>` +
  `<![if !supportLists]><span style='mso-fareast-font-family:Aptos'><span style='mso-list:Ignore'>${number}` +
  `<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;</span></span></span><![endif]>${text}<o:p></o:p></p>`;

/** A line of a contents list: a link to the heading's bookmark, up to the dots and the page number, hidden on screen. */
const contentsLine = (bookmark: string, number: string, text: string, page: number) =>
  `<p class=MsoToc1 style='tab-stops:24.0pt right dotted 450.8pt'><span class=MsoHyperlink><span style='mso-no-proof:yes'>` +
  `<a href="#${bookmark}">${number}<span style='mso-tab-count:1'>&nbsp;&nbsp;&nbsp; </span>${text}` +
  `<span style='color:windowtext;display:none;mso-hide:screen;text-decoration:none'><span style='mso-tab-count:1 dotted'>..... </span></span>` +
  `<!--[if supportFields]><span style='mso-element:field-begin'></span> PAGEREF ${bookmark} \\h <![endif]-->` +
  `<span style='color:windowtext;display:none;mso-hide:screen;text-decoration:none'>${page}</span></a></span></span><o:p></o:p></p>`;

export const wordDocument = (...lines: string[]) =>
  `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head>${STYLES}</head><body>\n${lines.join('\n\n')}\n</body></html>`;

export const AGREEMENT = wordDocument(
  wordLine('Terms of the service'),
  contentsLine('_Toc123', '1.', 'Definitions', 1),
  contentsLine('_Toc124', '2.', 'Services', 12),
  wordClause(1, '1.', '<a name="_Toc123">Definitions</a>'),
  wordClause(2, '1.1', 'The service is what <a href="#_Ref456">clause 2.1</a> names.'),
  wordClause(
    2,
    '1.2',
    '<b>Reader</b> means you, see <a href="https://example.com/guide">the guide</a>,<br>\nand your team.',
  ),
  wordClause(3, '1.2.1', 'A team has members.'),
  wordClause(1, '2.', '<a name="_Toc124">Services</a>'),
  wordClause(2, '2.1.', '<a name="_Ref456">We must:</a>'),
  wordClause(3, '(a)', 'answer questions;'),
  wordClause(3, '(b)', 'fix errors:'),
  wordClause(4, '(i)', 'large ones;'),
  wordClause(4, '(ii)', 'small ones.'),
  wordClause(2, '2.2.', 'You must:'),
  wordClause(3, '(a)', 'pay on time;'),
  wordClause(3, '(b)', 'keep your password;'),
  wordLine('and also'),
  wordClause(3, '(c)', 'tell us of errors.'),
  wordClause(1, '10.', 'Closing terms'),
  wordClause(2, '10.12', 'The last clause.'),
  wordLine('1. This line starts with an ordinary number.'),
  wordLine('12.05.2026 is the first day.'),
  wordLine('1.5 million people live here.'),
);

/** Two lists right after each other differ in `.` and `)`: Markdown would make them one otherwise. */
export const AGREEMENT_MARKDOWN = `Terms of the service

1.\u00a0\u00a0\u00a0 Definitions.....1

2.\u00a0\u00a0\u00a0 Services.....12

1. Definitions

1.1 The service is what clause 2.1 names.

1.2 **Reader** means you, see [the guide](https://example.com/guide),\\
and your team.

1.2.1 A team has members.

2. Services

2.1. We must:

1. answer questions;
2. fix errors:
   1. large ones;
   2. small ones.

2.2. You must:

1. pay on time;
2. keep your password;

and also

3. tell us of errors.

10) Closing terms

10.12 The last clause.

1\\. This line starts with an ordinary number.

12.05.2026 is the first day.

1.5 million people live here.`;

const underlined = (text: string) => `<span style='text-decoration:underline'>${text}</span>`;
const justified = (text: string) => `<p class=MsoNormal style='text-align:justify'>${text}<o:p></o:p></p>`;
const headingLine = (level: number, text: string) =>
  `<h${level} style='text-align:justify'>${underlined(text)}<o:p></o:p></h${level}>`;
const cellLine = (text: string) =>
  `<td valign=top><p class=MsoNormal style='text-align:justify'>${text}<o:p></o:p></p></td>`;

/** Words that comment `number` is about, with the mark Word puts after them. */
export const commented = (number: number, words: string) =>
  `<a style='mso-comment-reference:NT_${number};mso-comment-date:20261229T1200'>${words}</a><span class=MsoCommentReference>` +
  `<span style='font-size:8.0pt'><![if !supportAnnotations]><a class=msocomanchor id="_anchor_${number}" ` +
  `href="#_msocom_${number}" language=JavaScript name="_msoanchor_${number}">[NT${number}]</a><![endif]>` +
  `<span style='mso-special-character:comment'>&nbsp;</span></span></span>`;

/** The texts of the comments, which Word puts below the document. */
export const commentList = (...texts: string[]) =>
  `<div style='mso-element:comment-list'><![if !supportAnnotations]><hr class=msocomoff align=left size=1 width="33%"><![endif]>` +
  texts
    .map(
      (text, at) =>
        `<div style='mso-element:comment'><![if !supportAnnotations]><div id="_com_${at + 1}" class=msocomtxt language=JavaScript>` +
        `<![endif]><span style='mso-comment-author:"N T"'><![if !supportAnnotations]><a name="_msocom_${at + 1}"></a><![endif]></span>` +
        `<p class=MsoCommentText><span class=MsoCommentReference><span style='font-size:8.0pt'><![if !supportAnnotations]>` +
        `<a class=msocomoff href="#_msoanchor_${at + 1}">[NT${at + 1}]</a><![endif]></span></span>${text}<o:p></o:p></p>` +
        '<![if !supportAnnotations]></div><![endif]></div>',
    )
    .join('') +
  '</div>';

export const COMMENTED_LINE = wordDocument(
  wordLine(`Pay ${commented(1, 'in advance')}.`),
  commentList('Ask the bank.'),
);

/** An agreement with the formatting that people give one: an even right edge, a title in the middle, underlined words;
 * and with comments. */
export const FORMATTED_AGREEMENT = wordDocument(
  `<h1 align=center style='text-align:center'><b>${underlined('Agreement')}</b><o:p></o:p></h1>`,
  justified('It starts on the 1<sup>st</sup> of <b>May</b>, for 5 m<sup>2</sup> and H<sub>2</sub>O, see '),
  justified(`<a href="https://example.com/guide">${underlined('the guide')}</a>, <i>as</i> ${underlined('agreed')}.`),
  headingLine(2, '1. Scope'),
  wordClause(2, '1.1', `The ${commented(1, 'first')} clause.`),
  headingLine(2, '2. Fees'),
  wordClause(2, '2.1', `The ${underlined('second')} ${commented(3, 'clause')}.`),
  wordClause(1, '1)', 'Pay on time.'),
  wordClause(1, '2)', underlined('Pay in full.')),
  `<table><tr>${cellLine('Term')}${cellLine(underlined('Price'))}</tr><tr>${cellLine(commented(2, 'Year'))}${cellLine('10')}</tr></table>`,
  justified(`<img width=40 height=20 src="https://example.com/seal.png" alt="Seal">`),
  justified('The end.'),
  commentList('Is this right?', 'Ask the bank.', 'And this?'),
);

export const FORMATTED_PAGE = `# **Agreement**

It starts on the 1st of **May**, for 5 m2 and H2O, see

[the guide](https://example.com/guide), _as_ agreed.

## 1. Scope

1.1 The first clause.

## 2. Fees

2.1 The second clause.

1. Pay on time.
2. Pay in full.

| Term | Price |
| ---- | ----- |
| Year | 10    |

![Seal](https://example.com/seal.png)

The end.`;

/** A text fragment holds all of it. */
export const FORMATTED_FRAGMENT = `<div align="center">
  # <u>**Agreement**</u>
</div>

<div align="justify">
  It starts on the 1<sup>st</sup> of **May**, for 5 m<sup>2</sup> and H<sub>2</sub>O, see
</div>

<div align="justify">
  [<u>the guide</u>](https://example.com/guide), _as_ <u>agreed</u>.
</div>

<div align="justify">
  ## <u>1. Scope</u>
</div>

1.1 The first clause.

<div align="justify">
  ## <u>2. Fees</u>
</div>

2.1 The <u>second</u> clause.

1. Pay on time.
2. <u>Pay in full.</u>

| Term | <u>Price</u> |
| ---- | ------------ |
| Year | 10           |

<div align="justify">
  <img height="20" width="40" alt="Seal" src="https://example.com/seal.png" />
</div>

<div align="justify">
  The end.
</div>`;
