import { type ReactNode, useState } from 'react';
import { Outlet, useBlocker } from 'react-router-dom';
import { opensAnotherEditor } from '../../hooks/useUnsavedChangesGuard.js';
import { holdsWindowText, useHoldsWindowText } from '../../unsaved-work.js';
import { DiscardDialog } from './UnsavedChangesDialog.js';

/** Around every screen: asks before Back, or a host, leaves one with text typed in a window over it. */
export function WindowLeaveGuard() {
  const typed = useHoldsWindowText();
  return (
    <>
      <Outlet />
      {/* Mounted once text is typed: the router asks only the newest blocker, which must not be that of the editor below. */}
      {typed && <AskBeforeLeaving />}
    </>
  );
}

function AskBeforeLeaving() {
  // Read as the move happens: a window that has just stored its text lets go of it before the next render.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => holdsWindowText() && opensAnotherEditor(currentLocation, nextLocation),
  );
  if (blocker.state !== 'blocked') return null;
  return <LeaveQuestion onLeave={() => blocker.proceed()} onStay={() => blocker.reset()} />;
}

/**
 * `change`, for an editor that changes its language without the router, and the question to render with it: asked first
 * while a window over the editor holds typed text. The bar around the editor stays in reach over an open window.
 */
export function useAskBeforeLocaleChange(change: (locale: string) => void): [(locale: string) => void, ReactNode] {
  const [asked, setAsked] = useState<string | null>(null);
  return [
    (locale) => (holdsWindowText() ? setAsked(locale) : change(locale)),
    asked !== null && (
      <LeaveQuestion
        onLeave={() => {
          setAsked(null);
          change(asked);
        }}
        onStay={() => setAsked(null)}
      />
    ),
  ];
}

function LeaveQuestion({ onLeave, onStay }: { onLeave: () => void; onStay: () => void }) {
  return (
    <DiscardDialog title="Leave without saving?" discardLabel="Leave" onDiscard={onLeave} onCancel={onStay}>
      What you typed in the open window isn't saved. Leaving drops it, and any other change that isn't saved yet.
    </DiscardDialog>
  );
}
