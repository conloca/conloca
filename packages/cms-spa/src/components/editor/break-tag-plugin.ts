import {
  addExportVisitor$,
  addImportVisitor$,
  addLexicalNode$,
  type LexicalExportVisitor,
  type MdastImportVisitor,
  realmPlugin,
} from '@mdxeditor/editor';
import { $create, $getState, $isElementNode, $setState, createState, LineBreakNode } from 'lexical';
import type { MdxJsxTextElement } from 'mdast-util-mdx-jsx';

const attributesState = createState('attributes', {
  parse: (value): MdxJsxTextElement['attributes'] => (Array.isArray(value) ? value : []),
});

/**
 * A `<br />` in a line of text, the only line break a table cell takes. The library holds it as an element with content
 * of its own, so the caret beside it could land inside, where the browser shows no text and the file gets
 * `<br>text</br>`. A line break has no inside.
 */
export class BreakTagNode extends LineBreakNode {
  override $config() {
    return this.config('conloca-break-tag', { extends: LineBreakNode });
  }

  override createDOM(): HTMLElement {
    const dom = super.createDOM();
    for (const attribute of $getState(this, attributesState))
      if (attribute.type === 'mdxJsxAttribute' && typeof attribute.value === 'string')
        dom.setAttribute(attribute.name, attribute.value);
    return dom;
  }
}

export function $createBreakTagNode(attributes: MdxJsxTextElement['attributes'] = []): BreakTagNode {
  return $setState($create(BreakTagNode), attributesState, attributes);
}

const MdastBreakTagVisitor: MdastImportVisitor<MdxJsxTextElement> = {
  testNode: (node) => node.type === 'mdxJsxTextElement' && node.name === 'br' && node.children.length === 0,
  priority: 10,
  visitNode({ mdastNode, lexicalParent }) {
    // The tag is phrasing content, so its Lexical parent is an element (the stock visitor assumes so too).
    if (!$isElementNode(lexicalParent)) throw new Error(`a break tag inside ${lexicalParent.getType()}`);
    lexicalParent.append($createBreakTagNode(mdastNode.attributes));
  },
};

const LexicalBreakTagVisitor: LexicalExportVisitor<BreakTagNode, MdxJsxTextElement> = {
  testLexicalNode: (node) => node instanceof BreakTagNode,
  // Before the visitor of Markdown's own line break, which takes this node too.
  priority: 20,
  visitLexicalNode({ lexicalNode, mdastParent, actions }) {
    const attributes = $getState(lexicalNode, attributesState);
    actions.appendToParent(mdastParent, { type: 'mdxJsxTextElement', name: 'br', attributes, children: [] });
  },
};

/** Holds each `<br />` in a line of text as a line break that is written back as the tag. */
export const breakTagPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addImportVisitor$]: [MdastBreakTagVisitor],
      [addExportVisitor$]: [LexicalBreakTagVisitor],
      [addLexicalNode$]: [BreakTagNode],
    });
  },
});
