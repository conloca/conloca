import { addLexicalNode$, realmPlugin } from '@mdxeditor/editor';
import { $isTextNode, type DOMConversionMap, isInlineDomNode, type LexicalNode, TextNode } from 'lexical';

// Lexical replaces repeated tags' formatters and adds marks across different tags without clearing resets.
class InlineStyleImportNode extends TextNode {
  override $config() {
    return this.config('conloca-inline-style-import', { extends: TextNode });
  }

  static override importDOM(): DOMConversionMap {
    const text = TextNode.importDOM()?.['#text'];
    return {
      '#text': (element) => {
        let bold: boolean | undefined;
        let italic: boolean | undefined;
        let parent = element.parentElement;
        while (parent && isInlineDomNode(parent) && (bold === undefined || italic === undefined)) {
          const { fontWeight, fontStyle } = parent.style;
          const tag = parent.nodeName;
          if (bold === undefined) {
            // The nearest explicit weight decides, as the reader saw it: 600 and up is bold.
            // shortcut: `lighter` is ignored, so it can stay bold; compute the inherited weight if pastes use it.
            if (fontWeight === 'bold' || fontWeight === 'bolder' || Number(fontWeight) >= 600) bold = true;
            else if (fontWeight === 'normal' || (fontWeight && Number(fontWeight) < 600)) bold = false;
            else if (tag === 'STRONG' || tag === 'B') bold = true;
          }
          if (fontStyle === 'normal') italic ??= false;
          if (fontStyle === 'italic' || tag === 'EM' || tag === 'I') italic ??= true;
          parent = parent.parentElement;
        }
        if (bold === undefined && italic === undefined) return null;

        const importer = text?.(element);
        if (!importer) return null;
        function apply(node: LexicalNode) {
          if (!$isTextNode(node)) return;
          if (bold !== undefined && node.hasFormat('bold') !== bold) node.toggleFormat('bold');
          if (italic !== undefined && node.hasFormat('italic') !== italic) node.toggleFormat('italic');
        }

        return {
          priority: 1,
          conversion: () => {
            const output = importer.conversion(element);
            const node = output?.node;
            if (!node) return output;
            // Run after ancestor formatters, including for preformatted text split into several nodes.
            output.after = (children) => {
              if (Array.isArray(node)) node.forEach(apply);
              else apply(node);
              return children;
            };
            return output;
          },
        };
      },
    };
  }
}

export const inlineStylePlugin = realmPlugin({
  init(realm) {
    realm.pub(addLexicalNode$, InlineStyleImportNode);
  },
});
