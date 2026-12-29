import { createElement, type ReactElement, useEffect, useRef, useState } from 'react';
import type { PageRef } from '../../draft-tools.js';
import { NO_PAGE, onEditorChromeRequest, reportEditorChrome } from '../../editor-chrome.js';
import type { ChromeState } from '../../frame/protocol.js';
import { getUIConfig } from '../../ui-config.js';
import { RecentVersionsDialog } from '../conflicts/RecentVersionsDialog.js';

/** What the open editor does for each of the shell's toolbar requests; a missing one ignores that request. */
export type HostChromeHandlers = {
  preview?: () => void;
  locale?: (locale: string) => void;
  look?: (look: string) => void;
  pageSettings?: () => void;
  exit?: () => void;
  save?: () => void;
  versions?: () => void;
  discard?: () => void;
};

/**
 * Reports `state` while mounted (null on unmount) and routes the shell's requests to the latest `handlers`. `closed`:
 * the editor shows a failure in place of its page, so the shell gets no actions from it.
 */
export function useHostChrome(state: ChromeState | null, handlers: HostChromeHandlers, closed = false): void {
  const embedded = getUIConfig().embeddedChrome === true;
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  // Compared as text, so a state rebuilt with the same values on every render is not reported again.
  const reported = JSON.stringify(closed ? NO_PAGE : state);

  useEffect(() => {
    if (embedded) reportEditorChrome(JSON.parse(reported));
  }, [embedded, reported]);

  useEffect(() => {
    if (!embedded) return undefined;
    const stop = onEditorChromeRequest((request) => {
      const current = handlersRef.current;
      if (request.action === 'locale') current.locale?.(request.locale);
      else if (request.action === 'look') current.look?.(request.look);
      else current[request.action]?.();
    });
    return () => {
      stop();
      reportEditorChrome(null);
    };
  }, [embedded]);
}

/** The bar's ⋯ requests for a page with draft tools, and the Recent versions dialog to render while embedded. */
export interface DraftChromeActions {
  versions: () => void;
  discard: () => void;
  dialog: ReactElement | null;
}

/** Recent versions (its dialog) and Discard changes for a page with draft tools, as the bar's ⋯ asks for them. */
export function useDraftChromeActions(page: PageRef | null, label: string): DraftChromeActions {
  const [open, setOpen] = useState(false);
  const embedded = getUIConfig().embeddedChrome === true;
  return {
    versions: () => setOpen(true),
    // The draft tools' host confirms discarding other people's work itself.
    discard: () => {
      const tools = getUIConfig().draftTools;
      if (page && tools) void tools.discardPage(page);
    },
    dialog: embedded && page ? createElement(RecentVersionsDialog, { page, label, open, onOpenChange: setOpen }) : null,
  };
}
