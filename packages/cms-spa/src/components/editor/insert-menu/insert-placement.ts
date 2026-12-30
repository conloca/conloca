import { LIST_SPLIT_TAG } from '@conloca/mdx';
import type { FragmentVocabulary } from '@conloca/mdx/render';
import type { HistoryState } from '@lexical/react/LexicalHistoryPlugin';
// Import gurx hooks from @mdxeditor/editor, not @mdxeditor/gurx: its re-export is the module instance the editor's
// realm context comes from.
import {
  activeEditor$,
  NESTED_EDITOR_UPDATED_COMMAND,
  type NodeRef,
  type Realm,
  // @ts-expect-error -- mdxeditor exports the undo history its editors share, but leaves it out of its types.
  historyState$ as sharedHistory$,
  useCellValue,
} from '@mdxeditor/editor';
import {
  $addUpdateTag,
  $createParagraphNode,
  $getChildCaretAtIndex,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $insertNodeToNearestRootAtCaret,
  $isElementNode,
  $isNodeSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  $isRootOrShadowRoot,
  type BaseSelection,
  CAN_UNDO_COMMAND,
  type ElementNode,
  getNearestEditorFromDOMNode,
  HISTORY_MERGE_TAG,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
  type PointType,
} from 'lexical';
import type { MdxJsxFlowElement, MdxJsxTextElement } from 'mdast-util-mdx-jsx';
import { useContext, useMemo } from 'react';
import {
  getMdxComponents,
  isJsxDescriptor,
  type MdxComponentDescriptor,
  type MdxComponents,
  useMdxComponents,
} from '../../../mdx-components.js';
import { getSiteRender, useSiteRender } from '../../../site-render.js';
import { $blockOf, type Host, hostOf } from '../FragmentBlockTypeSelect.js';
import { FragmentModeContext, offeredMdxComponents } from '../offered-mdx-components.js';

/** The undo history the editors of one document share, typed here: its import is untyped. */
const historyState$: NodeRef<HistoryState> = sharedHistory$;

/** What an insert adds: a block of its own, or content inside a line of text. */
export type InsertKind = 'block' | 'inline';

/**
 * Where an insert goes. `line` is the one-line text-style component (`blockType`) the caret is in: a block goes beside
 * its line, in the editor around it. `after` is a component a block goes right after, in the editor around it, wherever
 * the caret is in it. `blocks` is false where only a line of text fits: a table cell or a one-line body. `outline` is
 * where a contents entry goes instead: inside one, at any depth, right after the outermost one, as the next entry
 * (entries never nest); null outside one. `inside` names the component an insert of each kind lands directly in, null
 * for the document itself.
 */
export interface InsertTarget {
  editor: LexicalEditor;
  line: Host | null;
  after: Host | null;
  blocks: boolean;
  outline: InsertTarget | null;
  inside: Record<InsertKind, string | null>;
}

/** What `insertTargetOf` needs to know of the site: fragment mode, its text styles and its contents entries. */
export interface InsertSite {
  fragment: boolean;
  blockTypes: ReadonlySet<string>;
  outline: ReadonlySet<string>;
}

/** A spot between blocks: `index` in `parent`, taking the place of `replace` (an empty line) if set. */
interface InsertPoint {
  parent: ElementNode;
  index: number;
  replace: ElementNode | null;
}

type ComponentNode = LexicalNode & { getMdastNode(): MdxJsxFlowElement | MdxJsxTextElement };

/** A component block, whose MDAST names it: only mdxeditor's `jsx` nodes have that type. */
function isComponentNode(node: LexicalNode | null): node is ComponentNode {
  return node?.getType() === 'jsx';
}

/** The editor around a component body, found through the page the way `hostOf` finds it. Null for the main editor. */
function parentOf(editor: LexicalEditor): LexicalEditor | null {
  const holder = editor.getRootElement()?.parentElement;
  return holder ? getNearestEditorFromDOMNode(holder) : null;
}

/** A component whose body is an editor of its own: its name and kind, and its node in the editor around it. */
interface Component {
  name: string | null;
  type: (MdxJsxFlowElement | MdxJsxTextElement)['type'];
  key: NodeKey;
  parent: LexicalEditor;
}

