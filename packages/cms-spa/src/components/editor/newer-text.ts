/** Shows a newer version of the whole text in the open editor, the author's caret, selection and view kept. */

import { EditorView } from '@codemirror/view';
import { externalHistory$, parseMdx, splitEsm } from '@conloca/mdx';
import {
  exportVisitors$,
  inFocus$,
  isPartOftheEditorUI,
  jsxComponentDescriptors$,
  jsxIsAvailable$,
  type LexicalVisitor,
  type MDXEditorMethods,
  markdownProcessingError$,
  markdownSourceEditorValue$,
  muteChange$,
  type Realm,
  type RealmPlugin,
  readOnly$,
  realmPlugin,
  rootEditor$,
  setMarkdown$,
  viewMode$,
} from '@mdxeditor/editor';
import { diffChars, diffWordsWithSpace } from 'diff';
import {
  $addUpdateTag,
  $createParagraphNode,
  $createRangeSelection,
  $getEditor,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isDecoratorNode,
  $isElementNode,
  $isLineBreakNode,
  $isNodeSelection,
  $isRangeSelection,
  $isRootNode,
  $isTextNode,
  $setSelection,
  CLEAR_HISTORY_COMMAND,
  type ElementNode,
  getNearestEditorFromDOMNode,
  HISTORY_MERGE_TAG,
  type LexicalEditor,
  type LexicalNode,
  type PointType,
  SKIP_DOM_SELECTION_TAG,
  SKIP_SCROLL_INTO_VIEW_TAG,
} from 'lexical';
import type * as Mdast from 'mdast';
import { shiftedOffset } from '../../live/markdown-binding.js';
import { keptBlocks, showInView, sourceView, writesBlock } from '../../live/markdown-live-plugin.js';
import { getSelectedBlock, setSelectedBlock } from '../../selected-block.js';
import { exportMarkdownFromLexical, toMarkdownExtensions$, toMarkdownOptions$ } from './mdxeditor-unpublished.js';

/** A block of the text, a line in it, or a field in a block. */
interface Part {
  type: string;
  /** Equal for parts that are the same. */
  signature: string;
  text: string;
}

/** A place in a text: the line (see `$linesOf`), by its index, and the offset in the line's own text. */
interface Place {
  line: number;
  offset: number;
}

/** What is selected in a text. */
interface Selected {
  lines: Part[];
  anchor: Place;
  focus: Place;
  /** For a caret in an empty paragraph: a line in the block above it, or else below, and how deep both are in the text. */
  empty?: { beside: number; above: boolean; depth: number };
}

/** A field in the text (a table cell, a component's text, a code block) and the selection in it. */
interface Field extends Selected {
  element: HTMLElement;
}

/** Shows newer versions of the text in the editor that has `plugin`. */
export interface NewerText {
  plugin: RealmPlugin;
  /** Answers false when the editor cannot show the text for certain: it is then to be mounted again with it. */
  show: (editor: MDXEditorMethods, markdown: string) => boolean;
}

/** Edits past which two texts count as unlike, so a rewritten text costs no long comparison. */
const MOST_EDITS = 500;

/** How many frames a field may take to mount again. */
const FRAMES = 120;
/** For how many frames the number of fields in a block stays the same once all of them are mounted. */
const SETTLED_FRAMES = 10;

/** Where the place `offset` in `before` is in `after`; for a place in a removed stretch, where that stretch was. */
function movedOffset(before: string, after: string, offset: number): number {
  const changes = diffChars(before, after, { maxEditLength: MOST_EDITS });
  if (!changes) return shiftedOffset(before, after, offset);
  let was = 0;
  let now = 0;
  for (const { value, added, removed } of changes) {
    if (added) {
      now += value.length;
      continue;
    }
    if (offset <= was + value.length) return removed ? now : now + offset - was;
    was += value.length;
    if (!removed) now += value.length;
  }
  return now;
}

/** How much text the two share. */
function likeness(a: string, b: string): number {
  const changes = diffWordsWithSpace(a, b, { maxEditLength: MOST_EDITS }) ?? [];
  return changes.reduce((sum, { value, added, removed }) => (added || removed ? sum : sum + value.length), 0);
}

