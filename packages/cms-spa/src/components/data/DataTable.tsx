import {
  Badge,
  Check01Icon,
  DotsHorizontalIcon,
  IconButton,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuTrigger,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@conloca/ui';
import { useQueryClient } from '@tanstack/react-query';
import cn from 'clsx';
import { type ReactNode, useMemo } from 'react';
import { type HostSchema, isHostSchema } from '../../host-schema.js';
import { useAssetServeSrc } from '../../media/use-asset-serve-src.js';
import { getUIConfig } from '../../ui-config.js';
import { relativeTime } from '../../utils/format-date.js';
import { type FormFields, fieldsOfHostSchema, formatFieldLabel } from '../../utils/schema-fields.js';
import { mediaSourceOf } from '../editor/draft-media-config.js';
import { type CellView, cellView, dataColumns, titleFieldOf } from './data-columns.js';
import { type DataRow, lastModified, type SortRowsOptions } from './data-page-model.js';
import { useDataUrl } from './data-url.js';
import { untranslated } from './languages.js';
import { localeLabel, UI_LOCALE } from './locale-label.js';
import type { RowValues } from './use-row-values.js';

/** Where the media library loads thumbnails from when the host names no other place (as `AssetCard` does). */
const DEFAULT_ASSETS_BASE_PATH = '/__cms/api/assets/serve';

const THUMBNAIL = 'h-8 w-8 rounded object-cover';

/** A picture in the media folder or a draft upload, loaded as the media library loads its thumbnails. */
function MediaThumbnail({ value, path }: { value: string; path: string }) {
  const src = useAssetServeSrc(getUIConfig().assetsBasePath ?? DEFAULT_ASSETS_BASE_PATH, {
    filename: path,
    ref: value,
  });
  return src ? <img src={src} alt="" className={THUMBNAIL} /> : null;
}

function Cell({ view }: { view: CellView }) {
  switch (view.kind) {
    case 'image': {
      const source = mediaSourceOf(view.src);
      // Any other address is not one of the site's files: it shows as it is.
      return source ? (
        <MediaThumbnail value={view.src} path={source.path} />
      ) : (
        <img src={view.src} alt="" className={THUMBNAIL} />
      );
    }
    case 'bool':
      return (
        <>
          {view.value ? <Check01Icon size={16} /> : <span aria-hidden>—</span>}
          <span className="sr-only">{view.value ? 'Yes' : 'No'}</span>
        </>
      );
    case 'empty':
      return <span className="text-muted">—</span>;
    default:
      return (
        <span className="block truncate" title={view.text}>
          {view.text}
        </span>
      );
  }
}

/** The title field, the other columns and their field descriptions. */
interface TableLayout {
  titleField?: string;
  columns: string[];
  fields: FormFields;
}

/** A schema's {@link TableLayout}; none of its parts for a schema with no generated fields. */
function tableLayout(schema: HostSchema | undefined): TableLayout {
  if (!schema || !isHostSchema(schema)) return { columns: [], fields: {} };
  const titleField = titleFieldOf(schema);
  return {
    titleField,
    columns: dataColumns(schema).filter((name) => name !== titleField),
    fields: fieldsOfHostSchema(schema),
  };
}

/**
 * What a row is called: its title field's value once read, else its `meta.title` in the page language, then in the
 * default language, else its ID; shown as text even when the field holds a picture.
 */
export function rowTitle(
  row: DataRow,
  values: RowValues | undefined,
  titleField: string | undefined,
  pageLocale: string,
  defaultLocale: string,
): string {
  const value = titleField && typeof values === 'object' ? values[titleField] : undefined;
  const candidates = [
    typeof value === 'string' ? value : undefined,
    row.locales[pageLocale]?.title,
    row.locales[defaultLocale]?.title,
    row.name,
  ];
  return candidates.map((text) => text?.trim()).find(Boolean) ?? 'Untitled';
}

/** When a row was last edited, as the Pages list says it; a row with no readable time shows a dash. */
function lastEdited(row: DataRow): string {
  const time = lastModified(row);
  return time ? relativeTime(new Date(time)) : '—';
}

/** How a table is sorted, and the move a header click makes. */
export type TableSort = Pick<SortRowsOptions, 'by' | 'order'> & { onSort: (by: SortRowsOptions['by']) => void };

/** A column header; given a sort, a button that sorts by `by`, the header saying which way it is sorted. */
function SortHeader({
  by,
  sort,
  className,
  children,
}: {
  by: TableSort['by'];
  sort?: TableSort;
  className?: string;
  children: ReactNode;
}) {
  const order = sort?.by === by ? sort.order : undefined;
  return (
    <TableHeaderCell className={className} aria-sort={order && (order === 'asc' ? 'ascending' : 'descending')}>
      {sort ? (
        <button
          type="button"
          onClick={() => sort.onSort(by)}
          className="inline-flex items-center gap-1 uppercase hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {children}
          {order && <span aria-hidden>{order === 'asc' ? '↑' : '↓'}</span>}
        </button>
      ) : (
        children
      )}
    </TableHeaderCell>
  );
}

/** The header row: the title, the other columns, Last edited when the table sorts, and the actions' column. */
function DataTableHead({
  titleField,
  columns,
  sort,
  actions,
}: Pick<TableLayout, 'titleField' | 'columns'> & { sort?: TableSort; actions: boolean }) {
  return (
    <TableHead>
      <TableRow>
        <SortHeader by="name" sort={sort}>
          {titleField ? formatFieldLabel(titleField) : 'Name'}
        </SortHeader>
        {columns.map((name) => (
          <TableHeaderCell key={name} className="hidden md:table-cell">
            {formatFieldLabel(name)}
          </TableHeaderCell>
        ))}
        {sort && (
          <SortHeader by="modified" sort={sort} className="hidden w-36 md:table-cell">
            Last edited
          </SortHeader>
        )}
        {actions && (
          <TableHeaderCell className="relative w-14">
            <span className="sr-only">Actions</span>
          </TableHeaderCell>
        )}
      </TableRow>
    </TableHead>
  );
}

export interface DataTableProps {
  /** The collection's label; it names the table. */
  label: string;
  rows: DataRow[];
  /** The collection's schema; without a generated one the table lists names only. */
  schema?: HostSchema;
  /** The rows' field values, from the page's one `useRowValues` call. */
  values: Map<string, RowValues>;
  pageLocale: string;
  defaultLocale: string;
  /** The page language is one of several: a row with no version in it says so. */
  multilingual?: boolean;
  onOpen: (id: string) => void;
  /** Deletes a row, given what the row is called; without it the rows have no actions. */
  onDelete?: (row: DataRow, name: string) => void;
  /** Shown under the table. */
  footer?: ReactNode;
  /** Makes the name and a Last edited column sort the rows; the caller sorts them. */
  sort?: TableSort;
}

/**
 * A data collection's entries, one row each: the title, then its columns' values as they are read. A row with no
 * version in the page language shows the one it is read in muted, with a badge naming the page language. A row opens its
 * entry: the name is its button, and that button's `::after` overlay stretches over the whole row (as a Pages row).
 * The actions sit above the overlay, and the wrapper isolates their stacking context so they never paint over dialogs.
 */
export function DataTable({
  label,
  rows,
  schema,
  values,
  pageLocale,
  defaultLocale,
  multilingual = false,
  onOpen,
  onDelete,
  footer,
  sort,
}: DataTableProps) {
  const { entry } = useDataUrl();
  const queryClient = useQueryClient();
  const { titleField, columns, fields } = useMemo(() => tableLayout(schema), [schema]);

  return (
    // A table with at most one column besides the title stays narrow, its actions next to its content.
    <div className={cn('isolate', columns.length <= 1 && 'md:max-w-2xl')}>
      <Table aria-label={label} className="table-fixed">
        <DataTableHead titleField={titleField} columns={columns} sort={sort} actions={onDelete !== undefined} />
        <TableBody>
          {rows.map((row) => {
            const rowValues = values.get(row.id);
            const name = rowTitle(row, rowValues, titleField, pageLocale, defaultLocale);
            const views = columns.map((column) =>
              typeof rowValues === 'object'
                ? cellView(column, fields[column], rowValues[column], UI_LOCALE)
                : undefined,
            );
            const isOpen = row.id === entry;
            // Muted text, not see-through: the text keeps its contrast.
            const muted = untranslated(row, { pageLocale, multilingual }) && 'text-muted';
            return (
              <TableRow key={row.id} className={cn('relative [transform:translate(0)]', isOpen && 'bg-selected')}>
                <TableCell>
                  <button
                    type="button"
                    aria-current={isOpen || undefined}
                    onClick={() => onOpen(row.id)}
                    title={name}
                    className={cn(
                      muted || 'text-link',
                      'block w-full truncate text-left font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus',
                    )}
                  >
                    {name}
                  </button>
                  {muted && <Badge className="mt-1">Not in {localeLabel(pageLocale)} yet</Badge>}
                  {views[0] && (
                    <div className="md:hidden mt-1 text-xs leading-4 text-muted">
                      <Cell view={views[0]} />
                    </div>
                  )}
                  {rowValues === 'error' && (
                    <p className="relative z-10 mt-1 text-xs leading-4 text-danger">
                      Couldn't load this entry.{' '}
                      <button
                        type="button"
                        aria-label={`Retry loading ${name}`}
                        className="underline"
                        onClick={() => void queryClient.refetchQueries({ queryKey: ['content', row.id] })}
                      >
                        Retry
                      </button>
                    </p>
                  )}
                </TableCell>
                {views.map((view, index) => (
                  <TableCell key={columns[index]} className={cn(muted, 'hidden md:table-cell')}>
                    {view && <Cell view={view} />}
                  </TableCell>
                ))}
                {sort && <TableCell className="hidden text-muted md:table-cell">{lastEdited(row)}</TableCell>}
                {onDelete && (
                  <TableCell>
                    <div className="relative z-10 flex justify-end pointer-events-none [&_button]:pointer-events-auto">
                      <MenuRoot>
                        <MenuTrigger
                          render={
                            <IconButton
                              icon={DotsHorizontalIcon}
                              label={`More actions for ${name}`}
                              size="sm"
                              tooltipAlign="end"
                            />
                          }
                        />
                        <MenuContent align="end">
                          <MenuItem danger onClick={() => onDelete(row, name)}>
                            Delete
                          </MenuItem>
                        </MenuContent>
                      </MenuRoot>
                    </div>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {footer}
    </div>
  );
}

/**
 * A {@link DataTable}'s final columns and row anatomy while its rows load, inside the caller's `SkeletonGroup`: three
 * rows, each line in the height the loaded row's text takes. `actions` adds the actions' column the loaded table has.
 */
export function DataTableSkeleton({
  label,
  schema,
  sort,
  actions,
}: Pick<DataTableProps, 'label' | 'schema' | 'sort'> & { actions: boolean }) {
  const { titleField, columns } = useMemo(() => tableLayout(schema), [schema]);
  return (
    <div className={cn('isolate', columns.length <= 1 && 'md:max-w-2xl')}>
      <Table aria-label={label} className="table-fixed">
        <DataTableHead titleField={titleField} columns={columns} sort={sort} actions={actions} />
        <TableBody>
          {[0, 1, 2].map((row) => (
            <TableRow key={row}>
              <TableCell>
                <div className="flex h-5 items-center">
                  <Skeleton className="w-24 max-w-full" />
                </div>
                {/* A phone shows the first column's value under the title. */}
                {columns.length > 0 && (
                  <div className="mt-1 flex h-4 items-center md:hidden">
                    <Skeleton className="h-3 w-16" />
                  </div>
                )}
              </TableCell>
              {columns.map((name) => (
                <TableCell key={name} className="hidden md:table-cell">
                  <Skeleton className="w-20 max-w-full" />
                </TableCell>
              ))}
              {sort && (
                <TableCell className="hidden md:table-cell">
                  <Skeleton className="w-16" />
                </TableCell>
              )}
              {actions && (
                <TableCell>
                  <Skeleton className="ml-auto h-7 w-7 rounded-[8px]" />
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
