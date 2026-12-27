import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useOwnWindowText } from '../../unsaved-work.js';
import * as Dialog from '../dialog.js';
import { DiscardDialog } from './DiscardDialog.js';

/**
 * The `Dialog.Root` of a window people type in. Escape, a click beside the window and its X ask first while it holds
 * typed text (`useUnsavedWork` with `inWindow`). Its Cancel button calls `onClose` itself, which closes at once.
 *
 * Apart from `WindowLeaveGuard`: the media screen loads on its own and uses this, and importing the editors' leave
 * guards with it would regroup what the editor loads at start. The question is imported here, not on demand: the
 * editor already loads it at start for Back, and closing a window must not wait for the network.
 */
export function WindowRoot({
  open,
  pending = false,
  onAsk,
  onClose,
  onClosed,
  children,
}: {
  open: boolean;
  /** What the window sent has no answer yet, which it stays open for. */
  pending?: boolean;
  /** Called as the question opens. */
  onAsk?: () => void;
  onClose: () => void;
  /** Called once the window has finished closing. */
  onClosed?: () => void;
  children: ReactNode;
}) {
  const holdsText = useOwnWindowText(open);
  // What had the focus before the last press or key: a press on the X or beside the window takes it from the field.
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const note = () => {
      focused.current = document.activeElement;
    };
    window.addEventListener('pointerdown', note, true);
    window.addEventListener('keydown', note, true);
    return () => {
      window.removeEventListener('pointerdown', note, true);
      window.removeEventListener('keydown', note, true);
    };
  }, [open]);
  /** While the question is open: where Keep editing gives the focus back. */
  const [asked, setAsked] = useState<{ field: HTMLElement | null } | null>(null);
  // A save under way as it was asked has closed the window.
  if (asked && !open) setAsked(null);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(_, details) => {
        if (pending) return details.cancel();
        if (!holdsText()) return onClose();
        details.cancel();
        const { current: field } = focused;
        setAsked({ field: field instanceof HTMLElement && field !== document.body ? field : null });
        onAsk?.();
      }}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) onClosed?.();
      }}
    >
      {children}
      {/* In the window's own root: a picker around both would count the question's end as this window's. */}
      {asked && (
        <LeaveQuestion windowOnly onLeave={onClose} onStay={() => setAsked(null)} finalFocus={() => asked.field} />
      )}
    </Dialog.Root>
  );
}

export function LeaveQuestion({
  windowOnly = false,
  onLeave,
  onStay,
  finalFocus,
}: {
  windowOnly?: boolean;
  onLeave: () => void;
  onStay: () => void;
  finalFocus?: Dialog.ContentProps['finalFocus'];
}) {
  return (
    <DiscardDialog
      title="Leave without saving?"
      discardLabel="Leave"
      onDiscard={onLeave}
      onCancel={onStay}
      finalFocus={finalFocus}
    >
      What you typed in the open window isn't saved. Leaving drops it
      {windowOnly ? '.' : ", and any other change that isn't saved yet."}
    </DiscardDialog>
  );
}
