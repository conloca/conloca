import type { JsonObject } from '@conloca/content-api';
import { type ContentManifest, type DataCollectionEntry, useLocalizedContent } from '@conloca/content-api-client';
import { DotsHorizontalIcon, IconButton, MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@conloca/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import type { DataSchemas } from '../../data-schemas.js';
import { dataCollectionHints, isHostSchema } from '../../host-schema.js';
import { dropHeldDataValues } from '../../live/data-binding.js';
import { useDocChannel } from '../../live/doc-channel.js';
import { EDITOR_CONFIG_CHANGED_EVENT } from '../../ui-config.js';
import { editorWriteAccess } from '../../write-access.js';
import { usePageDraftActions } from '../conflicts/PageDraftMenu.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { DataEditor, type PanelStatus, statusText } from '../editors/DataEditor.js';
import { rowTitle } from './DataTable.js';
import { titleFieldOf } from './data-columns.js';
import { collectionLabel, type DataRow, dataRowOf, declaredSchema, rowLocale } from './data-page-model.js';
import { useDataUrl } from './data-url.js';
import { LanguageSelect, type PageLanguages, UntranslatedEntry, untranslated, useFocusAfterAdd } from './languages.js';
import { useNewEntry } from './new-entry.js';
import { jsonFields, PanelSheet } from './PanelSheet.js';
import { useRowDelete } from './row-delete.js';
import { useTitleSync } from './title-sync.js';
import type { RowValues } from './use-row-values.js';

/** What a Data page hands its entry panel. */
interface PanelSource {
  /** The data list the page loaded: the panel finds its entry, and so the entry's collection, in it. */
  items: ContentManifest[] | undefined;
  dataSchemas: DataSchemas;
  /** The page's row values, from its one `useRowValues` call. */
  values: Map<string, RowValues>;
  languages: PageLanguages;
}

/** The open entry's values as typed in its panel. */
interface Typed {
  id: string;
  /** The language its form showed them in. */
  locale: string;
  values: JsonObject;
}

/**
 * The row as last listed, so an entry's form stays when the entry leaves the list; the entry is then read again, and
 * its editor says it is gone once that read finds nothing. `forget` lets go of a row the list no longer holds, for an
 * entry this editor removed itself.
 */
export function useListedRow(listed: DataRow | undefined): [row: DataRow | undefined, forget: () => void] {
  const queryClient = useQueryClient();
  const [row, setRow] = useState(listed);
  if (listed && listed !== row) setRow(listed);
  const unlistedId = listed === undefined ? row?.id : undefined;
  useEffect(() => {
    if (unlistedId) void queryClient.invalidateQueries({ queryKey: ['content', unlistedId] });
  }, [unlistedId, queryClient]);
  return [listed ?? row, () => setRow(undefined)];
}

function subscribeToAccess(changed: () => void) {
  window.addEventListener(EDITOR_CONFIG_CHANGED_EVENT, changed);
  return () => window.removeEventListener(EDITOR_CONFIG_CHANGED_EVENT, changed);
}

/**
 * `target`, a new entry's form the address opens, while it may be open: write access and a page language the site has
 * (no `offSite`) open it, and losing either keeps one already open, which owns its pending Create and what was typed
 * since.
 */
export function useOpenForm(target: string | undefined, offSite: string | undefined): string | undefined {
  const [open, setOpen] = useState<string>();
  const writable = useSyncExternalStore(subscribeToAccess, () => editorWriteAccess().writable);
  const now = target === open || (writable && !offSite) ? target : undefined;
  if (now !== open) setOpen(now);
  return now;
}

/**
 * A Data page's entry panel, open while the address has `?entry=`, and the page's row values with the open entry's as
 * typed in it: the page passes `values` to its tables, so the open row follows the form. `?new=` opens it on a new
 * entry of a collection of many entries; a collection of one sets its entry up on its own page instead.
 */
export function useDataPanel({ items, values, ...source }: PanelSource) {
  const { entry, newIn } = useDataUrl();
  const { pageLocale, defaultLocale, offSite } = source.languages;
  const [typed, setTyped] = useState<Typed>();
  // The entry a new-entry panel made: that panel goes on as it, so one sheet, one form and one live doc span Create.
  const [createdId, setCreatedId] = useState<string>();
  // Its row shows them only while read in their language; one not listed yet is named after them in its panel only.
  const typedRow = typed && dataRowOf(items ?? [], typed.id);
  const shown =
    typed && typed.id === entry && (!typedRow || typed.locale === rowLocale(typedRow, pageLocale, defaultLocale))
      ? new Map(values).set(typed.id, typed.values)
      : values;
  const newSchema = newIn === undefined ? undefined : declaredSchema(source.dataSchemas, newIn);
  const makes = entry === undefined && isHostSchema(newSchema) && dataCollectionHints(newSchema).single !== true;
  const making = useOpenForm(makes ? newIn : undefined, offSite) !== undefined;
  return {
    values: shown,
    panel: items && (entry !== undefined || making) && (
      <DataPanel
        key={making || entry === createdId ? 'new-entry' : entry}
        entryId={entry}
        newIn={making ? newIn : undefined}
        items={items}
        values={shown}
        onTyped={setTyped}
        onCreated={setCreatedId}
        {...source}
      />
    ),
  };
}

interface DataPanelProps extends Omit<PanelSource, 'items'> {
  /** The entry the address opens; none while a new one is being made. */
  entryId?: string;
  /** The collection a new entry is being made in. */
  newIn?: string;
  items: ContentManifest[];
  /** Takes the form's values as the user types; `undefined` once the panel closes. */
  onTyped: (typed: Typed | undefined) => void;
  /** Called once Create made the entry this panel then goes on editing. */
  onCreated: (id: string) => void;
}

/**
 * An entry edited in a sheet over the table: the collection's label and the entry's title over its form, with the
 * entry's ID and whether it is saved under it. An entry the list never held is not found; one that leaves the list
 * while open keeps its form, which says so. A new entry's form has its ID line under the title field and Create; once
 * created, the same sheet and form go on as that entry, before the list has it.
 */
function DataPanel({ entryId, newIn = '', items, dataSchemas, values, languages, onTyped, onCreated }: DataPanelProps) {
  const { collection: pageCollection, locale, close, openCreated } = useDataUrl();
  const { pageLocale, defaultLocale, multilingual, known } = languages;
  const queryClient = useQueryClient();
  const access = editorWriteAccess();
  // The entry this panel made, as its row until the list has it.
  const [created, setCreated] = useState<DataRow>();
  const stored = useRef<DataRow>(undefined);
  const id = entryId ?? created?.id;
  const idRef = useRef(id);
  idRef.current = id;
  // The languages whose version was deleted here leave the row at once and for as long as the panel is open: a list
  // read before the delete may still hold one, and the panel would read it again.
  const [dropped, setDropped] = useState<string[]>([]);
  const listed = useMemo(() => {
    const found = (id === undefined ? undefined : dataRowOf(items, id)) ?? (created?.id === id ? created : undefined);
    if (!found || dropped.length === 0) return found;
    const locales = Object.entries(found.locales).filter(([code]) => !dropped.includes(code));
    return { ...found, locales: Object.fromEntries(locales) };
  }, [items, id, created, dropped]);
  const [row] = useListedRow(listed);
  const collection = row?.collection ?? newIn;
  const schema = declaredSchema(dataSchemas, collection);
  const single = schema !== undefined && dataCollectionHints(schema).single === true;
  const titleField = schema && isHostSchema(schema) ? titleFieldOf(schema) : undefined;
  const entryLocale = row ? rowLocale(row, pageLocale, defaultLocale) : pageLocale;
  // No version in the page language: the panel offers to add it, or to move the page to one it has.
  const missing = row !== undefined && untranslated(row, languages);
  // The language the panel shows: a page with one, or none known yet, shows an entry in whichever it has.
  const shownLocale = multilingual ? pageLocale : entryLocale;
  // A new entry's form goes on through Create, whatever language that writes it in; another language takes another.
  const formKey = row === undefined || created?.locales[entryLocale] ? 'new' : entryLocale;
  const { area: formArea, added, shown: formShown } = useFocusAfterAdd();
  // A single entry's title is its collection's label, never its fields'.
  const takeInput = useTitleSync({ id: single ? undefined : id, field: titleField });
  // The editor's own read (the same query): it names a row the page has not read, such as one opened by its link.
  const entryRead = useLocalizedContent(row ? row.id : '', entryLocale);
  const read = entryRead.data?.localized.content.data;
  // The rows the page shows when the panel closes.
  const shownIds = useRef<string[]>([]);
  shownIds.current = [...values.keys()];
  // The typing goes with the panel, and the page's rows read their entries again: a shared draft may be ahead of
  // their last read.
  useEffect(
    () => () => {
      onTyped(undefined);
      for (const shownId of new Set([idRef.current, ...shownIds.current])) {
        if (shownId) void queryClient.invalidateQueries({ queryKey: ['content', shownId] });
      }
    },
    [onTyped, queryClient],
  );
  const [typedValues, setTypedValues] = useState<DataCollectionEntry['data']>({});
  const reportValues = useCallback(
    (next: DataCollectionEntry['data'], valuesLocale: string) => {
      setTypedValues(next);
      if (idRef.current) onTyped({ id: idRef.current, locale: valuesLocale, values: jsonFields(next) });
      formShown(next, valuesLocale);
    },
    [onTyped, formShown],
  );
  const newEntry = useNewEntry({
    collection,
    schema,
    items,
    chosen: known || multilingual ? pageLocale : undefined,
    values: typedValues,
    onStored: (made) => {
      stored.current = made;
    },
  });
  // Once the form edits the created entry, the address names it in place of `?new=`.
  useEffect(() => {
    if (created && entryId !== created.id) openCreated(created.id);
  }, [created, entryId, openCreated]);
  const [gone, setGone] = useState(false);
  const markGone = useCallback(() => setGone(true), []);
  const [status, setStatus] = useState<PanelStatus>();
  // A form in another language says where its own edits stand and whether its version is gone, so the last one's
  // status goes with it.
  const [statusForm, setStatusForm] = useState(formKey);
  if (statusForm !== formKey) {
    setStatusForm(formKey);
    setStatus(undefined);
    setGone(false);
  }
  // The editor goes first, so its leave guard does not ask about edits to an entry just deleted.
  const [deleted, setDeleted] = useState(false);
  // One language gone leaves the entry: the panel stays, saying it has no version in the page language now.
  const rowDelete = useRowDelete(shownLocale, (version) => {
    // Values held back in it would make every later leave ask about a version that no longer exists.
    for (const code of version ? [version] : Object.keys(row?.locales ?? {})) dropHeldDataValues(`${id}:${code}`);
    if (version) setDropped((codes) => [...codes, version]);
    else setDeleted(true);
  });
  useEffect(() => {
    if (deleted) close();
  }, [deleted, close]);
  const label = collectionLabel(collection, schema);
  const rowValues = row && values.get(row.id);
  const name = row
    ? rowTitle(
        row,
        typeof rowValues === 'object' ? rowValues : read && jsonFields(read),
        titleField,
        pageLocale,
        defaultLocale,
      )
    : newEntry.title || 'New entry';
  // The shared draft of the version the form edits live: its actions join the entry's own in the header's one menu.
  const channel = useDocChannel();
  const draft = usePageDraftActions(
    channel && id && !deleted && !missing && isHostSchema(schema) ? draftToolsPage(id, entryLocale) : null,
    name,
    // Discarding a draft nothing was published from deletes the entry: the panel closes.
    () =>
      void entryRead.refetch().then(({ data }) => {
        if (data === null) close();
      }),
  );

  if (id !== undefined && !row) {
    const back = `${pageCollection ? `/data/${encodeURIComponent(pageCollection)}` : '/data'}${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`;
    return (
      <PanelSheet label="Entry not found" eyebrow={null} title="Not found" actions={null}>
        <p className="text-sm leading-5 text-foreground">
          Not found — it may have been deleted or renamed outside the editor
        </p>
        <Link to={back} className="mt-3 inline-block text-sm leading-5 text-link">
          Back to{' '}
          {pageCollection ? collectionLabel(pageCollection, declaredSchema(dataSchemas, pageCollection)) : 'Data'}
        </Link>
      </PanelSheet>
    );
  }

  return (
    <PanelSheet
      label={row ? `Edit ${label}: ${name}` : `New entry in ${label}`}
      eyebrow={label}
      title={name}
      actions={
        // In the header, so it stays put while the form below changes language. A new entry has none: it is made in
        // the page language.
        row && (
          <>
            <LanguageSelect value={shownLocale} entryLocales={Object.keys(row.locales)} />
            {(!single || draft) && (
              <MenuRoot>
                <MenuTrigger
                  render={<IconButton icon={DotsHorizontalIcon} label="Entry actions" size="sm" tooltipAlign="end" />}
                />
                <MenuContent align="end">
                  {!single && (
                    <MenuItem
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(row.name)
                          .catch((error: unknown) => console.error('[DataPanel] Copy ID failed:', error))
                      }
                    >
                      Copy ID
                    </MenuItem>
                  )}
                  {draft?.items}
                  {!single && access.writable && !gone && (
                    <MenuItem danger onClick={() => rowDelete.request(row, name)}>
                      Delete
                    </MenuItem>
                  )}
                </MenuContent>
              </MenuRoot>
            )}
          </>
        )
      }
    >
      {!access.writable && <p className="mb-4 text-sm leading-5 text-muted">{access.refusal.reason}</p>}
      {!deleted && missing && (
        <UntranslatedEntry
          key={`${row.id}:${pageLocale}`}
          row={row}
          schema={schema}
          pageLocale={pageLocale}
          defaultLocale={defaultLocale}
          onAdded={() => {
            // A version deleted here and added back is the entry's again.
            setDropped((codes) => codes.filter((code) => code !== pageLocale));
            added(pageLocale);
          }}
        />
      )}
      {!deleted && !missing && (
        // One form from New entry through Create: it adopts the created entry, and opens its live doc, once. Another
        // language takes another form, so a value typed in one never counts for the other.
        <div ref={formArea}>
          <DataEditor
            key={formKey}
            id={id ?? ''}
            locale={entryLocale}
            existingLocales={row ? Object.keys(row.locales) : [pageLocale]}
            schema={schema ?? null}
            title={name}
            create={newEntry.create}
            onEntryCreated={(createdId) => {
              setCreated(stored.current);
              onCreated(createdId);
            }}
            fieldNotes={row ? undefined : newEntry.fieldNotes}
            notesUnsaved={!row && newEntry.idTyped}
            onStatus={setStatus}
            onValues={reportValues}
            onInput={takeInput}
            onGone={markGone}
            onCancel={close}
            draftMenu={false}
          />
        </div>
      )}
      {row && !single && <p className="mt-6 text-sm leading-5 text-muted">ID: {row.name}</p>}
      <p aria-live="polite" className="mt-2 text-sm leading-5 text-muted">
        {/* A gone entry can no longer be saved, so nothing says whether it is. */}
        {status && !gone && !missing && statusText(status)}
      </p>
      {rowDelete.dialog}
      {draft?.dialog}
    </PanelSheet>
  );
}