/**
 * Follows each part of `before` into `after`: `at` is the same part or, for a changed one, the most alike of its type
 * between the same unchanged neighbours, null once it is gone; `gap` is the place it had.
 */
function followParts(before: Part[], after: Part[]) {
  const kept = keptBlocks(
    before.map(({ signature }) => signature),
    after.map(({ signature }) => signature),
  );
  return {
    kept,
    follow(index: number) {
      let gap = 0;
      let end = after.length;
      for (const [now, was] of kept) {
        if (was === index) return { at: now, gap: now };
        if (was < index) gap = now + 1;
        else {
          end = now;
          break;
        }
      }
      const part = before[index];
      let at: number | null = null;
      let most = -1;
      for (let i = gap; i < end; i++) {
        const candidate = after[i];
        // An empty part has nothing to know it by but its place: it is gone unless it was kept.
        if (!part?.text || candidate?.type !== part.type) continue;
        const alike = likeness(part.text, candidate.text);
        if (alike > most) [at, most] = [i, alike];
      }
      return { at, gap };
    },
  };
}

/**
 * What blocks take over from elsewhere in the text when the editor reads it: the address and title of a link definition,
 * as which it also reads a footnote of one word, and what the text imports. Null for a text that cannot be read.
 */
function outsideOf(text: string): string | null {
  const tree = parseMdx(text);
  if (!tree) return null;
  const found: unknown[] = [splitEsm(text).prefix.trim()];
  const collect = (node: Mdast.Nodes) => {
    if (node.type === 'definition') found.push([node.identifier, node.url, node.title]);
    if ('children' in node) node.children.forEach(collect);
  };
  collect(tree);
  return JSON.stringify(found);
}

/** What `nodes` write into the file, less empty paragraphs: it holds none. */
function $written(realm: Realm, nodes: LexicalNode[]): string {
  const onlyThese: LexicalVisitor = {
    testLexicalNode: (node): node is LexicalNode => $isRootNode(node),
    priority: Number.POSITIVE_INFINITY,
    visitLexicalNode({ actions }) {
      const { children }: Mdast.Root = { type: 'root', children: [] };
      actions.addAndStepInto('root', { children }, false);
      for (const node of nodes) actions.visit(node, { type: 'root', children });
      // A component holds its text as it is written, with the empty paragraphs in it.
      const held: typeof children = JSON.parse(
        JSON.stringify({ children }, (key, value) => {
          if (key !== 'children') return key === 'estree' ? undefined : value;
          return value.filter((child: Mdast.Nodes) => child.type !== 'paragraph' || child.children.length > 0);
        }),
      ).children;
      children.splice(0, children.length, ...held);
    },
  };
  return exportMarkdownFromLexical({
    root: $getRoot(),
    visitors: [onlyThese, ...realm.getValue(exportVisitors$)],
    jsxComponentDescriptors: realm.getValue(jsxComponentDescriptors$),
    jsxIsAvailable: realm.getValue(jsxIsAvailable$),
    toMarkdownExtensions: realm.getValue(toMarkdownExtensions$),
    toMarkdownOptions: realm.getValue(toMarkdownOptions$),
  });
}

function $blockPart(realm: Realm, node: LexicalNode): Part {
  const signature = $written(realm, [node]);
  return { type: node.getType(), signature, text: $isElementNode(node) ? node.getTextContent() : signature };
}

/** The text and inline elements a line holds itself, in order. */
function $leavesOf(line: LexicalNode): LexicalNode[] {
  if (!$isElementNode(line)) return [];
  return line.getChildren().flatMap((child) => {
    if ($isElementNode(child)) return child.isInline() ? $leavesOf(child) : [];
    return $isDecoratorNode(child) && !child.isInline() ? [] : [child];
  });
}

/** What a leaf adds to its line's text: an inline element counts as one character. */
function textOf(leaf: LexicalNode): string {
  if ($isTextNode(leaf)) return leaf.getTextContent();
  return $isLineBreakNode(leaf) ? '\n' : '\uFFFC';
}

/** The places a caret can be in: each block or list item with text of its own or none yet, and each other block. */
function $linesOf(element: ElementNode): LexicalNode[] {
  return element.getChildren().flatMap((child) => {
    if (!$isElementNode(child)) return $isDecoratorNode(child) && !child.isInline() ? [child] : [];
    if (child.isInline()) return [];
    const lines = $linesOf(child);
    if (child.isEmpty() || $leavesOf(child).length > 0) lines.unshift(child);
    return lines;
  });
}

