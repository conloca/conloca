import {
  type ContentManifest,
  getContentAPIClient,
  isRetryableReadFailure,
  keepRefusal,
  type LocalizedEntry,
} from '@conloca/content-api-client';
import { onlineManager, replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { EDITOR_DIRTY_CHANGED_EVENT, isOpenEditorDirty } from '../../editor-flush.js';
import { useDocChannel } from '../../live/doc-channel.js';
import type { PageSchemaDescriptor } from '../../page-schemas.js';
import { holdsDrafts } from '../../selected-block.js';
import { extractPageMetadata } from '../../utils/pageMetadata.js';
import { useEntryDeadline } from './use-entry-deadline.js';

/** A scoped list hint supplies routing metadata only. Neither it nor a stored etag proves a live body is current. */
export const PageBodyVersions = createContext<{
  readHint?: ContentManifest;
  confirmed?: ContentManifest;
  cached?: ContentManifest;
  checkingList?: boolean;
  takeBody?: (id: string, locale: string) => Promise<LocalizedEntry | null> | undefined;
  /** The refused read of the page's versions, while the open editor is kept for its unsaved edits. */
  refusal?: { error: Error; retry: () => void; isRetrying: boolean };
  /** Opens the page afresh, without the unsaved edits. */
  dropDraft?: () => void;
}>({});

function matchesVersion(
  entry: LocalizedEntry | null | undefined,
  manifest: ContentManifest | undefined,
  id: string,
  locale: string,
) {
  const etag = manifest?.locales[locale]?.etag;
  return (
    !!etag &&
    manifest?.id === id &&
    entry?.id === id &&
    entry.site === manifest.site &&
    entry.localized.locale === locale &&
    entry.localized.etag === etag
  );
}

const REMOVED_PAGE_VERSION = new Error('This page version no longer exists.');

function hintForLocale(hint: ContentManifest | undefined, id: string, locale: string) {
  // biome-ignore lint/suspicious/noPrototypeBuiltins: the standalone editor targets ES2020.
  return hint?.id === id && Object.prototype.hasOwnProperty.call(hint.locales, locale) && hint.locales[locale]
    ? hint
    : undefined;
}
/** Saved MDX reads the target before replacing its buffer so a failed language switch leaves the draft intact. */
export function useReadPageLocale(id: string) {
  const { confirmed, cached, readHint } = useContext(PageBodyVersions);
  const client = useQueryClient();
  return async (locale: string) => {
    const state = client.getQueryState<LocalizedEntry | null>(['content', id, locale]);
    if (
      !onlineManager.isOnline() &&
      state?.status === 'success' &&
      matchesVersion(state.data, confirmed ?? cached, id, locale)
    )
      return state.data;
    const hint = hintForLocale(confirmed ?? readHint, id, locale);
    const api = getContentAPIClient();
    return hint ? api.getLocalizedWithManifest(hint, locale) : api.getLocalized(id, locale);
  };
}
export function subscribeDirty(notify: () => void) {
  window.addEventListener(EDITOR_DIRTY_CHANGED_EVENT, notify);
  return () => window.removeEventListener(EDITOR_DIRTY_CHANGED_EVENT, notify);
}

/** Whether a field holds typed text that is not in the edited text yet, kept up to date. */
export function useHoldsDrafts(): boolean {
  return useSyncExternalStore(subscribeDirty, holdsDrafts, () => false);
}

/** Whether the open editor holds edits that are not saved, kept up to date. */
export function useOpenEditorDirty(): boolean {
  return useSyncExternalStore(subscribeDirty, isOpenEditorDirty, () => false);
}

/**
 * A previous visit's body must not initialize the draft until its revision is known. `keepsRemoved`: a page removed
 * while it has unsaved edits stays open with them, for an editor that says itself why they cannot be saved. `touched`:
 * the open editor was worked in, so it outlasts a read that got no answer as one with unsaved edits does.
 */
export function usePageBody(id: string, locale: string, keepsRemoved = false, touched = false) {
  const { confirmed, cached, checkingList, readHint, takeBody } = useContext(PageBodyVersions);
  const client = useQueryClient();
  const key = ['content', id, locale];
  const hint = hintForLocale(confirmed ?? readHint, id, locale);
  const api = getContentAPIClient();
  const query = useQuery({
    queryKey: key,
    queryFn: keepRefusal(
      () =>
        takeBody?.(id, locale) ?? (hint ? api.getLocalizedWithManifest(hint, locale) : api.getLocalized(id, locale)),
    ),
    refetchOnMount: 'always',
    enabled: !!id && !!locale,
  });

  // Live switches reuse the observer. Unlike saved switches they haven't read the target, and a fresh key
  // skips the automatic fetch. Request just that missing read without changing focus or reconnect freshness.
  const live = useDocChannel();
  const selected = useRef({ id, locale });
  const needsRead =
    !query.isFetching && !query.isPaused && query.isSuccess && !query.isFetchedAfterMount && !query.isStale;
  useEffect(() => {
    if (selected.current.id === id && selected.current.locale === locale) return;
    selected.current = { id, locale };
    if (live && id && locale && needsRead) void query.refetch({ cancelRefetch: false });
  }, [id, locale, live, needsRead, query.refetch]);

  const [baseline, setBaseline] = useState<LocalizedEntry | null>(null);
  const dirty = useOpenEditorDirty();
  const admitted = baseline?.id === id && baseline.localized.locale === locale ? baseline : null;
  const offline = query.isPaused && !query.error && matchesVersion(query.data, confirmed ?? cached, id, locale);

  // On a list open, two independent reads race. If the full manifest names a different revision, re-read
  // once for that revision. After that the localized read wins: a live body's etag can be newer than its manifest.
  const started = useRef<{ id: string; locale: string; etag: string } | null>(null);
  const [settled, setSettled] = useState<{
    id: string;
    locale: string;
    etag: string;
    response: LocalizedEntry | null;
  } | null>(null);
  const etag = confirmed?.locales[locale]?.etag;
  const mismatch =
    !!readHint &&
    !!etag &&
    !!query.data &&
    query.isFetchedAfterMount &&
    !query.error &&
    query.data.localized.etag !== etag;
  const checking = mismatch && !(settled?.id === id && settled.locale === locale && settled.etag === etag);
  useEffect(() => {
    if (!checking || !etag || query.isFetching || query.isPaused) return;
    const previous = started.current;
    if (previous?.id === id && previous.locale === locale && previous.etag === etag) return;
    const attempt = { id, locale, etag };
    started.current = attempt;
    void query.refetch({ cancelRefetch: false }).then((result) => {
      if (started.current === attempt) setSettled({ ...attempt, response: result.isSuccess ? result.data : null });
    });
  }, [checking, etag, id, locale, query.isFetching, query.isPaused, query.refetch]);

  // Live, every edit is in the shared doc and nothing is dirty: a read that fails says nothing about the open editor.
  const retryableError =
    admitted && (dirty || live || touched) && isRetryableReadFailure(query.error) ? query.error : null;
  const missing = !!admitted && query.isFetchedAfterMount && query.data === null;
  const keepRemoved = missing && dirty && keepsRemoved;
  const removed = missing && !keepRemoved;
  const error = removed ? REMOVED_PAGE_VERSION : retryableError ? null : query.error;
  // Only protect a body actually admitted in this mount, and one still being checked against the manifest does not
  // replace it yet. Null and terminal refusals always withdraw it.
  const keepDraft = !!admitted && (dirty || checking) && (!!query.data || keepRemoved) && !error;
  const accepted = offline || (query.isFetchedAfterMount && !checking) || (admitted && query.data === admitted);
  // Closed by `error`, unsaved edits still belong to the body they were made on: it is what they are saved against later.
  const closedDraft = dirty && !live && !!error;
  const data = keepDraft || closedDraft ? (admitted ?? undefined) : !error && accepted ? query.data : undefined;
  useEffect(() => {
    if (data !== undefined && data !== baseline) setBaseline(data);
    else if (error && !removed && baseline && !closedDraft) setBaseline(null);
  }, [data, baseline, error, removed, closedDraft]);
  const waitingForVersions = checkingList && data === null;
  const waiting = (!data && !error && (query.isFetching || checking)) || !!waitingForVersions;
  const deadline = useEntryDeadline(`${id}:${locale}`, waiting);
  const retry = () => {
    deadline.restart();
    const queryKey = waitingForVersions ? ['content', id] : key;
    void client.cancelQueries({ queryKey, exact: true }).then(() => client.refetchQueries({ queryKey, exact: true }));
  };
  // Settings edit the server's snapshot, independently of the draft's body. The dialog must hold on to the
  // settings and etag of that same snapshot even if another read finishes before the person presses Save.
  const stored = data && query.data?.id === id && query.data.localized.locale === locale ? query.data : undefined;
  const settings = keepRemoved && admitted ? admitted : stored;
  const acknowledgeSettings = (
    bodyEtag: string,
    formEtag: string,
    writeEtag: string,
    readBack: LocalizedEntry | null | undefined,
    setBodyEtag: (etag: string) => void,
    descriptor: PageSchemaDescriptor | null,
  ) => {
    if (!readBack) {
      // No paired read-back. Clear a confirmed deletion; otherwise recheck before offering settings again.
      if (readBack === null) client.setQueryData(key, null);
      else void query.refetch();
      return undefined;
    }
    if (!data || readBack.id !== id || readBack.site !== data.site || readBack.localized.locale !== locale)
      return undefined;
    // The page also holds someone else's change: the form goes on from what it sent, so its next save merges again.
    if (writeEtag !== readBack.localized.etag) return { etag: writeEtag };
    // The form's own acknowledgement is independent of whether this write may advance a dirty body.
    if (
      bodyEtag === data.localized.etag &&
      formEtag === bodyEtag &&
      replaceEqualDeep(data.localized.content, readBack.localized.content) === data.localized.content
    ) {
      setBaseline((previous) =>
        previous && previous.id === id && previous.localized.locale === locale && previous.localized.etag === bodyEtag
          ? { ...readBack, localized: { ...readBack.localized, content: previous.localized.content } }
          : previous,
      );
      setBodyEtag(writeEtag);
    }
    return { page: extractPageMetadata(readBack, descriptor), etag: writeEtag };
  };
  return {
    data,
    settings,
    acknowledgeSettings,
    reconciled: settled?.id === id && settled.locale === locale ? settled.response : null,
    isLoading: query.isLoading || waiting,
    error,
    retryableError,
    isRetrying: query.isFetching,
    isPaused: query.isPaused,
    timedOut: deadline.expired,
    retry,
  };
}
