import type { ChromeState } from './frame/protocol.js';

/** What an embedding shell's toolbar asks of the open page editor, whose header actions it shows instead. */
export type EditorChromeRequest =
  | { action: 'preview' }
  | { action: 'locale'; locale: string }
  | { action: 'look'; look: string }
  | { action: 'pageSettings' }
  | { action: 'exit' }
  | { action: 'save' }
  | { action: 'discard' }
  | { action: 'versions' };

/** The frame listens for this to re-read {@link openEditorChrome} and pass a change on to its parent. */
export const EDITOR_CHROME_CHANGED_EVENT = 'conloca:editor-chrome-changed';

const CLOSED: ChromeState = { page: null, save: null, preview: null, locale: null, peers: [], drafts: false };

/** The header of a page editor that shows a failure in place of its page: the toolbar gets no actions from it. */
export const NO_PAGE: ChromeState = { ...CLOSED, noPage: true };

let current: ChromeState = CLOSED;
const requestListeners = new Set<(request: EditorChromeRequest) => void>();

/** The open page editor reports its header; `null` once it closes. */
export function reportEditorChrome(state: ChromeState | null): void {
  current = state ?? CLOSED;
  window.dispatchEvent(new Event(EDITOR_CHROME_CHANGED_EVENT));
}

let noPages = 0;

/**
 * The open route settled with no page editor (it did not load), so the toolbar gets no actions from it: `noPage` until
 * the last of the returned undos. A failure screen holds it; a page editor that loads reports its header instead.
 */
export function reportNoPage(): () => void {
  noPages += 1;
  reportEditorChrome(NO_PAGE);
  return () => {
    noPages -= 1;
    if (noPages === 0 && current.noPage) reportEditorChrome(null);
  };
}

/** The open page editor's header as last reported. */
export function openEditorChrome(): ChromeState {
  return current;
}

/** The open page editor takes the toolbar's requests while it is mounted; returns unsubscribe. */
export function onEditorChromeRequest(listener: (request: EditorChromeRequest) => void): () => void {
  requestListeners.add(listener);
  return () => requestListeners.delete(listener);
}

/** Hands a toolbar request to the open page editor; with none open it goes nowhere. */
export function requestEditorChrome(request: EditorChromeRequest): void {
  for (const listener of requestListeners) listener(request);
}
