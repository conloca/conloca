import {
  $findMatchingParent,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  COMMAND_PRIORITY_BEFORE_CRITICAL,
  INDENT_CONTENT_COMMAND,
  type LexicalEditor,
} from 'lexical';

/**
 * Refuses an indent (Tab at the start of a block) that reaches any block but a list item with an item above it, which
 * markdown keeps as a list nested under that item. Markdown has no indented paragraph, heading or quote, and nothing
 * to nest the first item of a list under: the editor would show an indent that is never saved or shared, and that an
 * undo of the saved markdown has no step for. Runs before the editor's own indent handlers.
 */
export function registerMarkdownIndent(editor: LexicalEditor): () => void {
  return editor.registerCommand(
    INDENT_CONTENT_COMMAND,
    () => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return false;
      // The blocks Lexical's handler would indent: each selected node's nearest block that can take an indent.
      return selection.getNodes().some((node) => {
        const block = $findMatchingParent(node, (parent) => $isElementNode(parent) && !parent.isInline());
        if (!$isElementNode(block) || !block.canIndent()) return false;
        return block.getType() !== 'listitem' || block.getPreviousSibling() === null;
      });
    },
    COMMAND_PRIORITY_BEFORE_CRITICAL,
  );
}
