import { $createHeadingNode } from '@lexical/rich-text';
import { addLexicalNode$, realmPlugin } from '@mdxeditor/editor';
import { type DOMConversionMap, ParagraphNode } from 'lexical';

// Word web copies headings as paragraphs. Register only an importer; the document gets a standard heading node.
class WordHeadingImportNode extends ParagraphNode {
  override $config() {
    return this.config('conloca-word-heading-import', { extends: ParagraphNode });
  }

  static override importDOM(): DOMConversionMap {
    return {
      p: (element) => {
        if (element.getAttribute('role') !== 'heading') return null;
        const level = element.getAttribute('aria-level');
        const tag = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const).find((candidate) => candidate === `h${level}`);
        return tag ? { conversion: () => ({ node: $createHeadingNode(tag) }), priority: 1 } : null;
      },
    };
  }
}

export const wordHeadingPlugin = realmPlugin({
  init(realm) {
    realm.pub(addLexicalNode$, WordHeadingImportNode);
  },
});
