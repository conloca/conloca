import { useCallback, useEffect, useRef, useState } from 'react';
import { type EditorFlushResult, flushOpenEditor } from '../../editor-flush.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import { dropHeldDataValues, heldDataMessage } from '../../live/data-binding.js';
import { useDocChannel } from '../../live/doc-channel.js';
import { dropHeldFragmentEdits } from '../../live/held-fragment-edits.js';
import { flushLive, useLiveStatus } from '../../live/use-live.js';
import { Button } from '../ui/index.js';
import { QuestionFrame } from './DiscardDialog.js';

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
    <QuestionFrame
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
    </QuestionFrame>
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
    <QuestionFrame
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
    </QuestionFrame>
  );
}