function $linePart(realm: Realm, line: LexicalNode): Part {
  if (!$isElementNode(line)) return $blockPart(realm, line);
  const type = line.getType();
  const text = $leavesOf(line).map(textOf).join('');
  return { type, signature: `${type} ${text}`, text };
}

function $readPlace(lines: LexicalNode[], point: PointType): Place {
  const node = point.getNode();
  // A point in an element stands before one of its children, or after the last.
  const next = $isElementNode(node) ? node.getChildAtIndex(point.offset) : null;
  const at = next ?? node;
  let line = lines.map((candidate) => candidate.is(at) || candidate.isParentOf(at)).lastIndexOf(true);
  // Between blocks it stands at the start of the next, or at the end of the last.
  if (line < 0) {
    const inside = lines.map((candidate) => at.isParentOf(candidate));
    line = next ? inside.indexOf(true) : inside.lastIndexOf(true);
  }
  const holder = lines[line];
  const leaves = holder ? $leavesOf(holder) : [];
  const under = leaves.map((leaf) => leaf.is(at) || at.isParentOf(leaf));
  const passed = next || $isTextNode(node) ? Math.max(0, under.indexOf(true)) : under.lastIndexOf(true) + 1;
  const before = leaves.slice(0, passed).reduce((sum, leaf) => sum + textOf(leaf).length, 0);
  return { line, offset: $isTextNode(node) ? before + point.offset : before };
}

/** What is selected in the text of the editor being read. */
function $readSelected(realm: Realm): Selected {
  const selection = $getSelection();
  const lines = $linesOf($getRoot());
  const start = { line: 0, offset: 0 };
  const selected: Selected = {
    lines: lines.map((line) => $linePart(realm, line)),
    anchor: $isRangeSelection(selection) ? $readPlace(lines, selection.anchor) : start,
    focus: $isRangeSelection(selection) ? $readPlace(lines, selection.focus) : start,
  };
  const caret = $isRangeSelection(selection) && selection.isCollapsed() ? lines[selected.anchor.line] : undefined;
  if (!caret || writesBlock(caret)) return selected;
  let above = caret.getPreviousSibling();
  while (above && !writesBlock(above)) above = above.getPreviousSibling();
  const block = above ?? caret.getNextSiblings().find(writesBlock);
  const beside = lines.findIndex((line) => block?.is(line) || block?.isParentOf(line));
  return { ...selected, empty: { beside, above: above !== null, depth: caret.getParents().length } };
}

function $setPoint(point: PointType, line: LexicalNode, offset: number): void {
  if (!$isElementNode(line)) {
    point.set(line.getParentOrThrow().getKey(), line.getIndexWithinParent(), 'element');
    return;
  }
  let rest = offset;
  for (const leaf of $leavesOf(line)) {
    const size = textOf(leaf).length;
    if ($isTextNode(leaf) && rest <= size) {
      point.set(leaf.getKey(), rest, 'text');
      return;
    }
    if (rest === 0) {
      point.set(leaf.getParentOrThrow().getKey(), leaf.getIndexWithinParent(), 'element');
      return;
    }
    rest -= size;
  }
  point.set(line.getKey(), line.getChildrenSize(), 'element');
}

/**
 * Puts the caret in the nearest line of text to the place before line `index`, at its end if `atEnd`, or nowhere without
 * one. Never in a list, where typing would join another item.
 */
function $selectBeside(lines: LexicalNode[], index: number, atEnd: boolean): void {
  $setSelection(null);
  for (let away = 0; away <= lines.length; away++) {
    const after = lines[index + away];
    const before = lines[index - 1 - away];
    for (const line of atEnd ? [before, after] : [after, before]) {
      if (!$isElementNode(line) || line.getType() === 'listitem') continue;
      if (line === before || atEnd) line.selectEnd();
      else line.selectStart();
      return;
    }
  }
}

/** Puts the caret in the nearest text to the place before top-level block `index`. */
function $selectBesideBlock(index: number): void {
  const lines = $linesOf($getRoot());
  const above = lines.filter((line) => (line.getTopLevelElement()?.getIndexWithinParent() ?? 0) < index);
  $selectBeside(lines, above.length, false);
}