/** The component whose body `editor` is, if any. */
function componentOf(editor: LexicalEditor): Component | null {
  const parent = parentOf(editor);
  const root = editor.getRootElement();
  if (!parent || !root) return null;
  // Finding a node from the DOM needs the editor the state belongs to. The committed state: a flushing read during a
  // render would commit pending updates midway.
  return parent.getEditorState().read(
    () => {
      const node = $getNearestNodeFromDOMNode(root);
      if (!isComponentNode(node)) return null;
      const { name, type } = node.getMdastNode();
      return { name, type, key: node.getKey(), parent };
    },
    { editor: parent },
  );
}

/**
 * What the editor the author is in can take. A one-line body is an inline component's in a fragment
 * (`<Eyebrow>text</Eyebrow>`); every component's on a documentation page counts as one. A block goes beside a text
 * style's line instead, and nowhere in any other one-line body. Reads committed state only.
 */
export function insertTargetOf(editor: LexicalEditor | null, site: InsertSite): InsertTarget | null {
  if (!editor) return null;
  let entry: Host | null = null;
  for (let body: LexicalEditor | null = editor; body; body = parentOf(body)) {
    const around = componentOf(body);
    if (around?.name && site.outline.has(around.name)) {
      entry = { name: around.name, key: around.key, parent: around.parent, body };
    }
  }
  // The outermost entry's editor has none around it: its own `outline` is null.
  const outer = entry && insertTargetOf(entry.parent, site);
  const outline = entry && outer ? { ...outer, line: null, after: entry } : null;
  const component = componentOf(editor);
  const cell = ['td', 'th'].includes(editor.getRootElement()?.parentNode?.nodeName.toLowerCase() ?? '');
  // A table cell is an editor of its own, not a component's body: what goes in it sits in the component around the table.
  const around = cell ? parentOf(editor) : editor;
  const name = (around && componentOf(around))?.name ?? null;
  const oneLine = !!component && (!site.fragment || component.type === 'mdxJsxTextElement');
  // A text style written over several lines holds blocks like any component body: inserts go inside it.
  const line = oneLine ? hostOf(editor, site.blockTypes) : null;
  if (line) {
    const beside = componentOf(line.parent)?.name ?? null;
    return { editor, line, after: null, blocks: true, outline, inside: { block: beside, inline: name } };
  }
  return { editor, line: null, after: null, blocks: !cell && !oneLine, outline, inside: { block: name, inline: name } };
}

/**
 * What a descriptor, or the payload built from it, inserts: a text component goes inside the line; flow components
 * and snippets are blocks.
 */
export function insertKindOf(insert: Pick<MdxComponentDescriptor, 'kind'>): InsertKind {
  return insert.kind === 'text' ? 'inline' : 'block';
}

/** Whether an insert of `kind` can go where the author is. */
export function canInsert(kind: InsertKind, target: InsertTarget | null, readOnly: boolean): boolean {
  return !readOnly && (kind === 'inline' || (target?.blocks ?? true));
}

/** Whether `point` is at the very start of `line`: offset 0, with nothing before it on the way up to `line`. */
function $atStart(point: PointType, line: ElementNode): boolean {
  if (point.offset !== 0) return false;
  for (let node: LexicalNode | null = point.getNode(); node && !node.is(line); node = node.getParent()) {
    if (node.getPreviousSibling()) return false;
  }
  return true;
}

/** The line a node is on: the nearest block element holding it. */
function $lineOf(node: LexicalNode): ElementNode | null {
  for (let n: LexicalNode | null = node; n; n = n.getParent()) if ($isElementNode(n) && !n.isInline()) return n;
  return null;
}

/**
 * Where a block goes for `selection`, between lines and never inside one. A selected component: after it (an inline
 * one: after its line). Selected text: before the block it starts in. A caret: before its line at the line's start,
 * else after it; on an empty line, in that line's place (after it when it ends a list or quote). At the first or last
 * line of a list or quote, beside the whole list or quote, so no empty part is split off. Null without a selection.
 * Call inside an update.
 */
