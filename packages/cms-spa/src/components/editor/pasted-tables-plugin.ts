import { $generateNodesFromDOM } from '@lexical/html';
import {
  $createGenericHTMLNode,
  $createTableNode,
  addLexicalNode$,
  exportLexicalTreeToMdast,
  exportVisitors$,
  jsxComponentDescriptors$,
  jsxIsAvailable$,
  type Realm,
  realmPlugin,
  usedLexicalNodes$,
} from '@mdxeditor/editor';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isLineBreakNode,
  $isParagraphNode,
  $isTextNode,
  createEditor,
  type DOMConversionMap,
  isBlockDomNode,
  type LexicalNode,
  ParagraphNode,
} from 'lexical';
import type { PhrasingContent, Table } from 'mdast';
import type { ToastErrorEvent } from '../toast.js';
import { KEPT_LINK } from './word-paste-plugin.js';

const TOAST_ERROR: ToastErrorEvent = 'conloca:toast-error';

/** What a Markdown table cell, one line of text, cannot hold: how to find it, and what the writer calls it. */
const NOT_IN_CELLS = [
  ['h1, h2, h3, h4, h5, h6, [role="heading"]', 'headings'],
  ['ul, ol', 'lists'],
  ['hr', 'dividers'],
  ['table', 'tables inside a cell'],
  ['blockquote', 'quotes'],
  ['pre', 'code blocks'],
] as const;

/** The marks Markdown has no signs for, written as HTML tags, and what the writer calls them. */
const HTML_MARKS = [
  ['underline', 'underlined text'],
  ['subscript', 'lowered text'],
  ['superscript', 'raised text'],
] as const;

/** Leaves only text, its marks, links and pictures in `cell`, a `div` for each line; adds what is lost to `lost`. */
function flattenCell(cell: HTMLTableCellElement, lost: Set<string>): void {
  // A `rowSpan` of 0 reaches to the end of the group of rows.
  if (cell.colSpan > 1 || cell.rowSpan !== 1) lost.add('merged cells');
  for (const [selector, words] of NOT_IN_CELLS) if (cell.querySelector(selector)) lost.add(words);
  for (const picture of cell.querySelectorAll('img')) {
    // Word's desktop app names a file on the writer's computer instead, which the browser cannot read.
    if (/^(?:data|https?):/i.test(picture.src)) picture.alt = picture.alt.replace(/[\s|]+/g, ' ').trim();
    else {
      picture.remove();
      lost.add('pictures missing from the clipboard');
    }
  }
  for (const block of cell.querySelectorAll<HTMLElement>('*')) {
    if (!isBlockDomNode(block) && !block.matches('th, caption')) continue;
    // A line of its own would split the link it is in.
    const inLink = block.closest(KEPT_LINK);
    if (inLink && !block.style.fontWeight) {
      block.replaceWith(' ', ...block.childNodes, ' ');
      continue;
    }
    const line = block.ownerDocument.createElement(inLink ? 'span' : 'div');
    line.style.fontWeight = block.style.fontWeight;
    if (!inLink) line.style.whiteSpace = block.matches('pre') ? 'pre' : block.style.whiteSpace;
    line.append(...block.childNodes);
    if (inLink) block.replaceWith(' ', line, ' ');
    else block.replaceWith(line);
  }
}

/** Takes out of a flattened cell's `line` what is written as an HTML tag; adds what the writer loses to `lost`. */
function $keepMarkdown(line: ParagraphNode, lost: Set<string>): void {
  for (const text of line.getAllTextNodes()) {
    for (const [mark, words] of HTML_MARKS) {
      if (!text.hasFormat(mark)) continue;
      text.toggleFormat(mark);
      // A link's own underline is no formatting.
      if (mark !== 'underline' || text.getParent()?.getType() !== 'link') lost.add(words);
    }
  }
}

/** Puts `nodes`, the content of a flattened cell, in one paragraph, `$separator` between two lines that hold something. */
function $joinLines(nodes: LexicalNode[], $separator: () => LexicalNode): ParagraphNode {
  const joined = $createParagraphNode();
  let atLineStart = true;
  const $append = (node: LexicalNode) => {
    if ($isLineBreakNode(node)) {
      atLineStart = true;
      return;
    }
    if (atLineStart && $isTextNode(node) && !node.getTextContent().trim()) return;
    if (atLineStart && !joined.isEmpty()) joined.append($separator());
    atLineStart = false;
    joined.append(node);
  };
  for (const node of nodes) {
    if ($isParagraphNode(node)) {
      atLineStart = true;
      node.getChildren().forEach($append);
      atLineStart = true;
    } else $append(node);
  }
  return joined;
}

/**
 * The cells of each row of `table` by column, undefined where a merged cell reaches from above or from the left; without
 * the columns no cell starts in. A table with no cell merged over rows keeps its rows as they are.
 */
