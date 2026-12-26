import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { type EditorFlushResult, flushOpenEditor } from '../../editor-flush.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import { dropHeldDataValues, heldDataMessage } from '../../live/data-binding.js';
import { useDocChannel } from '../../live/doc-channel.js';
import { dropHeldFragmentEdits } from '../../live/held-fragment-edits.js';
import { flushLive, useLiveStatus } from '../../live/use-live.js';
import * as Dialog from '../dialog.js';
import { Button } from '../ui/index.js';

interface UnsavedChangesDialogProps {
  pending?: boolean;
  /** Returning to the fragment origin uses the dedicated back-navigation copy. */
  backNavigation?: boolean;
  onSave: () => void;
  /** Leaves without the unsaved work; the live copy also calls it once syncing went through. */
  onDiscard: () => void;
  onCancel: () => void;
  /** The editor writes into the shared doc: there is no Save, and the guard only opens this for edits not synced yet. */
  live?: boolean;
  /** The page or entry the prompt is about, named in its title. */
  pageName?: string;
}

export function UnsavedChangesDialog(props: UnsavedChangesDialogProps) {
  return props.live ? <UnsyncedChangesDialog {...props} /> : <SaveChangesDialog {...props} />;
}

/**
 * Asks before a route change or unload leaves live work unsynced. The live fragment and data editors mount it; the
 * live page editor has its own blocker, one saving with Save asks on its own, and only live editors need the data
 * router `useBlocker` requires. `unsaved`: the editor also holds work only its Save stores (a new data entry's typing
 * before its doc opens), so it asks to save that, as an editor saving with Save does. `entry`: the data entry the
 * editor edits, whose address it may move to without leaving.
 */
export function LiveLeaveGuard({ unsaved = false, entry }: { unsaved?: boolean; entry?: string }) {
  const blocker = useUnsavedChangesGuard(unsaved, !unsaved, entry);
  if (blocker.state !== 'blocked') return null;
  return (
    <UnsavedChangesDialog
      live={!unsaved}
      onSave={() => {
        if (!unsaved) return blocker.proceed();
        void flushOpenEditor().then((result) => (result.ok ? blocker.proceed() : blocker.reset()));
      }}
      onDiscard={() => blocker.proceed()}
      onCancel={() => blocker.reset()}
    />
  );
}

/** Open while mounted: the blocker mounts it. Escape, the backdrop and the close button keep editing (`onCancel`). */
function Frame({
  title,
  onCancel,
  keep,
  actions,
  children,
}: {
  title: string;
  onCancel: () => void;
  /** The keep-editing button, which has the focus as the prompt opens. */
  keep: RefObject<HTMLButtonElement | null>;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => open || onCancel()}>
      <Dialog.Content
        size="sm"
        initialFocus={keep}
        // Escape answers this question only: a window it was asked over closes on any Escape the document gets.
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.stopPropagation();
        }}
      >
        <Dialog.Header title={title} closeLabel="Close dialog" />
        <Dialog.Body className="flex flex-col gap-2 text-sm leading-5">{children}</Dialog.Body>
        <Dialog.Footer>{actions}</Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** Asks before a move away drops text that only the form it is typed in can store. */
export function DiscardDialog({
  title,
  discardLabel,
  onDiscard,
  onCancel,
  children,
}: Pick<UnsavedChangesDialogProps, 'onDiscard' | 'onCancel'> & {
  title: string;
  discardLabel: string;
  children: ReactNode;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Frame
      title={title}
      onCancel={onCancel}
      keep={keep}
      actions={
        <>
          <Button ref={keep} variant="secondary" size="sm" onClick={onCancel}>
            Keep editing
          </Button>
          <Button variant="danger" size="sm" onClick={onDiscard}>
            {discardLabel}
          </Button>
        </>
      }
    >
      <p className="text-foreground">{children}</p>
    </Frame>
  );
}

