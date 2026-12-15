import { $createHeadingNode, $isHeadingNode, type HeadingNode } from '@lexical/rich-text';
import {
  activeEditor$,
  addExportVisitor$,
  addImportVisitor$,
  Cell,
  createActiveEditorSubscription$,
  GenericJsxEditor,
  jsxComponentDescriptors$,
  type LexicalExportVisitor,
  type MdastImportVisitor,
  realmPlugin,
  rootEditor$,
  Select,
  useCellValues,
} from '@mdxeditor/editor';
import {
  $createParagraphNode,
  $getNearestNodeFromDOMNode,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isRootNode,
  type LexicalNode,
  type ParagraphNode,
  type PointType,
} from 'lexical';
import type * as Mdast from 'mdast';

type Align = 'left' | 'center' | 'right' | 'justify';
type Block = ParagraphNode | HeadingNode;
type Wrapper = Extract<Mdast.RootContent, { type: 'mdxJsxFlowElement' }>;

const isAlign = (value: unknown): value is Align =>
  value === 'left' || value === 'center' || value === 'right' || value === 'justify';
const $isBlock = (node: LexicalNode | null): node is Block => $isParagraphNode(node) || $isHeadingNode(node);

/** Recognize only the wrapper this editor writes. Never discard another div's attributes or children. */
function alignmentOf(node: Mdast.Nodes): Align | null {
  if (node.type !== 'mdxJsxFlowElement' || node.name !== 'div' || node.attributes.length !== 1) return null;
  const attr = node.attributes[0];
  if (attr?.type !== 'mdxJsxAttribute' || attr.name !== 'align' || !isAlign(attr.value)) return null;
  const [block] = node.children;
  return node.children.length === 0 ||
    (node.children.length === 1 && (block?.type === 'paragraph' || block?.type === 'heading'))
    ? attr.value
    : null;
}

const importAlignment: MdastImportVisitor<Wrapper> = {
  priority: 20,
  testNode: (node) => alignmentOf(node) !== null,
  visitNode({ mdastNode, lexicalParent, actions }) {
    const [child] = mdastNode.children;
    const block = child?.type === 'heading' ? $createHeadingNode(`h${child.depth}`) : $createParagraphNode();
    block.setFormat(alignmentOf(mdastNode) ?? '');
    // insertMarkdown supplies an append-only insertion point instead of a real ElementNode.
    if (!('append' in lexicalParent) || typeof lexicalParent.append !== 'function')
      throw new Error('Invalid block parent');
    lexicalParent.append(block);
    if (child?.type === 'paragraph' || child?.type === 'heading') actions.visitChildren(child, block);
  },
};

const exportAlignment: LexicalExportVisitor<Block, Wrapper> = {
  priority: 20,
  testLexicalNode: (node): node is Block => $isBlock(node) && isAlign(node.getFormatType()),
  visitLexicalNode({ lexicalNode, mdastParent, actions }) {
    // Keep the ordinary Markdown visitors, including heading levels, inline marks and link definitions.
    actions.nextVisitor();
    const index = mdastParent.children.length - 1;
    const block = mdastParent.children[index];
    if (block?.type !== 'paragraph' && block?.type !== 'heading') return;
    mdastParent.children[index] = {
      type: 'mdxJsxFlowElement',
      name: 'div',
      attributes: [{ type: 'mdxJsxAttribute', name: 'align', value: lexicalNode.getFormatType() }],
      children: [block],
    };
  },
};

/** Half-open range: ending at the first character of a block doesn't format that block, in either direction. */
function $afterEnd(point: PointType): LexicalNode | null {
  let node = point.getNode();
  if ($isRootNode(node)) return node.getChildAtIndex(point.offset);
  const block = node.getTopLevelElement();
  if (point.offset === 0 && block) {
    while (!node.is(block) && !node.getPreviousSibling()) node = node.getParentOrThrow();
    if (node.is(block)) return block;
  }
  return block?.getNextSibling() ?? null;
}

function $forSelectedBlocks(visit: (block: Block) => void) {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return;
  const backward = selection.isBackward();
  const start = backward ? selection.focus : selection.anchor;
  const node = start.getNode();
  const first = $isRootNode(node) ? node.getChildAtIndex(start.offset) : node.getTopLevelElement();
  const stop = selection.isCollapsed()
    ? first?.getNextSibling()
    : $afterEnd(backward ? selection.anchor : selection.focus);
  for (let block = first; block && !block.is(stop); block = block.getNextSibling()) {
    if ($isBlock(block)) visit(block);
  }
}

const selectionAlignment$ = Cell<Align | 'default' | 'mixed' | null>(null);

export const alignmentPlugin = realmPlugin({
  init(realm) {
    realm.pub(addImportVisitor$, importAlignment);
    realm.pub(addExportVisitor$, exportAlignment);
    realm.pub(createActiveEditorSubscription$, (editor) => {
      const element = editor.getRootElement();
      // oxlint-disable-next-line eslint/no-underscore-dangle -- Lexical exposes a nested editor's parent only here.
      const parent = editor._parentEditor;
      const container = element?.parentElement;
      // Only real block bodies publish their paragraphs. Inline and table editors unwrap a synthetic paragraph.
      const supported =
        editor === realm.getValue(rootEditor$) ||
        element?.hasAttribute('data-conloca-block-body') ||
        (parent &&
          container &&
          parent.read(() => {
            const node = $getNearestNodeFromDOMNode(container);
            if (node?.getType() !== 'jsx' || !('getMdastNode' in node) || typeof node.getMdastNode !== 'function')
              return false;
            const mdast: { type: string; name?: string } = node.getMdastNode();
            if (mdast.type !== 'mdxJsxFlowElement') return false;
            const descriptors = realm.getValue(jsxComponentDescriptors$);
            const descriptor =
              descriptors.find((d) => d.name === mdast.name) ?? descriptors.find((d) => d.name === '*');
            return descriptor?.Editor === GenericJsxEditor;
          }));
      if (!supported) {
        realm.pub(selectionAlignment$, null);
        return () => {};
      }
      const update = () =>
        editor.getEditorState().read(() => {
          let current: Align | 'default' | 'mixed' | null = null;
          $forSelectedBlocks((block) => {
            const format = block.getFormatType();
            const value = isAlign(format) ? format : 'default';
            current = current === null || current === value ? value : 'mixed';
          });
          realm.pub(selectionAlignment$, current);
        });
      update();
      return editor.registerUpdateListener(update);
    });
  },
});

const items: { value: Align | 'default'; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
  { value: 'justify', label: 'Justify' },
];

export function AlignmentSelect() {
  const [active, value] = useCellValues(activeEditor$, selectionAlignment$);
  return (
    <Select
      value={value === 'mixed' || value === null ? '' : value}
      placeholder={value === 'mixed' ? 'Mixed alignment' : 'Text alignment'}
      triggerTitle="Text alignment"
      items={items}
      disabled={value === null}
      onChange={(align) => {
        if (value !== null && active?.isEditable() && (align === 'default' || isAlign(align))) {
          active.update(() => $forSelectedBlocks((block) => block.setFormat(align === 'default' ? '' : align)));
        }
      }}
    />
  );
}