function cellsByColumn(table: HTMLTableElement): (HTMLTableCellElement | undefined)[][] {
  const rows = Array.from(table.rows);
  if (rows.every((row) => Array.from(row.cells).every((cell) => cell.rowSpan === 1)))
    return rows.map((row) => Array.from(row.cells));
  // For each column, the first row that the cells above leave free.
  let freeFrom: number[] = [];
  const grid = rows.map((row, y) => {
    // No cell reaches out of its group of rows: the head, a body or the foot.
    if (row.parentNode !== rows[y - 1]?.parentNode) freeFrom = [];
    const cells: (HTMLTableCellElement | undefined)[] = [];
    for (const cell of row.cells) {
      while ((freeFrom[cells.length] ?? 0) > y) cells.push(undefined);
      const end = cell.rowSpan === 0 ? Number.POSITIVE_INFINITY : y + cell.rowSpan;
      for (let x = cells.length; x < cells.length + cell.colSpan; x++) freeFrom[x] = Math.max(freeFrom[x] ?? 0, end);
      cells.push(cell);
    }
    return cells;
  });
  const columns = Array.from({ length: Math.max(...grid.map((cells) => cells.length)) }, (_, x) => x).filter((x) =>
    grid.some((cells) => cells[x]),
  );
  return grid.map((cells) => columns.map((x) => cells[x]));
}

/**
 * `table` as Markdown holds it, each cell read by the importers that read pasted text anywhere else. `markdownOnly`
 * keeps HTML tags out of the cells.
 */
function readTable(table: HTMLTableElement, realm: Realm, lost: Set<string>, markdownOnly: boolean): Table {
  // An editor of its own, as each cell gets when it is shown: only an editor's root can be written as Markdown.
  const editor = createEditor({
    nodes: realm.getValue(usedLexicalNodes$),
    onError(error) {
      throw error;
    },
  });
  const $separator = () => {
    if (!markdownOnly) return $createGenericHTMLNode('br', 'mdxJsxTextElement', []);
    lost.add('line breaks');
    return $createTextNode(' ');
  };
  const readCell = (cell: HTMLTableCellElement): PhrasingContent[] => {
    flattenCell(cell, lost);
    if (markdownOnly) {
      for (const picture of cell.querySelectorAll('img[width], img[height]')) {
        picture.removeAttribute('width');
        picture.removeAttribute('height');
        lost.add('picture sizes');
      }
    }
    let content: PhrasingContent[] = [];
    editor.update(
      () => {
        const root = $getRoot().clear();
        const line = $joinLines($generateNodesFromDOM(editor, cell), $separator);
        if (markdownOnly) $keepMarkdown(line, lost);
        root.append(line);
        const [paragraph] = exportLexicalTreeToMdast({
          root,
          visitors: realm.getValue(exportVisitors$),
          jsxComponentDescriptors: realm.getValue(jsxComponentDescriptors$),
          jsxIsAvailable: realm.getValue(jsxIsAvailable$),
          addImportStatements: false,
        }).children;
        if (paragraph?.type === 'paragraph') content = paragraph.children;
      },
      { discrete: true },
    );
    return content;
  };
  return {
    type: 'table',
    children: cellsByColumn(table).map((cells) => ({
      type: 'tableRow',
      children: cells.map((cell) => ({ type: 'tableCell', children: cell ? readCell(cell) : [] })),
    })),
  };
}

/**
 * Reads a pasted table with its links, bold text, pictures and separate paragraphs, where the stock importer takes the
 * plain text of each cell. What Markdown cannot hold in a cell keeps its words, and one message per paste says so.
 *
 * `markdownOnly` is for a document page, which refuses every HTML tag, so the page could not be saved with one: a space
 * stands between two lines of a cell there, and underlined, raised or lowered text and a picture's size are lost too.
 */
export const pastedTablesPlugin = realmPlugin<{ markdownOnly: boolean }>({
  init(realm, params) {
    const lost = new Set<string>();
    const tellWriter = () => {
      const detail = `Table cells cannot hold everything you pasted. Not kept: ${[...lost].join(', ')}. The text is still there.`;
      lost.clear();
      window.dispatchEvent(new CustomEvent(TOAST_ERROR, { detail }));
    };

    // Registers only an importer: the document gets a standard table node.
    class TableImportNode extends ParagraphNode {
      override $config() {
        return this.config('conloca-table-import', { extends: ParagraphNode });
      }

      static override importDOM(): DOMConversionMap {
        return {
          table: () => ({
            priority: 4,
            conversion: (element) => {
              if (!(element instanceof HTMLTableElement)) return null;
              const toldAlready = lost.size > 0;
              const node = $createTableNode(readTable(element, realm, lost, params?.markdownOnly ?? false));
              // After the whole paste, whose other tables may lose something too.
              if (lost.size > 0 && !toldAlready) queueMicrotask(tellWriter);
              // Read already: Lexical would import the cells once more and throw that away.
              element.replaceChildren();
              return { node };
            },
          }),
        };
      }
    }
    realm.pub(addLexicalNode$, TableImportNode);
  },
});
