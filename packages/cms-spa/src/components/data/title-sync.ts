import { dataEntryStoredTitle, dataEntryTitle } from '@conloca/content-api/data-entry-naming';
import { type DataCollectionEntry, getContentAPIClient, useUpdateLocalized } from '@conloca/content-api-client';
import { useCallback, useEffect, useRef } from 'react';
import { useDocChannel } from '../../live/doc-channel.js';
import { ApplyClashError } from '../../utils/apply-clash.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { editorWriteAccess } from '../../write-access.js';
import { jsonFields } from './PanelSheet.js';

/** The entry a panel edits, as the title written on close needs it; no `id` or `field` writes nothing. */
interface TitleTarget {
  id: string | undefined;
  /** The title field: the field whose value names the entry. */
  field: string | undefined;
}

/** Takes the user's change of a form: its values, the values before it, and their language. */
type TakeInput = (values: DataCollectionEntry['data'], previous: DataCollectionEntry['data'], locale: string) => void;

/** Left stale, the stored title is written again after the next change of the title field's value. */
const report = (error: unknown, locale?: string) =>
  console.error(`[DataPanel] The stored title${locale ? ` in ${locale}` : ''} was not updated:`, error);

/**
 * Keeps an entry's stored title (`meta.title`), which its list sorts and searches by, in step with its title field's
 * value. When the panel closes, each language whose title field value the user changed in this panel gets the stored
 * title the shared title rule gives for its stored values, if that differs from the stored title. A value that arrived
 * from elsewhere (a teammate's edit, a restored version) never counts, nor does a language only looked at, and a viewer
 * who cannot write writes nothing. Returns what takes the user's input.
 */
export function useTitleSync(target: TitleTarget): TakeInput {
  const channel = useDocChannel();
  const { mutateAsync: update } = useUpdateLocalized();
  const latest = useRef(target);
  latest.current = target;
  // Each language whose title field value the user changed, with that value before the first change.
  const changed = useRef(new Map<string, unknown>());

  // The channel and `update` stay the same while the panel is open, so the cleanup runs when the panel closes (or
  // switches rows); the title is written after that, so it never races the form or the shared draft.
  useEffect(
    () => () => {
      const { id, field } = latest.current;
      if (!id || !field || changed.current.size === 0 || !editorWriteAccess().writable) return;
      const write = async (locale: string, first: unknown) => {
        const stored = await getContentAPIClient().getLocalized(id, locale);
        const data = stored?.localized.content.data ?? {};
        // Typed and then discarded, the stored value is still the one the panel first showed.
        if (!stored || data[field] === first) return;
        // The shared title rule, as Create titles an entry: a blank value passes to the next field that names it,
        // then to the entry's own name (its ID).
        const named = dataEntryTitle(jsonFields(data), { titleField: field });
        const title = dataEntryStoredTitle(named ?? (stored.localized.name || id));
        if (title === stored.localized.meta.title) return;
        // Title only: the server merges meta, so the entry's other meta stays as it is.
        const result = await update({ id, locale, data: { meta: { title } }, etag: stored.localized.etag });
        if (result.success) return;
        const clash = result.conflictDetails?.conflicts;
        // Someone wrote the title since the read: theirs stays, as a fragment's Properties dialog loads theirs.
        throw clash?.length
          ? new ApplyClashError(clash, result.conflictDetails?.changedBy)
          : new Error(contentFailureMessage(result, 'Failed to save the title'));
      };
      const writeAll = async () => {
        // The host stores the shared draft's edits first; the title follows what is stored.
        if (channel && !(await channel.flush()).ok) return;
        await Promise.all(
          [...changed.current].map(([locale, first]) => write(locale, first).catch((error) => report(error, locale))),
        );
      };
      writeAll().catch(report);
    },
    [channel, update],
  );

  return useCallback((values, previous, locale) => {
    const { field } = latest.current;
    if (!field || values[field] === previous[field] || changed.current.has(locale)) return;
    changed.current.set(locale, previous[field]);
  }, []);
}
