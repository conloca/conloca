/**
 * The preconditions of a whole-content delete on the file system backend, checked over the locale files whose locks
 * are held. They are pure, so FileSystemContentAPI keeps only the locking, the reads and the removal.
 */
import { matchesContentEtag } from './content-etag.js';
import type { DeleteResult } from './types.js';

/** One indexed locale file of the content being deleted. */
export interface LockedLocaleFile {
  readonly locale: string;
  /** The index validator; '' when the index deferred it (large imported files). */
  readonly etag: string;
  readonly path: string;
}

/** A locked file as read: `etag` is null when no read can parse it; the state is null when the file is absent. */
type LockedFileRead = { readonly etag: string | null } | null;

function etagsOf(files: readonly LockedLocaleFile[]): Record<string, string> {
  return Object.fromEntries(files.map((file) => [file.locale, file.etag]));
}

/**
 * Refuses when the indexed locales or their paths are not exactly the files whose locks are held: a new or moved
 * locale must never enter the deletion set after the locks were chosen.
 */
export function lockedPathsRefusal(
  etag: string,
  files: readonly LockedLocaleFile[],
  lockedPaths: readonly string[],
): DeleteResult | null {
  if (files.length === lockedPaths.length && files.every((file) => lockedPaths.includes(file.path))) return null;
  return {
    success: false,
    reason: 'stale_write',
    currentEtag: matchesContentEtag(etag, etagsOf(files)).currentEtag,
    error: new Error('Content locale paths changed while waiting for their locks'),
  };
}

/**
 * Checks the caller's validator against the locked files as read. Large imported files have deferred (empty) index
 * validators, so a complete caller snapshot is compared with the files themselves rather than treating a deferred
 * index value as a different saved version.
 */
export function lockedEtagRefusal(
  etag: string,
  files: readonly LockedLocaleFile[],
  reads: readonly LockedFileRead[],
): DeleteResult | null {
  const currentEtags = Object.fromEntries(files.map((file, i) => [file.locale, reads[i]?.etag ?? file.etag]));
  // A known indexed version must still match its file. Only deferred validators are resolved here; a changed
  // indexed file may belong to an outside write or a new identity and still requires reindexing before deletion.
  const changed = reads.find(
    (read, i) => read && read.etag !== null && files[i].etag !== '' && read.etag !== files[i].etag,
  );
  if (changed?.etag) {
    return {
      success: false,
      reason: 'stale_write',
      currentEtag: changed.etag,
      error: new Error('A locale file changed on disk since it was indexed'),
    };
  }
  // A legacy single-locale validator cannot prove the caller saw another unindexed or changed translation.
  // Preserve its existing refusal unless every readable file still agrees with the known index version. A deferred
  // (empty) index value vouches for nothing, so it never matches a legacy validator: an empty one would delete unread.
  const legacyEtags = reads.every((read, i) => !read || read.etag === null || read.etag === files[i].etag)
    ? Object.fromEntries(Object.entries(etagsOf(files)).filter(([, indexed]) => indexed !== ''))
    : {};
  const checked = matchesContentEtag(etag, currentEtags, legacyEtags);
  if (checked.matches) return null;
  return {
    success: false,
    reason: 'stale_write',
    currentEtag: checked.currentEtag,
    error: new Error('Content locale versions changed'),
  };
}

/**
 * Refuses when a reindex while the files were read changed the locales, their paths or their index versions
 * (`after` is null once the content is gone from the index). A fresh file validator is never compared with an
 * intentionally deferred index value here.
 */
export function reindexedRefusal(
  etag: string,
  files: readonly LockedLocaleFile[],
  after: readonly LockedLocaleFile[] | null,
): DeleteResult | null {
  const unchanged =
    after?.length === files.length &&
    after.every((now) =>
      files.some((file) => file.locale === now.locale && file.path === now.path && file.etag === now.etag),
    );
  if (unchanged) return null;
  return {
    success: false,
    reason: 'stale_write',
    currentEtag: matchesContentEtag(etag, after ? etagsOf(after) : {}).currentEtag,
  };
}
