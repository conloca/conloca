import { APIClientError, getContentAPIClient } from '@conloca/content-api-client';
import { Button, EmptyState } from '@conloca/ui';
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Blocker } from 'react-router-dom';
import { reportNoPage } from '../../editor-chrome.js';
import { isOpenEditorDirty } from '../../editor-flush.js';
import { useDocChannel } from '../../live/doc-channel.js';
import { DeleteConfirmDialog } from '../dialogs/DeleteConfirmDialog.js';
import { loadFailureMessage } from './load-failure-message.js';
import { PageBodyVersions, subscribeDirty } from './use-page-body.js';

/** Whether the open page holds edits only its Save stores. Edited live, its text is kept in the shared doc instead. */
export function useHoldsUnsavedEdits(): boolean {
  const dirty = useSyncExternalStore(subscribeDirty, isOpenEditorDirty, () => false);
  return useDocChannel() === null && dirty;
}

/** The signed-in account, or undefined when nobody is signed in, the server names no accounts or did not answer. */
async function readAccount(): Promise<string | undefined> {
  try {
    const { user } = await getContentAPIClient().getCurrentUser();
    // A server may name an account by its id only.
    return user?.sub || user?.email;
  } catch {
    return undefined;
  }
}

/** An open page that a refused read closed while it held unsaved edits. */
export interface ClosedDraft {
  error: Error;
  /** The account was asked for, and is the author's, or nobody is signed in: the edits may be offered. */
  offered: boolean;
  retry: () => void;
  isRetrying: boolean;
}

/**
 * Closes an open page with unsaved edits while `failure`, or the refusal of its versions, stands. Its editor stays
 * mounted to keep the edits, shows {@link ClosedPageDraft} in place of the page and saves nothing. The page opens again
 * once the read is good and the account is still the author's; for another account the edits are dropped, and while the
 * server does not say whose it is the page stays closed. A server that never named the author has no accounts to tell apart.
 */
export function useClosedDraft(failure: Error | null, retryRead: () => void, isRetrying: boolean): ClosedDraft | null {
  const { refusal, dropDraft } = useContext(PageBodyVersions);
  const live = useDocChannel() !== null;
  const holdsEdits = useHoldsUnsavedEdits();
  const author = useRef<Promise<string | undefined> | null>(null);
  const [closedBy, setClosedBy] = useState<Error | null>(null);
  const [offered, setOffered] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const standing = refusal?.error ?? failure;
  const retrying = refusal?.isRetrying ?? isRetrying;
  // A good read does not say whose it is: the page stays closed until the account was asked for.
  const error = holdsEdits ? (standing ?? closedBy) : null;
  if (error !== closedBy) setClosedBy(error);

  // Asked as the page opens and again at the first edit after that or after a save. The sign-in may have expired by
  // that edit: the account known before it is the author then.
  useEffect(() => {
    const known = author.current;
    if (live || (known && !holdsEdits)) return;
    author.current = readAccount().then((account) => account ?? known ?? undefined);
  }, [live, holdsEdits]);

  // Try again also repeats a question the server did not answer.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new attempt is the event; it asks for the account again.
  useEffect(() => {
    if (!error) {
      setOffered(false);
      return undefined;
    }
    // A read under way may renew the sign-in or be refused: the account is asked for once it is over.
    if (retrying) return undefined;
    let current = true;
    void Promise.all([author.current, readAccount()]).then(([before, now]) => {
      if (!current) return;
      const unsure = !!before && !now;
      if (before && now && before !== now) dropDraft?.();
      else if (!standing && !unsure) setClosedBy(null);
      // Nobody is signed in on a 401, so the edits are shown to no one else.
      else setOffered(!unsure || (standing instanceof APIClientError && standing.details?.status === 401));
    });
    return () => {
      current = false;
    };
  }, [error, standing, retrying, attempt, dropDraft]);

  const retry = () => {
    setAttempt((count) => count + 1);
    (refusal?.retry ?? retryRead)();
  };
  return error && { error, offered, retry, isRetrying: retrying };
}

/** In place of a page closed with unsaved edits: why, the edits to download, and a question before leaving drops them. */
export function ClosedPageDraft({
  closed,
  blocker,
  onDownload,
  onBack,
}: {
  closed: ClosedDraft;
  blocker: Blocker;
  onDownload: () => void;
  onBack: () => void;
}) {
  // An embedding shell's toolbar holds no actions for a closed page.
  useEffect(reportNoPage, []);
  return (
    <div className="flex h-full items-center justify-center bg-page p-6">
      <EmptyState
        eyebrow="ERROR"
        tone="danger"
        title="This page didn't load"
        description={
          <>
            {loadFailureMessage(closed.error.message)}
            {closed.offered && (
              <span className="mt-2 block">
                Your unsaved changes are still here and come back when the page opens again. Download your version to
                keep a copy.
              </span>
            )}
          </>
        }
        actions={
          <>
            <Button onClick={closed.retry} disabled={closed.isRetrying}>
              {closed.isRetrying ? 'Trying again...' : 'Try again'}
            </Button>
            {closed.offered && (
              <Button variant="secondary" onClick={onDownload}>
                Download my version
              </Button>
            )}
            <Button variant="secondary" onClick={onBack}>
              Back to pages
            </Button>
          </>
        }
      />
      {blocker.state === 'blocked' && (
        <DeleteConfirmDialog
          isOpen
          title="Discard unsaved changes?"
          message="Leaving this page will discard your unsaved changes."
          confirmLabel="Discard changes"
          onCancel={blocker.reset}
          onConfirm={blocker.proceed}
        />
      )}
    </div>
  );
}
