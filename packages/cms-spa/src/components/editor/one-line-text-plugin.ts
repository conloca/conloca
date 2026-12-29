import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $isCodeBlockNode,
  $isTableNode,
  addNestedEditorChild$,
  addTableCellEditorChild$,
  type MdastJsx,
  type Realm,
  realmPlugin,
  useNestedEditorContext,
} from '@mdxeditor/editor';
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $hasUpdateTag,
  $isDecoratorNode,
  $isElementNode,
  $isInlineElementOrDecoratorNode,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_LOW,
  INSERT_PARAGRAPH_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
  PASTE_COMMAND,
  PASTE_TAG,
  type ParagraphNode,
  RootNode,
  SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
} from 'lexical';
import type { MdxJsxTextElement } from 'mdast-util-mdx-jsx';
import { useLayoutEffect } from 'react';
import { $createBreakTagNode, BreakTagNode } from './break-tag-plugin.js';
import { $nodesOf } from './FragmentBlockTypeSelect.js';
import { tellNotKept } from './paste-losses.js';
import { readWordMarkup } from './word-desktop-lists.js';

/** The blocks that a line of text cannot hold, by node type, and what the writer calls them; any other is a component. */
const NOT_IN_A_LINE = new Map([
  ['heading', 'headings'],
  ['list', 'lists'],
  ['listitem', 'lists'],
  ['quote', 'quotes'],
  ['codeblock', 'code blocks'],
  ['horizontalrule', 'dividers'],
  ['table', 'tables'],
]);

/** How an editor that holds one line of text writes a line break. */
interface OneLine {
  /** What the writer calls it. */
  place: string;
  /** Markdown's own line break; else an HTML tag, or, where the text takes no tags, a space. */
  separator: 'break' | 'tag' | 'space';
}

function $isBlock(node: LexicalNode): boolean {
  return ($isElementNode(node) || $isDecoratorNode(node)) && !$isInlineElementOrDecoratorNode(node);
}

/** Markdown's own line break, or one pasted as HTML: not yet the tag that a cell takes. */
function $isMarkdownBreak(node: LexicalNode): boolean {
  return $isLineBreakNode(node) && !(node instanceof BreakTagNode);
}

function isComponentNode(node: LexicalNode): node is LexicalNode & { getMdastNode(): MdastJsx } {
  return node.getType() === 'jsx';
}

/** What `block` holds, as nodes that can be taken out of it. */
function $contentOf(realm: Realm, block: LexicalNode): LexicalNode[] {
  if ($isElementNode(block)) return block.getChildren();
  if ($isCodeBlockNode(block))
    return block
      .getCode()
      .split('\n')
      .map((line) => $createParagraphNode().append($createTextNode(line)));
  if ($isTableNode(block)) {
    const cells = block.getMdastNode().children.flatMap((row) => row.children);
    return $nodesOf(
      realm,
      cells.map(({ children }) => ({ type: 'paragraph', children })),
    );
  }
  if (!isComponentNode(block)) return [];
  const { name, attributes, children } = block.getMdastNode();
  if (children.length > 0) return $nodesOf(realm, children);
  // Without a body it fits in a line.
  const component: MdxJsxTextElement = { type: 'mdxJsxTextElement', name, attributes, children: [] };
  return $nodesOf(realm, [{ type: 'paragraph', children: [component] }]);
}

/** `nodes` as paragraphs, one for each line of text in them; adds to `lost` what a line cannot hold. */
function $linesOf(realm: Realm, nodes: LexicalNode[], lost: Set<string>, splitBreaks: boolean): ParagraphNode[] {
  const lines: ParagraphNode[] = [];
  let line: ParagraphNode | null = null;
  for (const node of nodes) {
    if (splitBreaks && $isMarkdownBreak(node)) line = null;
    else if (!$isBlock(node)) {
      if (!line) {
        line = $createParagraphNode();
        lines.push(line);
      }
      line.append(node);
    } else {
      line = null;
      const isKept = $isParagraphNode(node) || (isComponentNode(node) && node.getMdastNode().children.length === 0);
      if (!isKept) lost.add(NOT_IN_A_LINE.get(node.getType()) ?? 'components');
      lines.push(...$linesOf(realm, $contentOf(realm, node), lost, splitBreaks));
    }
  }
  return lines;
}

/** Markdown's own line breaks in `node`, those inside a link too. */
const $breaksIn = (node: LexicalNode): LexicalNode[] =>
  $isMarkdownBreak(node) ? [node] : $isElementNode(node) ? node.getChildren().flatMap($breaksIn) : [];

