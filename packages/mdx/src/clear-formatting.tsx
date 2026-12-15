import { X01Icon } from '@conloca/ui';
import {
  $isGenericHTMLNode,
  activeEditor$,
  ButtonWithTooltip,
  currentSelection$,
  type GenericHTMLNode,
  readOnly$,
  useCellValues,
} from '@mdxeditor/editor';
import {
  $copyNode,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  type ElementNode,
  HISTORY_PUSH_TAG,
} from 'lexical';

const formattingTags = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'mark', 'sub', 'sup', 'small']);

function retainUnselectedFormatting(parent: ElementNode, mark: GenericHTMLNode, selected: Set<string>) {
  let run: GenericHTMLNode | null = null;
  for (const child of parent.getChildren()) {
    if (selected.has(child.getKey())) {
      run = null;
      if ($isElementNode(child)) retainUnselectedFormatting(child, mark, selected);
    } else {
      if (!run) {
        run = $copyNode(mark);
        child.insertBefore(run);
      }
      run.append(child);
    }
  }
}

export function $clearFormatting() {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return;
  // extract() splits text at the selection boundaries without unwrapping its ancestors.
  const selected = new Set<string>();
  const wrappers: GenericHTMLNode[] = [];
  for (const node of selection.extract()) {
    if ($isElementNode(node)) continue;
    if ($isTextNode(node)) node.setFormat(0).setStyle('');
    selected.add(node.getKey());
    for (let parent = node.getParent(); parent && !selected.has(parent.getKey()); parent = parent.getParent()) {
      selected.add(parent.getKey());
      if (
        $isGenericHTMLNode(parent) &&
        parent.isInline() &&
        parent.getAttributes().length === 0 &&
        formattingTags.has(parent.getTag())
      ) {
        wrappers.push(parent);
      }
    }
  }
  for (const mark of wrappers) {
    // Move the mark, not the link or other attributed ancestor spanning the selection.
    retainUnselectedFormatting(mark, mark, selected);
    for (const child of mark.getChildren()) mark.insertBefore(child);
    mark.remove();
  }
  selection.setFormat(0);
  selection.setStyle('');
}

export function ClearFormatting() {
  const [editor, selection, readOnly] = useCellValues(activeEditor$, currentSelection$, readOnly$);
  return (
    <ButtonWithTooltip
      title="Clear formatting"
      disabled={readOnly || !selection || selection.isCollapsed()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => editor?.update($clearFormatting, { tag: HISTORY_PUSH_TAG })}
    >
      <X01Icon size={16} aria-hidden />
    </ButtonWithTooltip>
  );
}