function $blockInsertPoint(selection: BaseSelection | null): InsertPoint | null {
  if ($isNodeSelection(selection)) {
    const nodes = selection.getNodes();
    const last = nodes[nodes.length - 1];
    const block = last?.isInline() ? last.getTopLevelElement() : last;
    const parent = block?.getParent();
    return block && parent ? { parent, index: block.getIndexWithinParent() + 1, replace: null } : null;
  }
  if (!$isRangeSelection(selection)) return null;
  if (!selection.isCollapsed()) {
    const start = selection.isBackward() ? selection.focus : selection.anchor;
    const node = start.getNode();
    if ($isRootOrShadowRoot(node)) return { parent: node, index: start.offset, replace: null };
    const top = node.getTopLevelElementOrThrow();
    return { parent: top.getParentOrThrow(), index: top.getIndexWithinParent(), replace: null };
  }
  let line = $lineOf(selection.anchor.getNode());
  if (!line) return null;
  if ($isRootOrShadowRoot(line)) return { parent: line, index: selection.anchor.offset, replace: null };
  const replace = $isParagraphNode(line) && line.isEmpty() ? line : null;
  let parent = line.getParentOrThrow();
  const before = replace ? !!line.getNextSibling() || $isRootOrShadowRoot(parent) : $atStart(selection.anchor, line);
  while (!$isRootOrShadowRoot(parent) && (before ? !line.getPreviousSibling() : !line.getNextSibling())) {
    line = parent;
    parent = line.getParentOrThrow();
  }
  return { parent, index: line.getIndexWithinParent() + (before ? 0 : 1), replace };
}

/** Beside a component's block, in the editor around it: before it if `before`, else after it. Call inside an update. */
function $besideLine(line: Host, before: boolean): InsertPoint | null {
  const node = $getNodeByKey(line.key);
  const block = node && $blockOf(node);
  const parent = block?.getParent();
  return block && parent ? { parent, index: block.getIndexWithinParent() + (before ? 0 : 1), replace: null } : null;
}

/**
 * A caret right after the selected component. An arrow key onto a block component selects the component itself, and
 * MDXEditor inserts only at a caret: `insertJsx$` silently inserts nothing, and `insertMarkdown$` replaces the
 * selected component with the snippet.
 */
function $caretAfterSelectedComponent(): void {
  const selection = $getSelection();
  if (!$isNodeSelection(selection)) return;
  const nodes = selection.getNodes();
  const last = nodes[nodes.length - 1];
  if (!last) return;
  const after = last.getIndexWithinParent() + 1;
  last.getParentOrThrow().select(after, after);
}

/** Edits that follow an insert: the empty line it took the place of goes; a block last in a body gets a line after it. */
interface AfterInsert {
  /** The editor's top-level blocks before the insert: one that is new is the insert. */
  blocks?: ReadonlySet<NodeKey>;
  replace?: NodeKey;
  last?: boolean;
  /** Lists or quotes split for the insert: how many levels, and whether the line between the parts was made for it. */
  split?: Split;
}

interface Split {
  levels: number;
  made: boolean;
}

/**
 * After a block landed: the empty line goes unless it is the editor's last, which is then the line after the block.
 * Whether anything changed. Call inside an update.
 */
function $tidyAfterInsert({ replace, last }: AfterInsert): boolean {
  const root = $getRoot();
  const empty = replace ? $getNodeByKey(replace) : null;
  const removed =
    $isParagraphNode(empty) && empty.isEmpty() && (!!empty.getNextSibling() || !$isRootOrShadowRoot(empty.getParent()));
  if (removed) empty.remove();
  const appended = !!last && !$isParagraphNode(root.getLastChild());
  if (appended) root.append($createParagraphNode());
  return removed || appended;
}

/**
 * After nothing landed: the parts of each list or quote split for the insert join again, and the line between them
 * goes back where it was, or goes if it was made for the insert. Only these nodes change, so an edit that came in
 * meanwhile stays. Stops at a level whose parts are no longer two of a kind. Call inside an update.
 */
function $unsplit(line: LexicalNode, { levels, made }: Split): void {
  let head = line.getPreviousSibling();
  let tail = line.getNextSibling();
  for (let level = 1; level <= levels; level++) {
    if (!$isElementNode(head) || !$isElementNode(tail) || head.getType() !== tail.getType()) break;
    const [innerHead, innerTail] = [head.getLastChild(), tail.getFirstChild()];
    if (level === levels && !made) head.append(line);
    head.append(...tail.getChildren());
    tail.remove();
    [head, tail] = [innerHead, innerTail];
  }
  if (made) line.remove();
}

