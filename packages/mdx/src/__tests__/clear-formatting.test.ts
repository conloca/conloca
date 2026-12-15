import { expect, test } from 'bun:test';
import { $createLinkNode, LinkNode } from '@lexical/link';
import { $createListItemNode, $createListNode, ListItemNode, ListNode } from '@lexical/list';
import { $createGenericHTMLNode, GenericHTMLNode } from '@mdxeditor/editor';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  createEditor,
  type TextNode,
} from 'lexical';
import { $clearFormatting } from '../clear-formatting.js';

function html(tag: 'strong' | 'em' | 'a', attributes: Parameters<typeof $createGenericHTMLNode>[2] = []) {
  return $createGenericHTMLNode(tag, 'mdxJsxTextElement', attributes);
}

function onError(error: Error): never {
  throw error;
}

test('clears only the backwards selection, retaining its link, block alignment and surrounding formatting', () => {
  const editor = createEditor({ nodes: [LinkNode], onError });
  editor.update(
    () => {
      const block = $createParagraphNode().setFormat('center');
      const link = $createLinkNode('/guide');
      const text = $createTextNode('before middle after').toggleFormat('bold').toggleFormat('highlight');
      $getRoot().append(block.append(link.append(text)));
      const format = text.getFormat();
      text.select(13, 7);
      $clearFormatting();
      expect(link.getChildren<TextNode>().map((node) => [node.getTextContent(), node.getFormat()])).toEqual([
        ['before ', format],
        ['middle', 0],
        [' after', format],
      ]);
      expect(link.getURL()).toBe('/guide');
      expect(block.getFormatType()).toBe('center');
    },
    { discrete: true },
  );
});

test('clears nested HTML marks only inside the selected part of an attributed link', () => {
  const editor = createEditor({ nodes: [GenericHTMLNode], onError });
  editor.update(
    () => {
      const block = $createParagraphNode();
      const attributes = [{ type: 'mdxJsxAttribute' as const, name: 'href', value: '/guide' }];
      const link = html('a', attributes);
      const text = $createTextNode('before middle after');
      const marked = html('strong', [{ type: 'mdxJsxAttribute', name: 'id', value: 'note' }]);
      $getRoot().append(block.append(marked.append(html('strong').append(link.append(html('em').append(text))))));
      text.select(13, 7);

      $clearFormatting();

      expect(block.getFirstChild()).toBe(marked);
      expect(marked.getAttributes()[0]?.value).toBe('note');
      expect(marked.getChildren()).toEqual([link]);
      expect(link.getAttributes()).toEqual(attributes);
      expect(link.getChildren().map((node) => node.getTextContent())).toEqual(['before ', 'middle', ' after']);
      expect(link.getChildAtIndex(1)?.getType()).toBe('text');
      for (const index of [0, 2]) {
        const outer = link.getChildAtIndex<GenericHTMLNode>(index);
        const inner = outer?.getFirstChild<GenericHTMLNode>();
        expect(new Set([outer?.getTag(), inner?.getTag()])).toEqual(new Set(['em', 'strong']));
      }
      const selection = $getSelection();
      expect($isRangeSelection(selection) && selection.isBackward() && selection.getTextContent()).toBe('middle');
    },
    { discrete: true },
  );
});

test('clearing across list items preserves the list and a collapsed caret leaves its word alone', () => {
  const editor = createEditor({ nodes: [ListNode, ListItemNode], onError });
  editor.update(
    () => {
      const list = $createListNode('number');
      const first = $createListItemNode();
      const last = $createListItemNode();
      const left = $createTextNode('One').toggleFormat('italic');
      const right = $createTextNode('Two').toggleFormat('code');
      $getRoot().append(list.append(first.append(left), last.append(right)));

      left.select(1, 1);
      $clearFormatting();
      expect(left.hasFormat('italic')).toBe(true);

      const selection = left.select(1, 1);
      selection.focus.set(right.getKey(), 2, 'text');
      $clearFormatting();
      expect(list.getListType()).toBe('number');
      expect(list.getChildren()).toEqual([first, last]);
      expect(first.getChildren<TextNode>().map((node) => [node.getTextContent(), node.hasFormat('italic')])).toEqual([
        ['O', true],
        ['ne', false],
      ]);
      expect(last.getChildren<TextNode>().map((node) => [node.getTextContent(), node.hasFormat('code')])).toEqual([
        ['Tw', false],
        ['o', true],
      ]);
    },
    { discrete: true },
  );
});
