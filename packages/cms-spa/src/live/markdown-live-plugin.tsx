/** Binds an MDXEditor to a shared doc's body text: local edits go out through an editor replica, remote ones come in. */

import { Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { externalHistory$, parseMdx, splitEsm } from '@conloca/mdx';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  activeEditor$,
  addComposerChild$,
  addNestedEditorChild$,
  addTableCellEditorChild$,
  addTopAreaChild$,
  Cell,
  inFocus$,
  initialMarkdownNormalize$,
  isPartOftheEditorUI,
  linkDialogState$,
  type MdastJsx,
  markdown$,
  markdownProcessingError$,
  markdownSourceEditorValue$,
  muteChange$,
  NESTED_EDITOR_UPDATED_COMMAND,
  type RealmPlugin,
  readOnly$,
  realmPlugin,
  rootEditor$,
  setMarkdown$,
  useCellValue,
  usePublisher,
  viewMode$,
} from '@mdxeditor/editor';
import { diffChars } from 'diff';
import {
  $addUpdateTag,
  $createParagraphNode,
  $createTextNode,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  COMMAND_PRIORITY_CRITICAL,
  FOCUS_COMMAND,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  type LexicalNode,
  REDO_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  UNDO_COMMAND,
} from 'lexical';
import { useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import * as Y from 'yjs';
import { FrameNotices } from '../components/notices/FrameNoticeRow.js';
import type { FrameNotice } from '../components/notices/frame-notices.js';
import { notifyEditorDirtyChanged } from '../editor-flush.js';
import { commitDrafts, getSelectedBlock, holdsDrafts, markLiveEditing, setSelectedBlock } from '../selected-block.js';
import { getMdastAtPath, slotIdToPath } from '../utils/mdast-tree.js';
import { LOCAL_ORIGIN } from './doc-channel.js';
import { heldFixes, heldKeyLists } from './held-work.js';
import {
  anchorCaret,
  applyMarkdownEdit,
  type Caret,
  caretAfterRemoteEdit,
  caretAfterStep,
  caretAtAnchor,
  componentDeleted,
  createEditorReplica,
  deleteStranded,
  type EditorReplica,
  shiftedOffset,
  syncEditorReplica,
  writeEditorEdit,
} from './markdown-binding.js';
import { followPastedPictures } from './pasted-pictures.js';
import { createLocalUndo, type UndoScope } from './undo.js';

export const HTML_COMMENT_NOTICE =
  'This page has an HTML comment. Replace it here in the Source view with {/* */} to edit it live again.';

// Source text is read as MDX (O(page)) and written once typing pauses this long, not on every key.
const SOURCE_WRITE_DELAY_MS = 300;

const STALE_FIX =
  'A teammate changed this page while you were fixing it in the Source view, so what you typed there is not written. Copy it to redo your fix on their version.';

const TYPED_AT_LOCK =
  'Not saved: the page stopped taking changes while you were typing. Copy your text before reloading.';

const TYPED_AT_REPLACE = 'Not saved: the page was replaced while you were typing.';

// Stable, so the store is not resubscribed on each render of an editor that has no hold to watch.
const noSubscribe = () => () => {};
const notHeld = () => null;

/** `text` without the blank lines around it: the Source view leaves out those a page starts or ends with. */
function withoutEdges(text: string): string {
  return text.replace(/^\s*\n/, '').trimEnd();
}

/** Whether `whole` still has all of `part`: as it stands, or with text added at one place between its words. */
function holdsAll(whole: string, part: string): boolean {
  const kept = withoutEdges(part);
  const shown = withoutEdges(whole);
  if (shown.includes(kept)) return true;
  if (kept.length > shown.length) return false;
  let at = 0;
  while (kept[at] === shown[at]) at++;
  // Never cut inside a word: letters that happen to match at both ends do not keep it.
  while (at > 0 && /^\S\S$/.test(kept.slice(at - 1, at + 1))) at--;
  return shown.endsWith(kept.slice(at));
}

/** The text a run of held keys types, and how many characters before it their Backspaces erase (more than typed). */
function typedText(keys: string[]) {
  let typed = '';
  let erased = 0;
  for (const key of keys) {
    if (key !== 'Backspace') typed += key === 'Enter' ? '\n' : key;
    else if (typed === '') erased++;
    else typed = typed.slice(0, -1);
  }
  return { typed, erased };
}

/** The side panel's selection key once its component is gone: no block's, so no block republishes or clears it. */
const HELD_PANEL = 'held';

/** Whether a top-level block writes a block of the text: an empty paragraph (the one after a last component) does not. */
export function writesBlock(node: LexicalNode): boolean {
  return !($isParagraphNode(node) && node.isEmpty());
}

type ComponentNode = LexicalNode & { getMdastNode(): MdastJsx; setMdastNode(next: MdastJsx): void };

/** A component block, whose MDAST holds its body: only mdxeditor's `jsx` nodes have that type, and both methods. */
function isComponentNode(node: LexicalNode | null): node is ComponentNode {
  return node?.getType() === 'jsx';
}

/** A form field outside the editor and its toolbars and dialogs: the side panel's. */
function isOutsideField(target: HTMLElement, root: HTMLElement): boolean {
  return target.matches('input, textarea, select') && !root.contains(target) && !isPartOftheEditorUI(target, root);
}

/** The fields typed in inside the text: a prop in place in a component's preview, and the name above a code block. */
const IN_PLACE_FIELD = '[data-conloca-prop], .conloca-code-block__filename';

/** A field a prop is typed in: the side panel's, or one in place, a code block's name included. */
function isPropField(target: HTMLElement, root: HTMLElement): boolean {
  return isOutsideField(target, root) || (root.contains(target) && target.matches(IN_PLACE_FIELD));
}

/** What a field typed in in place holds. */
function typedInPlace(field: HTMLElement): string {
  return (field instanceof HTMLInputElement ? field.value : (field.textContent ?? '')).trim();
}

// Takes back keys a teammate's change stranded: sent like this editor's writes, but no undo step (undo would put them
// back) and never shown as a teammate's change.
const STRANDED_ORIGIN = Symbol('stranded-keys');

/** A component's children as JSON minus source positions and parser data, which shift when the text above changes. */
function positionless(children: MdastJsx['children']): string {
  return JSON.stringify(children, (key, value) => (key === 'position' || key === 'data' ? undefined : value));
}

function writeBody(body: LexicalEditor): void {
  body.dispatchCommand(NESTED_EDITOR_UPDATED_COMMAND, undefined);
}

/**
 * mdxeditor writes a cell with the handler Tab, Enter and blur leave it by, which also makes no cell active: the cell
 * the user is still in is made active again, as focusing it does.
 */
export function writeCell(cell: LexicalEditor): void {
  cell.dispatchCommand(NESTED_EDITOR_UPDATED_COMMAND, undefined);
  if (cell.getRootElement()?.contains(document.activeElement)) {
    cell.dispatchCommand(FOCUS_COMMAND, new FocusEvent('focus'));
  }
}

/** Where `part` sits in `within` when it sits there once, else null. */
function once(within: string, part: string): number | null {
  return part !== '' && within.indexOf(part) === within.lastIndexOf(part) ? within.indexOf(part) : null;
}

/** Why the editor opened the Source view: a body it cannot import is fixed there, by anyone, never locked. */
function fixNotice(body: string, error: string): string {
  if (body.includes('<!--')) return HTML_COMMENT_NOTICE;
  return `This page has MDX that needs fixing (${error}). Fix it here in the Source view to edit it live again.`;
}

/** What a block's text is made of, in order: its text nodes, line breaks and inline objects. */
function $leavesOf(node: LexicalNode): LexicalNode[] {
  return $isElementNode(node) ? node.getChildren().flatMap($leavesOf) : [node];
}

/** The caret in the text `$blockTexts` gives its block, so a line break before it counts. */
function $readCaret(): Caret | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return null;
  const { anchor } = selection;
  const node = anchor.getNode();
  const block = node.getTopLevelElement();
  if (!block) return null;
  // On a line without text the caret stands in an element: before one of its children, or after the last.
  const next = $isElementNode(node) ? node.getChildAtIndex(anchor.offset) : node;
  const at = next ?? node;
  const leaves = $leavesOf(block);
  const under = leaves.map((leaf) => leaf.is(at) || at.isParentOf(leaf));
  const passed = next ? Math.max(0, under.indexOf(true)) : under.lastIndexOf(true) + 1;
  const before = leaves.slice(0, passed).reduce((sum, leaf) => sum + leaf.getTextContentSize(), 0);
  return { block: block.getIndexWithinParent(), offset: $isTextNode(node) ? before + anchor.offset : before };
}

/** Puts the caret back at `offset` in the text of top-level block `block`, clamped to it. */
function $restoreCaret({ block, offset }: Caret): void {
  const element = $getRoot().getChildAtIndex(block);
  if (!$isElementNode(element)) return;
  let rest = offset;
  for (const leaf of $leavesOf(element)) {
    const size = leaf.getTextContentSize();
    if ($isTextNode(leaf) && rest <= size) {
      leaf.select(rest, rest);
      return;
    }
    // A line without text: the caret stands before the break that ends it.
    if ($isLineBreakNode(leaf) && rest === 0) {
      leaf.selectPrevious();
      return;
    }
    rest -= size;
  }
  element.selectEnd();
}

/** Editors with a look picker, where a teammate's change must not take focus off the menu or its button. */
const withPicker = new WeakSet<LexicalEditor>();

/**
 * The author left `target`, the text of an editor with a look picker: what shows the editor's own selection there again.
 * Another look can detach the text, which drops the page's selection; the editor's stays, a plain caret once a teammate's
 * change was shown.
 */
