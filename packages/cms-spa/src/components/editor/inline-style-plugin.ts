import { addLexicalNode$, realmPlugin } from '@mdxeditor/editor';
import {
  $isTextNode,
  type DOMConversionMap,
  isInlineDomNode,
  type LexicalNode,
  type TextFormatType,
  TextNode,
} from 'lexical';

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
        // Unlike weight and style, a line or a raised position on the outside cannot be reset further in.
        let underline: true | undefined;
        let strikethrough: true | undefined;
        let script: 'subscript' | 'superscript' | undefined;
        for (let parent = element.parentElement; parent && isInlineDomNode(parent); parent = parent.parentElement) {
          const { fontWeight, fontStyle, textDecoration, verticalAlign } = parent.style;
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
          const lines = textDecoration.split(' ');
          if (lines.includes('underline')) underline = true;
          if (lines.includes('line-through')) strikethrough = true;
          if (verticalAlign === 'super' || tag === 'SUP') script ??= 'superscript';
          if (verticalAlign === 'sub' || tag === 'SUB') script ??= 'subscript';
        }
        // A link's own underline is no formatting.
        if (element.parentElement?.closest('a')) underline = undefined;
        const formats: [TextFormatType, boolean | undefined][] = [
          ['bold', bold],
          ['italic', italic],
          ['underline', underline],
          ['strikethrough', strikethrough],
        ];
        if (script) formats.push([script, true]);
        if (formats.every(([, on]) => on === undefined)) return null;

        const importer = text?.(element);
        if (!importer) return null;
        function apply(node: LexicalNode) {
          if (!$isTextNode(node)) return;
          for (const [format, on] of formats) {
            if (on !== undefined && node.hasFormat(format) !== on) node.toggleFormat(format);
          }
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