/** Whether what `point` is in is still in the text; the root always is, with other blocks. */
const $stays = ({ key }: PointType) => key !== 'root' && $getNodeByKey(key)?.isAttached() === true;

/** Makes an empty paragraph again, as the file holds none: beside the block that `near`, a line of it, is in. */
function $emptyAgain({ above, depth }: NonNullable<Selected['empty']>, near: LexicalNode | undefined) {
  const path = near ? [near, ...near.getParents()] : [];
  const block = path[path.length - 1 - depth];
  if (!block || block.getType() === 'listitem') return undefined;
  const paragraph = $createParagraphNode();
  if (above) block.insertAfter(paragraph, false);
  else block.insertBefore(paragraph, false);
  return paragraph;
}

/**
 * Takes `paragraph`, made again for the caret, out of a field that the author leaves without typing, before the library
 * writes the field: it writes an empty paragraph as blank lines. For a move to its toolbar the library writes nothing.
 */
function removeOnceLeft(element: HTMLElement, editor: LexicalEditor, paragraph: LexicalNode): void {
  const leave = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget instanceof HTMLElement && isPartOftheEditorUI(relatedTarget, element)) return;
    element.removeEventListener('blur', leave, true);
    editor.update(
      () => {
        const left = $getNodeByKey(paragraph.getKey());
        if (!left || writesBlock(left)) return;
        left.remove();
        $setSelection(null);
      },
      { discrete: true, tag: HISTORY_MERGE_TAG },
    );
  };
  element.addEventListener('blur', leave, true);
}

/**
 * Selects what was selected in `was` by its place in the structure: the line it was in, or else the most alike, and the
 * offset in that line. A point of `selection` whose node is still in the text stays. `whole` tells whether the editor
 * writes all its blocks: a table cell, and a component's text on a documentation page, write only what the first holds.
 * Selects nothing, and answers false, where the text would then be saved as another, or the next key not at all.
 */
function $selectAgain(realm: Realm, was: Selected, whole: boolean, selection = $createRangeSelection()): boolean {
  const editor = $getEditor();
  const element = editor.getRootElement();
  const { anchor, focus } = selection;
  if ($stays(anchor) && $stays(focus)) {
    $setSelection(selection);
    return true;
  }
  const $holder = () => (whole ? $getRoot() : $getRoot().getFirstChild());
  const $saved = (holder = $holder()) => $written(realm, $isElementNode(holder) ? holder.getChildren() : []);
  const saved = $saved();
  const lines = $linesOf($getRoot());
  const parts = followParts(
    was.lines,
    lines.map((line) => $linePart(realm, line)),
  );
  const $now = (line: number) => lines[parts.follow(line).at ?? -1];
  const { empty } = was;
  // Without `whole`, a paragraph at the top is not written.
  const makes = empty && !$now(was.anchor.line) && (whole || empty.depth > 1);
  const added = makes ? $emptyAgain(empty, $now(empty.beside)) : undefined;
  const $place = (point: PointType, { line, offset }: Place) => {
    if ($stays(point)) return true;
    const now = $now(line) ?? added;
    if (now) $setPoint(point, now, movedOffset(was.lines[line]?.text ?? '', $linePart(realm, now).text, offset));
    return now !== undefined;
  };
  if ($place(anchor, was.anchor) && $place(focus, was.focus)) $setSelection(selection);
  else $selectBeside(lines, parts.follow(was.anchor.line).gap, was.lines[was.anchor.line]?.text === '');
  // The guard: a lost caret is better than a text saved otherwise, or a key that is not saved.
  const holder = $holder();
  const nodes = $getSelection()?.getNodes() ?? [];
  const isSaved = nodes.length > 0 && nodes.every((node) => holder?.is(node) || holder?.isParentOf(node));
  if (isSaved && $saved() === saved) {
    if (added && element && editor !== realm.getValue(rootEditor$)) removeOnceLeft(element, editor, added);
    return true;
  }
  added?.remove();
  $setSelection(null);
  return false;
}

