import { useEffect } from 'react';
import { type Blocker, type Location, useBlocker } from 'react-router-dom';
import { shouldBlockLeave } from '../components/dialogs/unsaved-guard.js';
import { commitDrafts } from '../selected-block.js';
import { getUIConfig } from '../ui-config.js';
import { useUnsavedWork } from '../unsaved-work.js';

/** Search parameters that open another editor on the same path: a locale, or the Data page's open or new entry. */
const EDITOR_PARAMS = ['locale', 'entry', 'new'] as const;

/** Whether a move leaves the open editor or list; `entry` as in {@link useUnsavedChangesGuard}. */
export function opensAnotherEditor(from: Location, to: Location, entry?: string): boolean {
  if (from.pathname !== to.pathname) return true;
  const current = new URLSearchParams(from.search);
  const next = new URLSearchParams(to.search);
  const opensOwnEntry = !!entry && next.get('entry') === entry;
  return EDITOR_PARAMS.some(
    (param) => !(opensOwnEntry && param !== 'locale') && (current.get(param) ?? '') !== (next.get(param) ?? ''),
  );
}

/** Whether leaving now loses work. Live, a field's typed text is written first, as any other edit was when typed. */
function losesWork(isDirty: boolean, live: boolean): boolean {
  if (live) commitDrafts();
  return shouldBlockLeave(getUIConfig().docChannel?.status() ?? null, isDirty, live);
}

/**
 * Guards against losing unsaved work via either browser-level navigations
 * (reload, tab close, manual URL change) or in-app SPA navigations (back
 * button, sidebar clicks, programmatic navigate()). Saving with Save, `isDirty`
 * decides; `live` (this editor writes into the shared doc), only work that is
 * neither synced nor kept on this device blocks (see {@link shouldBlockLeave}).
 *
 * `entry`: the data entry the editor edits; a move that only puts it in the address (Create's move from `?new=` to
 * `?entry=`) leaves nothing, the editor goes on.
 *
 * Returns the react-router-dom v7 Blocker so the consumer can render its own
 * confirmation UI when `blocker.state === 'blocked'`. Call `blocker.proceed()`
 * to allow the navigation, `blocker.reset()` to cancel and stay on the page.
 *
 * Requires the app to use the Data Router API (`createBrowserRouter` +
 * `<RouterProvider>`); v7's `useBlocker` is a no-op under the legacy
 * `<BrowserRouter>` element.
 */
export function useUnsavedChangesGuard(isDirty: boolean, live = false, entry?: string): Blocker {
  useUnsavedWork(isDirty && !live);
  useEffect(() => {
    // The channel may have received an edit or acknowledgement since the last render.
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!losesWork(isDirty, live)) return;
      event.preventDefault();
      // Chrome / Edge still require setting returnValue to a non-empty value.
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty, live]);

  return useBlocker(
    ({ currentLocation, nextLocation }) =>
      losesWork(isDirty, live) && opensAnotherEditor(currentLocation, nextLocation, entry),
  );
}
