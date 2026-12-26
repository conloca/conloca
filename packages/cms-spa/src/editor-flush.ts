import { notifyEditorDirtyChanged } from './editor-dirty-event.js';
import { holdsDrafts, saveDraftsSettled } from './selected-block.js';

export { EDITOR_DIRTY_CHANGED_EVENT, notifyEditorDirtyChanged } from './editor-dirty-event.js';

export type EditorFlushResult = { ok: true } | { ok: false; message: string };

type FlushHandler = () => Promise<EditorFlushResult>;
type DirtyGetter = () => boolean;

let handler: FlushHandler | null = null;
let dirtyGetter: DirtyGetter | null = null;

/** The temporary addresses of pasted pictures on their way up: the picture itself exists nowhere else. */
export const uploadingPictures = new Set<string>();

/**
 * Sent to the window by astro-cms's dev server (`contentChangeListener` in its plugin-spa.ts) when another program
 * changed content. Unless it is canceled, the editor loads again.
 */
export const CHANGED_ELSEWHERE_EVENT = 'conloca:changed-elsewhere';

/**
 * Register the open document editor's flush callback (and optional live dirty
 * getter). A host's save control arms when {@link isOpenEditorDirty} is true,
 * even if the host's own view of saved changes still reads clean. Returns
 * unregister.
 */
export function registerEditorFlushHandler(fn: FlushHandler, options?: { isDirty?: DirtyGetter }): () => void {
  handler = fn;
  dirtyGetter = options?.isDirty ?? null;
  notifyEditorDirtyChanged();
  return () => {
    if (handler === fn) {
      handler = null;
      dirtyGetter = null;
      notifyEditorDirtyChanged();
    }
  };
}

/**
 * True when the mounted editor has in-memory edits not yet flushed, one of its fields holds typed text it has not
 * written yet, or a pasted picture still uploads.
 */
export function isOpenEditorDirty(): boolean {
  return dirtyGetter?.() === true || uploadingPictures.size > 0 || holdsDrafts();
}

/** Host calls before commit. What a field still holds is written first. No editor open → success no-op. */
export async function flushOpenEditor(): Promise<EditorFlushResult> {
  if (holdsDrafts()) await saveDraftsSettled();
  if (!handler) return { ok: true };
  const result = await handler();
  notifyEditorDirtyChanged();
  return result;
}
