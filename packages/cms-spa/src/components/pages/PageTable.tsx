import {
  Skeleton,
  SkeletonGroup,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@conloca/ui';
import cn from 'clsx';
import type { Page } from '../../types.js';
import { pageStatusLabel } from '../../ui-config.js';
import {
  PAGE_ACTIONS_CLASS,
  PAGE_MID_COLUMN_CLASS,
  PAGE_PATH_UNDER_TITLE_CLASS,
  PAGE_PHONE_STATUS_CLASS,
  PAGE_WIDE_COLUMN_CLASS,
  PageRow,
  STATUS_LABEL,
} from './PageRow.js';
import type { StatusFilter } from './page-list-model.js';

interface PageTableProps {
  site?: string;
  pages: Page[];
  selectedLocale: string;
  isMultiLocale: boolean;
  onPreview: (path: string) => void;
  onDelete: (pageId: string) => void;
  /** The host's notes for a page (draft tools); none when absent. */
  notesOf?: (page: Page) => string[];
}
// The container the columns' queries measure (see PageRow).
const PAGE_TABLE_WRAPPER_CLASS = '@container isolate overflow-x-auto';
// Fixed at every width, so the columns are set by the widths below and not by the rows: a load lands in the columns its
// placeholders drew, whatever the pages turn out to hold. The row's cells wrap what does not fit their share.
const PAGE_TABLE_CLASS = 'table-fixed';
function PageTableColumns({ isMultiLocale }: Pick<PageTableProps, 'isMultiLocale'>) {
  return (
    <colgroup>
      {/* The title takes the rest of the row. */}
      <col />
      <col
        className={cn(
          'hidden @min-[56rem]:table-column',
          isMultiLocale ? '@min-[56rem]:w-[20%]' : '@min-[56rem]:w-[25%]',
        )}
      />
      {/* Status: a share that holds a longer configured label, such as "Published to GitHub", on one line. */}
      <col
        className={cn(
          'hidden @min-[36rem]:table-column @min-[36rem]:w-[27%]',
          isMultiLocale ? '@min-[56rem]:w-[20%]' : '@min-[56rem]:w-[22%]',
        )}
      />
      {/* Modified: a date and its icon, in rem so it grows with the text and takes no more at a wider table. */}
      <col className="hidden @min-[36rem]:table-column @min-[36rem]:w-[8.5rem]" />
      {isMultiLocale && <col className="hidden @min-[56rem]:table-column @min-[56rem]:w-[12%]" />}
      {/* The three buttons with their gaps and padding, in rem so they still fit at a large text size. Below a 22rem
          screen (a media query's rem follows the reader's text size) they would take most of a row, so there the
          column is half of it: the actions wrap onto more rows and the title keeps the other half. (A `min()` width
          would be dropped: a table column treats a percentage inside a math function as auto.) */}
      <col className="w-1/2 min-[22rem]:w-[8.25rem]" />
    </colgroup>
  );
}

function PageTableHead({ isMultiLocale }: Pick<PageTableProps, 'isMultiLocale'>) {
  return (
    <TableHead>
      <TableRow>
        <TableHeaderCell>Title</TableHeaderCell>
        <TableHeaderCell className={PAGE_WIDE_COLUMN_CLASS}>Path</TableHeaderCell>
        <TableHeaderCell className={PAGE_MID_COLUMN_CLASS}>Status</TableHeaderCell>
        <TableHeaderCell className={PAGE_MID_COLUMN_CLASS}>Modified</TableHeaderCell>
        {isMultiLocale && <TableHeaderCell className={PAGE_WIDE_COLUMN_CLASS}>Locales</TableHeaderCell>}
        {/* `relative` anchors the absolutely positioned sr-only label inside the scroll wrapper; otherwise it escapes
            the clip and widens the whole page. */}
        <TableHeaderCell className="relative">
          <span className="sr-only">Actions</span>
        </TableHeaderCell>
      </TableRow>
    </TableHead>
  );
}

/**
 * The page table's final columns and row anatomy while its contents load. `locales` are the site's known locales; more
 * than one adds the Locales column, with a chip placeholder per locale.
 */
export function PageTableSkeleton({ locales }: { locales: string[] }) {
  const isMultiLocale = locales.length > 1;
  return (
    <SkeletonGroup label="Loading pages">
      <div className={PAGE_TABLE_WRAPPER_CLASS} data-testid="page-table-container">
        <Table className={PAGE_TABLE_CLASS}>
          <PageTableColumns isMultiLocale={isMultiLocale} />
          <PageTableHead isMultiLocale={isMultiLocale} />
          <TableBody>
            {[0, 1, 2].map((row) => (
              <TableRow key={row}>
                <TableCell>
                  <div className="flex h-5 items-center gap-2">
                    <Skeleton className="h-4 w-4 shrink-0 rounded-full" />
                    <Skeleton className="w-24" />
                  </div>
                  <Skeleton className={cn(PAGE_PATH_UNDER_TITLE_CLASS, 'mt-1 w-20')} />
                  {isMultiLocale && (
                    <LocaleChipsSkeleton locales={locales} className={cn(PAGE_PATH_UNDER_TITLE_CLASS, 'mt-1')} />
                  )}
                </TableCell>
                <TableCell className={PAGE_WIDE_COLUMN_CLASS}>
                  <Skeleton className="w-24" />
                </TableCell>
                <TableCell className={PAGE_MID_COLUMN_CLASS}>
                  <Skeleton className="h-5 w-16 max-w-full rounded-[6px]" />
                </TableCell>
                <TableCell className={PAGE_MID_COLUMN_CLASS}>
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-4 w-4 shrink-0 rounded-full" />
                    <Skeleton className="w-full max-w-20" />
                  </div>
                </TableCell>
                {isMultiLocale && (
                  <TableCell className={PAGE_WIDE_COLUMN_CLASS}>
                    <LocaleChipsSkeleton locales={locales} />
                  </TableCell>
                )}
                <TableCell>
                  <div className={PAGE_ACTIONS_CLASS}>
                    {[0, 1, 2].map((action) => (
                      <Skeleton key={action} className="h-7 w-7 shrink-0 rounded-[8px]" />
                    ))}
                  </div>
                  <div className={PAGE_PHONE_STATUS_CLASS}>
                    <Skeleton className="h-5 w-16 rounded-[6px]" />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </SkeletonGroup>
  );
}

/** A placeholder chip per locale, as a row's locale chips. */
function LocaleChipsSkeleton({ locales, className }: { locales: string[]; className?: string }) {
  return (
    <div className={cn('flex flex-wrap gap-1', className)}>
      {locales.map((locale) => (
        <Skeleton key={locale} className="h-6 w-8 rounded-md" />
      ))}
    </div>
  );
}

/** The list's table. Its wrapper isolates the stacking context, so a row's raised actions never paint over dialogs. */
export function PageTable({
  site,
  pages,
  selectedLocale,
  isMultiLocale,
  onPreview,
  onDelete,
  notesOf,
}: PageTableProps) {
  return (
    <div className={PAGE_TABLE_WRAPPER_CLASS} data-testid="page-table-container">
      <Table className={PAGE_TABLE_CLASS}>
        <PageTableColumns isMultiLocale={isMultiLocale} />
        <PageTableHead isMultiLocale={isMultiLocale} />
        <TableBody>
          {pages.map((page) => (
            <PageRow
              key={page.id}
              page={page}
              site={site}
              selectedLocale={selectedLocale}
              isMultiLocale={isMultiLocale}
              onPreview={onPreview}
              notes={notesOf?.(page)}
              onDelete={onDelete}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

interface NoPagesShownProps {
  selectedLocale: string;
  /** The search typed, if any. */
  search: string;
  /** The status filter. */
  status: StatusFilter;
}

/** Why the table is empty although the site has pages: the search or status filter match none, or no page has the locale. */
export function NoPagesShown({ selectedLocale, search, status }: NoPagesShownProps) {
  // The label in quotes reads the same for a built-in status ("Draft") and a configured one ("Published to GitHub").
  const pages = status === 'all' ? 'pages' : `pages with the status “${pageStatusLabel(status, STATUS_LABEL[status])}”`;
  return (
    <div className="flex items-center justify-center min-h-[40vh] text-center">
      {search || status !== 'all' ? (
        <p className="text-grey-04 dark:text-grey-07">{search ? `No ${pages} match your search` : `No ${pages}`}</p>
      ) : (
        <p className="text-grey-04 dark:text-grey-07" data-testid="no-pages-locale-message">
          No pages found for locale "{selectedLocale}"
        </p>
      )}
    </div>
  );
}
