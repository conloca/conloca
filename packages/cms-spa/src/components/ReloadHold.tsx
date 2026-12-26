import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { isOpenEditorDirty } from '../editor-flush.js';
import { commitDrafts } from '../selected-block.js';

/**
 * Sent to the window by astro-cms's dev server (`contentChangeListener` in its plugin-spa.ts) before the editor loads
 * again, which waits for the promises put in its `detail`.
 */
const BEFORE_RELOAD_EVENT = 'conloca:before-reload';

/** What every window of the editor is: a dialog, a side panel, the popover for a link. */
const WINDOW = '[role="dialog"]';

const CHECK_INTERVAL_MS = 250;

/**
 * Keeps the local editor from loading again while the open page, fragment or data entry has unsaved edits, or while
 * text is typed in an open window, and says so in that window. Saving the edits, and closing the window, as a save of
 * most windows does, lets the reload go on once every write has its answer.
 */
export function ReloadHold() {
  const queryClient = useQueryClient();
  const [heldBy, setHeldBy] = useState<Element | null>(null);
  useEffect(() => {
    const typedIn = new Set<Element>();
    const onInput = ({ target }: Event) => {
      if (!(target instanceof Element) || !target.closest(WINDOW)) return;
      // A window over another, such as the image picker, hands its result to the one below.
      for (const open of document.querySelectorAll(WINDOW)) typedIn.add(open);
    };

    let check: ReturnType<typeof setInterval> | undefined;
    let released: Promise<void> | undefined;
    const isHeld = () => {
      let top: Element | null = null;
      for (const element of typedIn) {
        if (element.isConnected) top = element;
        else typedIn.delete(element);
      }
      setHeldBy(top);
      // A window may close before what it saved is stored: media details save a field as it is left.
      if (top !== null || queryClient.isMutating() > 0 || isOpenEditorDirty()) return true;
      // Only now that nothing else holds the reload: a field that writes its text once it is left (see `trackDraft`).
      return commitDrafts();
    };
    const onBeforeReload = (event: Event) => {
      if (!(event instanceof CustomEvent) || !Array.isArray(event.detail)) return;
      if (!released) {
        if (!isHeld()) return;
        // Executor form: the package's production lib predates Promise.withResolvers.
        released = new Promise((resolve) => {
          check = setInterval(() => {
            if (isHeld()) return;
            clearInterval(check);
            released = undefined;
            resolve();
          }, CHECK_INTERVAL_MS);
        });
      }
      event.detail.push(released);
    };

    window.addEventListener('input', onInput, true);
    window.addEventListener(BEFORE_RELOAD_EVENT, onBeforeReload);
    return () => {
      clearInterval(check);
      window.removeEventListener('input', onInput, true);
      window.removeEventListener(BEFORE_RELOAD_EVENT, onBeforeReload);
    };
  }, [queryClient]);

  if (!heldBy) return null;
  return createPortal(
    <p role="status" className="shrink-0 border-t border-line px-6 py-3 text-sm leading-5 text-foreground">
      The editor will load again once you close this window.
    </p>,
    heldBy,
  );
}