/** What landed: the top-level blocks the editor did not have. Call inside an update. */
function $landed(blocks: ReadonlySet<NodeKey> | undefined): LexicalNode[] {
  return blocks
    ? $getRoot()
        .getChildren()
        .filter((node) => !blocks.has(node.getKey()))
    : [];
}

/** Whether the site's component `node` has a body to type in (its descriptor's `hasChildren`). */
function hasBody(node: ComponentNode): boolean {
  const { name } = node.getMdastNode();
  return getMdxComponents().some((d) => d.name === name && isJsxDescriptor(d) && d.hasChildren === true);
}

/**
 * Puts the caret in the body of the component `key` once its body is shown, then calls `moved`. mdxeditor's own
 * `select()` after an insert runs before the body listens, on the node as it was made. Once the author typed or moved
 * on, the caret is theirs: it stays where it is.
 * shortcut: tries for about 200ms, then leaves the caret after the component; raise it if bodies ever mount slower.
 */
function caretIntoBody(editor: LexicalEditor, key: NodeKey, moved: () => void): void {
  const state = editor.getEditorState();
  const focused = document.activeElement;
  const attempt = (tries: number) => {
    if (editor.getEditorState() !== state || document.activeElement !== focused) return;
    const element = editor.getElementByKey(key)?.querySelector('[contenteditable="true"]');
    const body = element ? getNearestEditorFromDOMNode(element) : null;
    if (body) {
      body.update(() => $getRoot().selectEnd(), { discrete: true });
      moved();
    } else if (tries > 0) setTimeout(() => attempt(tries - 1), 20);
  };
  attempt(10);
}

/**
 * Moves the caret to where an insert of `kind` lands. Inline content goes at the caret. A block goes between lines,
 * never splitting one: beside a one-line text style's line in the editor around it, else at `$blockInsertPoint`.
 *
 * Only the caret moves before the insert. The edits around it come after it, merged into its undo step (see
 * `$tidyAfterInsert`): edited before, they would stay behind when the insert is undone. The insert itself lands before
 * the next task: mdxeditor runs it from the editor's focus update, in a microtask. One undo takes the insert back.
 */
export function placeForInsert(realm: Realm, target: InsertTarget | null, kind: InsertKind): void {
  if (!target) return;
  if (kind === 'inline') {
    target.editor.update($caretAfterSelectedComponent, { discrete: true });
    return;
  }
  const { line, after: entry } = target;
  const host = entry ?? line;
  const editor = host ? host.parent : target.editor;
  // Before a text style's line with the caret at the start of its body. The committed state: a flushing read, called
  // inside an update of the body, would commit it midway.
  const before =
    !entry &&
    !!line &&
    line.body.getEditorState().read(() => {
      const selection = $getSelection();
      return (
        $isRangeSelection(selection) &&
        $atStart(selection.isBackward() ? selection.focus : selection.anchor, $getRoot())
      );
    });
  const nested = !!parentOf(editor);
  const history = realm.getValue(historyState$);
  const steps = history.undoStack.length;
  const after: AfterInsert = {};
  editor.update(
    () => {
      const point = host ? $besideLine(host, before) : $blockInsertPoint($getSelection());
      let { parent, index, replace } = point ?? { parent: null, index: 0, replace: null };
      if (!parent || $isRootOrShadowRoot(parent)) {
        // A caret move: no undo step of its own, and nothing for `bodySyncPlugin` to write back.
        $addUpdateTag(HISTORY_MERGE_TAG);
        if (!parent) return;
      } else {
        // Inside a list or quote: split it here, with a line between the parts for the insert to take (a snippet is
        // pasted into a line). An edit, with an undo step of its own that `oneUndoStep` makes the insert's.
        $addUpdateTag(LIST_SPLIT_TAG);
        let levels = 0;
        for (let node: ElementNode | null = parent; node && !$isRootOrShadowRoot(node); node = node.getParent())
          levels++;
        after.split = { levels, made: !replace };
        replace ??= $createParagraphNode();
        $insertNodeToNearestRootAtCaret(replace, $getChildCaretAtIndex(parent, index, 'next'));
        parent = replace.getParentOrThrow();
        index = replace.getIndexWithinParent();
      }
      parent.select(index, index);
      after.blocks = new Set(
        $getRoot()
          .getChildren()
          .map((node) => node.getKey()),
      );
      after.replace = replace?.getKey();
      // Only the document's root gets a line after a last block from mdxeditor; a component's body needs one too.
      after.last = nested && $isRootNode(parent) && index === parent.getChildrenSize();
    },
    { discrete: true },
  );
  if (host) realm.pub(activeEditor$, host.parent);
  // `after` is filled once the placement runs: called inside an update of `editor`, that is after this returns.
  // shortcut: assumes the insert and the edits it sets off have run by this timer (mdxeditor inserts from a
  // microtask); were one later, its empty line would stay and its undo step with it. Recheck on an mdxeditor upgrade.
  setTimeout(() => {
    let tidied = false;
    let component: NodeKey | undefined;
    editor.update(
      () => {
        const blocks = $landed(after.blocks);
        // An insert can fail silently: then the author's lines stay as they were, and a list or quote split for it
        // is put back together.
        if (blocks.length === 0) {
          const between = after.replace ? $getNodeByKey(after.replace) : null;
          if (after.split && between) $unsplit(between, after.split);
          tidied = !!after.split;
          return;
        }
        tidied = $tidyAfterInsert(after);
        // The line mdxeditor adds after a block that ends the document is not part of the insert.
        const [only = null, ...more] = blocks.filter((node) => !($isParagraphNode(node) && node.isEmpty()));
        if (isComponentNode(only) && more.length === 0 && hasBody(only)) component = only.getKey();
      },
      { discrete: true, tag: HISTORY_MERGE_TAG },
    );
    // A merged edit is not copied into the document (see `bodySyncPlugin`): ask for the copy.
    if (tidied && nested) editor.dispatchCommand(NESTED_EDITOR_UPDATED_COMMAND, undefined);
    const oneStep = () => {
      oneUndoStep(history.undoStack, steps);
      editor.dispatchCommand(CAN_UNDO_COMMAND, history.undoStack.length > 0);
    };
    oneStep();
    // A component inserted on its own is typed into next. mdxeditor records the caret's move into the body as a step
    // that changes nothing; it goes the way of the others, and typing in the body then gets a step of its own.
    if (component) caretIntoBody(editor, component, oneStep);
  });
}

