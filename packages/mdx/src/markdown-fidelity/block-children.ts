import { $isQuoteNode, type QuoteNode } from '@lexical/rich-text';
import type { LexicalExportVisitor } from '@mdxeditor/editor';
import { $isDecoratorNode, $isElementNode, $isLineBreakNode, $isTextNode, type LexicalNode } from 'lexical';
import type * as Mdast from 'mdast';

type Holder = Mdast.Blockquote | Mdast.ListItem;
type Actions = Parameters<NonNullable<LexicalExportVisitor<LexicalNode, Holder>['visitLexicalNode']>>[0]['actions'];

/**
 * Writes `children` into `holder`, which holds blocks in markdown and bare text in the editor: each run of text becomes
 * one paragraph. Written straight into `holder`, every piece of a formatted line would be a block of its own.
 */
export function $visitBlockChildren(children: LexicalNode[], holder: Holder, actions: Actions): void {
  let paragraph: Mdast.Paragraph | null = null;
  for (const child of children) {
    const isInline =
      $isTextNode(child) ||
      $isLineBreakNode(child) ||
      (child.isInline() && ($isElementNode(child) || $isDecoratorNode(child)));
    if (isInline) {
      if (paragraph === null) {
        paragraph = { type: 'paragraph', children: [] };
        holder.children.push(paragraph);
      }
      actions.visit(child, paragraph);
    } else {
      paragraph = null;
      actions.visit(child, holder);
    }
  }
}

/** The stock quote visitor, plus the text a quote made in the editor (`> ` typed before a line) holds itself. */
export const LexicalTextQuoteVisitor: LexicalExportVisitor<QuoteNode, Mdast.Blockquote> = {
  testLexicalNode: $isQuoteNode,
  priority: 10,
  visitLexicalNode({ lexicalNode, mdastParent, actions }) {
    const quote: Mdast.Blockquote = { type: 'blockquote', children: [] };
    actions.appendToParent(mdastParent, quote);
    $visitBlockChildren(lexicalNode.getChildren(), quote, actions);
  },
};
