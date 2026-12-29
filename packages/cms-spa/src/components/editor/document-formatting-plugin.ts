import { isFragmentComponentName } from '@conloca/mdx/vocabulary';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $isGenericHTMLNode,
  $isImageNode,
  addComposerChild$,
  addNestedEditorChild$,
  addTableCellEditorChild$,
  realmPlugin,
} from '@mdxeditor/editor';
import {
  $createLineBreakNode,
  $isElementNode,
  $isParagraphNode,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  FORMAT_TEXT_COMMAND,
  type LexicalNode,
  mergeRegister,
  SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
} from 'lexical';
import type { Nodes } from 'mdast';
import type { MdxJsxFlowElement, MdxJsxTextElement } from 'mdast-util-mdx-jsx';
import { useLayoutEffect } from 'react';
import { BreakTagNode } from './break-tag-plugin.js';
import { tellNotKept } from './paste-losses.js';
import { holdsMdast } from './pasted-pictures-plugin.js';

/** The marks Markdown has no signs for, written as HTML tags, and what the writer calls them. */
const HTML_MARKS = [
  ['underline', 'u', 'underlined text'],
  ['subscript', 'sub', 'lowered text'],
  ['superscript', 'sup', 'raised text'],
] as const;

type Tag = MdxJsxFlowElement | MdxJsxTextElement;

/** `node`: any entry of a list in the content; a table's list of alignments holds nulls. */
function isHtmlTag(node: Nodes | null): node is Tag {
  if (node?.type !== 'mdxJsxFlowElement' && node?.type !== 'mdxJsxTextElement') return false;
  return node.name !== null && !isFragmentComponentName(node.name);
}

/** What stands for an HTML tag inside a component or a table copied from another text of the site. */
function withoutTag(tag: Tag, lost: Set<string>): unknown[] {
  const attribute = (name: string) => tag.attributes.find((one) => 'name' in one && one.name === name)?.value;
  if (tag.name === 'br') {
    lost.add('line breaks');
    return [{ type: 'text', value: ' ' }];
  }
  if (tag.name === 'img') {
    lost.add('picture sizes');
    return [{ type: 'image', url: attribute('src'), alt: attribute('alt') }];
  }
  const mark = HTML_MARKS.find(([, name]) => name === tag.name);
  lost.add(mark ? mark[2] : attribute('align') ? 'alignment' : 'other formatting');
  return tag.children;
}

/** `nodes` as Markdown can hold them, every word kept; adds what the writer loses to `lost`. */
export function $asMarkdown(nodes: LexicalNode[], lost: Set<string>): LexicalNode[] {
  return nodes.flatMap((node) => {
    if ($isTextNode(node)) {
      for (const [mark, , words] of HTML_MARKS) {
        if (!node.hasFormat(mark)) continue;
        node.toggleFormat(mark);
        // A link's own underline is no formatting.
        if (mark !== 'underline' || node.getParent()?.getType() !== 'link') lost.add(words);
      }
    } else if ($isImageNode(node)) {
      // Word's desktop app names a file on the writer's computer, which the browser cannot read.
      if (/^file:/i.test(node.getSrc())) {
        lost.add('pictures missing from the clipboard');
        return [];
      }
      if (node.getWidth() !== 'inherit' || node.getHeight() !== 'inherit') {
        node.setWidthAndHeight('inherit', 'inherit');
        lost.add('picture sizes');
      }
    } else if (holdsMdast(node)) {
      const content = node.getMdastNode();
      const kept = JSON.parse(JSON.stringify(content), (_key, value) =>
        Array.isArray(value) ? value.flatMap((child) => (isHtmlTag(child) ? withoutTag(child, lost) : [child])) : value,
      );
      Object.assign(content, kept);
    } else if (node instanceof BreakTagNode) {
      return [$createLineBreakNode()];
    } else if ($isElementNode(node)) {
      const align = node.getFormatType();
      if (align) node.setFormat('');
      // Text starts at the left without it.
      if (align && align !== 'left' && align !== 'start') lost.add('alignment');
      const children = node.getChildren();
      const kept = $asMarkdown(children, lost);
      if ($isGenericHTMLNode(node)) {
        if (node.getTag() === 'br') return [$createLineBreakNode()];
        lost.add('other formatting');
        return kept;
      }
      // All it held was a picture that is gone. A link takes itself out once it is empty, unseen by the count below.
      if (children.length > 0 && kept.length === 0 && ($isParagraphNode(node) || !node.canBeEmpty())) return [];
      if (kept.length !== children.length || kept.some((child, at) => child !== children[at]))
        node.splice(0, children.length, kept);
    }
    return [node];
  });
}

function DocumentFormatting() {
  const [editor] = useLexicalComposerContext();
  useLayoutEffect(
    () =>
      mergeRegister(
        editor.registerCommand(
          SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
          ({ nodes }, from) => {
            // A paste into an editor inside this one passes here too; its nodes are that editor's.
            if (from !== editor) return false;
            const lost = new Set<string>();
            nodes.splice(0, nodes.length, ...$asMarkdown(nodes, lost));
            if (lost.size > 0) tellNotKept(lost, 'This page');
            return false;
          },
          COMMAND_PRIORITY_CRITICAL,
        ),
        // The toolbar has no button for these marks here; the shortcut for underlined text does nothing.
        editor.registerCommand(
          FORMAT_TEXT_COMMAND,
          (format) => HTML_MARKS.some(([mark]) => mark === format),
          COMMAND_PRIORITY_CRITICAL,
        ),
      ),
    [editor],
  );
  return null;
}

/**
 * Keeps out of a document page the formatting it refuses, which would keep the whole text from being saved: a paste
 * leaves it out and tells the writer, a shortcut does nothing. What is typed in the Source view is refused with its
 * reason instead.
 */
export const documentFormattingPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addComposerChild$]: DocumentFormatting,
      [addNestedEditorChild$]: DocumentFormatting,
      [addTableCellEditorChild$]: DocumentFormatting,
    });
  },
});
