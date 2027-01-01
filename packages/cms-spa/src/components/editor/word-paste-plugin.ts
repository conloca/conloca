import { $createHeadingNode } from '@lexical/rich-text';
import { addLexicalNode$, createRootEditorSubscription$, realmPlugin } from '@mdxeditor/editor';
import {
  $setFormatFromDOM,
  COMMAND_PRIORITY_CRITICAL,
  type DOMConversionMap,
  PASTE_COMMAND,
  ParagraphNode,
} from 'lexical';
import { readWordMarkup } from './word-desktop-lists.js';

/**
 * A pasted link that stays one. An anchor without an address only names a place, and no such name is kept: a link to a
 * bookmark that Word made itself, all of which start with `_` (`#_Toc123`, `#_Ref456`), would lead nowhere.
 */
export const KEPT_LINK = 'a[href]:not([href=""], [href^="#_"])';

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

/** The heading a Word heading paragraph becomes. The page has its own title, so below a pasted Title each is one lower. */
function headingOf(element: HTMLElement) {
  if (element.getAttribute('role') !== 'heading') return undefined;
  const level = HEADINGS.findIndex((tag) => tag === `h${element.getAttribute('aria-level')}`);
  const below = element.ownerDocument.querySelector('[data-ccp-parastyle="Title"]') ? 1 : 0;
  return level < 0 ? undefined : HEADINGS[Math.min(level + below, HEADINGS.length - 1)];
}

/** The depth Word gives the items of `list`, 1 at the top; null for a list from anywhere else. */
function wordDepth(list: Element): number | null {
  const level = list.firstElementChild?.getAttribute('data-aria-level');
  return level ? Number(level) : null;
}

/** `list` itself, or the wrapper Word puts around each list. */
function wrapperOf(list: Element): Element {
  const parent = list.parentElement;
  return parent?.matches('.ListContainerWrapper') ? parent : list;
}

/** The first of `from` and its next siblings that is more than whitespace in the markup, a comment or an empty list. */
function contentFrom(from: ChildNode | null): ChildNode | null {
  for (let node = from; node; node = node.nextSibling) {
    if (node instanceof Text && node.data.trim()) return node;
    if (node instanceof Element && (!node.matches('ol, ul') || contentFrom(node.firstChild))) return node;
  }
  return null;
}

/** The list right after `list`, in the same wrapper or at the start of the next; null when anything else comes first. */
function listAfter(list: Element): Element | null {
  let next = contentFrom(list.nextSibling) ?? contentFrom(wrapperOf(list).nextSibling);
  if (next instanceof Element && next.matches('.ListContainerWrapper')) next = contentFrom(next.firstChild);
  return next instanceof Element && next.matches('ol, ul') ? next : null;
}

/** Word web can give every item start=1. Desktop numbers are the actual markers the author saw. */
function startsNewList({ list, depth }: OpenList, next: Element, nextDepth: number): boolean {
  if (!(list instanceof HTMLOListElement && next instanceof HTMLOListElement)) return false;
  const countsAnew = next.start !== list.start + list.childElementCount;
  const desktop = next.getAttribute('data-word-list');
  if (!desktop) return nextDepth < depth && countsAnew;
  return nextDepth < depth || desktop !== list.getAttribute('data-word-list') || countsAnew;
}

interface OpenList {
  list: Element;
  depth: number;
  parent?: OpenList;
}

/**
 * Word web copies each list item as a list of its own, with its depth only in `data-aria-level`; items from the desktop
 * app come here in the same form (`readWordMarkup`). Moves the items of the lists right after `first` into it, nested
 * again, before Lexical reads what is in it. A wrapper goes once it is empty: whatever else it holds stays where it is.
 */
function joinWordLists(first: Element): void {
  const depth = wordDepth(first);
  if (depth === null) return;
  let open: OpenList = { list: first, depth };
  for (;;) {
    const next = listAfter(first);
    const nextDepth = next && wordDepth(next);
    if (!next || nextDepth === null) return;
    while (open.parent && open.parent.depth >= nextDepth) open = open.parent;
    const parent = nextDepth > open.depth ? open : open.parent;
    const separate = parent !== open && startsNewList(open, next, nextDepth);
    // Markdown tells adjacent ordered lists apart by `.` and `)`.
    if (separate) next.setAttribute('data-md-marker', open.list.getAttribute('data-md-marker') === ')' ? '.' : ')');
    const continues = !separate && parent !== open && next.tagName === open.list.tagName;
    if (!continues && !parent) return;
    const wrapper = wrapperOf(next);
    if (continues) {
      for (let item = contentFrom(next.firstChild); item; item = contentFrom(next.firstChild)) open.list.append(item);
      next.remove();
      open.depth = nextDepth;
    } else {
      parent?.list.lastElementChild?.append(next);
      open = { list: next, depth: nextDepth, parent };
    }
    if (!contentFrom(wrapper.firstChild)) wrapper.remove();
  }
}

/** Word ends every paragraph with a space that stands for the paragraph mark. */
function dropParagraphMarks(element: Element): void {
  for (const mark of element.querySelectorAll('.EOP[data-ccp-props]')) mark.remove();
}

function importList(list: HTMLElement): null {
  joinWordLists(list);
  return null;
}

/**
 * Reads what Word web puts on the clipboard. Registers only importers: the document gets standard nodes. An importer
 * that returns null has only tidied the pasted DOM, which the standard importer then reads.
 */
class WordPasteImportNode extends ParagraphNode {
  override $config() {
    return this.config('conloca-word-paste-import', { extends: ParagraphNode });
  }

  static override importDOM(): DOMConversionMap {
    return {
      p: (element) => {
        dropParagraphMarks(element);
        const fromWord = element.hasAttribute('paraid');
        // Word writes its default alignment on every paragraph; kept, each would be saved in an alignment wrapper.
        if (fromWord && element.style.textAlign === 'left') element.style.textAlign = '';
        const tag = headingOf(element);
        if (!tag) return null;
        return {
          conversion: () => {
            const heading = $createHeadingNode(tag);
            return { node: fromWord ? $setFormatFromDOM(heading, element) : heading };
          },
          priority: 1,
        };
      },
      // Any other anchor is left out, and its content takes its place.
      a: (element) => (element.matches(KEPT_LINK) ? null : { conversion: () => null, priority: 2 }),
      // Browsers and Google Docs end what they copy with a break that is no part of the text.
      br: (element) => (element.matches('.Apple-interchange-newline') ? { conversion: () => null, priority: 1 } : null),
      ol: importList,
      ul: importList,
      // The table importer reads its cells itself, not through their paragraphs.
      table: (element) => {
        dropParagraphMarks(element);
        return null;
      },
    };
  }
}

export const wordPastePlugin = realmPlugin({
  init(realm) {
    realm.pub(addLexicalNode$, WordPasteImportNode);
    // A paste into a component body or a table cell passes here too: `oneLineTextPlugin` reads it for what each holds.
    realm.pub(createRootEditorSubscription$, (editor) =>
      editor.registerCommand(
        PASTE_COMMAND,
        (event, target) => {
          if (target === editor) readWordMarkup(event, true);
          return false;
        },
        COMMAND_PRIORITY_CRITICAL,
      ),
    );
  },
});
