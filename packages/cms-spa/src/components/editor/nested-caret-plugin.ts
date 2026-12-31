import {
  activeEditor$,
  addExportVisitor$,
  createRootEditorSubscription$,
  type Realm,
  realmPlugin,
} from '@mdxeditor/editor';
import {
  $createParagraphNode,
  $getNearestNodeFromDOMNode,
  $getSelection,
  $getState,
  $isParagraphNode,
  $isRangeSelection,
  $setSelection,
  $setState,
  createState,
  getNearestEditorFromDOMNode,
  HISTORIC_TAG,
  HISTORY_MERGE_TAG,
  type LexicalEditor,
  type LexicalNode,
  type ParagraphNode,
  SKIP_DOM_SELECTION_TAG,
} from 'lexical';

/** The editors around a nested one, innermost first, up to the document's. */
function enclosingEditors(editor: LexicalEditor): LexicalEditor[] {
  const editors: LexicalEditor[] = [];
  let outer = getNearestEditorFromDOMNode(editor.getRootElement()?.parentElement ?? null);
  while (outer) {
    editors.push(outer);
    outer = getNearestEditorFromDOMNode(outer.getRootElement()?.parentElement ?? null);
  }
  return editors;
}

/**
 * A component's field in the side panel. It can write while the user types in it, on a save.
 */
const PANEL_FIELD = '.conloca-jsx-props-panel :is(input, textarea, select)';

/** The text of a table cell. */
const CELL = ':is(td, th) > [contenteditable="true"]';

/** Has `editor` hold no caret; the page's stays where it is. */
function dropCaret(editor: LexicalEditor): void {
  if (editor.getEditorState().read(() => $getSelection() === null)) return;
  editor.update(() => $setSelection(null), { discrete: true, tag: SKIP_DOM_SELECTION_TAG });
}

/**
 * Gives the editor around a table the focus once Enter or Tab, with Shift or without, has moved the caret out of the
 * table, which the library does in the cell before this runs. On the way to another cell that editor holds no caret.
 */
function focusAroundTable({ key, target }: KeyboardEvent): void {
  if ((key !== 'Enter' && key !== 'Tab') || !(target instanceof HTMLElement) || !target.matches(CELL)) return;
  const outer = getNearestEditorFromDOMNode(target.parentElement);
  if (outer?.read(() => $getSelection() !== null)) outer.getRootElement()?.focus({ preventScroll: true });
}

const BLOCK = '[data-lexical-decorator]';
const gapLine = createState('gapLine', { parse: Boolean, resetOnCopyNode: true });

function $isEmptyGap(node: LexicalNode): node is ParagraphNode {
  return $isParagraphNode(node) && node.isEmpty() && $getState(node, gapLine);
}

/** Two blocks with editors of their own leave the browser no text position between them. */
function clickGap(event: MouseEvent): void {
  const { target, clientY: y } = event;
  // Keyboard activation has no pointer position. Modified clicks belong to the browser's selection gestures.
  if (event.detail !== 1 || event.button || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!(target instanceof Element)) return;
  if (target.closest('button, a, input, textarea, select, [contenteditable="plaintext-only"]')) return;

  // A margin belongs to the editor. Where the blocks touch, the pixel on the edge belongs to one of them.
  const decorator = target.closest(BLOCK);
  // One-line JSX sits inside a paragraph. Its outer edge, not the inline span's, borders the gap.
  const block = decorator?.parentElement?.matches('p') ? decorator.parentElement : (decorator ?? target.closest('p'));
  const root = target.matches('[contenteditable="true"]') ? target : block?.parentElement;
  if (!root) return;
  const editor = getNearestEditorFromDOMNode(root);
  if (!editor?.isEditable() || editor.getRootElement() !== root) return;

  let next = root.firstElementChild;
  if (block && target !== root) {
    const { top, bottom } = block.getBoundingClientRect();
    if (Math.abs(y - top) <= 1) next = block;
    else if (Math.abs(y - bottom) <= 1) next = block.nextElementSibling;
    else return;
  } else {
    const { top, bottom } = root.getBoundingClientRect();
    if (y < top || y >= bottom) return;
    while (next && next.getBoundingClientRect().bottom <= y) next = next.nextElementSibling;
    if (next && next.getBoundingClientRect().top < y) return;
  }
  const previous = next ? next.previousElementSibling : root.lastElementChild;
  const beside = next ?? previous;
  if (!beside) return;
  const isBlock = (element: Element) => {
    if (element.matches(BLOCK)) return true;
    const node = $getNearestNodeFromDOMNode(element);
    return $isParagraphNode(node) && node.getChildrenSize() === 1 && node.getFirstChild()?.getType() === 'jsx';
  };
  if (!editor.read(() => (!previous || isBlock(previous)) && (!next || isBlock(next)))) return;

  event.stopPropagation();
  editor.update(
    () => {
      const anchor = $getNearestNodeFromDOMNode(beside);
      if (!anchor) return;
      // A root selection can leave focus inside the adjacent component. Give the caret a real text line.
      const line = $setState($createParagraphNode(), gapLine, true);
      if (next) anchor.insertBefore(line);
      else anchor.insertAfter(line);
      line.select();
    },
    { discrete: true, tag: HISTORY_MERGE_TAG },
  );
}

