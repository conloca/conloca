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
