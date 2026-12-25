import { useDocChannel } from '../live/doc-channel.js';
import { getUIConfig } from '../ui-config.js';

/**
 * Whether the editor works on local files, not in a host app or in a shared document: visual pages save by themselves
 * then, and an open text follows its file.
 */
export function usePagesAutosave(): boolean {
  const channel = useDocChannel();
  const ui = getUIConfig();
  return !channel && ui.hosted !== true && ui.hideEditorSave !== true;
}
