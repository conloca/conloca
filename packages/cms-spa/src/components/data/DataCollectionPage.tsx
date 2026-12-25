import { dataEntryStoredTitle } from '@conloca/content-api/data-entry-naming';
import {
  APIClientError,
  type DataCollectionEntry,
  ErrorCodes,
  useCreateContent,
  useData,
} from '@conloca/content-api-client';
import { EmptyState, Plus01Icon, SearchInput, SkeletonGroup } from '@conloca/ui';
import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DataSchemas } from '../../data-schemas.js';
import { dataCollectionHints, isHostSchema } from '../../host-schema.js';
import { useDocChannel } from '../../live/doc-channel.js';
import { useNewContentLocale } from '../../site-languages.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { editorWriteAccess } from '../../write-access.js';
import { DataEditor, DataEditorSkeleton } from '../editors/DataEditor.js';
import { OutdatedSchemaNotice } from '../forms/SchemaForm.js';
import { Button } from '../ui/index.js';
import { useDataPanel, useListedRow, useOpenForm } from './DataPanel.js';
import { DataTable, DataTableSkeleton, type TableSort } from './DataTable.js';
import {
  collectionLabel,
  declaredSchema,
  groupDataRows,
  pageOf,
  rowLocale,
  type SortRowsOptions,
  searchRows,
  sortRows,
} from './data-page-model.js';
import { useDataUrl } from './data-url.js';
import { LanguageSelect, UntranslatedEntry, untranslated, useFocusAfterAdd, usePageLanguages } from './languages.js';
import { useRowDelete } from './row-delete.js';
import { useRowValues } from './use-row-values.js';

/** How many entries one page of the table shows. */
const ROWS_PER_PAGE = 50;

/** Why Set up created nothing: someone else created the collection's one entry since the page loaded. */
const SET_UP_ELSEWHERE = 'This was just set up elsewhere — reload to edit it';

/**
 * One data collection's page (`/data/:collection`): every entry in a table that searches, sorts and pages, or, for a
 * collection that holds one entry, that entry's form. A collection is known when the site's code declares it or
 * entries of it are on disk; any other name came from an old link.
 */
