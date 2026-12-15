/** Object URLs of media bytes loaded through `UIConfig.loadMedia`, for surfaces that cannot point `<img>` at a media route. */
import { useRef, useSyncExternalStore } from 'react';
import { getUIConfig } from '../ui-config.js';
import type { MediaLoadInput } from './protocol.js';

/** shortcut: count cap, not bytes; switch to a byte budget if large libraries show memory pressure. */
export const MEDIA_CACHE_LIMIT = 300;

/** A failed load is tried again on the first read after this long, so a busy or briefly missing image recovers. */
export const MEDIA_RETRY_AFTER_MS = 30_000;

export type MediaLoadOptions = Pick<MediaLoadInput, 'width'>;

function cacheKey(route: MediaLoadInput['route'], path: string, width?: number): string {
  return width === undefined ? `${route}:${path}` : `w${width}:${route}:${path}`;
}

/** Where the bytes of a path stand. */
export type MediaLoadState = { status: 'loaded'; url: string } | { status: 'loading' } | { status: 'failed' };

/** No `url` means loading, or failed when `failedAt` is set. */
interface MediaEntry {
  url?: string;
  blob?: Blob;
  failedAt?: number;
  version?: number;
  /** Settles when the load does, whether it loaded, failed or was discarded. */
  loaded?: Promise<void>;
}

// Map order is recency: a read moves its entry to the end, eviction takes from the front.
const entries = new Map<string, MediaEntry>();
const listeners = new Set<() => void>();
const keyListeners = new Map<string, Set<() => void>>();
const clearListeners = new Set<() => void>();
let collecting: Set<string> | undefined;
let version = 0;
// Bumped by every clear, so a mounted hook stops holding on to a URL from before the clear.
let generation = 0;