function SaveChangesDialog({
  onSave,
  onDiscard,
  onCancel,
  pending = false,
  backNavigation = false,
  pageName,
}: UnsavedChangesDialogProps) {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Frame
      title={pageName ? `Save changes to ${pageName}?` : 'Save changes?'}
      onCancel={onCancel}
      keep={keep}
      actions={
        <>
          {/* The kit's link variant has no danger tone: a ghost button in the danger colour. */}
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto text-danger not-disabled:not-aria-disabled:hover:bg-danger-subtle not-disabled:not-aria-disabled:hover:text-danger"
            disabled={pending}
            onClick={onDiscard}
          >
            Discard changes
          </Button>
          <Button ref={keep} variant="secondary" size="sm" onClick={onCancel}>
            {backNavigation ? 'Continue editing' : 'Cancel'}
          </Button>
          <Button variant="primary" size="sm" disabled={pending} focusableWhenDisabled={pending} onClick={onSave}>
            {backNavigation ? 'Save and go back' : 'Save & Continue'}
          </Button>
        </>
      }
    >
      <p className="text-foreground">
        {pending
          ? 'Saving your changes. Please wait.'
          : backNavigation
            ? "By going back without saving, changes you've made will be discarded. Are you sure you don't want to save changes?"
            : 'You have unsaved changes.'}
      </p>
    </Frame>
  );
}

function UnsyncedChangesDialog({ onDiscard, onCancel }: UnsavedChangesDialogProps) {
  const [syncing, setSyncing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const channel = useDocChannel();
  const pending = useLiveStatus()?.pending === true;
  // Read as the prompt opens: what is held then is what leaving drops.
  const [held] = useState(heldDataMessage);
  /** Flush again once the status owes nothing: the flush answers at once while a doc reconnects. */
  const [retry, setRetry] = useState(false);

  /** Bumped when a flush starts, on Stay and on unmount: a dismissed prompt's answer must not leave, or leave to its old target. */
  const attempts = useRef(0);
  useEffect(
    () => () => {
      attempts.current += 1;
    },
    [],
  );

  const sync = useCallback(
    async (clicked: boolean) => {
      attempts.current += 1;
      const attempt = attempts.current;
      // One flush at a time: a retry armed by an earlier answer never runs beside this one.
      setRetry(false);
      setSyncing(true);
      setFailure(null);
      const result = await flushLive().catch(
        (error: unknown): EditorFlushResult => ({
          ok: false,
          message: error instanceof Error ? error.message : 'Syncing failed. Try again.',
        }),
      );
      if (attempt !== attempts.current) return;
      setSyncing(false);
      if (result.ok) return onDiscard();
      setFailure(result.message);
      // A click's answer may predate the ack, so it syncs once more; a retry waits again only while work is owed.
      setRetry(clicked || channel?.status()?.pending === true);
    },
    [channel, onDiscard],
  );

  useEffect(() => {
    if (!retry || pending || syncing) return;
    void sync(false);
  }, [retry, pending, syncing, sync]);

  // The user gave up the values the schema rejected and the fragment edits the save check held; kept, they would make
  // every later leave ask again.
  const leaveAnyway = () => {
    // A flush still running (the retry after a failed one) must not leave a second time when it answers.
    attempts.current += 1;
    dropHeldDataValues();
    dropHeldFragmentEdits();
    onDiscard();
  };

  const stay = () => {
    attempts.current += 1;
    setRetry(false);
    setSyncing(false);
    onCancel();
  };

  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Frame
      title="Changes not synced yet"
      onCancel={stay}
      keep={keep}
      actions={
        <>
          <Button ref={keep} variant="secondary" size="sm" onClick={stay}>
            Stay
          </Button>
          <Button variant="danger" size="sm" onClick={leaveAnyway}>
            Leave anyway
          </Button>
          <Button variant="primary" size="sm" disabled={syncing} onClick={() => void sync(true)}>
            Sync and continue
          </Button>
        </>
      }
    >
      {/* Values held as not valid are named: syncing cannot save them, only fixing them can. */}
      {held && <p className="text-foreground">{held}</p>}
      {(!held || pending) && (
        <p className="text-foreground">Some edits haven't reached the server and can't be kept on this device.</p>
      )}
      {/* A flush refused for the held values answers with the sentence already shown above. */}
      {failure && failure !== held && (
        <p role="alert" className="text-danger">
          {failure}
        </p>
      )}
    </Frame>
  );
}
