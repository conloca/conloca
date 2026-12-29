import type { FieldConflict } from '@conloca/content-api';
import { type ContentMeta, type ContentMetaPatch, metaString } from '@conloca/content-api-client';

/** The editable fields a fragment's properties dialog shows. */
export interface EditableEntryMeta {
  title: string;
  description?: string;
  category?: string;
  tags?: string[];
}

/**
 * The stored metadata a properties dialog needs, read back in full.
 *
 * Every field the dialog can write has to be read here, because the dialog
 * always saves all of them: a field left out arrives as undefined and renders
 * blank, which reads as "this entry has none". Both backends shallow-merge
 * meta on save, so the blank was a lying display rather than a destructive
 * write — but only for as long as every written field is also read here.
 * Category and tags are narrowed rather than asserted, since content is
 * hand-editable in git and only a real string belongs in a text field.
 */
export function editableEntryMeta(meta: ContentMeta | undefined, fallbackTitle: string): EditableEntryMeta | undefined {
  if (!meta) return undefined;

  return {
    title: metaString(meta.title) || fallbackTitle,
    description: metaString(meta.description),
    category: metaString(meta.category),
    tags: Array.isArray(meta.tags) ? meta.tags.filter((tag): tag is string => typeof tag === 'string') : undefined,
  };
}

/**
 * The write-side dual of `editableEntryMeta`: the dialog owns these four
 * fields and always saves all of them, so a cleared field must reach the
 * server as an explicit null. Undefined would be dropped by JSON.stringify
 * and the server's merge would keep the old value — the save reported
 * success while the field quietly came back.
 */
export function entryMetaPatch(meta: EditableEntryMeta): ContentMetaPatch {
  return {
    title: meta.title,
    description: meta.description ?? null,
    category: meta.category ?? null,
    tags: meta.tags ?? null,
  };
}

/** What a field stores: an empty text or list is stored as none. */
const storedField = (value: string | string[] | undefined) => (value?.length ? JSON.stringify(value) : undefined);

/**
 * The fields that changed from `seen` to `theirs` while the dialog was open and that saving `mine` would put back or
 * overwrite. With none, `mine` can be saved over `theirs`.
 */
export function entryMetaClashes(
  seen: EditableEntryMeta,
  theirs: EditableEntryMeta,
  mine: EditableEntryMeta,
): FieldConflict[] {
  return (['title', 'description', 'category', 'tags'] as const)
    .filter((field) => {
      const now = storedField(theirs[field]);
      return now !== storedField(seen[field]) && now !== storedField(mine[field]);
    })
    .map((field) => ({ anchor: `meta.${field}`, base: seen[field], ours: mine[field], theirs: theirs[field] }));
}
