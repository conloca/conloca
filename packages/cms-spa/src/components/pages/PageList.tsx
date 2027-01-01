import { useDeleteContent, useSitePages } from '@conloca/content-api-client';
import { Alert01Icon, Plus01Icon } from '@conloca/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PageNote } from '../../draft-tools.js';
import { useErrorModal, usePageConversion, useSiteBaseUrl } from '../../hooks/index.js';
import { getUIConfig, pageStatusLabel } from '../../ui-config.js';
import { CreatePageFlow, NewDocumentationPage } from '../dialogs/CreatePageFlow.js';
import { DeleteConfirmDialog } from '../dialogs/DeleteConfirmDialog.js';
import { type DialogFailure, resultFailure, staleWriteFailure, thrownFailure } from '../dialogs/DialogFailure.js';
import { ErrorModal } from '../dialogs/ErrorModal.js';
import { MakePagesEditableDialog } from '../dialogs/MakePagesEditableDialog.js';
import { Button, ConlocaSegmentedControl, SearchInput, Select } from '../ui/index.js';
import { deleteSnapshot } from './delete-snapshot.js';
import { NoPagesYet } from './NoPagesYet.js';
import { NoPagesShown, PageTable, PageTableSkeleton } from './PageTable.js';
import {
  filterAndSortPages,
  filterableLocales,
  groupPagesById,
  isListOutage,
  type ListedPage,
  notesOfPage,
  type SortField,
  type StatusFilter,
} from './page-list-model.js';

const NO_NOTES: PageNote[] = [];
/** shortcut: the host's page notes are re-read on this interval; a host event could push them instead. */
const PAGE_NOTES_REFRESH_MS = 15_000;

/** The host's note per page (draft tools); none without draft tools. */
function usePageNotes(): PageNote[] {
  const tools = getUIConfig().draftTools;
  const { data } = useQuery({
    queryKey: ['draft-tools', 'page-notes'],
    queryFn: () => (tools ? tools.listPageNotes() : NO_NOTES),
    enabled: Boolean(tools),
    refetchInterval: PAGE_NOTES_REFRESH_MS,
  });
  return data ?? NO_NOTES;
}

/** Wide enough for the header to hold the conversion offer beside New page without wrapping onto another line. */
const HEADER_HOLDS_OFFER = '(min-width: 40rem)';
const subscribeToHeaderWidth = (onChange: () => void) => {
  const query = window.matchMedia(HEADER_HOLDS_OFFER);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};
const headerHoldsOffer = () => window.matchMedia(HEADER_HOLDS_OFFER).matches;

interface PageListProps {
  selectedSite?: string;
  selectedLocale?: string;
}

