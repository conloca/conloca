import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { isOpenEditorDirty } from '../editor-flush.js';
import { commitDrafts } from '../selected-block.js';
import { hasUnsavedWork } from '../unsaved-work.js';
import { toast } from './toast.js';
import { Button } from './ui/index.js';

/**
 * Sent to the window by astro-cms's dev server (`contentChangeListener` in its plugin-spa.ts) before the editor loads
 * again, which waits for the promises put in its `detail`.
 */
const BEFORE_RELOAD_EVENT = 'conloca:before-reload';

/** An open window: everything outside it, the toasts included, is inert. */
const WINDOW = '[role="dialog"][aria-modal="true"]';

const CHECK_INTERVAL_MS = 250;

const WAITS = 'The editor will load again once your changes are saved or discarded.';
const RELOAD_NOW = 'Reload now';

/** The browser asks first, since something is unsaved. Whoever stays then still has the text, and the reload waits on. */
const reloadNow = () => window.location.reload();

/**
 * Keeps the local editor from loading again while anything in it is unsaved: the open page, fragment or data entry, or
 * text typed in a window. It says that a reload waits, in the window on top or else in a toast, and offers it at once.
 * Saving or discarding the text lets the reload go on once every write has its answer.
 */
export function ReloadHold() {
  const queryClient = useQueryClient();
  const [waiting, setWaiting] = useState(false);
  const [topWindow, setTopWindow] = useState<Element | null>(null);
  useEffect(() => {
    let check: ReturnType<typeof setInterval> | undefined;
    let released: Promise<void> | undefined;
    const isHeld = () => {
      // A window may close before what it saved is stored: media details save a field as it is left.
      if (hasUnsavedWork() || queryClient.isMutating() > 0 || isOpenEditorDirty()) return true;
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
            const held = isHeld();
            setWaiting(held);
            const open = document.querySelectorAll(WINDOW);
            setTopWindow(open[open.length - 1] ?? null);
            if (held) return;
            clearInterval(check);
            released = undefined;
            resolve();
          }, CHECK_INTERVAL_MS);
        });
      }
      event.detail.push(released);
    };

    window.addEventListener(BEFORE_RELOAD_EVENT, onBeforeReload);
    return () => {
      clearInterval(check);
      window.removeEventListener(BEFORE_RELOAD_EVENT, onBeforeReload);
    };
  }, [queryClient]);

  const inToast = waiting && topWindow === null;
  useEffect(() => {
    if (!inToast) return undefined;
    const shown = toast(WAITS, {
      duration: Number.POSITIVE_INFINITY,
      dismissible: false,
      action: {
        label: RELOAD_NOW,
        onClick: (event) => {
          // Kept open for whoever stays.
          event.preventDefault();
          reloadNow();
        },
      },
    });
    return () => void toast.dismiss(shown);
  }, [inToast]);

  if (!waiting || topWindow === null) return null;
  return createPortal(
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-line px-6 py-3">
      <p role="status" className="flex-1 basis-48 text-sm leading-5 text-foreground">
        {WAITS}
      </p>
      <Button size="sm" variant="secondary" onClick={reloadNow}>
        {RELOAD_NOW}
      </Button>
    </div>,
    topWindow,
  );
}
