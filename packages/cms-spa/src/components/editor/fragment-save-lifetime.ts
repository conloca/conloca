import {
  type ContentAPIClient,
  getContentAPIClient,
  type LocalizedEntry,
  useLocalizedContent,
} from '@conloca/content-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { contentWriteOwner } from '../../write-access.js';

type LocaleWrites = Map<string, Set<Promise<void>>>;
const pendingWrites = new WeakMap<ContentAPIClient, Map<string, LocaleWrites>>();

/** A request can finish after its editor unmounts; keep its lifetime scoped to the same content client. */
export function trackFragmentSave<T>(
  client: ContentAPIClient,
  id: string,
  locale: string,
  request: Promise<T>,
): Promise<T> {
  const owner = contentWriteOwner(client);
  const writes = pendingWrites.get(owner) ?? new Map<string, LocaleWrites>();
  const locales = writes.get(id) ?? new Map<string, Set<Promise<void>>>();
  const requests = locales.get(locale) ?? new Set<Promise<void>>();
  const settled = request.then(
    () => undefined,
    () => undefined,
  );
  requests.add(settled);
  locales.set(locale, requests);
  writes.set(id, locales);
  pendingWrites.set(owner, writes);
  void settled.then(() => {
    requests.delete(settled);
    if (requests.size === 0) locales.delete(locale);
    if (locales.size === 0) writes.delete(id);
    if (writes.size === 0) pendingWrites.delete(owner);
  });
  return request;
}

/** Wait for every write already sent for this document without retaining its text or treating a rejection as saved. */
export function pendingFragmentSave(client: ContentAPIClient, id: string, locale: string): Promise<void> | null {
  const requests = pendingWrites.get(contentWriteOwner(client))?.get(id)?.get(locale);
  return requests?.size ? Promise.all(requests).then(() => undefined) : null;
}

/** Until a bare link resolves, any earlier write to this fragment might be the one the host must wait for. */
export function hasPendingFragmentSave(client: ContentAPIClient, id: string, locale: string): boolean {
  const locales = pendingWrites.get(contentWriteOwner(client))?.get(id);
  return !!locales && (!locale || locales.has(locale));
}

const SAVE_WAIT_TIMEOUT_MS = 30_000;
const SAVE_WAIT_FAILURE = 'The previous save has not finished. Try again or go back.';

/** A deadline reports an unknown write outcome; it never forgets or releases that write. */
export function waitForFragmentSave(pending: Promise<void> | null): Promise<void> {
  if (!pending) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(SAVE_WAIT_FAILURE)), SAVE_WAIT_TIMEOUT_MS);
    void pending.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

interface FragmentArrival {
  client: ContentAPIClient;
  id: string;
  locale: string;
  pending: boolean;
  ready?: boolean;
  waitError?: string;
}

export const NOT_MDX_FRAGMENT = 'This is not MDX fragment content.';
export const RECONNECT = 'Reconnect to load this fragment.';

/** The first translation sets the manifest type. Another file can even be decoded as text under that type. */
export function isMdxFragment(
  entry: LocalizedEntry | null | undefined,
  id: string,
  locale: string,
): entry is LocalizedEntry & { localized: { content: { mdx: string } } } {
  return (
    entry?.kind === 'fragment' &&
    entry.id === id &&
    entry.type === 'mdx' &&
    entry.localized.locale === locale &&
    typeof entry.localized.content?.mdx === 'string' &&
    !/\.(vx)?json$/i.test(entry.localized.sourcePath ?? '')
  );
}

/** A reopened editor must read after earlier writes settle, before MDX takes its one-time initial value. */
export function useFragmentContent(id: string, locale: string) {
  const client = contentWriteOwner(getContentAPIClient());
  const queryClient = useQueryClient();
  const arrive = (): FragmentArrival => ({ client, id, locale, pending: hasPendingFragmentSave(client, id, locale) });
  // Snapshot once per arrival: this editor's own later saves must never restart admission.
  const [snapshot, setSnapshot] = useState(arrive);
  let current = snapshot;
  if (snapshot.client !== client || snapshot.id !== id || snapshot.locale !== locale) {
    current = arrive();
    setSnapshot(current);
  }
  const loaded = useLocalizedContent(current.ready ? id : '', locale, undefined, false);

  useEffect(() => {
    if (current.ready || current.waitError) return undefined;
    // The previous editor can start its first write or queue another after render, before passive cleanup.
    if (!current.pending && hasPendingFragmentSave(client, id, locale)) {
      setSnapshot({ ...current, pending: true });
      return undefined;
    }
    // Before selection a pending write only enables recovery. Then wait for every still-active write in that locale.
    if (!locale) return undefined;
    const pending = current.pending ? pendingFragmentSave(client, id, locale) : null;
    let active = true;
    void waitForFragmentSave(pending)
      .then(async () => {
        if (!active) return;
        // A fresh manifest cannot confirm the body: even a cached absence or in-flight read may predate this opening.
        await queryClient.resetQueries({ queryKey: ['content', id, locale], exact: true });
        if (active) setSnapshot({ ...current, pending: false, ready: true });
      })
      .catch(() => {
        if (active) setSnapshot({ ...current, waitError: SAVE_WAIT_FAILURE });
      });
    return () => {
      active = false;
    };
  }, [current, queryClient, client, id, locale]);

  // A guarded switch already read the destination after its writes. Reuse that reply without remounting the chrome.
  const markLocaleLoaded = (entry: LocalizedEntry) => {
    const nextLocale = entry.localized.locale;
    queryClient.setQueryData(['content', id, nextLocale], entry);
    setSnapshot({ client, id, locale: nextLocale, pending: false, ready: true });
  };

  const data = isMdxFragment(loaded.data, id, locale) ? loaded.data : null;
  const error = loaded.isPending && loaded.isPaused ? RECONNECT : loaded.error?.message;
  return {
    data,
    error: error ?? (loaded.data && !data ? NOT_MDX_FRAGMENT : null),
    isLoading: !current.ready || loaded.isLoading,
    pendingOnArrival: current.pending,
    waitError: current.waitError,
    retrySaveWait: () => setSnapshot(arrive()),
    markLocaleLoaded,
  };
}
