import { useEffect, useState, useSyncExternalStore } from 'react';

/** One per editor, form or field with typed text that nothing has stored yet. */
const holders = new Set<symbol>();
const listeners = new Set<() => void>();

const hasUnsavedWork = (): boolean => holders.size > 0;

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
 * While `unsaved`, the browser asks before the page closes or loads again. For a form or field whose text goes nowhere
 * until it is submitted or left; an editor that navigation can leave uses `useUnsavedChangesGuard`.
 */
export function useUnsavedWork(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return undefined;
    const holder = Symbol('unsaved work');
    holders.add(holder);
    notify();
    window.addEventListener('beforeunload', askBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', askBeforeUnload);
      holders.delete(holder);
      notify();
    };
  }, [unsaved]);
}

/** `latest`, or while there is unsaved work the value from before it: for a change that opens the editor afresh. */
export function useOnceSaved<T extends object>(latest: T): T {
  const unsaved = useSyncExternalStore(subscribe, hasUnsavedWork);
  const [shown, setShown] = useState(latest);
  if (unsaved) return shown;
  if (shown !== latest) setShown(latest);
  return latest;
}
