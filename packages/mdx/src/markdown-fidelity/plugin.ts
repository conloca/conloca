import { ListNode } from '@lexical/list';
import {
  activeEditor$,
  addExportVisitor$,
  addImportVisitor$,
  addLexicalNode$,
  addMdastExtension$,
  addToMarkdownExtension$,
  realmPlugin,
  rootEditor$,
} from '@mdxeditor/editor';
import { mergeRegister } from 'lexical';
import { bareAddressFromMarkdown, bareAddressHandler } from './bare-address.js';
import { LexicalTextQuoteVisitor } from './block-children.js';
import { deleteHandler, emphasisHandler, highlightHandler, strongHandler } from './format-spaces.js';
import {
  hardBreakFromMarkdown,
  hardBreakHandler,
  LexicalHardBreakVisitor,
  MdastHardBreakVisitor,
  MdastListItemParagraphVisitor,
} from './hard-break.js';
import { registerMarkdownIndent } from './indent.js';
import { LexicalLinkDefinitionVisitor, LinkDefinitionNode } from './LinkDefinitionNode.js';
import { LexicalFormattedLinkVisitor, linkWrappersFromMarkdown, MdastFormattedLinkVisitor } from './link-format.js';
import { MdastDefinitionVisitor, MdastLinkReferenceVisitor, resolveDefinitionsFromMarkdown } from './link-reference.js';
import {
  $liftOrphanItems,
  $startCopiedListAtOne,
  LexicalMarkedListVisitor,
  LexicalSpreadListItemVisitor,
  listItemGapJoin,
  listMarkerFromMarkdown,
  MarkedListImportNode,
  MdastMarkedListVisitor,
  MdastSpreadListItemVisitor,
  markedListHandler,
  registerContinuationClass,
} from './list-markers.js';
import { registerListPaste } from './list-paste.js';
import { LexicalSourceRuleVisitor, MdastSourceRuleVisitor, thematicBreakFromMarkdown } from './thematic-break.js';

/**
 * Keeps markdown constructs the stock editor visitors lose on a no-op round trip, and refuses an indent markdown cannot
 * keep.
 */
export const markdownFidelityPlugin = realmPlugin({
  init(realm) {
    // The editor a key or a paste reaches is the active one: the page's or a component body's, each with its own handlers.
    let unregister: (() => void) | undefined;
    realm.sub(activeEditor$, (editor) => {
      unregister?.();
      unregister = editor ? mergeRegister(registerMarkdownIndent(editor), registerListPaste(editor)) : undefined;
      // Added to the set itself: `registerNodeTransform` would mark a body's lists as edited on the first click in it.
      editor?.getRegisteredNode(ListNode).transforms.add($startCopiedListAtOne).add($liftOrphanItems);
    });
    realm.pubIn({
      [addImportVisitor$]: [
        MdastHardBreakVisitor,
        MdastFormattedLinkVisitor,
        MdastMarkedListVisitor,
        MdastSpreadListItemVisitor,
        MdastListItemParagraphVisitor,
        MdastLinkReferenceVisitor,
        MdastDefinitionVisitor,
        MdastSourceRuleVisitor,
      ],
      [addExportVisitor$]: [
        LexicalHardBreakVisitor,
        LexicalFormattedLinkVisitor,
        LexicalMarkedListVisitor,
        LexicalSpreadListItemVisitor,
        LexicalTextQuoteVisitor,
        LexicalLinkDefinitionVisitor,
        LexicalSourceRuleVisitor,
      ],
      [addLexicalNode$]: [LinkDefinitionNode, MarkedListImportNode],
      [addMdastExtension$]: [
        bareAddressFromMarkdown,
        hardBreakFromMarkdown,
        linkWrappersFromMarkdown,
        listMarkerFromMarkdown,
        resolveDefinitionsFromMarkdown,
        thematicBreakFromMarkdown,
      ],
      [addToMarkdownExtension$]: [
        {
          handlers: {
            break: hardBreakHandler,
            delete: deleteHandler,
            emphasis: emphasisHandler,
            highlight: highlightHandler,
            list: markedListHandler,
            strong: strongHandler,
            text: bareAddressHandler,
          },
          join: [listItemGapJoin],
        },
      ],
    });
  },
  postInit(realm) {
    const editor = realm.getValue(rootEditor$);
    if (editor !== null) registerContinuationClass(editor);
  },
});
