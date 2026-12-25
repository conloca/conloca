import { useDocChannel } from '../live/doc-channel.js';
import { getUIConfig } from '../ui-config.js';

/** Whether visual pages save by themselves here: on local files, not in a host app or in a shared document. */
export function usePagesAutosave(): boolean {
  const channel = useDocChannel();
  const ui = getUIConfig();
  return !channel && ui.hosted !== true && ui.hideEditorSave !== true;
}