/** Reads a field that the author selects text in; null for one of another kind (a plain input). */
function readField(realm: Realm, element: HTMLElement): Field | null {
  if (element.matches('.cm-content')) {
    const view = EditorView.findFromDOM(element);
    if (!view) return null;
    const { anchor, head } = view.state.selection.main;
    const text = view.state.doc.toString();
    const lines = [{ type: 'code', signature: text, text }];
    return { element, lines, anchor: { line: 0, offset: anchor }, focus: { line: 0, offset: head } };
  }
  const editor = getNearestEditorFromDOMNode(element);
  if (editor?.getRootElement() !== element) return null;
  return { element, ...editor.read(() => $readSelected(realm)) };
}

const textOfField = ({ lines }: Field) => lines.map(({ text }) => text).join('\n');

/** Selects in `element` what was selected in `field`, whose place it took. Answers false when nothing is selected. */
function selectAgain(realm: Realm, element: HTMLElement, field: Field): boolean {
  const now = readField(realm, element);
  const isCode = element.matches('.cm-content');
  if (!now || isCode !== field.element.matches('.cm-content')) return false;
  if (isCode) {
    const at = ({ offset }: Place) => movedOffset(textOfField(field), textOfField(now), offset);
    EditorView.findFromDOM(element)?.dispatch({ selection: { anchor: at(field.anchor), head: at(field.focus) } });
    return true;
  }
  let selected = false;
  // Merged, so an empty paragraph made for the caret is neither an undo step nor written to the document as typing.
  getNearestEditorFromDOMNode(element)?.update(
    () => {
      selected = $selectAgain(realm, field, element.matches('[data-conloca-block-body]'));
    },
    { discrete: true, tag: [HISTORY_MERGE_TAG, SKIP_SCROLL_INTO_VIEW_TAG] },
  );
  return selected;
}

const fieldsIn = (block: HTMLElement | null) => [
  ...(block?.querySelectorAll<HTMLElement>('[contenteditable="true"]') ?? []),
];

const partOfField = (realm: Realm, element: HTMLElement): Part => {
  const field = readField(realm, element);
  const text = field ? textOfField(field) : element.textContent;
  return { type: 'field', signature: text, text };
};

/** What scrolls the text. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  let at = element.parentElement;
  while (at && !(/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight)) {
    at = at.parentElement;
  }
  return at;
}

/** Keeps the text where the author sees it: `caret`, when in view, else the first block in view that stays. */
function holdView(root: HTMLElement, caret: HTMLElement | null): () => void {
  const scroller = scrollerOf(root);
  if (!scroller) return () => {};
  const { top, bottom } = scroller.getBoundingClientRect();
  const seen: { element: Element; was: number }[] = [];
  for (const element of [...(caret ? [caret] : []), ...root.children]) {
    const at = element.getBoundingClientRect();
    if (at.bottom > top && at.top < bottom) seen.push({ element, was: at.top });
  }
  return () => {
    const held = seen.find(({ element }) => element.isConnected);
    if (held) scroller.scrollTop += held.element.getBoundingClientRect().top - held.was;
  };
}

/** Where the caret of a Source or Diff view is on the screen. */
function caretTop(view: EditorView): number | undefined {
  return view.coordsAtPos(view.state.selection.main.head)?.top;
}

/**
 * Shows `markdown` in the open Source or Diff view as a change to its text, never a new view, so the focus, the caret, the
 * selection and the author's own undo steps stay. The library's own setter drops a text that the rich text already has,
 * and what is typed in the view never reaches that. Answers whether the editor's text is now `markdown`: the view leaves
 * out what the text imports, so a change there cannot be shown in it.
 */
function showInSource(realm: Realm, methods: MDXEditorMethods, view: EditorView, markdown: string): boolean {
  const scroller = scrollerOf(view.dom);
  const was = caretTop(view);
  // The view reports a change to its text as typing.
  realm.pub(muteChange$, true);
  showInView(view, splitEsm(markdown).body.trim());
  realm.pub(markdownSourceEditorValue$, view.state.doc.toString());
  realm.pub(muteChange$, false);
  const now = caretTop(view);
  if (scroller && was !== undefined && now !== undefined) scroller.scrollTop += now - was;
  return methods.getMarkdown().trim() === markdown.trim();
}

