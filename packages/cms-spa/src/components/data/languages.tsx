import { dataEntryStoredTitle, dataEntryTitle } from '@conloca/content-api/data-entry-naming';
import {
  APIClientError,
  type DataCollectionEntry,
  ErrorCodes,
  useAddLocale,
  useLocalizedContent,
} from '@conloca/content-api-client';
import { ListSelect } from '@conloca/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { dataCollectionHints, type HostSchema, isHostSchema } from '../../host-schema.js';
import { getUIConfig } from '../../ui-config.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { editorWriteAccess } from '../../write-access.js';
import { ReadOnlyValues } from '../editors/DataEditor.js';
import { Button, Spinner } from '../ui/index.js';
import { titleFieldOf } from './data-columns.js';
import { collectionLabel, type DataRow, rowLocale } from './data-page-model.js';
import { useDataUrl } from './data-url.js';
import { localeLabel } from './locale-label.js';
import { jsonFields } from './PanelSheet.js';

/** The languages the site is set up in; an entry may still have files in one it no longer has. */
const siteLanguages = (): string[] => getUIConfig().locales?.list ?? [];

/**
 * The site's default language, and the page language: `?locale=` (`locale`) when given, else the default. A site of
 * one language has no other, so its page language is always the default, whatever the address says.
 */
export function pageLanguages(locale: string | undefined) {
  const { locales } = getUIConfig();
  const defaultLocale = locales?.defaultLocale ?? locales?.list[0] ?? 'en';
  return { pageLocale: (siteLanguages().length > 1 && locale) || defaultLocale, defaultLocale };
}

/** Why nothing new can be made in `pageLocale`: the site does not have it (a page moved to an entry's leftover file). */
export function offSiteReason(pageLocale: string): string | undefined {
  const site = siteLanguages();
  return site.length > 1 && !site.includes(pageLocale)
    ? `${localeLabel(pageLocale)} isn't one of your site's languages`
    : undefined;
}

/** Whether `row` has no version in the page language; a site of one language never says so. */
export const untranslated = (row: DataRow, pageLocale: string): boolean =>
  siteLanguages().length > 1 && !row.locales[pageLocale];

/** What a delete of a row offers; nothing set is a plain delete. */
export interface DeleteChoices {
  /** The whole entry goes in several languages, and the question says so. */
  allLanguages: boolean;
  /** The page language, whose version can go alone. */
  version?: string;
}

/**
 * What a delete of `row` offers on a site of several languages, when `row` has versions in two or more: the whole entry
 * in all of them, and the page language's version alone when `row` has one.
 */
export function deleteChoices(row: DataRow, pageLocale: string): DeleteChoices {
  const allLanguages = siteLanguages().length > 1 && Object.keys(row.locales).length > 1;
  return { allLanguages, version: allLanguages && row.locales[pageLocale] ? pageLocale : undefined };
}

/**
 * The page language (`?locale=`), chosen by name; the change moves the address, which an open entry's leave guard may
 * stop to ask about edits first. `entryLocales`: the open entry's languages; the others say "no version yet", and one
 * the site no longer has says "Not on site". A site of one language has no select.
 */
export function LanguageSelect({ value, entryLocales }: { value: string; entryLocales?: string[] }) {
  const { setLocale } = useDataUrl();
  const site = siteLanguages();
  if (site.length <= 1) return null;
  return (
    <ListSelect
      aria-label="Language"
      value={value}
      onValueChange={setLocale}
      options={[...new Set([...site, ...(entryLocales ?? []), value])].map((code) => {
        const missing = entryLocales !== undefined && !entryLocales.includes(code);
        return {
          value: code,
          // Said in words, not only by the muted colour.
          label: [localeLabel(code), !site.includes(code) && 'Not on site', missing && 'no version yet']
            .filter(Boolean)
            .join(' · '),
          muted: missing,
          testId: `locale-option-${code}`,
        };
      })}
    />
  );
}

/**
 * Moves the focus to the first field of the form an add opens, in place of the Add button the focus was on: `added`
 * once the add succeeds, `shown` as the form reports its values in a language (its fields are there by then), and
 * `area` on what holds the form.
 */