/**
 * Makes the undo steps recorded from `from` on one step per editor: each editor's state before the insert. Later ones
 * are states the insert passed through (mdxeditor adds a line after a block that ends the document, as an update of
 * its own), and a step that would change nothing is mdxeditor's record of the caret moving between editors.
 */
function oneUndoStep(undoStack: HistoryState['undoStack'], from: number): void {
  const seen = new Set<LexicalEditor>();
  const steps = undoStack.splice(from).filter(({ editor, editorState }) => {
    const first = !seen.has(editor);
    seen.add(editor);
    return first && JSON.stringify(editorState) !== JSON.stringify(editor.getEditorState());
  });
  undoStack.push(...steps);
}

/**
 * The site as the editor reads it, from the components it knows rather than those it offers: a text style already in
 * the document is one even where the menus leave it out.
 */
function insertSiteOf(fragment: boolean, descriptors: MdxComponents, vocabulary: FragmentVocabulary): InsertSite {
  const known = offeredMdxComponents(descriptors, fragment ? vocabulary : undefined);
  return {
    fragment,
    blockTypes: new Set(known.filter(isJsxDescriptor).flatMap((d) => (d.blockType ? [d.name] : []))),
    outline: new Set(Object.keys(vocabulary.outline ?? {})),
  };
}

/** The site for `insertTargetOf`, as the editor this is rendered in reads it. */
export function useInsertSite(): InsertSite {
  const fragment = Boolean(useContext(FragmentModeContext));
  const descriptors = useMdxComponents();
  const { vocabulary } = useSiteRender();
  return useMemo(() => insertSiteOf(fragment, descriptors, vocabulary), [fragment, descriptors, vocabulary]);
}

/** Where an insert from the menus goes: the editor the author was last in, as `insertTargetOf` reads it. */
export function useInsertTarget(): InsertTarget | null {
  return insertTargetOf(useCellValue(activeEditor$), useInsertSite());
}

/** `useInsertTarget` without hooks, for a keyboard shortcut: the site as it is now. */
export function insertTargetNow(realm: Realm, fragment: boolean): InsertTarget | null {
  const { vocabulary } = getSiteRender();
  return insertTargetOf(realm.getValue(activeEditor$), insertSiteOf(fragment, getMdxComponents(), vocabulary));
}
