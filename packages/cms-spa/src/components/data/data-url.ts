import { useMemo } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';

/** What the Data page's address says, and the moves that change it (plain functions: they can be passed around). */
export interface DataUrl {
  /** The collection whose page is open (`/data/:collection`); none on the overview. */
  collection?: string;
  /** The entry whose panel is open (`?entry=`). */
  entry?: string;
  /** The collection a new entry is being made in (`?new=`). */
  newIn?: string;
  /** The page language (`?locale=`); none means the site's default. */
  locale?: string;
  /** Opens an entry's panel, in `locale` when given, else in the page language. */
  open: (entry: string, locale?: string) => void;
  /** Opens the new-entry panel for `collection`. */
  openNew: (collection: string) => void;
  /** Puts the entry a new-entry panel just created in place of `?new=`, so Back skips the empty form. */
  openCreated: (entry: string) => void;
  /** Closes the panel; the page language stays. */
  close: () => void;
  setLocale: (locale: string) => void;
}

/**
 * The Data page's view, kept in the address so a link opens the same view and Back closes a panel. Each move but
 * `openCreated` is a new history entry; the leave guard treats a change of `entry` or `new` as leaving the open entry.
 */
export function useDataUrl(): DataUrl {
  const { collection } = useParams();
  const [params, setParams] = useSearchParams();
  // One set of moves per address, so a panel can call them from its effects.
  const moves = useMemo((): Pick<DataUrl, 'open' | 'openNew' | 'openCreated' | 'close' | 'setLocale'> => {
    const change = (edit: (next: URLSearchParams) => void, replace = false) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          edit(next);
          return next;
        },
        { replace },
      );
    const open = (entry: string, locale?: string, replace = false) =>
      change((next) => {
        next.delete('new');
        next.set('entry', entry);
        if (locale) next.set('locale', locale);
      }, replace);
    return {
      open: (entry, locale) => open(entry, locale),
      openCreated: (entry) => open(entry, undefined, true),
      openNew: (newIn) =>
        change((next) => {
          next.delete('entry');
          next.set('new', newIn);
        }),
      close: () =>
        change((next) => {
          next.delete('entry');
          next.delete('new');
        }),
      setLocale: (locale) => change((next) => next.set('locale', locale)),
    };
  }, [setParams]);

  return {
    collection,
    entry: params.get('entry') ?? undefined,
    newIn: params.get('new') ?? undefined,
    locale: params.get('locale') ?? undefined,
    ...moves,
  };
}