export function useFocusAfterAdd() {
  const area = useRef<HTMLDivElement>(null);
  // The language added, until its form takes the focus.
  const pending = useRef<string>(undefined);
  const shown = useCallback((_values: DataCollectionEntry['data'], locale: string) => {
    const field = pending.current === locale ? area.current?.querySelector('[data-field-name]') : null;
    const control =
      field?.querySelector('label')?.control ?? field?.querySelector<HTMLElement>('input, textarea, select, button');
    if (!control) return;
    pending.current = undefined;
    control.focus();
  }, []);
  const added = useCallback((locale: string) => {
    pending.current = locale;
  }, []);
  return { area, added, shown };
}

/**
 * An entry with no version in the page language: it says so and shows its default-language version (else one it has)
 * to read, read again as it opens. An editor who can write adds the page language's version from those values as they
 * are when the button is clicked, titled by the shared title rule (a single entry by its collection's label); once the
 * list read again has it, the caller's form edits it, and `onAdded` hears of it first. Anyone else is offered that
 * version by switching the page there. Nothing edits it here, so no live doc opens. Keyed by entry and page language,
 * so what it said for one language never stays for another.
 */
export function UntranslatedEntry({
  row,
  schema,
  pageLocale,
  defaultLocale,
  onAdded,
}: {
  row: DataRow;
  schema: HostSchema | undefined;
  pageLocale: string;
  defaultLocale: string;
  onAdded?: () => void;
}) {
  const { setLocale } = useDataUrl();
  const queryClient = useQueryClient();
  const addLocale = useAddLocale();
  const [adding, setAdding] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const source = rowLocale(row, defaultLocale, defaultLocale);
  const sourceName = localeLabel(source);
  const language = localeLabel(pageLocale);
  const { data, isLoading, error, refetch } = useLocalizedContent(row.id, source);
  // A read from before this opened may be behind edits made since, in another tab or by a teammate.
  useEffect(() => {
    void refetch({ cancelRefetch: false });
  }, [refetch]);
  const values = data?.localized.content.data;
  const { writable } = editorWriteAccess();
  // Added only where a form can edit it, in one of the site's languages.
  const canAdd = writable && isHostSchema(schema) && offSiteReason(pageLocale) === undefined;

  const add = async () => {
    setAdding(true);
    setRefusal(undefined);
    // The values as they are now, not as the preview read them.
    const read = await refetch();
    const copied = read.isError ? undefined : read.data?.localized.content.data;
    if (!copied) {
      setAdding(false);
      setRefusal(`Couldn't load the ${sourceName} version.`);
      return;
    }
    const title = dataEntryStoredTitle(
      schema && dataCollectionHints(schema).single === true
        ? collectionLabel(row.collection, schema)
        : (dataEntryTitle(jsonFields(copied), { titleField: schema && titleFieldOf(schema) }) ?? row.name),
    );
    const result = await addLocale
      .mutateAsync({ id: row.id, locale: pageLocale, meta: { title }, content: { data: copied } })
      // The content API in this window throws a refusal, by its code; one behind a host answers it.
      .catch((thrown: unknown) => ({
        success: false,
        reason:
          thrown instanceof APIClientError && thrown.code === ErrorCodes.ALREADY_EXISTS ? 'locale_exists' : undefined,
        error: thrown,
      }));
    if (result.success) {
      // Busy until the list read again has it and the form takes over.
      onAdded?.();
      return;
    }
    setAdding(false);
    setRefusal(contentFailureMessage(result, `Couldn't add the ${language} version.`));
    // Someone may have added it meanwhile: the list read again shows theirs.
    void queryClient.invalidateQueries({ queryKey: ['data'] });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm leading-5 text-foreground">No {language} version yet</p>
      {canAdd ? (
        <Button size="sm" disabled={!values || adding} aria-busy={adding} onClick={() => void add()}>
          {adding && <Spinner decorative />}
          Add {language} version
        </Button>
      ) : (
        <Button variant="secondary" size="sm" onClick={() => setLocale(source)}>
          Switch to {sourceName} to {writable ? 'edit' : 'view'}
        </Button>
      )}
      {refusal && (
        <p role="alert" className="text-sm leading-5 text-danger">
          {refusal}
        </p>
      )}
      {isLoading && <p className="text-sm leading-5 text-muted">Loading the {sourceName} version…</p>}
      {error && !data && (
        <p role="alert" className="text-sm leading-5 text-danger">
          Couldn't load the {sourceName} version.
        </p>
      )}
      {schema && values && <ReadOnlyValues schema={schema} values={values} />}
    </div>
  );
}