/** Follows the page's caret into the nested editors under `rootElement`; returns the cleanup. */
function followPageCaret(realm: Realm, rootEditor: LexicalEditor, rootElement: HTMLElement): () => void {
  const doc = rootElement.ownerDocument;
  const onSelectionChange = () => {
    const nested = getNearestEditorFromDOMNode(doc.getSelection()?.anchorNode ?? null);
    const nestedRoot = nested?.getRootElement();
    if (!nested || nested === rootEditor || !nestedRoot) return;
    // With focus elsewhere (the Insert menu, say), the carets an insert placed in the editors around stay.
    if (!rootElement.contains(nestedRoot) || !nestedRoot.contains(doc.activeElement)) return;
    if (realm.getValue(activeEditor$) !== nested) realm.pub(activeEditor$, nested);
    for (const outer of enclosingEditors(nested)) dropCaret(outer);
  };
  const onFocusIn = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement)) return;
    // The browser tells of the caret only with the next frame it draws, and a key can come first: written to the editor
    // around, it would bring that editor's own caret back, and the next keys would go there.
    const nested = rootElement.contains(target) ? getNearestEditorFromDOMNode(target) : null;
    if (nested?.getRootElement() === target) for (const outer of enclosingEditors(nested)) dropCaret(outer);
    if (!target.matches(PANEL_FIELD)) return;
    for (const editor of new Set([rootEditor, realm.getValue(activeEditor$)])) if (editor) dropCaret(editor);
  };
  doc.addEventListener('selectionchange', onSelectionChange);
  doc.addEventListener('focusin', onFocusIn);
  rootElement.addEventListener('keydown', focusAroundTable);
  rootElement.addEventListener('click', clickGap, true);
  return () => {
    rootElement.removeEventListener('click', clickGap, true);
    rootElement.removeEventListener('keydown', focusAroundTable);
    doc.removeEventListener('selectionchange', onSelectionChange);
    doc.removeEventListener('focusin', onFocusIn);
  };
}

/**
 * Once the page's caret and focus are in a nested editor (a component body or a table cell), the editors around it hold
 * no caret and the toolbar acts on the nested one. Lexical clears the editor it last saw active as the caret moves in,
 * but skips that when it takes the move for one it made itself. A caret left in an outer editor came back with that
 * editor's next write (a typed key copied back, leaving a body or a cell), and focus and the next keys went with it.
 * This follows the focus and the page's own selection changes, not Lexical's selection-change command: a click into a
 * table cell sends no command at all, so the toolbar, which follows the command, kept acting on the editor around the
 * cell.
 * Enter in a table's last row and Tab in its last cell lead out below it, Shift+Enter and Shift+Tab at its start out
 * above it: the editor around the table takes the caret, and has to be given the focus too. When a block with an editor of
 * its own is there (a component, a code block, another table), the browser leaves the focus in the cell, and what is typed
 * next goes nowhere.
 * Only Lexical's caret is cleared; the page's caret is the nested editor's. Nor do the editors hold one while the user
 * types in the side panel.
 */
export const nestedCaretPlugin = realmPlugin({
  init(realm) {
    // Skip only the empty caret line. An ordinary empty paragraph still writes the author's blank lines.
    realm.pub(addExportVisitor$, { priority: 30, testLexicalNode: $isEmptyGap });
    // Local Undo restores the caret from just before typing. Take its temporary line back out too.
    realm.pub(createRootEditorSubscription$, (editor) =>
      editor.registerUpdateListener(({ tags, editorState }) => {
        if (!tags.has(HISTORIC_TAG)) return;
        const line = editorState.read(() => {
          const selection = $getSelection();
          if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;
          const node = selection.anchor.getNode();
          return $isEmptyGap(node) ? node : null;
        });
        if (line) editor.update(() => line.remove(), { discrete: true, tag: HISTORY_MERGE_TAG });
      }),
    );
    realm.pub(createRootEditorSubscription$, (rootEditor) =>
      rootEditor.registerRootListener((rootElement) =>
        rootElement ? followPageCaret(realm, rootEditor, rootElement) : undefined,
      ),
    );
  },
});
