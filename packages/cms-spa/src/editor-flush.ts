export type EditorFlushResult = { ok: true } | { ok: false; message: string };

type FlushHandler = () => Promise<EditorFlushResult>;
type DirtyGetter = () => boolean;

let handler: FlushHandler | null = null;
let dirtyGetter: DirtyGetter | null = null;

/** The temporary addresses of pasted pictures on their way up: the picture itself exists nowhere else. */
export const uploadingPictures = new Set<string>();

/** A host's save control and its Cmd+S handler listen for this to re-read {@link isOpenEditorDirty}. */
export const EDITOR_DIRTY_CHANGED_EVENT = 'conloca:editor-dirty-changed';

/**
 * Sent to the window by astro-cms's dev server (`contentChangeListener` in its plugin-spa.ts) when another program
 * changed content. Unless it is canceled, the editor loads again.
 */
export const CHANGED_ELSEWHERE_EVENT = 'conloca:changed-elsewhere';

export function notifyEditorDirtyChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(EDITOR_DIRTY_CHANGED_EVENT));
}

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

/** True when the mounted editor has in-memory edits not yet flushed, or a pasted picture still uploads. */
export function isOpenEditorDirty(): boolean {
  return dirtyGetter?.() === true || uploadingPictures.size > 0;
}

/** Host calls before commit. No editor open → success no-op. */
export async function flushOpenEditor(): Promise<EditorFlushResult> {
  if (!handler) return { ok: true };
  const result = await handler();
  notifyEditorDirtyChanged();
  return result;
}
