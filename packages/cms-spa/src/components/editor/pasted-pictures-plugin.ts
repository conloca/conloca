import { externalHistory$ } from '@conloca/mdx';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $isImageNode,
  addComposerChild$,
  addNestedEditorChild$,
  addTableCellEditorChild$,
  imageUploadHandler$,
  type MdastJsx,
  markdown$,
  type Realm,
  realmPlugin,
  rootEditor$,
  useRealm,
} from '@mdxeditor/editor';
import {
  $addUpdateTag,
  $getRoot,
  $isElementNode,
  $isParagraphNode,
  COMMAND_PRIORITY_CRITICAL,
  getNearestEditorFromDOMNode,
  HISTORIC_TAG,
  type LexicalEditor,
  type LexicalNode,
  SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
  SKIP_DOM_SELECTION_TAG,
} from 'lexical';
import type { Table } from 'mdast';
import { useEffect, useLayoutEffect } from 'react';
import { writeCell } from '../../live/markdown-live-plugin.js';
import {
  holdsSettledPicture,
  onPictureSettled,
  placedText,
  settledPicture,
  uploadPastedPicture,
} from '../../live/pasted-pictures.js';

/** Image data inside a component's or a table's content, up to what ends it there. */
const IMAGE_DATA = /data:image\/[^"'\\\s)]+/gi;

/** A component or a table: its content is MDAST, not Lexical nodes. */
export function holdsMdast(node: LexicalNode): node is LexicalNode & { getMdastNode(): MdastJsx | Table } {
  return node.getType() === 'jsx' || node.getType() === 'table';
}

/** Gives every picture under `node` that is image data the address `addressOf` answers for it. */
function $takeDataOut(node: LexicalNode, addressOf: (data: string, alt: string) => string): void {
  if ($isImageNode(node)) {
    const src = node.getSrc();
    if (!/^data:/i.test(src)) return;
    // On one line: the empty line in the description Word writes itself would end the picture's paragraph in Markdown.
    const alt = node.getAltText().replace(/\s+/g, ' ').trim();
    node.setAltText(alt);
    node.setSrc(addressOf(src, alt));
  } else if ($isElementNode(node)) {
    for (const child of node.getChildren()) $takeDataOut(child, addressOf);
  } else if (holdsMdast(node)) {
    const content = node.getMdastNode();
    const taken = JSON.stringify(content).replace(IMAGE_DATA, (data) => addressOf(data, ''));
    Object.assign(content, JSON.parse(taken));
  }
}

/**
 * Pictures pasted as image data, in the document, a component's body or a table cell: each gets a temporary address
 * before anything is inserted, and so before the document's text, a teammate or a draft can hold the data.
 */
function PastedPictures() {
  const [editor] = useLexicalComposerContext();
  const realm = useRealm();
  useLayoutEffect(
    () =>
      editor.registerCommand(
        SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
        ({ nodes }, from) => {
          const upload = realm.getValue(imageUploadHandler$);
          // A paste into an editor inside this one passes here too; its nodes are that editor's.
          if (from !== editor || !upload) return false;
          let number = 0;
          for (const node of nodes) $takeDataOut(node, (data, alt) => uploadPastedPicture(data, alt, ++number, upload));
          return false;
        },
        COMMAND_PRIORITY_CRITICAL,
      ),
    [editor, realm],
  );
  return null;
}

/** `content` with its settled pictures in place and its failed ones out; null when it holds neither. */
function placedMdast(content: MdastJsx | Table): MdastJsx | Table | null {
  if (!holdsSettledPicture(JSON.stringify(content))) return null;
  return JSON.parse(
    JSON.stringify(content, (_key, value) => {
      if (Array.isArray(value))
        return value.filter((child) => !(child?.type === 'image' && settledPicture(child.url) === null));
      return typeof value === 'string' ? placedText(value) : value;
    }),
  );
}

/** Puts the settled pictures under `node` in place; answers whether there were any. */
function $placeUnder(node: LexicalNode): boolean {
  if ($isImageNode(node)) {
    const ref = settledPicture(node.getSrc());
    if (ref === undefined) return false;
    if (ref !== null) {
      node.setSrc(ref);
      return true;
    }
    const around = node.getParent();
    node.remove();
    if ($isParagraphNode(around) && around.isEmpty() && around.getParentOrThrow().getChildrenSize() > 1)
      around.remove();
    return true;
  }
  // Every child, not up to the first that had one.
  if ($isElementNode(node)) return node.getChildren().filter($placeUnder).length > 0;
  const placed = holdsMdast(node) ? placedMdast(node.getMdastNode()) : null;
  if (!placed || !holdsMdast(node)) return false;
  const writable = node.getWritable();
  if (holdsMdast(writable)) Object.assign(writable.getMdastNode(), placed);
  return true;
}

/**
 * Outside the history, whose steps keep the temporary address: undo of the paste takes the picture out with the text,
 * and a step that shows the address again has the picture put in place again.
 */
function placeIn(editor: LexicalEditor): boolean {
  let placed = false;
  editor.update(
    () => {
      placed = $placeUnder($getRoot());
    },
    { discrete: true, tag: [HISTORIC_TAG, SKIP_DOM_SELECTION_TAG] },
  );
  return placed;
}

/** Puts the settled pictures of the whole document in place. */
function placePictures(realm: Realm): void {
  const root = realm.getValue(rootEditor$);
  const element = root?.getRootElement();
  // A shared text gets its pictures itself (`followPastedPictures`), and the editor shows it.
  if (!root || !element || realm.getValue(externalHistory$) !== null) return;
  // Innermost first: a body or a cell writes its text into the editor around it.
  const inside = element.querySelectorAll('[data-lexical-editor="true"]');
  for (let index = inside.length - 1; index >= 0; index--) {
    const nested = getNearestEditorFromDOMNode(inside[index]);
    const around = getNearestEditorFromDOMNode(inside[index].parentElement);
    if (!nested || !around || !placeIn(nested)) continue;
    around.update(
      () => {
        $addUpdateTag(HISTORIC_TAG);
        writeCell(nested);
      },
      { discrete: true },
    );
  }
  placeIn(root);
}

/** Places pictures as their uploads end, and when undo, redo or a paste brings a temporary address back. */
function PlacePictures() {
  const realm = useRealm();
  useEffect(() => {
    const place = () => placePictures(realm);
    const stopSettled = onPictureSettled(place);
    // Not in the update that wrote the text: it ends first.
    const stopMarkdown = realm.sub(markdown$, (markdown) => {
      if (holdsSettledPicture(markdown)) queueMicrotask(place);
    });
    return () => {
      stopSettled();
      stopMarkdown();
    };
  }, [realm]);
  return null;
}

export const pastedPicturesPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addComposerChild$]: [PastedPictures, PlacePictures],
      [addNestedEditorChild$]: PastedPictures,
      [addTableCellEditorChild$]: PastedPictures,
    });
  },
});