function notify(key?: string, entry?: MediaEntry) {
  version += 1;
  if (key !== undefined && entry) {
    entry.version = version;
    const group = keyListeners.get(key);
    if (group) for (const listener of group) listener();
  } else {
    generation = version;
    for (const listener of clearListeners) listener();
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function currentVersion() {
  return version;
}

/** The entry for `key`, moved to most recently used when it holds a URL. */
function touch(key: string): MediaEntry | undefined {
  const entry = entries.get(key);
  if (entry?.url) {
    entries.delete(key);
    entries.set(key, entry);
  }
  return entry;
}

// Visible canvas images keep their URLs even when the page itself exceeds the cache limit.
let held = 0;
let trimQueued = false;

function evict(newest?: MediaEntry) {
  if (held <= MEDIA_CACHE_LIMIT) return;
  for (const [key, entry] of entries) {
    if (held <= MEDIA_CACHE_LIMIT) return;
    if (!entry.url || entry === newest || keyListeners.has(key)) continue;
    URL.revokeObjectURL(entry.url);
    entries.delete(key);
    held -= 1;
  }
}

/**
 * The entry of `path` on `route`: a hit refreshes its recency; a miss, or a failure older than
 * `MEDIA_RETRY_AFTER_MS`, starts its one load. `undefined` without a loader.
 */
function entryFor(route: MediaLoadInput['route'], path: string, width?: number): MediaEntry | undefined {
  const key = cacheKey(route, path, width);
  collecting?.add(key);
  const entry = touch(key);
  if (entry && (entry.failedAt === undefined || Date.now() - entry.failedAt < MEDIA_RETRY_AFTER_MS)) return entry;
  const loadMedia = getUIConfig().loadMedia;
  if (!loadMedia) return undefined;
  const pending: MediaEntry = {};
  entries.set(key, pending);
  pending.loaded = loadMedia(width === undefined ? { route, path } : { route, path, width }).then(
    (blob) => {
      // Cleared (or replaced) while loading: these bytes may be stale.
      if (entries.get(key) !== pending) return;
      pending.url = URL.createObjectURL(blob);
      pending.blob = blob;
      touch(key);
      held += 1;
      evict(pending);
      notify(key, pending);
    },
    () => {
      if (entries.get(key) !== pending) return;
      pending.failedAt = Date.now();
      notify(key, pending);
      // Mounted images read again when the retry is due.
      setTimeout(() => {
        if (entries.get(key) === pending) notify(key, pending);
      }, MEDIA_RETRY_AFTER_MS);
    },
  );
  return pending;
}

/** Where the bytes of `path` on `route` stand; starts the load on a miss. `undefined` without a loader. */
export function mediaLoadState(
  route: MediaLoadInput['route'],
  path: string,
  options?: MediaLoadOptions,
): MediaLoadState | undefined {
  const entry = entryFor(route, path, options?.width);
  if (entry === undefined) return undefined;
  if (entry.url) return { status: 'loaded', url: entry.url };
  return entry.failedAt === undefined ? { status: 'loading' } : { status: 'failed' };
}

/**
 * The object URL of `path` on `route`: a hit refreshes its recency; a miss starts one load and
 * returns `undefined` (so does a key that is loading or failed, and every key without a loader).
 */
export function mediaObjectUrl(
  route: MediaLoadInput['route'],
  path: string,
  options?: MediaLoadOptions,
): string | undefined {
  return entryFor(route, path, options?.width)?.url;
}

/** The object URL and bytes of `path` on `route` once loaded through the same cache; `undefined` if that fails or there is no loader. */
export async function loadedMedia(
  route: MediaLoadInput['route'],
  path: string,
  options?: MediaLoadOptions,
): Promise<{ url: string; blob: Blob } | undefined> {
  const entry = entryFor(route, path, options?.width);
  await entry?.loaded;
  return entry?.url && entry.blob ? { url: entry.url, blob: entry.blob } : undefined;
}

/** Revokes every URL and forgets every key, failed ones included; loads still running are discarded when they land. */
export function clearMediaCache(): void {
  for (const entry of entries.values()) if (entry.url) URL.revokeObjectURL(entry.url);
  entries.clear();
  held = 0;
  notify();
}

/** Runs a synchronous reader and records the distinct cache entries it consulted. */
export function collectMediaKeys<T>(read: () => T) {
  const previous = collecting;
  const keys = new Set<string>();
  collecting = keys;
  try {
    return { value: read(), keys: [...keys] };
  } finally {
    collecting = previous;
    if (previous) for (const key of keys) previous.add(key);
  }
}

/** Changes when a watched entry settles, is ready for retry, or the cache is cleared. */
export function useMediaKeysVersion(keys: readonly string[]): string {
  function listen(listener: () => void) {
    clearListeners.add(listener);
    for (const key of keys) {
      let group = keyListeners.get(key);
      if (!group) {
        group = new Set();
        keyListeners.set(key, group);
      }
      group.add(listener);
    }
    return () => {
      clearListeners.delete(listener);
      for (const key of keys) {
        const group = keyListeners.get(key);
        group?.delete(listener);
        if (!group?.size) keyListeners.delete(key);
      }
      // React may immediately resubscribe to the same keys during this commit.
      if (held > MEDIA_CACHE_LIMIT && !trimQueued) {
        trimQueued = true;
        queueMicrotask(() => {
          trimQueued = false;
          evict();
        });
      }
    };
  }
  function snapshot() {
    let latest = generation;
    let missing = 0;
    for (const key of keys) {
      const entry = entries.get(key);
      // A placeholder's entry can settle and be evicted between render and subscription.
      if (entry) latest = Math.max(latest, entry.version ?? 0);
      else missing += 1;
    }
    return `${latest}:${missing}`;
  }
  return useSyncExternalStore(listen, snapshot, snapshot);
}

/** A number that changes whenever a URL arrives or the cache is cleared; re-renders the caller then. */
export function useMediaCacheVersion(): number {
  return useSyncExternalStore(subscribe, currentVersion, currentVersion);
}

/**
 * The object URL of `path` on `route`, re-rendering when it arrives. Once shown, a URL stays
 * for the same key until the cache is cleared, even if eviction drops its entry meanwhile, so
 * a mounted thumbnail neither flickers nor loads again.
 */
export function useMediaObjectUrl(
  route: MediaLoadInput['route'],
  path: string,
  options?: MediaLoadOptions,
  load = true,
): string | undefined {
  useMediaCacheVersion();
  const key = cacheKey(route, path, options?.width);
  const shown = useRef<{ key: string; url: string; generation: number } | undefined>(undefined);
  if (shown.current?.key === key && shown.current.generation === generation) {
    touch(key);
    return shown.current.url;
  }
  const url = load ? mediaObjectUrl(route, path, options) : touch(key)?.url;
  if (url) shown.current = { key, url, generation };
  return url;
}
