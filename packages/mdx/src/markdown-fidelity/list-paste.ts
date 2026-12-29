import { $createListItemNode, $isListItemNode, $isListNode, type ListItemNode, type ListNode } from '@lexical/list';
import {
  $findMatchingParent,
  $getSelection,
  $getState,
  $isDecoratorNode,
  $isElementNode,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  $setState,
  COMMAND_PRIORITY_LOW,
  type LexicalEditor,
  type LexicalNode,
  type ParagraphNode,
  SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
} from 'lexical';
import { $startItemParagraph } from './hard-break.js';
import {
  $isContinuation,
  $markContinuation,
  isItemFollower,
  listItemGapsState,
  listItemSpreadState,
  listMarkerState,
} from './list-markers.js';

const $isBlock = (node: LexicalNode) => ($isElementNode(node) || $isDecoratorNode(node)) && !node.isInline();

/** Markdown has no empty paragraph: Word and Google Docs copy some with a space or a line break in them. */
const $isBlank = (node: LexicalNode | null): node is ParagraphNode =>
  $isParagraphNode(node) &&
  node
    .getChildren()
    .every((child) => $isLineBreakNode(child) || ($isTextNode(child) && !child.getTextContent().trim()));

const $isSameKind = (list: ListNode, other: ListNode) =>
  list.getListType() === other.getListType() && $getState(list, listMarkerState) === $getState(other, listMarkerState);

/**
 * Puts `blocks` in the item that ends at `last` (the item or its last follower), after all it holds, as the markdown
 * importer would. Answers the item's last follower then.
 */
function $addToItem(last: ListItemNode, blocks: LexicalNode[]): ListItemNode {
  let end = last;
  for (const block of blocks) {
    if ($isBlank(block)) {
      block.remove();
      continue;
    }
    const nested = end.getFirstChild();
    if ($isListNode(block) && $isListNode(nested) && $isSameKind(nested, block)) {
      nested.append(...block.getChildren());
      block.remove();
      continue;
    }
    if ($isListNode(block) || $isListNode(nested)) {
      const follower = $createListItemNode();
      if (!$isListNode(block)) $markContinuation(follower);
      end.insertAfter(follower);
      end = follower;
    }
    // A paragraph can hold a pasted table alone.
    if ($isParagraphNode(block) && block.getFirstChild()?.isInline()) $startItemParagraph(end);
    end.append(block);
  }
  let item: LexicalNode | null = end;
  while (isItemFollower(item)) item = item.getPreviousSibling();
  // Without a blank line, text after a nested list goes on in that list's last item, and text after a table in its last row.
  if ($isListItemNode(item) && blocks.some((block) => !$isListNode(block))) {
    $setState(item, listItemSpreadState, true);
    $setState(item, listItemGapsState, null);
  }
  return end;
}

/**
 * Joins `below`, the points nested under the caret's item, to an item again: Lexical split `list` before them and put
 * the pasted blocks in between, and markdown moves points with no item above them up a level. Pasted items take them
 * over; any other paste goes into the caret's item, above them. `before` is what `list` came after.
 */
function $keepBelowItem(below: ListItemNode, list: ListNode, before: LexicalNode | null): void {
  const rest = below.getParent();
  if (!$isListNode(rest) || below.getPreviousSibling()) return;
  const pasted: LexicalNode[] = [];
  for (
    let node = rest.getPreviousSibling();
    node && !node.is(list) && !node.is(before);
    node = node.getPreviousSibling()
  )
    pasted.unshift(node);
  // A block pasted at an empty item takes its place, and that of a list with no other item.
  const own = list.isAttached() ? list : pasted.shift();
  const newer = pasted.every($isListNode) ? pasted[pasted.length - 1] : undefined;
  const home = newer ?? own;
  const last = $isListNode(home) ? home.getLastChild() : null;
  if (!$isListNode(home) || !$isListItemNode(last)) {
    const nested = below.getFirstChild();
    if ($isListNode(nested)) rest.splice(0, 1, nested.getChildren());
    return;
  }
  if (!newer) $addToItem(last, pasted);
  const items = rest.getChildren();
  const firstItem = items.findIndex((node) => !isItemFollower(node));
  home.append(...($isSameKind(home, rest) || firstItem < 0 ? items : items.slice(0, firstItem)));
  if (rest.isEmpty()) rest.remove();
}

/** Gives each block that a paste into a nested list left beside it in `holder` the place the markdown importer would. */
function $splitHolder(holder: ListItemNode): void {
  const list = holder.getParent();
  const above = holder.getPreviousSibling();
  const held = holder.getChildren();
  if (!$isListNode(list) || !$isListItemNode(above) || (held.length === 1 && $isListNode(held[0]))) return;
  const end = $addToItem(above, held);
  // Not `remove`, which joins the lists on both sides whatever their kinds.
  list.splice(holder.getIndexWithinParent(), 1, []);
  const next = end.getNextSibling();
  if (!$isListItemNode(next) || !$isContinuation(next) || $isListNode(end.getFirstChild())) return;
  if (next.getFirstChild()?.isInline()) $startItemParagraph(end);
  end.append(next);
}

/** What the caret comes after when it is in no text that stays: it does not follow such a block to its new place. */
function $nodeBeforeCaret(): LexicalNode | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return null;
  const { anchor } = selection;
  const around = anchor.getNode();
  let before: LexicalNode | null = $findMatchingParent(around, $isBlank);
  if (!before) {
    if ($isTextNode(around) || ($isListItemNode(around) && around.isEmpty())) return null;
    before = around.getChildAtIndex(anchor.offset - 1) ?? around.getPreviousSibling();
  }
  while ($isBlank(before)) before = before.getPreviousSibling();
  return $isElementNode(before) ? before.getLastDescendant() : before;
}

/**
 * Pasted blocks stay where markdown can keep them. Lexical puts what is pasted at a nested item right beside its list,
 * in the item that only holds that list, and splits the points under the caret's item from it: shown well, but written
 * as run-on text and points a level up. The caret's level and all points around it stay as they are.
 */
export function registerListPaste(editor: LexicalEditor): () => void {
  return editor.registerCommand(
    SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
    ({ nodes, selection }, from) => {
      if (from !== editor || !$isRangeSelection(selection) || !nodes.some($isBlock)) return false;
      // Lexical does so too before it inserts: only then is it known which item the caret is in.
      if (!selection.isCollapsed()) selection.removeText();
      const item = $findMatchingParent(selection.anchor.getNode(), $isListItemNode);
      const list = item?.getParent();
      if (!item || !$isListNode(list)) return false;
      const below = item.getNextSibling();
      const holder = list.getParent();
      if (!isItemFollower(below) && !$isListItemNode(holder)) return false;
      const before = list.getPreviousSibling();
      // Queued: runs after Lexical's insertion in the same update, so one undo takes back both.
      editor.update(() => {
        const caretAt = $nodeBeforeCaret();
        if (isItemFollower(below)) $keepBelowItem(below, list, before);
        if ($isListItemNode(holder)) $splitHolder(holder);
        caretAt?.selectEnd();
      });
      return false;
    },
    COMMAND_PRIORITY_LOW,
  );
}
