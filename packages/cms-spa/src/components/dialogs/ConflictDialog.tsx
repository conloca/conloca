import type { FieldConflict } from '@conloca/content-api';
import type { UpdateResult } from '@conloca/content-api-client';
import type { Config } from '@puckeditor/core';
import { type ReactNode, useRef, useState } from 'react';
import { resolveConflictLabel } from '../conflicts/conflict-label.js';
import * as Dialog from '../dialog.js';
import { Banner, Button, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from '../ui/index.js';

interface ConflictDialogProps {
  conflict: UpdateResult;
  onReload: () => void | Promise<void>;
  /** Writes the editor's version over theirs; resolving `'error'` keeps the dialog open with the failure shown. */
  onForceSave: (newEtag: string) => void | Promise<SaveOutcome>;
  onCancel: () => void;
  /** Saves the editor's own version as a file, for when it cannot be written over theirs. */
  onDownload: () => void;
  /** The Puck config, so compared fields read by their labels. */
  config?: Config;
  /** What the author edits, as the dialog names it. */
  what?: 'page' | 'fragment';
  /** `onForceSave` replaces only what both changed, and the dialog says so; otherwise their whole version. */
  keepsOtherChanges?: boolean;
}

type SaveOutcome = 'saved' | 'conflict' | 'error';

const NO_COMPONENTS: Config = { components: {} };

const OVERWRITE_REFUSED = 'Someone saved again before your overwrite landed; nothing was overwritten.';

/** Why an overwrite that promised to keep their other changes wrote nothing; the dialog now says that it keeps none. */
export const OVERWRITE_KEEPS_LESS =
  'Your version was not saved: with what you typed since, their other changes cannot stay.';

function valueText(value: FieldConflict['theirs']) {
  if (value === undefined) return { text: '(removed)', json: false };
  if (typeof value === 'string') return { text: value, json: false };
  return { text: JSON.stringify(value, null, 2), json: true };
}

export function ConflictDialog({
  conflict,
  onReload,
  onForceSave,
  onCancel,
  onDownload,
  config = NO_COMPONENTS,
  what = 'page',
  keepsOtherChanges = false,
}: ConflictDialogProps) {
  const [reloadConfirmationConflict, setReloadConfirmationConflict] = useState<UpdateResult | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  // A ref, not `busy`: two clicks handled before a re-render both read the old state.
  const running = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const showReloadConfirm = reloadConfirmationConflict === conflict;

  if (conflict.success || conflict.reason !== 'stale_write') {
    return null;
  }

  const { conflictDetails, currentEtag } = conflict;
  const hasMetaChanges = conflictDetails?.metaChanged ?? false;
  const hasContentChanges = conflictDetails?.contentChanged ?? false;
  const fieldConflicts = conflictDetails?.conflicts ?? [];
  const hasDiff = fieldConflicts.length > 0;
  const title = conflictDetails?.changedBy
    ? `${conflictDetails.changedBy} changed this ${what} while you were editing`
    : `This ${what} changed while you were editing`;
  const theirData = conflictDetails?.currentContent?.puckData ?? conflictDetails?.currentContent;

  // Both actions are destructive: one run at a time, and a failure stays here with the editor's text untouched.
  const run = async (action: () => void | Promise<SaveOutcome | void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const outcome = await action();
      if (outcome === 'error') setError('Your version was not saved. Your changes are still in the editor.');
      // The editor has swapped in the newer refusal; say why the dialog is still here.
      if (outcome === 'conflict') setNotice(OVERWRITE_REFUSED);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const overwriteText = keepsOtherChanges
    ? 'Overwrite theirs replaces only the parts you both changed; their other changes stay.'
    : 'Overwrite theirs replaces their changes with yours.';
  const actionProps = { 'aria-disabled': busy || undefined };
  // Leaving mid-run would drop the run's outcome and hand the editor back while its write is still in flight.
  const cancel = () => running.current || onCancel();

  const overwrite = currentEtag && (
    <Button variant="danger" {...actionProps} onClick={() => run(() => onForceSave(currentEtag))}>
      Overwrite theirs
    </Button>
  );
  const discard = (
    <Button
      variant={hasDiff ? 'secondary' : 'primary'}
      {...actionProps}
      onClick={() => busy || setReloadConfirmationConflict(conflict)}
    >
      Discard mine and reload
    </Button>
  );
  const download = !currentEtag && (
    <Button variant="secondary" onClick={onDownload}>
      Download my version
    </Button>
  );

  let footer: ReactNode;
  if (showReloadConfirm) {
    footer = (
      <>
        <Button variant="ghost" {...actionProps} onClick={() => busy || setReloadConfirmationConflict(null)}>
          Cancel
        </Button>
        <Button
          variant="danger"
          {...actionProps}
          onClick={() =>
            run(async () => {
              await onReload();
              setReloadConfirmationConflict(null);
            })
          }
        >
          Yes, discard mine
        </Button>
      </>
    );
  } else if (hasDiff && reviewing) {
    footer = (
      <>
        <Button variant="ghost" {...actionProps} onClick={() => busy || setReviewing(false)}>
          Back
        </Button>
        {download}
        {discard}
        {overwrite}
      </>
    );
  } else if (hasDiff) {
    footer = (
      <>
        <Button variant="ghost" {...actionProps} onClick={cancel}>
          Cancel
        </Button>
        {download}
        {overwrite}
        <Button variant="primary" {...actionProps} onClick={() => busy || setReviewing(true)}>
          Review changes
        </Button>
      </>
    );
  } else {
    footer = (
      <>
        <Button variant="ghost" {...actionProps} onClick={cancel}>
          Cancel
        </Button>
        {download}
        {overwrite}
        {discard}
      </>
    );
  }

  return (
    <Dialog.Root open onOpenChange={(open) => open || cancel()}>
      <Dialog.Content size={reviewing && hasDiff ? 'lg' : 'md'}>
        <Dialog.Header title={title} />
        <Dialog.Body className="text-sm leading-5">
          <div>
            <p className="text-foreground mb-2" data-testid="conflict-main-message">
              {hasDiff
                ? `${fieldConflicts.length} ${fieldConflicts.length === 1 ? 'field differs' : 'fields differ'}.`
                : 'Your save was not applied because a newer version was saved.'}
            </p>
            <p className="text-muted">
              {currentEtag
                ? `${overwriteText} Discard mine and reload loses your unsaved changes.`
                : 'Discard mine and reload loses your unsaved changes; download your version first to keep a copy.'}
            </p>

            {reviewing && hasDiff && (
              <Table className="mt-4 table-fixed">
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Field</TableHeaderCell>
                    <TableHeaderCell>Theirs</TableHeaderCell>
                    <TableHeaderCell>Yours</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {fieldConflicts.map((field) => {
                    const label = resolveConflictLabel(field.anchor, theirData, config);
                    return (
                      <TableRow key={field.anchor}>
                        <TableCell className="align-top">
                          {label.component ? `${label.component}: ${label.field}` : label.field}
                        </TableCell>
                        {(['theirs', 'ours'] as const).map((side) => {
                          const value = valueText(field[side]);
                          return (
                            <TableCell key={side} className="align-top break-words">
                              {value.json ? (
                                <pre className="font-mono text-[0.75rem] whitespace-pre-wrap max-h-[min(240px,30dvh)] overflow-auto">
                                  {value.text}
                                </pre>
                              ) : (
                                value.text
                              )}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}

            {conflictDetails && !reviewing && (
              <Banner variant="warning" layout="inline" title="Changes detected:" className="mt-4">
                {hasMetaChanges && hasContentChanges && (
                  <p data-testid="conflict-details">Both metadata and content have been modified.</p>
                )}
                {hasMetaChanges && !hasContentChanges && (
                  <p data-testid="conflict-details">Only metadata has changed.</p>
                )}
                {!hasMetaChanges && hasContentChanges && (
                  <p data-testid="conflict-details">Only content has changed.</p>
                )}
                {!hasMetaChanges && !hasContentChanges && <p data-testid="conflict-details">Content unchanged.</p>}
              </Banner>
            )}

            {conflictDetails?.currentMeta && !reviewing && (
              <div className="mt-4 p-4 bg-subtle text-foreground rounded-[12px]">
                <h3 className="font-semibold mb-2 text-foreground">Current metadata:</h3>
                <dl className="space-y-1">
                  {Object.entries(conflictDetails.currentMeta).map(([key, value]) => (
                    <div key={key} className="flex">
                      <dt className="font-medium capitalize mr-2 text-foreground">{key}:</dt>
                      <dd className="text-foreground">
                        {key === 'publishAt' && typeof value === 'string'
                          ? `Publish on ${new Date(value).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`
                          : typeof value === 'string'
                            ? value
                            : JSON.stringify(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
          {showReloadConfirm && (
            <p className="mt-4 text-danger font-medium" data-testid="conflict-discard-warning">
              Discard your unsaved changes and reload? They cannot be recovered.
            </p>
          )}
          {notice && (
            <Banner variant="warning" layout="inline" className="mt-4">
              <p>{notice}</p>
            </Banner>
          )}
          {error && (
            <Banner variant="danger" layout="inline" title="That did not work" className="mt-4">
              <p>{error}</p>
            </Banner>
          )}
        </Dialog.Body>
        <Dialog.Footer>{footer}</Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
