import { contentEtag, getContentAPIClient, localesOf, useDeleteContent } from '@conloca/content-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { countHeldDataValues } from '../../live/data-binding.js';
import { type DocChannel, useDocChannel } from '../../live/doc-channel.js';
import { useSiteLanguages } from '../../site-languages.js';
import { DeleteConfirmDialog } from '../dialogs/DeleteConfirmDialog.js';
import { type DialogFailure, resultFailure, thrownFailure } from '../dialogs/DialogFailure.js';
import type { DataRow } from './data-page-model.js';
import { type DeleteChoices, deleteChoices } from './languages.js';
import { localeLabel } from './locale-label.js';

/** Longer than a host takes to answer a flush (25 s), so its own reason shows when it has one. */
const SAVE_WAIT_MS = 30_000;

const CHANGED: DialogFailure = {
  message: 'This entry changed just now. Confirm Delete again to delete it as it is now.',
};

/** Waits until the user's live edits are stored; resolves why nothing may be deleted when they are not. */
async function saveFailure(channel: DocChannel): Promise<DialogFailure | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), SAVE_WAIT_MS);
  });
  const saved = await Promise.race([channel.flush(), timedOut]);
  clearTimeout(timer);
  if (saved?.ok) return undefined;
  const status = channel.held() === null ? channel.status() : null;
  // A host also answers not ok when no edit is owed, as for a page it made read-only. Its status arrives before its
  // answer.
  if (saved && status?.pending === false) return undefined;
  const reason =
    saved && status?.connection !== 'syncing' ? saved.message : 'It is still being saved. Try again in a moment.';
  return { message: `Nothing was deleted: your last edit isn't saved. ${reason}` };
}

/**
 * The tag the server checks a delete against, read now: a list's tags lag behind live edits. `locale` reads that
 * version's, none the whole entry's; `undefined` once it is gone.
 */
async function currentEtag(id: string, locale: string | undefined): Promise<string | undefined> {
  const client = getContentAPIClient();
  if (locale) return (await client.getLocalized(id, locale))?.localized.etag;
  const entry = await client.getContent(id);
  return entry
    ? contentEtag(Object.fromEntries(Array.from(localesOf(entry), (version) => [version.locale, version.etag])))
    : undefined;
}

/**
 * Each confirm reads the version again, so a refusal as stale is a change since that read, which confirming again
 * takes in: nothing to reload, and nobody else to blame (it may be the user's own live edit).
 */
function retryable(failure: DialogFailure): DialogFailure {
  return failure.reload ? CHANGED : failure;
}

/** An entry being asked about: its row, what it is called, and what the last try found or is doing. */
interface Deleting {
  row: DataRow;
  /** What was on offer as it was asked: languages that arrive later must not change what a button deletes. */
  choices: DeleteChoices;
  name: string;
  failure?: DialogFailure;
  /** What a try that did not go through asked to delete; trying again never takes in a change made since. */
  tried?: { locale?: string; etag: string };
  /** The delete under way: of `locale`'s version, or of the whole entry without one. */
  running?: { locale?: string };
}

/**
 * Deletes a table's entry after asking: `request` is the table's `onDelete`, `dialog` the question to render. An entry
 * with versions in several of the site's languages is deleted in all of them, or its page-language version alone when
 * it has one. What is already gone counts as deleted. `onDeleted` runs once something is deleted, with the language
 * when only that version went. Live, the delete first waits for the user's own edits to be stored, and refuses when
 * someone else changed the open version meanwhile. Leaving the page takes the question away: nothing is sent after.
 */
export function useRowDelete(pageLocale: string, onDeleted?: (locale?: string) => void) {
  const deleteContent = useDeleteContent();
  const queryClient = useQueryClient();
  const channel = useDocChannel();
  const site = useSiteLanguages();
  const [deleting, setDeleting] = useState<Deleting>();
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const { allLanguages, version }: DeleteChoices = deleting ? deleting.choices : { allLanguages: false };

  /** Deletes the entry's version in `locale`, or without one the whole entry. */
  const confirmDelete = async (locale?: string) => {
    if (!deleting || deleting.running) return;
    const { id } = deleting.row;
    const locales = Object.keys(deleting.row.locales);
    let tried = deleting.tried?.locale === locale ? deleting.tried : undefined;
    const fail = (failure: DialogFailure) =>
      setDeleting({ ...deleting, failure, tried: failure === CHANGED ? undefined : tried });
    let changed = false;
    const stopWatching = channel?.on('changed', ({ pageId }) => {
      if ((locale ? [locale] : locales).some((code) => pageId === `data:${id}:${code}`)) changed = true;
    });
    setDeleting({ ...deleting, failure: undefined, running: { locale } });
    for (const code of locales) countHeldDataValues(`${id}:${code}`, false);
    try {
      const unsaved = channel && (await saveFailure(channel));
      if (unsaved) {
        fail(unsaved);
        return;
      }
      const etag = await currentEtag(id, locale);
      if (etag !== undefined && (changed || (tried && tried.etag !== etag))) {
        fail(CHANGED);
        return;
      }
      if (etag === undefined) {
        // Gone already, as asked: the lists catch up.
        void queryClient.invalidateQueries({ queryKey: ['data'] });
      } else {
        if (left.current) return;
        tried = { locale, etag };
        // With a locale it deletes that version, and the lists drop it, so the row reads in another language at once.
        const result = await deleteContent.mutateAsync({ id, etag, locale });
        if (!result.success) {
          fail(retryable(resultFailure(result, 'Failed to delete entry')));
          return;
        }
      }
      setDeleting(undefined);
      onDeleted?.(locale);
      // A version made again later must not show this one's values or tag; the panel let go of it in onDeleted.
      if (locale) queryClient.removeQueries({ queryKey: ['content', id, locale], exact: true });
    } catch (err) {
      fail(retryable(thrownFailure(err, 'Failed to delete entry. Please try again.')));
    } finally {
      stopWatching?.();
      for (const code of locales) countHeldDataValues(`${id}:${code}`, true);
    }
  };

  const running = deleting?.running;
  return {
    request: (row: DataRow, name: string) => setDeleting({ row, choices: deleteChoices(row, pageLocale, site), name }),
    dialog: (
      <DeleteConfirmDialog
        isOpen={deleting !== undefined}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(undefined)}
        title="Delete data entry"
        message={
          version
            ? `Delete only the ${localeLabel(version)} version, or this entry in all languages?`
            : 'Are you sure you want to delete this data entry?'
        }
        itemName={deleting?.name}
        isDeleting={running !== undefined}
        failure={deleting?.failure}
        confirmLabel={allLanguages ? 'Delete in all languages' : undefined}
        alternative={
          version
            ? {
                label: `Delete ${localeLabel(version)} version`,
                onChoose: () => void confirmDelete(version),
                pending: running?.locale === version,
              }
            : undefined
        }
      />
    ),
  };
}
