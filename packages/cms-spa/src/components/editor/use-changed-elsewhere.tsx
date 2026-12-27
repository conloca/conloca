import type { LocalizedEntry } from '@conloca/content-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { CHANGED_ELSEWHERE_EVENT } from '../../editor-flush.js';
import { usePagesAutosave } from '../../hooks/usePagesAutosave.js';
import { holdsDrafts } from '../../selected-block.js';
import { FrameNotices } from '../notices/FrameNoticeRow.js';

interface OpenText {
  /** The entry as last read. */
  read: LocalizedEntry | null | undefined;
  /** The version the text on screen was made from. */
  etag: string;
  /** The text is not saved. */
  dirty: boolean;
  /** Loading the editor again, or replacing its text, would lose work or get in the way of a save. */
  busy: boolean;
}

/**
 * Keeps a text that is stored by Save open on local files while another program changes content: the server merges
 * unsaved text with the file at the next save. `newer` is the stored version to show in place of the text on screen,
 * null until nothing is unsaved; `unseen` until then: the author is to be told with {@link ChangedElsewhereNotice}.
 * A text typed in since it was opened stays open once saved too: the dev server tells of one change several times, for
 * seconds, and loading again after the save would take the author's caret.
 * A key typed just now may be in its field only, before `dirty` tells of it (see `trackDraft`), so whoever shows `newer`
 * asks `holdsDrafts` first and waits while a field holds some. Nothing is written for the author, who may take it back.
 */
export function useChangedElsewhere({ read, etag, dirty, busy }: OpenText) {
  const local = usePagesAutosave();
  const client = useQueryClient();
  // From the cache itself: right after a save, `read` may still be the version before it.
  const stored = read && client.getQueryData<LocalizedEntry | null>(['content', read.id, read.localized.locale]);
  const newer = local && stored && stored.localized.etag !== etag ? stored : null;
  const typedIn = useRef(false);

  // Not for what a field still holds, which may be taken back. Asked at each render: a save has the field write its text
  // while `dirty` stays true.
  useEffect(() => {
    if (dirty && !holdsDrafts()) typedIn.current = true;
  });
  useEffect(() => {
    if (!local) return undefined;
    const stay = (event: Event) => {
      if (busy || typedIn.current || holdsDrafts()) event.preventDefault();
    };
    window.addEventListener(CHANGED_ELSEWHERE_EVENT, stay);
    return () => window.removeEventListener(CHANGED_ELSEWHERE_EVENT, stay);
  }, [local, busy]);

  return { newer: busy ? null : newer, unseen: newer !== null && dirty };
}

/** Above the text: its file has a version the author does not see yet, and what Save does with it. */
export function ChangedElsewhereNotice({ what }: { what: 'page' | 'fragment' }) {
  return (
    <FrameNotices
      notices={[
        {
          id: 'changed-elsewhere',
          kind: 'unsaved',
          tone: 'warning',
          text: `This ${what} changed elsewhere. Saving keeps both changes, and asks first if both changed the same text.`,
        },
      ]}
    />
  );
}