/** Joins the blocks of the editor being updated in its one paragraph, a line break between two lines that hold something. */
function $joinLines(realm: Realm, { place, separator }: OneLine): void {
  const root = $getRoot();
  const blocks = root.getChildren();
  const [first] = blocks;
  const keepsBreaks = separator === 'break';
  const isSplit = (node: LexicalNode) => $isBlock(node) || (!keepsBreaks && $breaksIn(node).length > 0);
  if (blocks.length < 2 && !($isParagraphNode(first) && first.getChildren().some(isSplit))) return;
  const $separator = () => {
    if (keepsBreaks) return $createLineBreakNode();
    if (separator === 'tag') return $createBreakTagNode();
    if ($hasUpdateTag(PASTE_TAG)) tellNotKept(['line breaks'], place);
    return $createTextNode(' ');
  };
  const selection = $getSelection();
  const caret = $isRangeSelection(selection) ? selection.anchor : null;
  // A caret on a line without text stands in its block, before one of the nodes there.
  const next = caret?.type === 'element' ? caret.getNode().getChildAtIndex(caret.offset) : null;
  const joined = $createParagraphNode();
  for (const line of $linesOf(realm, blocks, new Set(), !keepsBreaks)) {
    if (line.getChildren().every((node) => $isTextNode(node) && !node.getTextContent().trim())) continue;
    if (!joined.isEmpty()) joined.append($separator());
    joined.append(...line.getChildren());
  }
  if (!keepsBreaks) for (const inLink of $breaksIn(joined)) inLink.replace($separator());
  root.splice(0, root.getChildrenSize(), [joined]);
  if (!$isRangeSelection(selection)) return;
  const stays = [selection.anchor, selection.focus].every(
    ({ type, key }) => type === 'text' && $getNodeByKey(key)?.isAttached(),
  );
  if (stays) return;
  if (next?.isAttached()) next.selectPrevious();
  else joined.selectEnd();
}

/**
 * Keeps all of the text in `editor`, of which only the first paragraph is saved: whatever brings a second block in it (a
 * paste, Enter), the lines become one paragraph in the same update. `oneLine` answers null for an editor that holds
 * blocks.
 */
function registerOneLine(realm: Realm, editor: LexicalEditor, oneLine: () => OneLine | null): () => void {
  const $join = () => {
    const holder = oneLine();
    if (holder) $joinLines(realm, holder);
  };
  // Added to the set itself: `registerNodeTransform` would write to the text as it opens.
  const { transforms } = editor.getRegisteredNode(RootNode);
  transforms.add($join);
  return mergeRegister(
    () => transforms.delete($join),
    // Before the text is read. In a line of text Word's lists are read too: the command below takes them apart and names
    // them.
    editor.registerCommand(
      PASTE_COMMAND,
      (event, from) => {
        if (from === editor) readWordMarkup(event, oneLine() === null);
        return false;
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
    // Before Lexical adds the first pasted block's text to the line of the caret, where it is no heading any more.
    editor.registerCommand(
      SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
      ({ nodes }, from) => {
        const holder = from === editor ? oneLine() : null;
        if (!holder || !nodes.some((node) => $isBlock(node) && !$isParagraphNode(node))) return false;
        const lost = new Set<string>();
        nodes.splice(0, nodes.length, ...$linesOf(realm, nodes, lost, false));
        tellNotKept(lost, holder.place);
        return false;
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
    editor.registerCommand(
      INSERT_PARAGRAPH_COMMAND,
      (_, from) => {
        const selection = $getSelection();
        if (from !== editor || oneLine()?.separator !== 'break' || !$isRangeSelection(selection)) return false;
        selection.insertLineBreak();
        return true;
      },
      COMMAND_PRIORITY_LOW,
    ),
  );
}

/**
 * Saves every line of text that a table cell or a one-line component (`<Callout>text</Callout>`) shows: the library
 * writes only the first paragraph of either. `markdownOnly` keeps HTML tags out, as in `pastedTablesPlugin`.
 */
export const oneLineTextPlugin = realmPlugin<{ markdownOnly: boolean }>({
  init(realm, params) {
    const separator = params?.markdownOnly ? 'space' : 'tag';

    function OneLineCell() {
      const [cell] = useLexicalComposerContext();
      useLayoutEffect(() => registerOneLine(realm, cell, () => ({ place: 'Table cells', separator })), [cell]);
      return null;
    }

    function OneLineBody() {
      const [body] = useLexicalComposerContext();
      const { parentEditor, lexicalNode, mdastNode } = useNestedEditorContext<MdastJsx>();
      const key = lexicalNode.getKey();
      const { type } = mdastNode;
      useLayoutEffect(
        () =>
          registerOneLine(realm, body, () => {
            // A flow element holds blocks, in whichever editor it opens. Marked is a child of one that holds a line.
            const isMarked = body.getRootElement()?.hasAttribute('data-conloca-one-line-body');
            if (type !== 'mdxJsxTextElement' && !isMarked) return null;
            // Neither a cell nor a heading takes Markdown's line break.
            const inLine = parentEditor.getElementByKey(key)?.closest('td, th, h1, h2, h3, h4, h5, h6');
            return { place: 'This component', separator: inLine ? separator : 'break' };
          }),
        [body, parentEditor, key, type],
      );
      return null;
    }

    realm.pubIn({ [addTableCellEditorChild$]: OneLineCell, [addNestedEditorChild$]: OneLineBody });
  },
});
