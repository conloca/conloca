import { afterEach, describe, expect, test } from 'bun:test';
import { $isListItemNode, $isListNode, ListItemNode } from '@lexical/list';
import { $isImageNode, $isTableNode, type MDXEditorMethods } from '@mdxeditor/editor';
import { cleanup, render, waitFor } from '@testing-library/react';
import {
  $getRoot,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isParagraphNode,
  $isTextNode,
  $nodesOfType,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  type LexicalNode,
  PASTE_COMMAND,
  REDO_COMMAND,
  UNDO_COMMAND,
} from 'lexical';
import { createRef } from 'react';
import { MDXEditor } from '../index.js';
import { $isContinuation } from '../markdown-fidelity/list-markers.js';

afterEach(() => cleanup());

async function openEditor(markdown: string) {
  cleanup();
  const ref = createRef<MDXEditorMethods>();
  const { container } = render(<MDXEditor ref={ref} value={markdown} onChange={() => {}} />);
  const editor = await waitFor(() => {
    const found = getNearestEditorFromDOMNode(container.querySelector('[contenteditable="true"]'));
    if (!found) throw new Error('no editor');
    return found;
  });
  return { editor, saved: () => ref.current?.getMarkdown() ?? '' };
}

/** The words of a line, a picture as `[alt]` and a line break as `/`. */
function $words(nodes: LexicalNode[]): string {
  return nodes
    .map((node) => {
      if ($isLineBreakNode(node)) return '/';
      if ($isImageNode(node)) return `[${node.getAltText()}]`;
      return $isElementNode(node) ? $words(node.getChildren()) : node.getTextContent();
    })
    .join('');
}

/** What the editor shows, a line for each block, indented by its lists, with the bullet or number it shows. */
function $lines(blocks: LexicalNode[], indent = ''): string[] {
  return blocks.flatMap((block) => {
    if ($isListNode(block)) return $lines(block.getChildren(), indent);
    if ($isTableNode(block)) {
      const cells = block.getMdastNode().children.flatMap((row) => row.children);
      return [
        `${indent}table ${JSON.stringify(cells.map((cell) => cell.children.map((text) => 'value' in text && text.value)))}`,
      ];
    }
    // Pasted from Google Docs, a table is in a paragraph of its own.
    if ($isParagraphNode(block) && $isTableNode(block.getFirstChild())) return $lines(block.getChildren(), indent);
    if (!$isListItemNode(block))
      return [`${indent}${block.getType()} ${$isElementNode(block) ? $words(block.getChildren()) : ''}`];
    const children = block.getChildren();
    if ($isListNode(children[0])) return $lines(children, `${indent}  `);
    const list = block.getParent();
    const marker = $isListNode(list) && list.getListType() === 'number' ? `${block.getValue()}.` : '-';
    const lines: string[] = [];
    let line: LexicalNode[] = [];
    const endLine = () => {
      if (line.length > 0) lines.push(`${indent}  ${$words(line)}`);
      line = [];
    };
    for (const child of children) {
      if (child.isInline() || $isLineBreakNode(child) || child.getType() === 'text') line.push(child);
      else {
        endLine();
        lines.push(...$lines([child], `${indent}  `));
      }
    }
    endLine();
    if (lines.length === 0) lines.push(indent);
    if (!$isContinuation(block)) lines[0] = `${indent}${marker} ${lines[0]?.trimStart()}`;
    return lines;
  });
}
/** Without the empty paragraphs between blocks of the page, which Markdown has no sign for. */
const shown = (editor: LexicalEditor) =>
  editor.read(() => $lines($getRoot().getChildren())).filter((line) => line !== 'paragraph ');

/** Selects `words`, all that an item holds, from the character `from` on: from its end unless told otherwise. */
function $selectIn(words: string, from = words.length): void {
  const item = $nodesOfType(ListItemNode).find((node) => $words(node.getChildren()) === words);
  const text = item?.getLastDescendant();
  if (!$isTextNode(text)) throw new Error(`no item ${words}`);
  text.select(from, words.length);
}

function paste(editor: LexicalEditor, html: string): void {
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/html', html);
  editor.dispatchCommand(PASTE_COMMAND, new ClipboardEvent('paste', { clipboardData }));
  editor.update(() => {}, { discrete: true });
}

/** The editor shows what it opens the text it saves with, now and once a letter is typed where the caret is. */
async function expectKept({ editor, saved }: Awaited<ReturnType<typeof openEditor>>): Promise<void> {
  const [lines, markdown] = [shown(editor), saved()];
  editor.update(() => $getSelection()?.insertText('!'), { discrete: true });
  const [typedLines, typed] = [shown(editor), saved()];
  expect(typed).toContain('!');
  const reopened = await openEditor(markdown);
  expect(shown(reopened.editor)).toEqual(lines);
  expect(reopened.saved()).toBe(markdown);
  expect(shown((await openEditor(typed)).editor)).toEqual(typedLines);
}

