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
  LexicalMarkedListVisitor,
  LexicalSpreadListItemVisitor,
  listItemGapJoin,
  listMarkerFromMarkdown,
  MdastMarkedListVisitor,
  MdastSpreadListItemVisitor,
  markedListHandler,
  registerContinuationClass,
} from './list-markers.js';
import { LexicalSourceRuleVisitor, MdastSourceRuleVisitor, thematicBreakFromMarkdown } from './thematic-break.js';

/**
 * Keeps markdown constructs the stock editor visitors lose on a no-op round trip, and refuses an indent markdown cannot
 * keep.
 */
export const markdownFidelityPlugin = realmPlugin({
  init(realm) {
    // The editor a key reaches is the active one: the page's or a component body's, each with its own indent handler.
    let unregisterIndent: (() => void) | undefined;
    realm.sub(activeEditor$, (editor) => {
      unregisterIndent?.();
      unregisterIndent = editor ? registerMarkdownIndent(editor) : undefined;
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
        LexicalLinkDefinitionVisitor,
        LexicalSourceRuleVisitor,
      ],
      [addLexicalNode$]: [LinkDefinitionNode],
      [addMdastExtension$]: [
        hardBreakFromMarkdown,
        linkWrappersFromMarkdown,
        listMarkerFromMarkdown,
        resolveDefinitionsFromMarkdown,
        thematicBreakFromMarkdown,
      ],
      [addToMarkdownExtension$]: [
        { handlers: { break: hardBreakHandler, list: markedListHandler }, join: [listItemGapJoin] },
      ],
    });
  },
  postInit(realm) {
    const editor = realm.getValue(rootEditor$);
    if (editor !== null) registerContinuationClass(editor);
  },
});
