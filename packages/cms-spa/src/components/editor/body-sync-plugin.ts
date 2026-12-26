import { externalHistory$, trackDraft$ } from '@conloca/mdx';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  addComposerChild$,
  addNestedEditorChild$,
  addTableCellEditorChild$,
  editorRootElementRef$,
  linkDialogState$,
  NESTED_EDITOR_UPDATED_COMMAND,
  realmPlugin,
  useNestedEditorContext,
  useRealm,
} from '@mdxeditor/editor';
import {
  $addUpdateTag,
  COMMAND_PRIORITY_CRITICAL,
  getNearestEditorFromDOMNode,
  HISTORIC_TAG,
  HISTORY_MERGE_TAG,
} from 'lexical';
import { useEffect } from 'react';
import { writeCell } from '../../live/markdown-live-plugin.js';
import { trackDraft } from '../../selected-block.js';

/**
 * Writes a component's body back to the document on each edit. The library writes it back only when the body loses
 * focus, so the document, and with it the unsaved-changes state, lagged behind typing until the author clicked away.
 */
function BodySync() {
  const [editor] = useLexicalComposerContext();
  const { parentEditor } = useNestedEditorContext();
  useEffect(() => {
    let copying = false;
    // The body's own history already holds the edit, merged by word; the copy in the document is kept out of it,
    // or each keystroke would be an undo step of its own and undo would revert the copy, not the body.
    const copy = () =>
      parentEditor.update(
        () => {
          $addUpdateTag(HISTORIC_TAG);
          // Set here, not around the call: inside an update of the document already, this one runs later.
          copying = true;
          try {
            editor.dispatchCommand(NESTED_EDITOR_UPDATED_COMMAND, undefined);
          } finally {
            copying = false;
          }
        },
        { discrete: true },
      );
    const stopListening = editor.registerUpdateListener(({ dirtyElements, dirtyLeaves, tags }) => {
      // Loading the body (a history-merge update) or moving the caret edits nothing; text mid-composition is not
      // final yet. Writing a loaded body back would rewrite the component on open.
      const edited = !tags.has(HISTORY_MERGE_TAG) && (dirtyElements.size > 0 || dirtyLeaves.size > 0);
      if (edited && !editor.isComposing()) copy();
    });
    // The library's own requests for a copy (after an insert, or from a nested body) are kept out of the history too:
    // as undo steps of their own, undoing an insert into a body took several presses.
    const stopCopying = editor.registerCommand(
      NESTED_EDITOR_UPDATED_COMMAND,
      (_, from) => {
        if (copying || from !== editor) return false;
        copy();
        return true;
      },
      COMMAND_PRIORITY_CRITICAL,
    );
    return () => {
      stopListening();
      stopCopying();
    };
  }, [editor, parentEditor]);
  return null;
}

/**
 * Writes a table cell to the document on each edit too: the library waits for Tab, Enter or the caret leaving the cell,
 * so a save by the shortcut, or another program's change to the file, missed what was typed in it.
 */
function CellSync() {
  const realm = useRealm();
  const [cell] = useLexicalComposerContext();
  useEffect(
    () =>
      cell.registerUpdateListener(({ dirtyElements, dirtyLeaves, tags }) => {
        if (tags.has(HISTORY_MERGE_TAG) || (dirtyElements.size === 0 && dirtyLeaves.size === 0)) return;
        // Co-edited, `markdownLivePlugin` writes the cell.
        if (realm.getValue(externalHistory$) !== null) return;
        // Out of the document's history, as a body's copy is: leaving the cell makes the one undo step.
        getNearestEditorFromDOMNode(cell.getRootElement()?.parentElement ?? null)?.update(
          () => {
            $addUpdateTag(HISTORIC_TAG);
            writeCell(cell);
          },
          { discrete: true },
        );
      }),
    [cell, realm],
  );
  return null;
}

/**
 * What is typed in an open link dialog counts as a draft: it reaches the text only by the dialog's own Save, and is
 * lost with the editor. Nothing is written for it, as the author has not confirmed it.
 */
function LinkDialogDraft() {
  const realm = useRealm();
  useEffect(
    () =>
      trackDraft(() => {
        const dialog = realm.getValue(linkDialogState$);
        const popups = realm.getValue(editorRootElementRef$)?.current;
        const form = popups?.querySelector<HTMLInputElement>('input[name="url"]')?.form;
        if (dialog.type !== 'edit' || !form) return false;
        const opened = new Map(Object.entries({ url: dialog.url, title: dialog.title, text: dialog.text }));
        return [...new FormData(form)].some(([name, value]) => value !== (opened.get(name) ?? ''));
      }),
    [realm],
  );
  return null;
}

/** Has what is typed in the text's own fields reach the document before the editor is saved, replaced or reloaded. */
export const bodySyncPlugin = realmPlugin({
  init(realm) {
    realm.pubIn({
      [addNestedEditorChild$]: BodySync,
      [addTableCellEditorChild$]: CellSync,
      [addComposerChild$]: LinkDialogDraft,
      [trackDraft$]: trackDraft,
    });
  },
});