export function PageList({ selectedSite, selectedLocale: initialLocale }: PageListProps = {}) {
  const [selectedLocale, setSelectedLocale] = useState(initialLocale || 'all');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortField>('modified');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showConvertDialog, setShowConvertDialog] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<{
    isOpen: boolean;
    pageId: string;
    pageTitle: string;
    etags: Record<string, string>;
    failure?: DialogFailure;
  }>({ isOpen: false, pageId: '', pageTitle: '', etags: {} });
  // The listed modification times of the page in the dialog; they vouch for its deferred ('') etags.
  const deleteModified = useRef<Record<string, string>>({});
  // Each confirm is one attempt; Cancel, a new dialog or leaving the list makes an in-flight pre-delete read stale.
  const deleteAttempt = useRef(0);
  useEffect(
    () => () => {
      deleteAttempt.current += 1;
    },
    [],
  );
  const [deleteReading, setDeleteReading] = useState(false);

  const { showError, errorModalProps } = useErrorModal();
  const { buildUrl } = useSiteBaseUrl();

  const deleteContent = useDeleteContent();

  const openLiveSite = (pagePath: string) => {
    const openSiteUrl = getUIConfig().openSiteUrl;
    if (openSiteUrl) {
      void openSiteUrl({ path: pagePath }).catch((error: unknown) =>
        console.error('[PageList] openSiteUrl failed:', error),
      );
      return;
    }
    const previewUrl = buildUrl(pagePath);
    window.open(`${previewUrl}${previewUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`, '_blank');
  };

  // Use provided site or default
  const currentSite = selectedSite ?? getUIConfig().contentSite ?? 'default';

  // Fetch pages for the current site
  const {
    data,
    isLoading,
    isPaused,
    error: listError,
    refetch,
  } = useSitePages(currentSite, selectedLocale === 'all' ? undefined : selectedLocale);
  // Pages already listed stay through an outage. A paused first read has neither pages nor an error, but isn't empty.
  const loadFailure =
    data && (!listError || isListOutage(listError))
      ? null
      : (listError?.message ?? (isPaused ? 'You are offline. Reconnect to load the pages.' : null));
  const conversion = usePageConversion(data?.items ?? []);
  const offerInHeader = useSyncExternalStore(subscribeToHeaderWidth, headerHoldsOffer);
  const pageNotes = usePageNotes();

  // Transform entries into Page objects
  const pages = useMemo<ListedPage[]>(() => groupPagesById(data?.items ?? [], selectedLocale), [data, selectedLocale]);

  // Only an unfiltered answer tells us which other languages the site has. Keep the same selector through a switch.
  const [known, setKnown] = useState<{ site: string; locales: string[] }>();
  const siteLocales = known?.site === currentSite ? known.locales : undefined;
  const listedLocales = useMemo(
    () => (data && selectedLocale === 'all' ? filterableLocales(pages) : undefined),
    [data, pages, selectedLocale],
  );
  if (listedLocales && siteLocales !== listedLocales) setKnown({ site: currentSite, locales: listedLocales });
  const offeredLocales = listedLocales ?? siteLocales ?? ['all', ...(getUIConfig().locales?.list ?? [])];
  const availableLocales = offeredLocales.includes(selectedLocale)
    ? offeredLocales
    : [...offeredLocales, selectedLocale];
  const isMultiLocale = selectedLocale !== 'all' || availableLocales.length > 2;
  const emptyStateShows = !loadFailure && data !== undefined && selectedLocale === 'all' && pages.length === 0;

  // Filter pages by locale, search, status, and sort
  const search = searchQuery.trim();
  const filteredPages = useMemo(
    () => filterAndSortPages(pages, selectedLocale, search, statusFilter, sortBy, sortOrder),
    [pages, selectedLocale, search, statusFilter, sortBy, sortOrder],
  );

  const handleNewPage = () => {
    setShowCreateDialog(true);
  };

  const handleDeletePage = (pageId: string) => {
    const page = pages.find((p) => p.id === pageId);
    if (!page) return;

    // Whole-page deletion checks every observed language version. Empty strings are deferred etags, resolved on confirm.
    if (page.locales.some((pageLocale) => typeof page.etags[pageLocale] !== 'string')) {
      showError('Reload this page before deleting it so all language versions can be checked.', undefined, [
        { label: 'Reload', onClick: () => window.location.reload(), variant: 'primary' },
      ]);
      return;
    }
    deleteModified.current = page.localeModified;
    setDeleteDialog({
      isOpen: true,
      pageId,
      pageTitle: page.title,
      etags: page.etags,
    });
  };

  const closeDeleteDialog = () => {
    deleteAttempt.current += 1;
    setDeleteReading(false);
    setDeleteDialog({ isOpen: false, pageId: '', pageTitle: '', etags: {} });
  };

  const handleConfirmDelete = async () => {
    if (!deleteDialog.pageId || deleteReading) return;
    const attempt = ++deleteAttempt.current;

    try {
      setDeleteReading(true);
      const etag = await deleteSnapshot(deleteDialog.pageId, deleteDialog.etags, deleteModified.current).finally(() => {
        if (attempt === deleteAttempt.current) setDeleteReading(false);
      });
      if (attempt !== deleteAttempt.current) return;
      if (etag === null) {
        setDeleteDialog((dialog) => ({ ...dialog, failure: staleWriteFailure }));
        return;
      }
      const result = await deleteContent.mutateAsync({
        // Omitting the locale deletes the entire page.
        id: deleteDialog.pageId,
        etag,
      });

      if (result.success) {
        setDeleteDialog({ isOpen: false, pageId: '', pageTitle: '', etags: {} });
      } else {
        setDeleteDialog((dialog) => ({ ...dialog, failure: resultFailure(result, 'Failed to delete page') }));
      }
    } catch (error) {
      if (attempt !== deleteAttempt.current) return;
      console.error('Failed to delete page:', error);
      const failure = thrownFailure(error, 'Failed to delete page. Please try again.');
      setDeleteDialog((dialog) => ({ ...dialog, failure }));
    }
  };

  // The offer depends on the listing, so it arrives after it. On a narrow screen it would wrap the header onto another
  // line and push the whole list down, so there it follows the list instead.
  const convertButton = pages.length > 0 && conversion && (
    <Button variant="secondary" onClick={() => setShowConvertDialog(true)} className="whitespace-nowrap">
      Make an existing page editable
    </Button>
  );

  return (
    <div className="p-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 mb-6 flex-wrap">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Pages</h1>
        <div className="flex items-center gap-2 flex-wrap">
          {offerInHeader && convertButton}
          <NewDocumentationPage key={currentSite} site={currentSite} />
          {/* The empty state's own New page (and its test id) stands in for this one; `invisible` keeps its room, so
              the header does not move. */}
          <Button
            size="md"
            onClick={handleNewPage}
            className={emptyStateShows ? 'invisible' : undefined}
            data-testid={emptyStateShows ? undefined : 'new-page-button'}
          >
            <Plus01Icon />
            New page
          </Button>
        </div>
      </div>

      {/* Search & Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 sm:gap-3 mb-4">
        {/* Search input — full width on mobile, capped on sm+ */}
        <SearchInput
          size="sm"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onClear={() => setSearchQuery('')}
          placeholder="Search pages..."
          aria-label="Search pages"
          // The minimum keeps room to type: past it the filters move to the next line instead.
          className="sm:min-w-48 sm:flex-1 sm:max-w-sm"
        />

        {/* Status filter. Four options, longer with configured labels: one row that the wrapper scrolls on a phone,
            and its padding leaves room for the focus ring a scrolling box would otherwise clip. */}
        <div className="max-w-full overflow-x-auto p-1">
          <ConlocaSegmentedControl
            size="sm"
            className="flex-nowrap"
            aria-label="Status"
            value={statusFilter}
            onValueChange={(value) => {
              if (value === 'all' || value === 'published' || value === 'draft' || value === 'scheduled') {
                setStatusFilter(value);
              }
            }}
            options={[
              { label: 'All', value: 'all' },
              { label: pageStatusLabel('published', 'Published'), value: 'published' },
              { label: pageStatusLabel('draft', 'Draft'), value: 'draft' },
              { label: pageStatusLabel('scheduled', 'Scheduled'), value: 'scheduled' },
            ]}
          />
        </div>

        {/* Sort */}
        <Select
          size="sm"
          aria-label="Sort pages"
          className="w-auto"
          value={`${sortBy}-${sortOrder}`}
          onChange={(e) => {
            const [field, order] = e.target.value.split('-');
            if (
              (field === 'title' || field === 'path' || field === 'modified') &&
              (order === 'asc' || order === 'desc')
            ) {
              setSortBy(field);
              setSortOrder(order);
            }
          }}
        >
          <option value="modified-desc">Newest first</option>
          <option value="modified-asc">Oldest first</option>
          <option value="title-asc">Title A-Z</option>
          <option value="title-desc">Title Z-A</option>
          <option value="path-asc">Path A-Z</option>
          <option value="path-desc">Path Z-A</option>
        </Select>

        {/* Locale filter — hidden on single-locale sites (no-op control) */}
        {isMultiLocale && (
          <Select
            size="sm"
            className="w-auto"
            value={selectedLocale}
            onChange={(e) => setSelectedLocale(e.target.value)}
            aria-label="Locale"
            data-testid="locale-selector"
          >
            {availableLocales.map((locale) => (
              <option key={locale} value={locale}>
                {locale === 'all' ? 'All locales' : locale}
              </option>
            ))}
          </Select>
        )}
      </div>

      {loadFailure ? (
        <div className="flex min-h-[400px] items-center justify-center" data-testid="page-list-error">
          <div className="max-w-md text-center">
            <Alert01Icon className="mx-auto mb-4 h-12 w-12 text-red-04 dark:text-red-08" />
            <h2 className="mb-2 text-xl font-semibold text-grey-01 dark:text-grey-12">Failed to load pages</h2>
            <p className="mb-4 text-grey-04 dark:text-grey-07">{loadFailure}</p>
            <Button onClick={() => refetch()}>Try again</Button>
          </div>
        </div>
      ) : isLoading ? (
        <PageTableSkeleton locales={availableLocales.filter((locale) => locale !== 'all')} />
      ) : emptyStateShows ? (
        <div className="flex items-center justify-center min-h-[50vh]">
          <NoPagesYet onCreatePage={handleNewPage} />
        </div>
      ) : (
        // With no page shown the table keeps its headings, and says what the filters leave out under them.
        <>
          <PageTable
            site={currentSite}
            pages={filteredPages}
            selectedLocale={selectedLocale}
            isMultiLocale={isMultiLocale}
            onPreview={openLiveSite}
            onDelete={handleDeletePage}
            notesOf={(page) => notesOfPage(pageNotes, getUIConfig().siteId, page)}
          />
          {filteredPages.length === 0 && (
            <NoPagesShown selectedLocale={selectedLocale} search={search} status={statusFilter} />
          )}
        </>
      )}

      {!offerInHeader && convertButton && <div className="mt-4">{convertButton}</div>}

      {/* Create Page Flow: the dialog plus its own create-error modal */}
      <CreatePageFlow key={currentSite} open={showCreateDialog} onOpenChange={setShowCreateDialog} site={currentSite} />

      {conversion && (
        <MakePagesEditableDialog open={showConvertDialog} onOpenChange={setShowConvertDialog} offer={conversion} />
      )}

      {/* Delete Confirmation Dialog */}
      <DeleteConfirmDialog
        isOpen={deleteDialog.isOpen}
        onConfirm={handleConfirmDelete}
        onCancel={closeDeleteDialog}
        title="Delete Page"
        message="Are you sure you want to delete this entire page?"
        itemName={deleteDialog.pageTitle}
        isDeleting={deleteContent.isPending}
        confirmDisabled={deleteReading}
        failure={deleteDialog.failure}
      />

      {/* Error Modal */}
      <ErrorModal {...errorModalProps} />
    </div>
  );
}