export function DataCollectionPage({ dataSchemas }: { dataSchemas: DataSchemas }) {
  const { collection = '', locale, newIn, open, openNew, close } = useDataUrl();
  const { data, error, isPaused, refetch } = useData();
  // Offline before the first answer the list waits paused, neither loading nor failed: it is no empty list.
  const offline = !data && !error && isPaused;
  const loading = !data && !error && !isPaused;
  // Without the shared doc a form saves with Save, whose row its skeleton draws.
  const savesWithSave = useDocChannel() === null;
  const createContent = useCreateContent();
  const newContentLocale = useNewContentLocale();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Pick<SortRowsOptions, 'by' | 'order'>>({ by: 'name', order: 'asc' });
  const [page, setPage] = useState(1);
  const offSiteId = useId();
  const { writable } = editorWriteAccess();

  // The page says only that the list failed; the reason goes to the console for whoever debugs it.
  useEffect(() => {
    if (error) console.error('[DataCollectionPage] The data list failed to load:', error);
  }, [error]);

  const schema = declaredSchema(dataSchemas, collection);
  const declared = schema !== undefined;
  const editable = isHostSchema(schema);
  const label = collectionLabel(collection, schema);
  const single = schema !== undefined && dataCollectionHints(schema).single === true;

  const rows = useMemo(() => groupDataRows(data?.items ?? []).get(collection) ?? [], [data, collection]);
  // A collection that holds one entry shows its form; two or more fall back to the table, with a warning.
  const formView = single && editable && rows.length < 2;
  const languages = usePageLanguages(data !== undefined, formView && rows.length > 0);
  // Nothing new is made in a language the site does not have.
  const { pageLocale, defaultLocale, multilingual, known: languagesKnown, offSite } = languages;
  const rowDelete = useRowDelete(pageLocale);
  const results = useMemo(
    () => sortRows(searchRows(rows, query), { ...sort, locale: pageLocale, defaultLocale }),
    [rows, query, sort, pageLocale, defaultLocale],
  );
  const pageCount = Math.max(1, Math.ceil(results.length / ROWS_PER_PAGE));
  // Entries deleted since the page was chosen leave the last page that still has some, which stays when more come.
  const shownPage = Math.min(page, pageCount);
  if (page !== shownPage) setPage(shownPage);
  const visible = pageOf(results, shownPage, ROWS_PER_PAGE);
  const readValues = useRowValues(
    editable && !formView
      ? visible.map((row) => ({ id: row.id, locale: rowLocale(row, pageLocale, defaultLocale) }))
      : [],
  );
  const { values, panel } = useDataPanel({
    items: data?.items,
    dataSchemas,
    values: readValues,
    languages,
  });

  const search = (text: string) => {
    setQuery(text);
    setPage(1);
  };
  // The sorted header turns its order; another starts A to Z by name, newest first by last edit.
  const onSort: TableSort['onSort'] = (by) => {
    setSort((current) =>
      current.by === by
        ? { by, order: current.order === 'asc' ? 'desc' : 'asc' }
        : { by, order: by === 'name' ? 'asc' : 'desc' },
    );
    setPage(1);
  };

  /** The entry is there after all: the list shows it, and the form says to reload to edit it. */
  const setUpElsewhere = () => {
    void refetch();
    return new Error(SET_UP_ELSEWHERE);
  };

  // The language Set up made the collection's entry in.
  const [setUpIn, setSetUpIn] = useState<{ collection: string; locale: string }>();
  /** Writes the collection's one entry, named after the collection, in the site's default language. */
  const createEntry = async (entryData: DataCollectionEntry['data']) => {
    const newLocale = await newContentLocale(languagesKnown ? defaultLocale : undefined);
    const title = dataEntryStoredTitle(label);
    const result = await createContent
      .mutateAsync({
        kind: 'data',
        collection,
        type: 'json',
        name: collection,
        meta: { title },
        locales: { [newLocale]: { meta: { title }, content: { data: entryData } } },
      })
      .catch((refusal: unknown) => {
        // The content API answers a name another entry has with an error status, which the client throws.
        const taken =
          refusal instanceof APIClientError &&
          (refusal.code === ErrorCodes.NAME_TAKEN || refusal.code === ErrorCodes.ALREADY_EXISTS);
        throw taken ? setUpElsewhere() : refusal;
      });
    if (result.success) {
      setSetUpIn({ collection, locale: newLocale });
      return { id: result.id, etag: result.etag };
    }
    throw result.reason === 'name_taken' || result.reason === 'already_exists'
      ? setUpElsewhere()
      : new Error(contentFailureMessage(result, 'Failed to create data entry'));
  };

  const known = declared || rows.length > 0;
  // Kept when it leaves the list, so its form says it was deleted elsewhere instead of turning into Set up.
  const [listedEntry, forgetEntry] = useListedRow(formView ? rows[0] : undefined);
  const entry = listedEntry?.collection === collection ? listedEntry : undefined;
  // Set up's empty form is open at `?new=<collection>`, so the overview's Set up opens it in one click.
  const settingUp = useOpenForm(newIn === collection ? collection : undefined, offSite) !== undefined;
  // The form edits the page language; Set up's goes on in the language it made the entry in.
  const madeIn = setUpIn?.collection === collection ? setUpIn.locale : undefined;
  // Where Set up's form is open with nothing made yet. An entry set up elsewhere meanwhile does not replace it, or what
  // was typed would be lost; closing it or choosing another language does.
  const [draftAt, setDraftAt] = useState<string>();
  const address = `${collection}:${locale ?? ''}`;
  const drafting =
    data !== undefined && formView && settingUp && madeIn === undefined && (!entry || draftAt === address);
  if (draftAt !== (drafting ? address : undefined)) setDraftAt(drafting ? address : undefined);
  const formLocale = entry && !drafting ? rowLocale(entry, pageLocale, defaultLocale) : (madeIn ?? defaultLocale);
  const missing = entry !== undefined && !settingUp && untranslated(entry, languages);
  const focusAfterAdd = useFocusAfterAdd();
  const canAdd = writable && editable && !single;
  const newEntry = (variant: 'secondary' | 'link') => (
    <Button
      variant={variant}
      size="sm"
      aria-label={`New entry in ${label}`}
      data-testid="new-data-button"
      disabled={offSite !== undefined}
      focusableWhenDisabled
      aria-describedby={offSite ? offSiteId : undefined}
      // While the list loads it only keeps its room, so the header does not move when it shows.
      aria-hidden={loading || undefined}
      inert={loading || undefined}
      className={loading ? 'invisible' : undefined}
      onClick={() => openNew(collection)}
    >
      {variant === 'secondary' && <Plus01Icon />}
      New entry
    </Button>
  );

  const searchInput = (
    <SearchInput
      size="sm"
      value={query}
      onChange={(event) => search(event.target.value)}
      onClear={() => search('')}
      placeholder="Search by name or ID"
      aria-label={`Search ${label}`}
      className="mt-4 mb-3 sm:max-w-sm"
    />
  );

  return (
    <div className="p-6">
      <Link
        to={`/data${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`}
        className="text-sm leading-5 text-muted hover:text-foreground"
      >
        ← Data
      </Link>
      {known && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl leading-8 font-semibold text-foreground">{label}</h1>
          <div className="flex items-center gap-3">
            <LanguageSelect
              value={entry && !multilingual ? formLocale : pageLocale}
              entryLocales={formView && entry ? Object.keys(entry.locales) : undefined}
            />
            {canAdd && (loading || rows.length > 0) && newEntry('secondary')}
          </div>
        </div>
      )}
      {known && writable && offSite && (
        <p id={offSiteId} className="mt-2 text-sm leading-5 text-muted">
          {offSite}
        </p>
      )}
      {/* A failed reload keeps what it read before; the error sits above it. */}
      {(error || offline) && (
        <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 text-sm leading-5 text-foreground">
          <p>{offline ? "You're offline. Reconnect to load your data entries." : "Couldn't load your data entries."}</p>
          <Button variant="secondary" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      )}
      {!data ? (
        loading &&
        // The final layout while the list loads: a collection that holds one entry its form, any other its table.
        (single && editable ? (
          <div className="mt-6">
            <DataEditorSkeleton toolbar={savesWithSave} />
          </div>
        ) : (
          <SkeletonGroup label="Loading data entries…">
            {/* A placeholder until the list answers: inert, and hidden from assistive tech, which hears the status. */}
            <div aria-hidden="true" inert>
              {searchInput}
              <DataTableSkeleton
                label={label}
                schema={schema}
                sort={{ ...sort, onSort }}
                actions={writable && editable}
              />
            </div>
          </SkeletonGroup>
        ))
      ) : !known ? (
        <p className="mt-4 text-sm leading-5 text-muted">
          Not found — it may have been deleted or renamed outside the editor
        </p>
      ) : (
        <>
          {!declared && (
            <p className="mt-2 text-sm leading-5 text-muted">
              The site's code needs to describe this collection before it can be edited here.
            </p>
          )}
          {declared && !editable && <OutdatedSchemaNotice />}
          {single && rows.length > 1 && (
            <p role="alert" className="mt-2 text-sm leading-5 text-danger">
              This collection should hold one entry. Your site can't build until only one is left — delete the extra
              ones.
            </p>
          )}
          {formView ? (
            missing ? (
              <div className="mt-6">
                <UntranslatedEntry
                  key={`${entry.id}:${pageLocale}`}
                  row={entry}
                  schema={schema}
                  pageLocale={pageLocale}
                  defaultLocale={defaultLocale}
                  onAdded={() => focusAfterAdd.added(pageLocale)}
                />
              </div>
            ) : entry || settingUp ? (
              // One form through Set up: once it creates the entry, the same form edits it. Another collection's page,
              // or another language, gets its own form: the route keeps this component, and the editor takes its id once.
              <div className="mt-6" ref={focusAfterAdd.area}>
                <DataEditor
                  key={`${collection}:${entry && !drafting && formLocale !== madeIn ? formLocale : 'new'}`}
                  id={entry?.id ?? ''}
                  locale={formLocale}
                  existingLocales={entry ? Object.keys(entry.locales) : [formLocale]}
                  schema={schema ?? null}
                  title={label}
                  create={createEntry}
                  onValues={focusAfterAdd.shown}
                  onCancel={entry ? undefined : close}
                  // Discarding a draft nothing was published from deleted the entry: the page offers Set up again.
                  onDiscarded={() => void refetch().then(forgetEntry)}
                />
              </div>
            ) : (
              <EmptyState
                className="mt-6"
                title="Not set up yet"
                actions={
                  writable && (
                    <Button
                      disabled={offSite !== undefined}
                      focusableWhenDisabled
                      aria-describedby={offSite ? offSiteId : undefined}
                      onClick={() => openNew(collection)}
                    >
                      Set up
                    </Button>
                  )
                }
              />
            )
          ) : rows.length === 0 ? (
            <p className="mt-3 text-sm leading-5 text-muted">
              No entries yet{canAdd && ' · '}
              {canAdd && newEntry('link')}
            </p>
          ) : (
            <>
              {searchInput}
              {results.length === 0 ? (
                <p className="text-sm leading-5 text-muted">No entries match your search.</p>
              ) : (
                <DataTable
                  label={label}
                  rows={visible}
                  schema={schema}
                  values={values}
                  pageLocale={pageLocale}
                  defaultLocale={defaultLocale}
                  multilingual={multilingual}
                  onOpen={open}
                  onDelete={writable && editable ? rowDelete.request : undefined}
                  sort={{ ...sort, onSort }}
                  footer={
                    <>
                      {pageCount > 1 && (
                        <nav aria-label="Pages" className="mt-3 flex items-center gap-3 text-sm leading-5">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={shownPage === 1}
                            onClick={() => setPage(shownPage - 1)}
                          >
                            Previous
                          </Button>
                          <span className="text-muted">
                            Page {shownPage} of {pageCount}
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={shownPage === pageCount}
                            onClick={() => setPage(shownPage + 1)}
                          >
                            Next
                          </Button>
                        </nav>
                      )}
                      <p className="mt-3 text-sm leading-5 text-muted">
                        The order on your site is set by the site's code.
                      </p>
                    </>
                  }
                />
              )}
            </>
          )}
        </>
      )}
      {rowDelete.dialog}
      {panel}
    </div>
  );
}