/**
 * Replaces the blocks of the text, all but the unchanged ones, which keep their nodes and so whatever is open or typed in
 * them. Answers where each of `watched` (keys of blocks) went: a key, or null once gone. Nothing is replaced, and the
 * answer is null, when that would take out `busy`, the block of the focused field: taken out while it holds focus, the
 * field writes to the text in the middle of the change, which Lexical cannot take.
 */
function replaceBlocks(
  { realm, editor, setText }: { realm: Realm; editor: LexicalEditor; setText: () => void },
  { busy, left, watched }: { busy: string | undefined; left: boolean; watched: string[] },
): Map<string, string | null> | null {
  const root = editor.getRootElement();
  const focused = root?.ownerDocument.activeElement === root;
  // What the author last selected in the text, before its blocks are replaced.
  const [keys, blocks, selection, selected] = editor.read(() => [
    $getRoot().getChildrenKeys(),
    $getRoot()
      .getChildren()
      .map((node) => $blockPart(realm, node)),
    $getSelection()?.clone() ?? null,
    $readSelected(realm),
  ]);
  const went = new Map<string, string | null>();
  let done = true;
  const inFocus = realm.getValue(inFocus$);
  // The library selects the start of the text, or nothing, by whether the text is in focus.
  realm.pub(inFocus$, false);
  editor.update(
    () => {
      $addUpdateTag(HISTORY_MERGE_TAG);
      $addUpdateTag(SKIP_SCROLL_INTO_VIEW_TAG);
      setText();
      // Queued after the library's own update, which rebuilds every block: the blocks before it are still there to keep.
      editor.update(() => {
        if (realm.getValue(markdownProcessingError$)) return;
        const fresh = $getRoot().getChildren();
        const before = keys.map((key) => $getNodeByKey(key)).filter((node) => node !== null);
        const parts = followParts(
          blocks,
          fresh.map((node) => $blockPart(realm, node)),
        );
        const keptKeys = new Set([...parts.kept.values()].map((was) => keys[was]));
        if (busy !== undefined && !left && !keptKeys.has(busy)) {
          done = false;
          $getRoot()
            .clear()
            .append(...before);
          return;
        }
        for (const [now, was] of parts.kept) {
          const keep = before[was];
          if (keep && !keep.is(fresh[now])) fresh[now]?.replace(keep);
        }
        const now = $getRoot().getChildren();
        for (const key of watched) {
          const { at } = parts.follow(keys.indexOf(key));
          went.set(key, (at === null ? null : now[at]?.getKey()) ?? null);
        }
        if (busy !== undefined && went.get(busy) === null) {
          $selectBesideBlock(parts.follow(keys.indexOf(busy)).gap);
          return;
        }
        if ($isRangeSelection(selection)) $selectAgain(realm, selected, true, selection);
        else if (!$isNodeSelection(selection) || !selection.getNodes().every((node) => node.isAttached())) {
          $setSelection(null);
        } else $setSelection(selection);
        if (!focused) $addUpdateTag(SKIP_DOM_SELECTION_TAG);
      });
    },
    { discrete: true },
  );
  realm.pub(inFocus$, inFocus);
  if (focused && editor.read(() => $getSelection() === null)) root?.blur();
  return done ? went : null;
}

/** The side panel shows the props of a block by its key: it follows a block that was replaced. */
function followPanel(went: Map<string, string | null>): void {
  const selection = getSelectedBlock();
  const [block = '', ...path] = selection?.key.split(':') ?? [];
  const now = went.get(block);
  if (!selection || now === undefined || now === block) return;
  setSelectedBlock(now === null ? null : { ...selection, key: [now, ...path].join(':') });
}