const PARAGRAPHS = '<p>Uno</p><p>Dos</p><p>Tres</p>';
const TABLE = '<table><tr><td>Uno</td></tr><tr><td>Dos</td></tr></table>';
const PICTURE = '<p><img src="https://example.com/a.png" alt="Pic"></p>';
const PASTES = Object.entries({
  'three paragraphs': PARAGRAPHS,
  'a list': '<ul><li>Uno</li><li>Dos</li></ul>',
  'a numbered list': '<ol><li>Uno</li><li>Dos</li></ol>',
  'a nested list between paragraphs':
    '<p>Uno</p><p>Dos</p><ul><li>Tres</li><li><ul><li>Cuatro</li></ul></li></ul><p>Cinco</p>',
  'a heading after a paragraph': '<p>Uno</p><h2>Dos</h2>',
  'a table': TABLE,
  'a table between paragraphs': `<p>Tres</p>${TABLE}<p>Cuatro</p>`,
  'a table as Google Docs copies it': `<b><p>Tres</p><div align="left">${TABLE}</div><p>Cuatro</p><br></b>`,
  'a picture': `<p>Uno</p>${PICTURE}`,
  'a quote between paragraphs': '<p>Uno</p><blockquote>Dos</blockquote><p>Tres</p>',
});

const BULLETS = '- alpha\n  - beta\n    - deep\n    - inner\n  - gamma\n- delta';
const NUMBERS = '1. alpha\n   1. beta\n      1. deep\n      2. inner\n   2. gamma\n2. delta';
const POINTS = ['alpha', 'beta', 'deep', 'inner', 'gamma', 'delta'];
/** How far each point of the text is indented. */
const levels = (lines: string[]) => POINTS.map((point) => lines.find((line) => line.includes(point))?.search(/\S/));

describe.each([
  ['bullets', BULLETS],
  ['numbers', NUMBERS],
])('pasted in a list of %s', (_, text) => {
  // Three levels, with points after the caret and nested under it, and without.
  describe.each(POINTS)('at %s', (point) => {
    test.each(PASTES)(
      '%s: saved as shown, no point changes its level, and one undo takes it out',
      async (_what, html) => {
        const opened = await openEditor(text);
        const { editor, saved } = opened;
        const before = levels(shown(editor));
        editor.update(() => $selectIn(point), { discrete: true });
        paste(editor, html);
        expect(levels(shown(editor))).toEqual(before);
        const markdown = saved();
        editor.dispatchCommand(UNDO_COMMAND, undefined);
        await waitFor(() => expect(saved()).toBe(text));
        editor.dispatchCommand(REDO_COMMAND, undefined);
        await waitFor(() => expect(saved()).toBe(markdown));
        await expectKept(opened);
      },
    );
  });
});

const FLAT = '- alpha\n  - beta\n  - gamma\n- delta';
test.each<[string, string, string, number, string, string]>([
  [
    'paragraphs at a nested point go between it and the next',
    FLAT,
    'beta',
    4,
    PARAGRAPHS,
    '- alpha\n\n  - betaUno\n\n  Dos\n\n  Tres\n\n  - gamma\n- delta',
  ],
  [
    'paragraphs at a point with points under it stay in it, above them',
    BULLETS,
    'beta',
    4,
    PARAGRAPHS,
    '- alpha\n  - betaUno\n\n    Dos\n\n    Tres\n\n    - deep\n    - inner\n  - gamma\n- delta',
  ],
  [
    'paragraphs in the middle of a point keep the rest of it at their end',
    FLAT,
    'beta',
    2,
    PARAGRAPHS,
    '- alpha\n\n  - beUno\n\n  Dos\n\n  Tres\n\n  - gamma\n- delta',
  ],
  [
    'empty paragraphs are left out',
    FLAT,
    'beta',
    4,
    '<p>Uno</p><p></p><p>&nbsp;</p><p>Dos</p><p><br></p><p>&nbsp;</p>',
    '- alpha\n\n  - betaUno\n\n  Dos\n\n  - gamma\n- delta',
  ],
  [
    'a table in place of a point with points under it takes them up to its level',
    BULLETS,
    'beta',
    0,
    TABLE,
    '- alpha\n\n  | Uno |\n  | --- |\n  | Dos |\n\n  - deep\n  - inner\n  - gamma\n- delta',
  ],
  [
    'a list in place of the only nested point',
    '- alpha\n  - beta\n- delta',
    'beta',
    0,
    '<ul><li>Uno</li><li>Dos</li></ul>',
    '- alpha\n  - Uno\n  - Dos\n- delta',
  ],
  [
    'paragraphs before a paragraph of the point around go on into it',
    '- alpha\n  - beta\n\n  more\n- delta',
    'beta',
    4,
    PARAGRAPHS,
    '- alpha\n\n  - betaUno\n\n  Dos\n\n  Tres\n\n  more\n- delta',
  ],
  [
    'paragraphs at a paragraph after a nested list',
    '- alpha\n  - beta\n\n  more\n  - gamma\n- delta',
    'more',
    4,
    PARAGRAPHS,
    '- alpha\n\n  - beta\n\n  moreUno\n\n  Dos\n\n  Tres\n\n  - gamma\n- delta',
  ],
])('%s', async (_, text, words, from, html, markdown) => {
  const opened = await openEditor(text);
  opened.editor.update(() => $selectIn(words, from), { discrete: true });
  paste(opened.editor, html);
  expect(opened.saved()).toBe(markdown);
  await expectKept(opened);
});
