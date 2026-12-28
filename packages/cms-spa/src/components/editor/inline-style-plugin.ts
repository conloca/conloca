import { addLexicalNode$, realmPlugin } from '@mdxeditor/editor';
import {
  $isTextNode,
  type DOMConversionMap,
  isInlineDomNode,
  type LexicalNode,
  type TextFormatType,
  TextNode,
} from 'lexical';
import { KEPT_LINK } from './word-paste-plugin.js';

/** The nearest explicit weight decides, as the reader saw it: 600 and up is bold. */
function boldOf(element: HTMLElement): boolean | undefined {
  const { fontWeight } = element.style;
  // shortcut: `lighter` is ignored, so it can stay bold; compute the inherited weight if pastes use it.
  if (fontWeight === 'bold' || fontWeight === 'bolder' || Number(fontWeight) >= 600) return true;
  if (fontWeight === 'normal' || (fontWeight && Number(fontWeight) < 600)) return false;
  if (element.nodeName === 'STRONG' || element.nodeName === 'B') return true;
  return undefined;
}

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
        let underline: boolean | undefined;
        let strikethrough: true | undefined;
        let script: 'subscript' | 'superscript' | undefined;
        let parent = element.parentElement;
        for (; parent && isInlineDomNode(parent); parent = parent.parentElement) {
          const { fontStyle, textDecoration, verticalAlign } = parent.style;
          const tag = parent.nodeName;
          bold ??= boldOf(parent);
          if (fontStyle === 'normal') italic ??= false;
          if (fontStyle === 'italic' || tag === 'EM' || tag === 'I') italic ??= true;
          const lines = textDecoration.split(' ');
          if (lines.includes('underline')) underline = true;
          if (lines.includes('line-through')) strikethrough = true;
          if (verticalAlign === 'super' || tag === 'SUP') script ??= 'superscript';
          if (verticalAlign === 'sub' || tag === 'SUB') script ??= 'subscript';
        }
        // A pasted cell is the import root, not an inline ancestor. Its lines can reset its weight.
        const cell = bold === undefined && parent?.closest('td, th');
        if (cell) {
          for (; parent; parent = parent.parentElement) {
            bold = boldOf(parent);
            if (bold !== undefined || parent === cell) break;
          }
        }
        // A link's own underline is no formatting, and goes with a link that is not kept.
        const link = element.parentElement?.closest('a[href]');
        if (link) underline = link.matches(KEPT_LINK) ? undefined : false;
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
