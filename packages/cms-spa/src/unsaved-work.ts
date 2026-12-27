import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { notifyEditorDirtyChanged } from './editor-dirty-event.js';

/** One per editor, form or field with typed text that nothing has stored yet. */
const holders = new Set<symbol>();
/** Those of them in a window over a list or an editor: leaving either closes the window, and the text goes with it. */
const windows = new Set<symbol>();
const listeners = new Set<() => void>();

export const hasUnsavedWork = (): boolean => holders.size > 0;

/** Whether an open window holds typed text that leaving the screen under it would drop. */
export const holdsWindowText = (): boolean => windows.size > 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

function askBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
  // Chrome / Edge still require setting returnValue to a non-empty value.
  event.returnValue = '';
}

/**
 * While `unsaved`, the browser asks before the page closes or loads again, and a reload the dev server sends waits (see
 * `ReloadHold`). For a form or field whose text goes nowhere until it is submitted or left. `inWindow`: it is one of a
 * window, so the editor asks before it shows something else, too (see `WindowLeaveGuard`); an editor that navigation can
 * leave uses `useUnsavedChangesGuard`.
 */
export function useUnsavedWork(unsaved: boolean, inWindow = false): void {
  useEffect(() => {
    if (!unsaved) return undefined;
    const holder = Symbol('unsaved work');
    holders.add(holder);
    if (inWindow) windows.add(holder);
    const changed = () => {
      notify();
      // A host around the editor asks before it leaves, too.
      if (inWindow) notifyEditorDirtyChanged();
    };
    changed();
    window.addEventListener('beforeunload', askBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', askBeforeUnload);
      holders.delete(holder);
      windows.delete(holder);
      changed();
    };
  }, [unsaved, inWindow]);
}

/** What an open window holds is stored, and the editor goes to what it made: that leaves nothing behind. */
export function releaseWindowText(): void {
  windows.clear();
  notify();
  notifyEditorDirtyChanged();
}

export function useHoldsWindowText(): boolean {
  return useSyncExternalStore(subscribe, holdsWindowText);
}

/**
 * Answers whether the window open while `open` holds typed text of its own: what a window under it held as it opened
 * stays there when this one closes.
 */
export function useOwnWindowText(open: boolean): () => boolean {
  const under = useRef<ReadonlySet<symbol>>(windows);
  // A layout effect: before any effect of the window's fields adds its text.
  useLayoutEffect(() => {
    if (open) under.current = new Set(windows);
  }, [open]);
  return () => [...windows].some((holder) => !under.current.has(holder));
}

/** `latest`, or while there is unsaved work the value from before it: for a change that opens the editor afresh. */
export function useOnceSaved<T extends object>(latest: T): T {
  const unsaved = useSyncExternalStore(subscribe, hasUnsavedWork);
  const [shown, setShown] = useState(latest);
  if (unsaved) return shown;
  if (shown !== latest) setShown(latest);
  return latest;
}
