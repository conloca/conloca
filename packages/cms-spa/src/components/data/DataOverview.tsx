import { useData, useDataCollections } from '@conloca/content-api-client';
import { EmptyState, Plus01Icon, SkeletonGroup } from '@conloca/ui';
import { type MouseEvent, useEffect, useId, useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { DataSchemas } from '../../data-schemas.js';
import { dataCollectionHints, type HostSchema, isHostSchema } from '../../host-schema.js';
import { editorWriteAccess } from '../../write-access.js';
import { OutdatedSchemaNotice } from '../forms/SchemaForm.js';
import { Button } from '../ui/index.js';
import { useDataPanel } from './DataPanel.js';
import { DataTable, DataTableSkeleton } from './DataTable.js';
import {
  collectionLabel,
  collectionOrder,
  type DataRow,
  groupDataRows,
  recentRows,
  rowLocale,
} from './data-page-model.js';
import { useDataUrl } from './data-url.js';
import { LanguageSelect, usePageLanguages } from './languages.js';
import { useRowDelete } from './row-delete.js';
import { SiteWideStrip } from './SiteWideStrip.js';
import { useRowValues } from './use-row-values.js';

/** How many entries each collection shows here: the most recently edited. */
const OVERVIEW_ROWS = 5;
/** Past this many collections, a jump bar leads to each. */
const JUMP_BAR_AFTER = 4;

/** A collection as the overview shows it. */
interface Section {
  key: string;
  label: string;
  /** Whether the site's code declares it; a folder it does not describe is listed read-only. */
  declared: boolean;
  /** The schema the site's code declares; a stale site bundle can ship a value that is no schema at all. */
  schema?: HostSchema;
  rows: DataRow[];
  /** The most recently edited rows, the ones shown. */
  recent: DataRow[];
  /** It holds one entry and has at most one, so the Site-wide strip shows it. */
  siteWide: boolean;
}

const sectionId = (key: string) => `data-collection-${key}`;

/**
 * Scrolls the jump bar's target `id` into view and moves focus to it (targets take `tabIndex={-1}`, outside the tab
 * order). The page jumps itself: in a framed editor whose `<base>` names another page, a bare `#` link points there.
 */
function jumpTo(event: MouseEvent<HTMLAnchorElement>, id: string) {
  // A click with a modifier key keeps the browser's own meaning, such as a new tab.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const target = event.currentTarget.ownerDocument.getElementById(id);
  target?.scrollIntoView();
  target?.focus({ preventScroll: true });
}

/** A label inside a sentence: lower case, except words written all in capitals (`FAQ`). */
const inSentence = (label: string) =>
  label.replace(/\S+/g, (word) => (word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase()));

/**
 * The Data page (`/data`): one table per collection in the order the site's code declares them, then folders it does
 * not describe, each with its most recently edited entries; collections that hold one entry sit in a Site-wide strip.
 */
export function DataOverview({ dataSchemas }: { dataSchemas: DataSchemas }) {
  const { data, error, isPaused, refetch } = useData();
  // Offline before the first answer the list waits paused, neither loading nor failed: it is no empty list.
  const offline = !data && !error && isPaused;
  const loading = !data && !error && !isPaused;
  const { data: folders } = useDataCollections();
  const { locale, open, openNew } = useDataUrl();
  const languages = usePageLanguages(data !== undefined);
  // Nothing new is made in a language the site does not have.
  const { pageLocale, defaultLocale, multilingual, offSite } = languages;
  const rowDelete = useRowDelete(pageLocale);
  const offSiteId = useId();
  const { writable } = editorWriteAccess();

  // The page says only that the list failed; the reason goes to the console for whoever debugs it.
  useEffect(() => {
    if (error) console.error('[DataOverview] The data list failed to load:', error);
  }, [error]);

  const sections = useMemo((): Section[] => {
    const groups = groupDataRows(data?.items ?? []);
    const onDisk = [...new Set([...(folders ?? []), ...groups.keys()])];
    return collectionOrder(dataSchemas, onDisk).map(({ name, declared }) => {
      const schema = declared ? dataSchemas[name] : undefined;
      const rows = groups.get(name) ?? [];
      return {
        key: name,
        declared,
        label: collectionLabel(name, schema),
        schema,
        rows,
        recent: recentRows(rows, OVERVIEW_ROWS),
        siteWide: schema !== undefined && dataCollectionHints(schema).single === true && rows.length < 2,
      };
    });
  }, [data, folders, dataSchemas]);

  // One read per shown row of every table, in the page language when the entry has it.
  const readValues = useRowValues(
    sections
      .filter((section) => !section.siteWide && isHostSchema(section.schema))
      .flatMap((section) => section.recent)
      .map((row) => ({ id: row.id, locale: rowLocale(row, pageLocale, defaultLocale) })),
  );
  const { values, panel } = useDataPanel({
    items: data?.items,
    dataSchemas,
    values: readValues,
    languages,
  });

  /** A collection's page; `setUp` opens its Set up form there. */
  const linkTo = (key: string, setUp = false) => {
    const params = new URLSearchParams();
    if (locale) params.set('locale', locale);
    if (setUp) params.set('new', key);
    const search = params.toString();
    return `/data/${encodeURIComponent(key)}${search ? `?${search}` : ''}`;
  };

  const siteWide = sections.filter((section) => section.siteWide);
  const tables = sections.filter((section) => !section.siteWide);

  // While the list loads, the collections the site's code declares show in their final layout, rows as skeletons.
  const collections = (
    <>
      {sections.length > JUMP_BAR_AFTER && (
        <nav aria-label="Collections" className="mt-4 flex flex-wrap gap-x-3 gap-y-1 text-sm leading-5">
          {[...siteWide, ...tables].map((section) => (
            <a
              key={section.key}
              href={`#${sectionId(section.key)}`}
              className="text-link"
              onClick={(event) => jumpTo(event, sectionId(section.key))}
            >
              {section.label} {!loading && <span className="text-muted">{section.rows.length}</span>}
            </a>
          ))}
        </nav>
      )}
      {siteWide.length > 0 && (
        <SiteWideStrip
          canSetUp={writable && !offSite}
          items={siteWide.map((section) => ({
            label: section.label,
            isSetUp: loading ? undefined : section.rows.length === 1,
            id: sectionId(section.key),
            to: linkTo(section.key, section.rows.length === 0),
          }))}
        />
      )}
      {tables.map((section) => {
        const { key, label, declared, schema, rows } = section;
        const editable = isHostSchema(schema);
        const single = schema !== undefined && dataCollectionHints(schema).single === true;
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
            onClick={() => openNew(key)}
          >
            {variant === 'secondary' && <Plus01Icon />}
            New entry
          </Button>
        );
        return (
          <section key={key} aria-labelledby={sectionId(key)} className="mt-8">
            <div className="flex items-center justify-between gap-3 border-b border-line pb-2">
              <h2 id={sectionId(key)} tabIndex={-1} className="text-base leading-6 font-semibold text-foreground">
                {label}
              </h2>
              {canAdd && (loading || rows.length > 0) && newEntry('secondary')}
            </div>
            {!declared && (
              <p className="mt-2 text-sm leading-5 text-muted">
                The site's code needs to describe this collection before it can be edited here.
              </p>
            )}
            {declared && !editable && <OutdatedSchemaNotice />}
            {single && (
              <p role="alert" className="mt-2 text-sm leading-5 text-danger">
                This collection should hold one entry. Your site can't build until only one is left — delete the extra
                ones.
              </p>
            )}
            {loading ? (
              <DataTableSkeleton label={label} schema={schema} actions={writable && editable} />
            ) : rows.length === 0 ? (
              <p className="mt-3 text-sm leading-5 text-muted">
                No entries yet{canAdd && ' · '}
                {canAdd && newEntry('link')}
              </p>
            ) : (
              <DataTable
                label={label}
                rows={section.recent}
                schema={schema}
                values={values}
                pageLocale={pageLocale}
                defaultLocale={defaultLocale}
                multilingual={multilingual}
                onOpen={open}
                onDelete={writable && editable ? rowDelete.request : undefined}
                footer={
                  rows.length > OVERVIEW_ROWS && (
                    <p className="mt-2 text-sm leading-5 text-muted">
                      {OVERVIEW_ROWS} most recently edited ·{' '}
                      <Link to={linkTo(key)} className="text-link">
                        View all {rows.length} {inSentence(label)} →
                      </Link>
                    </p>
                  )
                }
              />
            )}
          </section>
        );
      })}
    </>
  );

  return (
    <div className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Data</h1>
        <LanguageSelect value={pageLocale} />
      </div>
      {writable && offSite && (
        <p id={offSiteId} className="mt-2 text-sm leading-5 text-muted">
          {offSite}
        </p>
      )}
      {/* A failed reload keeps the tables it read before; the error sits above them. */}
      {(error || offline) && (
        <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 text-sm leading-5 text-foreground">
          <p>{offline ? "You're offline. Reconnect to load your data entries." : "Couldn't load your data entries."}</p>
          <Button variant="secondary" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </div>
      )}
      {loading ? (
        <SkeletonGroup label="Loading data entries…">
          {/* A placeholder until the list answers: inert, and hidden from assistive tech, which hears the status. */}
          <div aria-hidden="true" inert>
            {collections}
          </div>
        </SkeletonGroup>
      ) : (
        data &&
        (sections.length === 0 ? (
          <EmptyState
            className="mt-6"
            title="No data collections yet"
            description="The site's code needs to describe a collection before it can be edited here."
          />
        ) : (
          collections
        ))
      )}
      {rowDelete.dialog}
      {panel}
    </div>
  );
}
