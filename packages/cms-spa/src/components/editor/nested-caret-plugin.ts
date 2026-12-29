import { activeEditor$, createRootEditorSubscription$, type Realm, realmPlugin } from '@mdxeditor/editor';
import {
  $getSelection,
  $setSelection,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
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
  return () => {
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
    realm.pub(createRootEditorSubscription$, (rootEditor) =>
      rootEditor.registerRootListener((rootElement) =>
        rootElement ? followPageCaret(realm, rootEditor, rootElement) : undefined,
      ),
    );
  },
});
