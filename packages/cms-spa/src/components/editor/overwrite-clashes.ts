import { openedBodyUnder, overwriteBodyClashes } from '@conloca/content-api/merge';
import type { ContentAPIClient } from '@conloca/content-api-client';
import { editedMarkdown } from '../../live/markdown-binding.js';

/** What the author last saw stored of a text open in an editor that stores it by Save. */
export interface StoredText {
  /** The text of their last save, or as loaded. */
  mdx: string;
  /** The form the editor gave it: that form is not the author's change. */
  shown: string;
  /** The text without the author's own saves; null when that is not certain. */
  opened: string | null;
}

/** A save over the version `etag` names: it stores `mdx`, or the author's whole text for null. */
export interface Overwrite {
  etag: string;
  mdx: string | null;
}

/** The text stored under `etag`, which refused a save; null when it cannot be read or changed again. */
export async function textStoredUnder(
  client: Pick<ContentAPIClient, 'getLocalized'>,
  id: string,
  locale: string,
  etag: string | undefined,
): Promise<string | null> {
  const entry = await client.getLocalized(id, locale).catch(() => null);
  return entry && entry.localized.etag === etag ? (entry.localized.content.mdx ?? '') : null;
}

/**
 * The text that "Overwrite theirs" stores to replace only what both changed, `content` being the text on screen. Null
 * when their other changes cannot be kept for certain: overwriting then replaces their whole text.
 */
export function overwriteClashes({ mdx, shown, opened }: StoredText, content: string, theirs: string): string | null {
  return opened === null ? null : overwriteBodyClashes(opened, mdx, editedMarkdown(mdx, shown, content), theirs);
}

/** `stored` once the editor shows `mdx`, a newer version. */
export function storedAfterReload(stored: StoredText, mdx: string): StoredText {
  return { mdx, shown: mdx, opened: stored.opened === null ? null : openedBodyUnder(stored.opened, stored.mdx, mdx) };
}
