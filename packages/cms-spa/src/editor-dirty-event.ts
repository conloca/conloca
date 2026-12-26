/** A host's save control and its Cmd+S handler listen for this to re-read `isOpenEditorDirty`. */
export const EDITOR_DIRTY_CHANGED_EVENT = 'conloca:editor-dirty-changed';

export function notifyEditorDirtyChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(EDITOR_DIRTY_CHANGED_EVENT));
}