function showInBlocks(realm: Realm, editor: LexicalEditor, root: HTMLElement, setText: () => void): void {
  const page = root.ownerDocument;
  const active = page.activeElement;
  const inField = active instanceof HTMLElement && active !== root && root.contains(active) ? active : null;
  const [busy, caret] = editor.read(() => {
    const selection = $getSelection();
    const block = $isRangeSelection(selection) ? selection.anchor.getNode().getTopLevelElement() : null;
    const around = $getRoot()
      .getChildren()
      .find((node) => inField && editor.getElementByKey(node.getKey())?.contains(inField));
    return [around?.getKey(), editor.getElementByKey((around ?? block)?.getKey() ?? '')];
  });
  const field = inField && readField(realm, inField);
  const fields = busy === undefined ? [] : fieldsIn(caret);
  const partsBefore = fields.map((element) => partOfField(realm, element));
  const release = holdView(root, caret);
  // The history would put back the text without what the other program wrote. A component's text shares it with the text
  // around; a table cell has its own, with nothing of the other program's in it.
  const nested = inField && !inField.closest('td, th') ? getNearestEditorFromDOMNode(inField) : null;
  (nested ?? editor).dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);

  const watched = [busy, getSelectedBlock()?.key.split(':')[0]].filter((key) => key !== undefined);
  const text = { realm, editor, setText };
  let went = replaceBlocks(text, { busy, left: false, watched });
  if (went === null) {
    inField?.blur();
    went = replaceBlocks(text, { busy, left: true, watched });
  }
  followPanel(went ?? new Map());
  release();

  const now = busy === undefined ? undefined : went?.get(busy);
  if (now === busy) {
    // Its next undo step starts from what the component's text is now.
    if (nested !== editor) nested?.update(() => $setSelection($getSelection()?.clone() ?? null), { discrete: true });
    return;
  }
  if (now === undefined) return;
  const focusText = () => {
    if (editor.read(() => $getSelection() !== null)) root.focus({ preventScroll: true });
  };
  if (now === null) {
    focusText();
    return;
  }
  if (!field) return;
  const index = fields.indexOf(field.element);
  let frames = FRAMES;
  let count = 0;
  let settled = 0;
  const look = () => {
    const mounted = fieldsIn(editor.getElementByKey(now));
    settled = mounted.length === count ? settled + 1 : 0;
    count = mounted.length;
    const isMounted = count > 0 && (count >= fields.length || settled >= SETTLED_FRAMES);
    const after = isMounted ? mounted.map((element) => partOfField(realm, element)) : [];
    // An empty field is known by its place only, while there are as many.
    const at = followParts(partsBefore, after).follow(index).at ?? (count === fields.length ? index : -1);
    const found = isMounted ? mounted[at] : undefined;
    const focused = page.activeElement ?? page.body;
    // The author went on somewhere else.
    if (!root.isConnected || (focused !== page.body && focused !== field.element && focused !== found)) return;
    if (!isMounted && frames-- > 0) requestAnimationFrame(look);
    else if (!found) {
      editor.update(() => $selectBesideBlock($getNodeByKey(now)?.getIndexWithinParent() ?? 0), { discrete: true });
      focusText();
    } else if (selectAgain(realm, found, field)) found.focus({ preventScroll: true });
  };
  look();
}

/**
 * Shows a newer version of the text in an editor that is open. Every block that did not change stays as it is, with the
 * caret, the selection and anything open in it. In a changed block they go to the same words, and from a block that is
 * gone to the nearest text. What the author sees does not move. In the rich text the undo steps from before it are gone:
 * they would take the newer text out again. When anything has changed that blocks take over from elsewhere in the text,
 * none can stay: a table cell would write the address it was given before.
 */
export function newerText(): NewerText {
  let realm: Realm | null = null;
  return {
    plugin: realmPlugin({
      init(created) {
        realm = created;
        // Locked or unlocked, the library makes the Source view anew from the rich text, which lacks what the view was
        // given or typed since. Co-edited, `markdownLivePlugin` keeps the two in step.
        created.sub(readOnly$, () => {
          if (created.getValue(viewMode$) === 'rich-text' || created.getValue(externalHistory$) !== null) return;
          created.pub(setMarkdown$, created.getValue(markdownSourceEditorValue$));
        });
      },
    })(),
    show(methods, markdown) {
      const editor = realm?.getValue(rootEditor$);
      const root = editor?.getRootElement();
      if (!realm || !editor || !root) return false;
      const source = sourceView(root);
      if (source) return showInSource(realm, methods, source, markdown);
      // A text that the editor could not show has no blocks to keep.
      if (realm.getValue(viewMode$) !== 'rich-text' || realm.getValue(markdownProcessingError$)) return false;
      const outside = outsideOf(markdown);
      if (outside === null || outside !== outsideOf(methods.getMarkdown())) return false;
      showInBlocks(realm, editor, root, () => methods.setMarkdown(markdown));
      return true;
    },
  };
}
