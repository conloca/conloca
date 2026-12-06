import {
  addComposerChild$,
  addNestedEditorChild$,
  createRootEditorSubscription$,
  readOnly$,
  realmPlugin,
} from '@mdxeditor/editor';
import { COMMAND_PRIORITY_LOW, KEY_DOWN_COMMAND } from 'lexical';
import { runBuiltIn } from './insert-payload.js';
import { insertTargetNow } from './insert-placement.js';
import { SlashMenuPlugin } from './SlashMenuPlugin.js';

/** Cmd+Shift+I, or Ctrl+Shift+I. */
function isPictureShortcut(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'i';
}

/**
 * Realm plugin for the editor's own ways to insert:
 * - the slash menu: `SlashMenuPlugin` (which calls `useLexicalComposerContext`) is published through
 *   `addComposerChild$` so it mounts inside the editor's composer, and through `addNestedEditorChild$` so a
 *   component's body (a nested editor) gets its own menu at its own caret;
 * - the picture shortcut, Cmd+Shift+I: Insert → Picture where the author is. It listens on the main editor, which
 *   keys pressed in a component body or a table cell reach too.
 *
 * `fragment` is whether the editor edits a fragment, as `FragmentModeContext` says.
 */
export const mdxComponentsPlugin = realmPlugin<{ fragment: boolean }>({
  init(realm, params) {
    realm.pubIn({ [addComposerChild$]: SlashMenuPlugin, [addNestedEditorChild$]: SlashMenuPlugin });
    realm.pub(createRootEditorSubscription$, (editor) =>
      editor.registerCommand(
        KEY_DOWN_COMMAND,
        (event) => {
          if (!isPictureShortcut(event) || realm.getValue(readOnly$)) return false;
          event.preventDefault();
          // Out of the key press's update: finding the target reads other editors, which would commit it early.
          queueMicrotask(() => runBuiltIn(realm, insertTargetNow(realm, params?.fragment ?? false), 'builtin:picture'));
          return true;
        },
        COMMAND_PRIORITY_LOW,
      ),
    );
  },
});