export function rememberSelection(target: Element) {
  const editor = getNearestEditorFromDOMNode(target);
  if (editor?.getRootElement() !== target) return null;
  withPicker.add(editor);
  // The editor can take focus itself while it draws a change, when it takes no update yet.
  return () =>
    queueMicrotask(() => {
      if (editor.getEditorState().read($getSelection)) editor.focus();
    });
}

/** Each top-level block's text as the editor shows it. */
function $blockTexts(): string[] {
  return $getRoot()
    .getChildren()
    .map((block) => block.getTextContent());
}

function $selectedBlock(): number | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return null;
  return selection.anchor.getNode().getTopLevelElement()?.getIndexWithinParent() ?? null;
}

/** A block as Lexical holds it, minus source positions and parser data, which shift when the text above them changes. */
function $signature(node: LexicalNode): string {
  return JSON.stringify($serialize(node), (key, value) => (key === 'position' || key === 'data' ? undefined : value));
}

function $serialize(node: LexicalNode): object {
  const json = node.exportJSON();
  return $isElementNode(node) ? { ...json, children: node.getChildren().map($serialize) } : json;
}

/** The longest run of equal blocks, in order: for each kept block, its index in `after` → its index in `before`. */
export function keptBlocks(before: string[], after: string[]): Map<number, number> {
  // rest[i][j]: how many blocks the run keeps from before[i..] and after[j..].
  const rest = Array.from({ length: before.length + 1 }, () => Array.from({ length: after.length + 1 }, () => 0));
  const at = (i: number, j: number) => rest[i]?.[j] ?? 0;
  for (let i = before.length - 1; i >= 0; i--) {
    const row = rest[i] ?? [];
    for (let j = after.length - 1; j >= 0; j--) {
      row[j] = before[i] === after[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const kept = new Map<number, number>();
  for (let i = 0, j = 0; i < before.length && j < after.length; ) {
    if (before[i] === after[j]) kept.set(j++, i++);
    else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return kept;
}

/**
 * The blocks of `before` that are not kept, each paired in order with a new block between the same kept neighbours
 * (null when that gap has fewer new blocks): where a rebuilt block's caret, focus and panel selection go.
 */
function successors(beforeCount: number, afterCount: number, kept: Map<number, number>): Map<number, number | null> {
  const paired = new Map<number, number | null>();
  let i = 0;
  let j = 0;
  for (const [nextJ, nextI] of [...kept, [afterCount, beforeCount] as const]) {
    for (let k = 0; i + k < nextI; k++) paired.set(i + k, j + k < nextJ ? j + k : null);
    i = nextI + 1;
    j = nextJ + 1;
  }
  return paired;
}

/**
 * The text `text` would hold after `undo`'s next step off `stack`, or null with nothing to step: the step runs on a copy
 * of the doc (its stack items name structs by ID, which the copy keeps), so nothing is written to the shared doc.
 */
function stepResult(text: Y.Text, undo: Y.UndoManager, stack: 'undoStack' | 'redoStack'): string | null {
  const items = undo[stack];
  const item = items[items.length - 1];
  const doc = text.doc;
  if (!item) return null;
  const name = doc ? [...doc.share].find(([, type]) => Object.is(type, text))?.[0] : undefined;
  if (!doc || name === undefined) throw new Error('the text is no root type of its doc');
  // No gc: an undo of an erase restores content the copy would otherwise drop as deleted when it loads the update.
  const copy = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    const copied = copy.getText(name);
    const manager = new Y.UndoManager(copied);
    manager[stack].push(item);
    if (stack === 'undoStack') manager.undo();
    else manager.redo();
    return copied.toJSON();
  } finally {
    copy.destroy();
  }
}

/** `shown` with the change from `from` to `to` made in it; `shown` holds `from`'s blocks, bar the editor's normalization. */
function withChange(shown: string, from: string, to: string): string {
  const doc = new Y.Doc();
  try {
    const scratch = doc.getText();
    scratch.insert(0, shown);
    applyMarkdownEdit(scratch, from, to, LOCAL_ORIGIN);
    return scratch.toJSON();
  } finally {
    doc.destroy();
  }
}

/** The CodeMirror view the open Source or Diff view types into (the Diff view's right side), once it is mounted. */
export function sourceView(root: HTMLElement): EditorView | null {
  const at = root
    .closest('.mdxeditor-diff-source-wrapper')
    ?.querySelector<HTMLElement>('.mdxeditor-source-editor, .mdxeditor-diff-editor .cm-merge-b');
  return at ? EditorView.findFromDOM(at) : null;
}

/**
 * The character diff's work budget: its work grows with the changed stretch's length times the edits in it, so a stretch
 * with more edits than the budget allows for its length is taken as one replace.
 */
const CHAR_DIFF_WORK = 1_000_000;

/** `view` shows `next` by changing only the characters that differ, so its caret, selection and scroll map through. */
export function showInView(view: EditorView, next: string): void {
  const shown = view.state.doc.toString();
  // What both start and end with is left alone, so one contiguous change costs a pass over the text.
  const most = Math.min(shown.length, next.length);
  let head = 0;
  while (head < most && shown.charCodeAt(head) === next.charCodeAt(head)) head++;
  let tail = 0;
  while (tail < most - head && shown.charCodeAt(shown.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail))
    tail++;
  const was = shown.slice(head, shown.length - tail);
  const now = next.slice(head, next.length - tail);
  const changes: { from: number; to?: number; insert?: string }[] = [];
  const parts = diffChars(was, now, { maxEditLength: Math.ceil(CHAR_DIFF_WORK / (was.length + now.length || 1)) });
  if (!parts) changes.push({ from: head, to: head + was.length, insert: now });
  else {
    let at = head;
    for (const part of parts) {
      if (part.added) changes.push({ from: at, insert: part.value });
      else {
        if (part.removed) changes.push({ from: at, to: at + part.value.length });
        at += part.value.length;
      }
    }
  }
  // A teammate's change: this user's undo never reverts it.
  view.dispatch({ changes, annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)] });
}

/**
 * The editor side of an MDX body in a shared doc. Per mount it keeps `shadow` (the markdown the editor last showed) and
 * a replica of the doc as the editor last showed it. A local change is diffed into the replica and sent as one update,
 * so Yjs merges it with remote changes the editor has not shown. A remote change is shown on the next frame, and every
 * block it did not change stays the same node: a body being typed in keeps its focus and caret, the toolbar its target
 * and the side panel its block. Input that would be lost with a rebuilt block is written first. Undo and redo run its
 * own undo manager over `undoScope`, so they revert only this user's edits.
 */
export function markdownLivePlugin(input: {
  text: Y.Text;
  /** What this user's undo tracks; its manager lives as long as the editor's root, so a remount leaks none. */
  undoScope: UndoScope;
  onSelectionBlock(block: number | null): void;
  /** The editor's content root, whose children are its top-level blocks; null once it goes. */
  onRootElement?(root: HTMLElement | null): void;
  /**
   * The replica's hold: its notice (null while not held), the page it holds to copy out, and a subscription to the
   * changes that can hold it. Held, the editor goes read-only, as typing into it would never leave the frame.
   */
  held?: { notice: () => string | null; content(): string; subscribe: (onChange: () => void) => () => void };
  /**
   * Why a body may not be written (a fragment the site would refuse), or null. An edit that makes a passing body fail
   * is held in the editor unsent, with `Not saved: <reason>` shown and passed to `onHeld`; the first passing edit sends
   * it as one change. Until then Undo and Redo go through the held edits step by step. A body the check refused (a
   * returned reason) is not held, so it can still be fixed; a check that throws is no verdict on the body, so it always
   * holds.
   */
  check?: (markdown: string) => string | null;
  /** Document pages must expose even a pre-existing import for correction; only documentation hides ESM. */
  nativeDocument?: boolean;
  /**
   * Whether the text's document was replaced. Keys still held for a body then go into neither document: as the editor
   * closes, the page with them in it goes to `onHeld`.
   */
  replaced?: () => boolean;
  /** The held edit's notice and text on each held edit, or nulls once nothing is held. */
  onHeld?(notice: string | null, markdown: string | null): void;
}): RealmPlugin {
  const { text, held, check } = input;
  const bodyOf = (raw: string) => (input.nativeDocument ? raw : splitEsm(raw).body);
  /** Why `markdown` may not be written; a check that throws holds (fails closed) rather than sending unchecked. */
  const problemWith = (markdown: string): string | null => {
    try {
      return check?.(markdown) ?? null;
    } catch {
      return 'the check failed';
    }
  };
  /** Whether the check returned a reason for `markdown`; a throw is no refusal, so it never lets an edit through. */
  const refused = (markdown: string): boolean => {
    try {
      return (check?.(markdown) ?? null) !== null;
    } catch {
      return false;
    }
  };
  const notice$ = Cell<string | null>(null);
  // The notice of an edit held unsent because it fails `check`.
  const unsent$ = Cell<string | null>(null);
  // This user's latest text the page never took, once a hold locked the editor: the held replica lacks it, so it is
  // offered to copy on its own, beside the page's.
  const leftOut$ = Cell<string | null>(null);
  // A body the editor cannot import: the Source view is open, editable, to fix it in.
  const fix$ = Cell<string | null>(null);
  // Keys typed for a body that went before they could be typed into it, now at the end of the page: said, to copy.
  const unplaced$ = Cell<string | null>(null);
  // Source text a teammate's change made stale before it was written: never written, held here to copy until let go.
  const stale$ = Cell<string | null>(null);
  // Props typed in components a teammate's change removed: never written, held here to copy until let go, one line for
  // each prop typed in.
  const removed$ = Cell<string | null>(null);
  // Those lines, by component and prop (see `fieldKey`), in the order first held: a prop's later keys update its own
  // line, so another's never replace it. Dismissing lets go of all of them, Copy text of those it copied.
  const heldTexts = new Map<string, string>();
  // What the host reads to show, in the same render that builds this plugin; the editor starts later.
  const opened = text.toJSON();
  const watchText = (onChange: () => void) => {
    text.observe(onChange);
    return () => text.unobserve(onChange);
  };

  function LiveNotice() {
    const notice = useCellValue(notice$);
    const unsent = useCellValue(unsent$);
    const leftOut = useCellValue(leftOut$);
    const fix = useCellValue(fix$);
    const unplaced = useCellValue(unplaced$);
    const setUnplaced = usePublisher(unplaced$);
    const stale = useCellValue(stale$);
    const setStale = usePublisher(stale$);
    const removed = useCellValue(removed$);
    const setRemoved = usePublisher(removed$);
    // A hold that comes after another notice locked the editor leaves `notice$` as it is, so it is watched on its own.
    const heldNotice = useSyncExternalStore(held?.subscribe ?? noSubscribe, held?.notice ?? notHeld);
    const shown = notice ?? unsent;
    // Locked, the page and this user's text it never took are two texts to copy. One button copies the one that has all
    // of the other; where neither does, each says which it copies. A picture that ends its upload still changes the page.
    const latest = unsent !== null ? leftOut : stale;
    const locked = held && notice !== null && heldNotice !== null && latest !== null;
    const page = useSyncExternalStore(locked ? watchText : noSubscribe, () => (locked ? held.content() : null));
    const whole =
      page === null || latest === null ? null : holdsAll(latest, page) ? latest : holdsAll(page, latest) ? page : null;
    const apart = page !== null && whole === null;
    // Every notice that says typed text is not written is pinned; the rest can fold behind "n more".
    const notices: FrameNotice[] = [];
    if (shown !== null) {
      notices.push({
        id: 'markdown-held',
        kind: notice !== null ? 'held' : 'unsaved',
        tone: 'warning',
        alert: true,
        text: shown,
        ...(held && notice !== null && heldNotice !== null
          ? {
              action: {
                label: apart ? 'Copy page without your latest text' : 'Copy changes',
                run: () => void navigator.clipboard.writeText(whole ?? held.content()),
              },
            }
          : {}),
      });
    }
    if (unsent !== null && leftOut !== null && whole === null) {
      notices.push({
        id: 'markdown-left-out',
        kind: 'unsaved',
        tone: 'warning',
        alert: true,
        text: unsent,
        action: { label: 'Copy your latest text', run: () => void navigator.clipboard.writeText(leftOut) },
      });
    }
    // One notice at a time: a held edit's comes first.
    if (unsent === null && fix !== null) {
      notices.push({ id: 'markdown-fix', kind: 'live', tone: 'warning', alert: true, text: fix });
    }
    if (unsent === null && stale !== null && whole === null) {
      notices.push({
        id: 'markdown-stale',
        kind: 'unsaved',
        tone: 'warning',
        alert: true,
        text: STALE_FIX,
        action: {
          label: apart ? 'Copy your latest text' : 'Copy text',
          run: () => void navigator.clipboard.writeText(stale).then(() => setStale(null)),
        },
        dismiss: () => setStale(null),
      });
    }
    if (unplaced !== null) {
      notices.push({
        id: 'markdown-unplaced',
        kind: 'live',
        tone: 'warning',
        alert: true,
        text: `The component you were typing in went, so this text was added at the end of the page: ${unplaced}`,
        action: {
          label: 'Copy text',
          run: () => void navigator.clipboard.writeText(unplaced).then(() => setUnplaced(null)),
        },
        dismiss: () => setUnplaced(null),
      });
    }
    if (removed !== null) {
      notices.push({
        id: 'markdown-removed',
        kind: 'unsaved',
        tone: 'warning',
        alert: true,
        text: `Not saved: a teammate removed what you were typing in. Your text: ${removed}`,
        action: {
          label: 'Copy text',
          run: () => {
            const copied = [...heldTexts];
            void navigator.clipboard.writeText(removed).then(() => {
              // A line held or changed while the copy was under way is not in it, so it stays.
              for (const [key, value] of copied) if (heldTexts.get(key) === value) heldTexts.delete(key);
              setRemoved(heldTexts.size > 0 ? [...heldTexts.values()].join('\n') : null);
            });
          },
        },
        dismiss: () => setRemoved(null),
      });
    }
    return <FrameNotices notices={notices} />;
  }

  return realmPlugin({
    init(realm) {
      // Typed text nothing has written yet, each with what writes it: a body's or cell's before its handler is there.
      const unwritten = new Map<LexicalEditor, () => void>();
      // Bodies and cells whose DOM is live but whose passive effects, where mdxeditor registers the handler that writes
      // them, have not run yet, each with a render of its own. A dispatch before then finds no handler, or bubbles up to
      // an outer body's, which writes only its own text.
      const mounting = new Map<LexicalEditor, () => void>();
      /**
       * A component body or table cell writes to the page on every change, as a code block does, so none of its text
       * waits for the user to leave it: teammates see it as it is typed, and no way out of the page can drop it.
       */
      function useWriteThrough(write: (nested: LexicalEditor) => void) {
        const [nested] = useLexicalComposerContext();
        const [, rerender] = useReducer((renders: number) => renders + 1, 0);
        // A layout effect can run again without its passive one (a Suspense boundary showing the body again).
        const effectsRan = useRef(false);
        // Live with the editor's DOM, so a key typed before its passive effects run is still seen.
        useLayoutEffect(() => {
          if (!effectsRan.current) mounting.set(nested, rerender);
          return nested.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
            if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
            if (mounting.has(nested)) unwritten.set(nested, () => write(nested));
            else write(nested);
          });
        }, [nested, write]);
        useEffect(() => {
          effectsRan.current = true;
          // mdxeditor's handler registers later in this same passive flush: its editor's effects run after this child's.
          mounting.delete(nested);
          queueMicrotask(() => {
            const pending = unwritten.get(nested);
            unwritten.delete(nested);
            pending?.();
          });
        }, [nested]);
      }
      function WriteThroughBody() {
        useWriteThrough(writeBody);
        return null;
      }
      function WriteThroughCell() {
        useWriteThrough(writeCell);
        return null;
      }
      /** Writes what the user typed but nothing has written yet: side-panel and inline field drafts, table cells, bodies. */
      const writeInput = () => {
        commitDrafts();
        for (const [nested, write] of unwritten) {
          // flushSync makes React first run the passive effects it still owes, mdxeditor's write handler among them.
          const rerender = mounting.get(nested);
          if (rerender) flushSync(rerender);
          write();
        }
        unwritten.clear();
      };
      const lock = (notice: string) => {
        realm.pubIn({ [notice$]: notice, [readOnly$]: true });
      };

      // mdxeditor never calls a root editor subscription's teardown, so the binding lives in an effect of the editor's: a
      // layout effect, so its teardown runs while the editor's blocks and fields are still there to write.
      function LiveBinding() {
        const editor = useCellValue(rootEditor$);
        useLayoutEffect(() => (editor ? bind(editor) : undefined), [editor]);
        return null;
      }

      realm.pub(addTopAreaChild$, LiveNotice);
      realm.pub(addComposerChild$, LiveBinding);
      realm.pub(addNestedEditorChild$, WriteThroughBody);
      realm.pub(addTableCellEditorChild$, WriteThroughCell);

      function bind(editor: LexicalEditor): () => void {
        let shadow = realm.getValue(markdown$);
        let replica = createEditorReplica(text);
        // While the Source or Diff view runs ahead of the rich-text editor (see `leaveBehind`), that editor's replica and
        // text: an edit made in it (a side-panel field) is written from them, so Yjs merges it with what it does not show.
        let behind: { replica: EditorReplica; shadow: string } | null = null;
        /** Gives the Source view a replica of its own before it takes text the rich-text editor does not show. */
        const leaveBehind = () => {
          if (behind !== null) return;
          behind = { replica, shadow };
          replica = createEditorReplica(replica.text);
        };
        /** The rich-text editor shows what the Source view did: its replica takes the Source view's state back. */
        const catchUp = () => {
          if (behind === null) return;
          const kept = behind.replica;
          Y.applyUpdate(kept.doc, Y.encodeStateAsUpdate(replica.doc, Y.encodeStateVector(kept.doc)));
          replica.doc.destroy();
          replica = kept;
          behind = null;
        };
        const releaseLive = markLiveEditing();
        let frame = 0;
        let restoring = 0;
        // Keys typed while a rebuilt body is on its way back: focus is on the page then, where a key does nothing.
        const heldKeys: string[] = [];
        heldKeyLists.add(heldKeys);
        // The rebuilt body waited for: its block's key, moved along by later rebuilds, the caret to put back in it (for
        // an undo or redo with the blocks it showed before, `was`), and the frames left to wait while no key waits for it.
        let pending: {
          key: string;
          at: { ordinal: number; caret: Caret; text: string; was: string[] | null };
          frames: number;
        } | null = null;
        let selected: number | null = null;
        // A teammate change that would rebuild the block a toolbar or dialog acts on waits for that action to end; the
        // block a prop is typed in place in, or whose name is typed, shows a change beyond its props once the field is left.
        let waitingForUi = false;
        // A toolbar button held down: its action applies on release, often with focus still in the body it acts on.
        let pressedUi = false;
        const show = (afterUi = false) => {
          if (frame === 0) frame = requestAnimationFrame(() => showRemote(afterUi));
        };

        // The text of an edit held unsent (see `check`), which the editor shows in place of `shadow`.
        let heldText: string | null = null;
        // The held texts Undo goes back to before the text last sent, and the time of the last held edit: edits closer
        // together than the shared text's own history merges are one step here too.
        const earlier: string[] = [];
        let heldAt = 0;
        // The held texts Undo took back, for Redo, each with the text last sent then and that text's replica: a change a
        // teammate made since is merged into it.
        const undone: { text: string; sent: string; replica: EditorReplica }[] = [];
        // A remote change that came while an edit was held: shown once the hold ends.
        let remotePending = false;
        // Counts the edits taken, so a caller can tell its editor update produced one.
        let takes = 0;
        const setUnsent = (notice: string | null, markdown: string | null = null) => {
          heldText = markdown;
          if (notice === null && realm.getValue(unsent$) === null) return;
          if (realm.getValue(unsent$) !== notice) realm.pub(unsent$, notice);
          input.onHeld?.(notice, markdown);
        };
        const releaseHold = () => {
          setUnsent(null);
          earlier.length = 0;
          heldAt = 0;
          if (!remotePending) return;
          remotePending = false;
          cancelAnimationFrame(frame);
          frame = 0;
          show();
        };
        // The field a prop is typed in place in, once a teammate's change removed its component: until it is left, its
        // text is held in `removed$` and nothing is written, as a key would land in the doc as stray text where it was.
        let removedField: HTMLElement | null = null;
        const holdsRemoved = () => realm.getValue(removed$) !== null;
        heldFixes.add(holdsRemoved);
        // A side panel held once its component went: the selection key its fields are held under.
        let heldPanel = '';
        /**
         * Which prop of which component a field writes: what is held is told apart by that, never by the element (the
         * side panel shows the same field for a prop of whichever component is selected). The component is a selection
         * key, the side panel's or, for a prop typed in place, its block's and the child's path in it.
         */
        const fieldKey = (field: HTMLElement): string => {
          const root = editor.getRootElement();
          if (root && isOutsideField(field, root)) {
            const selection = getSelectedBlock();
            const component = selection?.key === HELD_PANEL ? heldPanel : (selection?.key ?? '');
            const prop = field.closest('[data-conloca-panel-prop]')?.getAttribute('data-conloca-panel-prop');
            return `${component} ${prop ?? field.getAttribute('aria-label') ?? ''}`;
          }
          const block =
            editor
              .getEditorState()
              .read(() =>
                $getRoot()
                  .getChildren()
                  .find((node) => editor.getElementByKey(node.getKey())?.contains(field)),
              )
              ?.getKey() ?? '';
          const region = field.closest('[data-conloca-child-path]');
          const path =
            region && editor.getElementByKey(block)?.contains(region)
              ? slotIdToPath(region.getAttribute('data-conloca-child-path') ?? '').join('.')
              : '';
          return `${path ? `${block}:${path}` : block} ${field.getAttribute('data-conloca-prop') ?? ''}`;
        };
        const hold = (key: string, value: string) => {
          heldTexts.set(key, value);
          realm.pub(removed$, [...heldTexts.values()].join('\n'));
        };
        const stopRemoved = realm.sub(removed$, (value) => {
          if (value === null) heldTexts.clear();
          notifyEditorDirtyChanged();
        });
        // Cleared where a prop's text is taken back or held because its component went: undo would put back what this
        // user erased in it, as stray text where the component was.
        const undo = createLocalUndo(input.undoScope);
        const forgetSteps = () => {
          undo.clear();
          undone.length = 0;
        };
        const stopPictures = followPastedPictures(text, undo);
        // The toolbar's Undo and Redo follow this history and, of a held edit, never written to it, `earlier` and
        // `undone`: the editor's own never runs here, so it never gains a redo step.
        const showHistory = () => {
          const holding = realm.getValue(unsent$) !== null;
          realm.pub(externalHistory$, {
            canUndo: holding || undo.undoStack.length > 0,
            canRedo: undone.length > 0 || (!holding && undo.redoStack.length > 0),
          });
        };
        showHistory();
        undo.on('stack-item-added', showHistory);
        undo.on('stack-item-popped', showHistory);
        undo.on('stack-cleared', showHistory);
        const stopHistory = realm.sub(unsent$, showHistory);
        // Whether the side-panel field focused now wrote a key: one only visited is let go with its component instead.
        let panelWrote = false;
        // The side-panel field typed in, once a teammate's change removed or replaced its component (an identical copy
        // too: told apart by its items in the doc): the panel stays with the field's text, held in `removed$` to copy as
        // the in-place field's is, and its later keys are held there, never written.
        const holdPanelIfGone = (root: HTMLElement) => {
          const field = document.activeElement;
          const selection = getSelectedBlock();
          if (!panelWrote || !selection || selection.key === HELD_PANEL) return;
          if (!(field instanceof HTMLElement) || !isOutsideField(field, root)) return;
          const [top = '', path = ''] = selection.key.split(':');
          const gone = editor.getEditorState().read(() => {
            const children = $getRoot().getChildren().filter(writesBlock);
            const i = children.findIndex((node) => node.getKey() === top);
            const node = children[i] ?? null;
            // Not a component of this editor's: it cannot be told apart, so it counts as gone (held, never astray).
            if (!isComponentNode(node)) return true;
            const mdast = node.getMdastNode();
            const bound = getMdastAtPath(mdast, path ? path.split('.').map(Number) : []);
            const at = (bound?.position?.start.offset ?? 0) - (mdast.position?.start.offset ?? 0);
            return !bound || componentDeleted(replica, text, children.length, i, at);
          });
          if (!gone) return;
          forgetSteps();
          const prop = field.closest('fieldset')?.getAttribute('data-conloca-panel-prop');
          const value =
            field instanceof HTMLInputElement ||
            field instanceof HTMLSelectElement ||
            field instanceof HTMLTextAreaElement
              ? field.value
              : '';
          hold(fieldKey(field), prop ? JSON.stringify(selection.attrs[prop] ?? null) : value);
          // Every change to the held panel is its component's prop, whichever control made it and wherever focus is.
          const component = selection.key;
          heldPanel = component;
          setSelectedBlock({
            ...selection,
            key: HELD_PANEL,
            onPropChange: (name, next) =>
              hold(`${component} ${name}`, typeof next === 'string' ? next : JSON.stringify(next ?? null)),
            onFieldLeft: undefined,
            onRemove: () => setSelectedBlock(null),
          });
        };
        // The replica's clock ranges written while a prop was typed (in the side panel or in place), and what takes back
        // those of its keys a change not shown yet stranded (see `deleteStranded`), holding them to copy: typed into a
        // component a teammate removed before the removal arrived, they would stay as stray text where it was.
        const propWrites: [from: number, to: number, field: HTMLElement, key: string][] = [];
        const takeBackStranded = () => {
          if (propWrites.length === 0) return;
          const writer = (clock: number) => propWrites.find(([from, to]) => clock >= from && clock < to);
          const taken = deleteStranded(replica, text, (clock) => writer(clock) !== undefined, STRANDED_ORIGIN);
          if (taken.length === 0) return;
          forgetSteps();
          // The keys taken, by the prop they were typed in: one change can take keys of several.
          const byProp = new Map<string, { keys: string; fields: Set<HTMLElement> }>();
          for (const [clock, keys] of taken) {
            const write = writer(clock);
            if (!write) continue;
            const [, , field, key] = write;
            const prop = byProp.get(key) ?? { keys: '', fields: new Set<HTMLElement>() };
            prop.keys += keys;
            prop.fields.add(field);
            byProp.set(key, prop);
          }
          const active = document.activeElement;
          for (const [key, { keys, fields }] of byProp) {
            // A prop typed in place whose keys went is held too: a copy a teammate put in its place is another component.
            // The field holds the whole value, as the side panel does, not only the keys taken back. Any other prop
            // already held keeps its text (a held side panel's is its whole value).
            if (
              active instanceof HTMLElement &&
              fields.has(active) &&
              editor.getRootElement()?.contains(active) &&
              active.matches(IN_PLACE_FIELD)
            ) {
              removedField = active;
              hold(key, typedInPlace(active));
            } else if (!heldTexts.has(key)) hold(key, keys);
          }
        };
        // The editor is closing on a replaced document: what its held keys make of the page is kept, never sent.
        let keepUnsent = false;
        /** Sends a local edit, or holds it while it makes a passing body fail. */
        const takeEdit = (next: string) => {
          takes++;
          if (keepUnsent) {
            if (next === (heldText ?? shadow)) return;
            // As the document would have stored it: the editor's own form adds imports and reformats untouched blocks.
            applyMarkdownEdit(replica.text, shadow, next, LOCAL_ORIGIN);
            setUnsent(TYPED_AT_REPLACE, bodyOf(replica.text.toJSON()));
            return;
          }
          const active = document.activeElement;
          const root = editor.getRootElement();
          if (active instanceof HTMLElement && root && isOutsideField(active, root)) panelWrote = true;
          if (removedField) {
            hold(fieldKey(removedField), typedInPlace(removedField));
            return;
          }
          if (next !== (heldText ?? shadow)) undone.length = 0;
          const problem = check ? problemWith(next) : null;
          // Held while it fails, unless the check refused the text last sent too.
          if (problem !== null && (input.nativeDocument || realm.getValue(unsent$) !== null || !refused(shadow))) {
            // As a sent edit does, it ends what Redo could bring back.
            undo.clear(false, true);
            const now = Date.now();
            const isNewStep = heldAt === 0 || now - heldAt >= undo.captureTimeout;
            if (heldText !== null && heldText !== next && isNewStep) earlier.push(heldText);
            heldAt = now;
            setUnsent(`Not saved: ${problem}`, next);
            showHistory();
            return;
          }
          if (next !== shadow) {
            const from = Y.getState(replica.doc.store, replica.doc.clientID);
            writeEditorEdit(replica, text, shadow, next, LOCAL_ORIGIN);
            shadow = next;
            if (active instanceof HTMLElement && root && isPropField(active, root)) {
              const to = Y.getState(replica.doc.store, replica.doc.clientID);
              const key = fieldKey(active);
              const last = propWrites.length > 0 ? propWrites[propWrites.length - 1] : null;
              if (last && last[1] === from && last[2] === active && last[3] === key) last[1] = to;
              else propWrites.push([from, to, active, key]);
              // A change already in the doc but not shown yet can have removed the component this key went into.
              takeBackStranded();
            }
          }
          releaseHold();
          if (input.nativeDocument && realm.getValue(fix$) !== null) realm.pub(fix$, null);
        };

        // The editor's markdown while mdxeditor imports the Source text once more on the switch back (see
        // `stopViewMode`): until that import lands, other markdown it puts out has an edit of the user's in it.
        let reimported: string | null = null;
        const stopMute = realm.sub(muteChange$, (muted) => {
          if (!muted) reimported = null;
        });
        // `muteChange$` set means the change is the editor showing a remote text, not the user typing.
        const stopMarkdown = realm.sub(markdown$, (next) => {
          if (realm.getValue(notice$) !== null) return;
          if (realm.getValue(muteChange$) && (reimported === null || next === reimported)) return;
          if (realm.getValue(initialMarkdownNormalize$)) {
            shadow = next;
            return;
          }
          if (behind !== null) {
            // Written from what the rich-text editor shows. The Source view is rebuilt from that editor's text: what is
            // typed there and not written goes first, and the page its own replica took shows there in place next frame.
            flushSource();
            replica.doc.destroy();
            ({ replica, shadow } = behind);
            behind = null;
            takeEdit(next);
            show();
            return;
          }
          if (next === shadow && heldText === null) return;
          takeEdit(next);
        });
        // Source text not written yet: it is read as MDX once typing pauses, and written if a teammate's editor could
        // show it; text that does not parse yet (a tag still being typed) waits for the switch back or the user leaving.
        let source: string | null = null;
        let sourceTimer = 0;
        // Fixing in the Source view, a teammate changed the page while this user's fix waited: that fix was typed
        // against a page that is gone, so it is never written; it is held in `stale$` to copy, and the switch back
        // shows the teammate's.
        let staleFix = false;
        const holdsFix = () => realm.getValue(stale$) !== null;
        heldFixes.add(holdsFix);
        const stopStale = realm.sub(stale$, notifyEditorDirtyChanged);
        const writeSource = (next: string) => {
          clearTimeout(sourceTimer);
          // Held, nothing writes; the text stays for a later write.
          if (realm.getValue(notice$) !== null || staleFix) return;
          source = null;
          leaveBehind();
          // With a check, Source text passes it as any edit does: refused, it is held unsent with its reason shown.
          if (check) {
            takeEdit(next);
            return;
          }
          if (next === shadow) return;
          writeEditorEdit(replica, text, shadow, next, LOCAL_ORIGIN);
          shadow = next;
        };
        const flushSource = () => {
          if (source !== null) writeSource(source);
        };
        // The Source and Diff views type into CodeMirror, whose text mdxeditor gives the editor only on the switch back to
        // rich text: it is written as it is typed instead.
        const stopSource = realm.sub(markdownSourceEditorValue$, (next) => {
          if (realm.getValue(viewMode$) === 'rich-text' || realm.getValue(notice$) !== null) return;
          source = next;
          if (staleFix) realm.pub(stale$, next);
          clearTimeout(sourceTimer);
          sourceTimer = window.setTimeout(() => {
            if (parseMdx(next)) writeSource(next);
          }, SOURCE_WRITE_DELAY_MS);
        });
        // The rich-text editor shows a teammate's change made meanwhile on the switch back (see `showRemote`).
        const stopViewMode = realm.sub(viewMode$, (mode) => {
          if (mode !== 'rich-text') return;
          if (staleFix) {
            staleFix = false;
            source = null;
          }
          flushSource();
          catchUp();
          // On the switch, mdxeditor gives the rich-text editor the Source text in an update that lands later, not read
          // as typing: an edit made before it lands would go unwritten. Given here at once, any edit is written.
          const shown = realm.getValue(markdownSourceEditorValue$);
          realm.pub(setMarkdown$, shown);
          editor.update(() => {}, { discrete: true });
          const shows = realm.getValue(markdown$);
          // Shown as last sent: `shadow` takes the editor's form of it, as `apply` leaves it, so an edit writes only
          // itself.
          if (shown === shadow) shadow = shows;
          // Where the editor's form differs from it, mdxeditor imports it once more: an edit made before that lands
          // goes into it (see `stopMarkdown`).
          if (shows.trim() !== shown.trim()) reimported = shows;
          show();
        });
        /** A body the editor cannot import opens the Source view, editable, to fix it in; nothing ever locks on it. */
        const settleImport = (body: string): boolean => {
          const problem = input.nativeDocument ? problemWith(body) : null;
          if (problem) {
            shadow = body;
            // The rich-text editor read this body without what the check refused (an import): its markdown would write
            // that loss and replace the Source view's text. Refused as unreadable MDX is, it puts out nothing until the
            // switch back reads the fixed source.
            realm.pubIn({
              [markdownProcessingError$]: { error: problem, source: body },
              [fix$]: fixNotice(body, problem),
              [viewMode$]: 'source',
            });
            // CodeMirror mounts from markdown$, not its own change signal. Give it the complete stored source.
            realm.pub(markdown$, body);
            // Showing the original, not typing it: it must never become a pending write.
            clearTimeout(sourceTimer);
            source = null;
            return true;
          }
          const error = realm.getValue(markdownProcessingError$);
          if (!error) {
            realm.pub(fix$, null);
            return false;
          }
          realm.pubIn({ [fix$]: fixNotice(body, error.error), [viewMode$]: 'source' });
          return true;
        };

        /** The top-level block holding focus, or for a toolbar or dialog the block its action targets (`ui`). */
        function busyBlock(root: HTMLElement): { key: string; ui: boolean } | null {
          const focused = document.activeElement;
          if (!(focused instanceof HTMLElement)) return null;
          const ui = pressedUi || (!root.contains(focused) && isPartOftheEditorUI(focused, root));
          const at = root.contains(focused) ? focused : ui ? realm.getValue(activeEditor$)?.getRootElement() : null;
          if (!at || at === root) return null;
          const key = editor.read(() => $getNearestNodeFromDOMNode(at)?.getTopLevelElement()?.getKey() ?? null);
          return key === null ? null : { key, ui };
        }

        /** Empties `heldKeys`, returning what they were; a leave asks only while some are held. */
        function takeHeld(): string[] {
          const keys = heldKeys.splice(0);
          if (keys.length > 0) notifyEditorDirtyChanged();
          return keys;
        }

        /**
         * Writes keys held for a body that cannot take them at its caret at the end of its block's body, or, with the
         * block gone, at the end of the page with a notice saying so. Backspaces past what they typed are dropped: their
         * targets are text already in the doc, never a typed key.
         */
        function placeHeld() {
          const key = pending?.key;
          pending = null;
          const { typed } = typedText(takeHeld());
          if (typed === '') return;
          const before = takes;
          let inBody = false;
          // The markdown this exports is written to the doc by `stopMarkdown`, as the user's typing is.
          editor.update(
            () => {
              const node = key === undefined ? null : $getNodeByKey(key);
              if (!isComponentNode(node)) {
                $getRoot().append($createParagraphNode().append($createTextNode(typed)));
                return;
              }
              inBody = true;
              const mdast = node.getMdastNode();
              node.setMdastNode(
                mdast.type === 'mdxJsxFlowElement'
                  ? {
                      ...mdast,
                      children: [...mdast.children, { type: 'paragraph', children: [{ type: 'text', value: typed }] }],
                    }
                  : { ...mdast, children: [...mdast.children, { type: 'text', value: typed }] },
              );
            },
            { discrete: true },
          );
          if (takes === before) {
            // Nothing took the export (the editor locked or not exporting): the text goes at the end of the page.
            inBody = false;
            takeEdit(`${(heldText ?? shadow).trimEnd()}\n\n${typed}\n`);
          }
          if (!inBody) realm.pub(unplaced$, typed);
        }

        /** The editor is closing with keys held for a body not back yet: they go into the text where its caret was. */
        function writeHeldToText() {
          if (!pending || heldKeys.length === 0) return placeHeld();
          const { caret, text: was } = pending.at;
          // What the editor shows: a held edit's text, else the text last sent.
          const shown = heldText ?? shadow;
          const head = was.slice(0, caret.offset);
          const headAt = once(shown, head);
          const at = headAt === null ? once(shown, was.slice(caret.offset)) : headAt + head.length;
          const { typed, erased } = typedText(heldKeys);
          // Backspaces past the typed keys erase only characters known to be the caret's own text before it.
          if (at === null || erased > head.length || shown.slice(at - erased, at) !== head.slice(head.length - erased))
            return placeHeld();
          takeEdit(shown.slice(0, at - erased) + typed + shown.slice(at));
          pending = null;
          takeHeld();
        }

        /**
         * Puts the caret back in the `pending` body once it is mounted again (its preview can take a while), types there
         * the keys held meanwhile, and focuses it unless the user went somewhere else.
         */
        function restoreBody() {
          restoring = requestAnimationFrame(() => {
            restoring = 0;
            if (!pending) return;
            // Typed into the body now, the held keys would go to the replaced document: they wait for the close.
            if (input.replaced?.()) {
              restoreBody();
              return;
            }
            const { key, at } = pending;
            const focusMoved = document.activeElement !== null && document.activeElement !== document.body;
            if (focusMoved && heldKeys.length === 0) {
              pending = null;
              return;
            }
            if (!editor.read(() => $getNodeByKey(key))) {
              placeHeld();
              return;
            }
            const el = editor.getElementByKey(key)?.querySelectorAll('[data-lexical-editor="true"]')[at.ordinal];
            const body = el ? getNearestEditorFromDOMNode(el) : null;
            if (!body || body === editor) {
              // Held keys wait as long as their block is there: a slow or failing preview still mounts the body.
              if (heldKeys.length > 0 || pending.frames-- > 0) restoreBody();
              else pending = null;
              return;
            }
            pending = null;
            const keys = takeHeld();
            body.update(
              () => {
                const blocks = $blockTexts();
                const now = blocks[at.caret.block] ?? '';
                $restoreCaret(
                  (at.was && caretAfterStep(at.was, blocks)) ?? {
                    block: at.caret.block,
                    offset: shiftedOffset(at.text, now, at.caret.offset),
                  },
                );
                const selection = $getSelection();
                if (!$isRangeSelection(selection)) return;
                for (const typed of keys) {
                  if (typed === 'Enter') selection.insertParagraph();
                  else if (typed === 'Backspace') selection.deleteCharacter(true);
                  else selection.insertText(typed);
                }
                // A body with a caret puts the page's selection in it, which would take focus from where the user went.
                if (focusMoved) $setSelection(null);
              },
              { discrete: true },
            );
            if (!focusMoved) body.focus();
          });
        }

        const holdKey = (event: KeyboardEvent) => {
          if (restoring === 0 || document.activeElement !== document.body) return;
          if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.key.length !== 1 && event.key !== 'Enter' && event.key !== 'Backspace') return;
          event.preventDefault();
          if (heldKeys.push(event.key) === 1) notifyEditorDirtyChanged();
        };
        document.addEventListener('keydown', holdKey, true);

        function showRemote(afterUi: boolean) {
          frame = 0;
          // A replaced document's editor is closing: a change shown now could only place held keys in that document.
          if (realm.getValue(notice$) !== null || input.replaced?.()) return;
          if (realm.getValue(unsent$) !== null) {
            remotePending = true;
            return;
          }
          if (realm.getValue(viewMode$) !== 'rich-text') {
            if (staleFix) return;
            if (realm.getValue(fix$) === null) {
              showInSource();
              return;
            }
            // Fixing a text the editor cannot read, a teammate's text shows here while nothing of this user's waits;
            // with a fix waiting, merging it into a page it was not typed against would garble both: it is said instead.
            if (source === null) apply(afterUi, false);
            else {
              staleFix = true;
              // The page this fix was typed against is gone: its "needs fixing" notice says no more than this one.
              realm.pubIn({ [fix$]: null, [stale$]: source });
            }
            return;
          }
          // Showing it moves the editor's selection, which closes a link dialog with the address typed in it: it waits.
          if (realm.getValue(linkDialogState$).type === 'edit') {
            waitingForUi = true;
            return;
          }
          // A side-panel field writes its draft first: that changes nothing it shows, and its block may be rebuilt.
          if (!editor.getRootElement()?.contains(document.activeElement)) commitDrafts();
          apply(afterUi, false);
        }

        // The view a teammate's change waits on until its input method's composition ends, and what shows it then.
        let afterCompose: { at: HTMLElement; run: () => void } | null = null;
        /**
         * Shows a teammate's change in the open Source or Diff view as a change to its text, never a rebuild, so the
         * caret, selection, scroll and undo history stay. Source text not written yet is merged with it as a write would
         * be, and the replica and `shadow` take it, so this user's next Source edit diffs against the text shown.
         */
        function showInSource() {
          const root = editor.getRootElement();
          const view = root && sourceView(root);
          if (view?.composing) {
            // A change to the view's text would end an input method's composition: it shows once that ends, with it.
            if (afterCompose === null) {
              const run = () => {
                afterCompose = null;
                show();
              };
              view.contentDOM.addEventListener('compositionend', run, { once: true });
              afterCompose = { at: view.contentDOM, run };
            }
            return;
          }
          leaveBehind();
          const sourceWaits = source !== null;
          const shown = realm.getValue(markdownSourceEditorValue$);
          const before = bodyOf(replica.text.toJSON());
          const after = bodyOf(text.toJSON());
          const was = shadow;
          shadow = withChange(was, before, after);
          let next = shadow;
          if (shown !== was) {
            // The user's text, merged in a copy of the replica as Yjs would merge its write, then mapped onto the view.
            const mine = createEditorReplica(replica.text);
            try {
              applyMarkdownEdit(mine.text, was, shown, LOCAL_ORIGIN);
              const typed = bodyOf(mine.text.toJSON());
              syncEditorReplica(mine, text);
              next = withChange(shown, typed, bodyOf(mine.text.toJSON()));
            } finally {
              mine.doc.destroy();
            }
          }
          syncEditorReplica(replica, text);
          if (view && view.state.doc.toString() !== next) showInView(view, next);
          // With no view mounted, the value the switch back to rich text shows still takes the change.
          if (realm.getValue(markdownSourceEditorValue$) !== next) realm.pub(markdownSourceEditorValue$, next);
          if (sourceWaits) return;
          // The view's update reads as typing; nothing of this user's is in it.
          clearTimeout(sourceTimer);
          source = null;
        }

        /**
         * Shows the shared text, or `step`, a text of this user's history that is not in it. `written`: input in the
         * block holding focus is written, so that block may be rebuilt.
         */
        function apply(afterUi: boolean, written: boolean, step?: string) {
          const root = editor.getRootElement();
          if (!root) return;
          // Fixing in the Source view, the editor shows the page from here on.
          catchUp();
          // The browser tells of a moved caret only a while later, and the change can show before: the text typed in
          // takes the page's caret now (an update reads it), or the caret and the next keys go back to where it was.
          const typing = getNearestEditorFromDOMNode(document.activeElement);
          if (typing?.getRootElement() === document.activeElement) typing?.update(() => {}, { discrete: true });
          const inBlock = root.contains(document.activeElement) && document.activeElement !== root;
          const busy = busyBlock(root);
          if (step === undefined) holdPanelIfGone(root);
          const before = heldText ?? shadow;
          // The caret is anchored in the replica's text, which is what the editor shows, before the remote change lands;
          // a step's text is not in the replica.
          const caret = inBlock
            ? null
            : editor.getEditorState().read(() => {
                const read = $readCaret();
                return (
                  read && {
                    read,
                    anchor: step === undefined ? anchorCaret(replica.text, read, $blockTexts()) : null,
                    was: $blockTexts(),
                  }
                );
              });
          const body = step ?? bodyOf(text.toJSON());
          // setMarkdown$ drops a text equal to the editor's after trimming, and no onChange follows.
          if (body.trim() === before.trim()) {
            if (step !== undefined) return;
            syncEditorReplica(replica, text);
            settleImport(body);
            return;
          }
          const blocks = editor.getEditorState().read(() =>
            $getRoot()
              .getChildren()
              .map((node) => ({ key: node.getKey(), signature: $signature(node), inText: writesBlock(node) })),
          );
          const focusedBody = busy && !busy.ui ? getNearestEditorFromDOMNode(document.activeElement) : null;
          // The block a prop is typed in place in, or the code block whose name is typed.
          const typedIn = inBlock && document.activeElement?.matches(IN_PLACE_FIELD) ? busy?.key : undefined;
          const typedProp = document.activeElement?.getAttribute('data-conloca-prop') ?? null;
          // Where in that block the component whose prop it is sits: the block's own, or a child's (a region of its
          // own preview; one around the editor belongs to another).
          const region = document.activeElement?.closest('[data-conloca-child-path]');
          const typedAt = slotIdToPath(
            (region && editor.getElementByKey(typedIn ?? '')?.contains(region)
              ? region.getAttribute('data-conloca-child-path')
              : null) ?? 'root',
          );
          const bodyCaret =
            focusedBody && focusedBody !== editor
              ? focusedBody.read(() => {
                  const read = $readCaret();
                  const ordinal = [
                    ...(editor.getElementByKey(busy?.key ?? '')?.querySelectorAll('[data-lexical-editor="true"]') ??
                      []),
                  ].indexOf(focusedBody.getRootElement() ?? root);
                  if (!read || ordinal < 0) return null;
                  const shown = $blockTexts();
                  return {
                    ordinal,
                    caret: read,
                    text: shown[read.block] ?? '',
                    was: step === undefined ? null : shown,
                  };
                })
              : null;
          const inFocus = realm.getValue(inFocus$);
          // setMarkdown focuses the root while the editor has focus, which would pull focus out of the block.
          if (inBlock) realm.pub(inFocus$, false);
          // This pass rebuilds the block holding focus. Taking its DOM out blurs the focused element in the middle of
          // Lexical's reconcile; a table cell, or a body inside another body, writes to the editor around it on blur,
          // and Lexical cannot reconcile that editor inside this one: the page breaks. Blurred first, it writes before.
          if (written && inBlock && document.activeElement instanceof HTMLElement) document.activeElement.blur();
          const rebuilt = new Map<string, string | null>();
          // SAFETY: widened on purpose; TS cannot see the assignment inside the `editor.update` closure.
          let outcome = 'shown' as 'shown' | 'write' | 'wait' | 'hold';
          // setMarkdown rebuilds every block. Run inside one update, the update queued after its own still sees the
          // blocks it took out (Lexical drops them only once the update ends), and puts back each one the change left.
          editor.update(
            () => {
              realm.pub(setMarkdown$, body);
              editor.update(() => {
                if (realm.getValue(markdownProcessingError$)) return;
                const fresh = $getRoot().getChildren();
                const kept = keptBlocks(
                  blocks.map((block) => block.signature),
                  fresh.map($signature),
                );
                const old = blocks.map(({ key }) => $getNodeByKey(key));
                // The block a prop is typed in place in, changed in nothing but its props, keeps its node, and so the
                // field typed in: it takes the new props instead.
                const retaken: { keep: ComponentNode; mdast: MdastJsx; next: LexicalNode }[] = [];
                // The component a prop is typed in place in went in the change (removed, or replaced by another).
                let gone = false;
                // That block, changed beyond its props but still there: the editor keeps showing it as it was, so the
                // field typed in stays, while the rest of the page shows the change.
                let typedHeld: { keep: LexicalNode; next: LexicalNode } | null = null;
                for (const [i, j] of successors(blocks.length, fresh.length, kept)) {
                  const next = j === null ? undefined : fresh[j];
                  const was = old[i] ?? null;
                  if (
                    blocks[i]?.key === typedIn &&
                    next &&
                    isComponentNode(was) &&
                    isComponentNode(next) &&
                    was.getMdastNode().name === next.getMdastNode().name &&
                    positionless(was.getMdastNode().children) === positionless(next.getMdastNode().children)
                  ) {
                    retaken.push({ keep: was, mdast: next.getMdastNode(), next });
                    continue;
                  }
                  if (blocks[i]?.key === typedIn && step === undefined) {
                    const bound = isComponentNode(was) ? getMdastAtPath(was.getMdastNode(), typedAt) : null;
                    const now = next && isComponentNode(next) ? getMdastAtPath(next.getMdastNode(), typedAt) : null;
                    // The path can name a node that is no component (one moved in): it has no attributes.
                    const typedValue = (node: MdastJsx | null) =>
                      node?.attributes?.find((a) => a.type === 'mdxJsxAttribute' && a.name === typedProp)?.value;
                    // One put in its place, even of the same kind, has its own value of the prop: all keys written so
                    // far are in this one's. One with the same text is told apart by its items in the doc.
                    if (
                      !was ||
                      !next ||
                      next.getType() !== was.getType() ||
                      (typedProp !== null &&
                        ((bound?.type !== 'mdxJsxFlowElement' && bound?.type !== 'mdxJsxTextElement') ||
                          now?.name !== bound.name ||
                          typedValue(now) !== typedValue(bound))) ||
                      componentDeleted(
                        replica,
                        text,
                        blocks.filter((block) => block.inText).length,
                        blocks.slice(0, i).filter((block) => block.inText).length,
                        (bound?.position?.start.offset ?? 0) -
                          ((isComponentNode(was) && was.getMdastNode().position?.start.offset) || 0),
                      )
                    )
                      gone = true;
                    else if (!busy?.ui) {
                      typedHeld = { keep: was, next };
                      continue;
                    }
                  }
                  rebuilt.set(
                    blocks[i]?.key ?? '',
                    next && next.getType() === old[i]?.getType() ? next.getKey() : null,
                  );
                }
                if (busy && rebuilt.has(busy.key) && (busy.ui ? !afterUi : !written)) {
                  // Rebuilding would drop the block's unwritten input, the target of a toolbar click, or the field a prop
                  // is typed in place in, whose component went: put all back.
                  outcome = busy.ui || (busy.key === typedIn && step === undefined) ? 'wait' : 'write';
                  if (gone) forgetSteps();
                  if (gone && document.activeElement instanceof HTMLElement) removedField = document.activeElement;
                  $getRoot()
                    .clear()
                    .append(...old.filter((node) => node !== null));
                  return;
                }
                for (const [j, i] of kept) {
                  const keep = old[i];
                  if (keep) fresh[j]?.replace(keep);
                }
                for (const { keep, mdast, next } of retaken) {
                  next.replace(keep);
                  keep.setMdastNode(mdast);
                }
                if (typedHeld) {
                  typedHeld.next.replace(typedHeld.keep);
                  outcome = 'hold';
                }
                // A selection in a rebuilt block points at removed nodes, which Lexical's production build rejects.
                const selection = $getSelection();
                if (
                  $isRangeSelection(selection) &&
                  ![selection.anchor.key, selection.focus.key].every((key) => $getNodeByKey(key)?.isAttached())
                )
                  $setSelection(null);
              });
            },
            { discrete: true },
          );
          if (inBlock) realm.pub(inFocus$, inFocus);
          if (outcome === 'write') {
            writeInput();
            apply(afterUi, true, step);
            return;
          }
          if (outcome === 'wait') {
            waitingForUi = true;
            // The focused field is held (its next key could go astray), but its text is said only once it wrote: one
            // only focused, a sibling of the field typed in, has nothing of the user's to keep. A code block's name writes
            // only once it is left, so it can hold typed text without having written.
            const field = removedField;
            if (field && (holdsDrafts() || propWrites.some(([, , wrote]) => wrote === field)))
              hold(fieldKey(field), typedInPlace(field));
            return;
          }
          // Held, the replica stays at the text the held block was typed against, which its writes merge into.
          if (outcome === 'hold') waitingForUi = true;
          else if (step === undefined) {
            // The replica follows what the editor shows; one that went ahead of a put-back editor would misplace its
            // writes.
            syncEditorReplica(replica, text);
            if (settleImport(body)) {
              shadow = body;
              return;
            }
          }
          const after = realm.getValue(markdown$);
          if (step === undefined) shadow = after;
          if (pending && rebuilt.has(pending.key)) {
            const next = rebuilt.get(pending.key);
            if (next) pending.key = next;
            else placeHeld();
          }
          const selection = getSelectedBlock();
          const [selectedTop = '', ...path] = selection?.key.split(':') ?? [];
          if (selection && rebuilt.has(selectedTop)) {
            // The rebuilt block republishes the panel's fields once it mounts under this key.
            const next = rebuilt.get(selectedTop);
            setSelectedBlock(next ? { ...selection, key: [next, ...path].join(':') } : null);
          }
          const busyNext = busy && rebuilt.get(busy.key);
          if (busyNext && bodyCaret) {
            // Taking out the focused body drops the page's caret into the root, which Lexical takes as the root's
            // selection; the root's next update (a body writing to it) then focuses the root at that point, before the
            // body is back, and the keys typed after go there. With no caret in the root, focus waits for the body.
            window.getSelection()?.removeAllRanges();
            editor.update(() => $setSelection(null), { discrete: true });
            cancelAnimationFrame(restoring);
            pending = { key: busyNext, at: bodyCaret, frames: 120 };
            restoreBody();
          }
          if (!caret) return;
          editor.update(
            () => {
              const shown = $blockTexts();
              let placed = caret.anchor
                ? caretAtAnchor(replica.text, caret.anchor, shown)
                : step !== undefined && caretAfterStep(caret.was, shown);
              if (!placed) {
                placed = caretAfterRemoteEdit(before, after, caret.read);
                // A line break that came or went before the caret moves it too.
                const was = caret.was[caret.read.block] ?? '';
                placed.offset = shiftedOffset(was, shown[placed.block] ?? '', caret.read.offset);
              }
              const at = document.activeElement;
              const inToolbar = at instanceof HTMLElement && isPartOftheEditorUI(at, root);
              if (!inFocus && !inToolbar && withPicker.has(editor)) $addUpdateTag(SKIP_DOM_SELECTION_TAG);
              $restoreCaret(placed);
            },
            { discrete: true },
          );
        }

        // A toolbar or dialog action ends with a click, or focus moving on; a change that waited for it shows then.
        const uiDone = (event: Event) => {
          if (!waitingForUi) return;
          waitingForUi = false;
          cancelAnimationFrame(frame);
          frame = 0;
          show(event.type === 'click');
        };
        document.addEventListener('click', uiDone);
        document.addEventListener('focusin', uiDone);
        const stopLink = realm.sub(linkDialogState$, ({ type }) => {
          if (type === 'edit' || !waitingForUi) return;
          waitingForUi = false;
          show();
        });
        // Focus moved to a form field outside the editor and its toolbars and dialogs (the side panel's): the editor's
        // selection goes, so no later update of the editor (a teammate's change, a body or a draft writing) puts the
        // page's selection, and with it focus, back in the editor while the user types in that field.
        const leaveSelection = (event: FocusEvent) => {
          const root = editor.getRootElement();
          const target = event.target;
          if (!root || !(target instanceof HTMLElement) || !isOutsideField(target, root)) return;
          editor.update(() => $setSelection(null), { discrete: true, tag: SKIP_DOM_SELECTION_TAG });
        };
        document.addEventListener('focusin', leaveSelection);
        const press = (event: PointerEvent) => {
          const root = editor.getRootElement();
          pressedUi =
            root !== null &&
            event.target instanceof HTMLElement &&
            !root.contains(event.target) &&
            isPartOftheEditorUI(event.target, root);
        };
        const release = () => {
          pressedUi = false;
        };
        document.addEventListener('pointerdown', press);
        document.addEventListener('pointerup', release);
        // Closing the tab or leaving the page without leaving the field: its text is written while it still can be. It
        // reaches the parent after the parent's own pagehide, which then sends it unbatched.
        const leave = () => {
          writeInput();
          flushSource();
        };
        const hidden = () => {
          if (document.visibilityState === 'hidden') leave();
        };
        window.addEventListener('pagehide', leave);
        document.addEventListener('visibilitychange', hidden);
        // Held from the open, the editor is read-only before the Source view a text it cannot read opens mounts.
        const lockIfHeld = () => {
          const notice = held?.notice();
          if (notice == null || realm.getValue(notice$) !== null) return;
          // Source text still in its typing pause is newer than any refused edit, and nothing writes it from here on. A
          // stale fix has a notice of its own; text taken back to the page's leaves nothing to keep.
          if (source === shadow) setUnsent(null);
          else if (source !== null && !staleFix) setUnsent(TYPED_AT_LOCK, source);
          realm.pub(leftOut$, heldText);
          lock(notice);
        };
        lockIfHeld();
        settleImport(input.nativeDocument ? opened : shadow);
        const stopHeld = held?.subscribe(lockIfHeld);
        const observer = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
          if (transaction.origin === LOCAL_ORIGIN || transaction.origin === STRANDED_ORIGIN) return;
          // Before anything shows it, so the editor never shows keys the change stranded.
          if (!transaction.local) takeBackStranded();
          const root = editor.getRootElement();
          const active = document.activeElement;
          // Typing a prop in place or in the side panel, a teammate's change shows before the next key, which must not be
          // written into a component the change removed.
          if (!transaction.local && active instanceof HTMLElement && root && isPropField(active, root)) {
            cancelAnimationFrame(frame);
            showRemote(false);
          } else show();
        };
        text.observe(observer);
        // A change that came between the host reading the text and binding: the editor shows `opened`.
        if (text.toJSON() !== opened) show();
        // A visit to a prop field (the side panel's, or a prop typed in place) is one undo step however slowly it is
        // typed: its writes merge from its first key, apart from the edit before it, until focus leaves the field.
        const capture = undo.captureTimeout;
        let visiting: HTMLElement | null = null;
        const visit = (event: FocusEvent) => {
          // The window losing focus leaves the field focused: the visit goes on.
          if (event.type === 'focusout' && document.activeElement === event.target) return;
          const root = editor.getRootElement();
          const to = event.type === 'focusin' ? event.target : event.relatedTarget;
          const field = root && to instanceof HTMLElement && isPropField(to, root) ? to : null;
          // A held side panel's component is gone: going anywhere but a side-panel field closes it; its text stays in
          // the notice.
          if (
            to instanceof HTMLElement &&
            !(root && isOutsideField(to, root)) &&
            getSelectedBlock()?.key === HELD_PANEL
          )
            setSelectedBlock(null);
          if (field === visiting) return;
          visiting = field;
          panelWrote = false;
          if (field !== removedField) removedField = null;
          undo.stopCapturing();
          heldAt = 0;
          undo.captureTimeout = field ? Number.POSITIVE_INFINITY : capture;
          if (!field && waitingForUi) {
            waitingForUi = false;
            show();
          }
        };
        document.addEventListener('focusin', visit);
        document.addEventListener('focusout', visit);
        // Read-only writes nothing, undo included; the editor's own history never runs either way. A step a teammate's
        // change already erased is dropped from the history with no event, so the buttons read it again after each.
        const unlessLocked = (step: () => void) => () => {
          if (realm.getValue(notice$) === null && realm.getValue(fix$) === null && !staleFix && !removedField) {
            // Pressed in the toolbar, a step first gives the focus back to the text with the caret, and so shows as its
            // key's does. The button cannot be relied on to keep it until then: Undo is disabled once nothing is left to
            // undo, and some browsers take the focus off a disabled button at once. Coming from a side-panel field, the
            // text has no caret (see `leaveSelection`). An open link dialog keeps the address typed in it: the focus, like
            // a teammate's change (see `showRemote`), would close it.
            if (
              realm.getValue(linkDialogState$).type !== 'edit' &&
              !editor.getRootElement()?.contains(document.activeElement)
            ) {
              const active = realm.getValue(activeEditor$);
              const typedIn = active?.getRootElement()?.isConnected ? active : editor;
              if (typedIn.getEditorState().read($getSelection)) typedIn.focus();
            }
            step();
          }
          showHistory();
          return true;
        };
        /** Runs `step`, which shows a text, once the command that asks for it is over: inside, Lexical puts that off. */
        const afterCommand = (step: () => void) =>
          queueMicrotask(() => {
            if (!editor.getRootElement()) return;
            step();
            showHistory();
          });
        /** Shows `step`, which the shared text does not have, and holds it with its reason, or sends it if it passes. */
        const showStep = (step: string) => {
          apply(true, false, step);
          const problem = problemWith(step);
          if (problem === null) takeEdit(step);
          else setUnsent(`Not saved: ${problem}`, step);
        };
        /**
         * Undo and redo write the shared text directly, so with a check a step is first worked out on a copy: one whose
         * body the check refuses is never written, its body held unsent instead, as a typed edit that fails it would be.
         */
        const checkedStep = (stack: 'undoStack' | 'redoStack') => {
          const step = () => (stack === 'undoStack' ? undo.undo() : undo.redo());
          if (!check || (!input.nativeDocument && refused(shadow))) {
            step();
            return;
          }
          let after: string | null;
          try {
            after = stepResult(text, undo, stack);
          } catch {
            // No verdict on the step's text: it fails closed, unwritten, as a check that throws does.
            setUnsent('Not saved: the check failed', heldText ?? shadow);
            return;
          }
          if (after === null) return;
          const body = bodyOf(after);
          if (problemWith(body) === null) {
            step();
            return;
          }
          afterCommand(() => showStep(body));
        };
        /** Takes back the last step of a held edit; before its first one, the editor shows the text last sent again. */
        const undoHeld = () => {
          writeInput();
          let step = earlier.pop();
          // Source text that did not parse yet cannot be shown here.
          while (step !== undefined && !parseMdx(step)) step = earlier.pop();
          // A step of the shared text's own history that is refused stays in it, for Redo to try again.
          if (heldText !== null && undo.redoStack.length === 0) {
            const last = undone[undone.length - 1];
            const base = last?.sent === shadow ? last.replica : createEditorReplica(replica.text);
            undone.push({ text: heldText, sent: shadow, replica: base });
          }
          heldAt = 0;
          if (step !== undefined) {
            showStep(step);
            return;
          }
          apply(true, false, shadow);
          shadow = realm.getValue(markdown$);
          releaseHold();
        };
        /** Shows and holds again what `undoHeld` took back, with what a teammate changed since merged into it. */
        const redoHeld = () => {
          writeInput();
          const step = undone.pop();
          if (!step) return;
          if (heldText !== null) earlier.push(heldText);
          heldAt = 0;
          if (step.sent === shadow) {
            showStep(step.text);
            return;
          }
          const mine = createEditorReplica(step.replica.text);
          applyMarkdownEdit(mine.text, step.sent, step.text, LOCAL_ORIGIN);
          syncEditorReplica(mine, replica.text);
          showStep(bodyOf(mine.text.toJSON()));
          mine.doc.destroy();
        };
        const stopUndo = editor.registerCommand(
          UNDO_COMMAND,
          unlessLocked(() => (realm.getValue(unsent$) === null ? checkedStep('undoStack') : afterCommand(undoHeld))),
          COMMAND_PRIORITY_CRITICAL,
        );
        const stopRedo = editor.registerCommand(
          REDO_COMMAND,
          unlessLocked(() =>
            realm.getValue(unsent$) === null && undo.redoStack.length > 0
              ? checkedStep('redoStack')
              : afterCommand(redoHeld),
          ),
          COMMAND_PRIORITY_CRITICAL,
        );
        const stopSelection = editor.registerUpdateListener(({ editorState }) => {
          const block = editorState.read($selectedBlock);
          if (block === selected) return;
          selected = block;
          input.onSelectionBlock(block);
        });
        const stopRoot = editor.registerRootListener((root) => input.onRootElement?.(root));
        return () => {
          // The editor is closing: what the user typed but nothing wrote yet is written while the binding still listens.
          writeInput();
          flushSource();
          cancelAnimationFrame(restoring);
          keepUnsent = input.replaced?.() === true;
          // Before `stopMarkdown`, which writes held keys placed through the editor.
          writeHeldToText();
          heldKeyLists.delete(heldKeys);
          text.unobserve(observer);
          stopMarkdown();
          stopSource();
          stopViewMode();
          stopMute();
          stopStale();
          heldFixes.delete(holdsFix);
          stopRemoved();
          heldFixes.delete(holdsRemoved);
          cancelAnimationFrame(frame);
          frame = 0;
          document.removeEventListener('click', uiDone);
          document.removeEventListener('focusin', uiDone);
          stopLink();
          document.removeEventListener('focusin', leaveSelection);
          document.removeEventListener('focusin', visit);
          document.removeEventListener('focusout', visit);
          document.removeEventListener('keydown', holdKey, true);
          document.removeEventListener('pointerdown', press);
          document.removeEventListener('pointerup', release);
          window.removeEventListener('pagehide', leave);
          document.removeEventListener('visibilitychange', hidden);
          stopUndo();
          stopPictures();
          // Destroying the manager drops its stack listeners.
          undo.destroy();
          stopHistory();
          realm.pub(externalHistory$, null);
          stopHeld?.();
          stopRedo();
          stopSelection();
          stopRoot();
          input.onRootElement?.(null);
          replica.doc.destroy();
          behind?.replica.doc.destroy();
          afterCompose?.at.removeEventListener('compositionend', afterCompose.run);
          releaseLive();
        };
      }
    },
    update(realm) {
      // The editor's own update republishes its `readOnly` prop; a locked body stays read-only until it unlocks.
      if (realm.getValue(notice$) !== null) realm.pub(readOnly$, true);
    },
  })();
}
