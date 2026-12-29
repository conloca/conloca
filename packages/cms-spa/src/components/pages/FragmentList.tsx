import type { FragmentEditable } from '@conloca/content-api-client';
import {
  APIClientError,
  type ContentManifest,
  getContentAPIClient,
  localesOf,
  metaString,
  StaleWriteError,
  type UpdateResult,
  useDeleteContent,
  useFragments,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import {
  Alert01Icon,
  DotsVerticalIcon,
  Edit01Icon,
  FileEditIcon,
  IconButton,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  PackageIcon,
  Plus01Icon,
  Settings01Icon,
  Skeleton,
  SkeletonGroup,
  Trash01Icon,
} from '@conloca/ui';
import cn from 'clsx';
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDialogState } from '../../hooks/index.js';
import type { Fragment } from '../../types.js';
import { releaseWindowText, useUnsavedWork } from '../../unsaved-work.js';
import { ApplyClashError } from '../../utils/apply-clash.js';
import { isStaleWrite } from '../../utils/content-failure.js';
import { editableEntryMeta, entryMetaClashes, entryMetaPatch } from '../../utils/entry-meta.js';
import { slugify } from '../../utils/slugify.js';
import * as Dialog from '../dialog.js';
import { DeleteConfirmDialog } from '../dialogs/DeleteConfirmDialog.js';
import {
  type DialogFailure,
  DialogFailureBanner,
  resultFailure,
  staleWriteFailure,
  thrownFailure,
} from '../dialogs/DialogFailure.js';
import { FragmentPropertiesDialog } from '../dialogs/FragmentPropertiesDialog.js';
import { WindowRoot } from '../dialogs/WindowRoot.js';
import { CreateFragmentDialog } from '../editor/CreateFragmentDialog.js';
import { Button, Field, Input, Select } from '../ui/index.js';
import { deleteSnapshot } from './delete-snapshot.js';
import { FragmentUsageList } from './FragmentUsageList.js';

const FRAGMENT_GRID_CLASS = 'grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3';
// A column, so the footer can sit on the bottom of a card the grid row stretched to its tallest card.
const FRAGMENT_CARD_CLASS = 'flex flex-col rounded-md border border-line bg-white p-4 dark:bg-grey-02';

export function FragmentList() {
  const [selectedCategory, setSelectedCategory] = useState<string | 'all'>('all');
  const [createDialog, openCreateDialog, closeCreateDialog] = useDialogState({});
  const [deleteDialog, openDeleteDialog, closeDeleteDialog] = useDialogState<{
    fragmentId: string;
    fragmentTitle: string;
    /** Each language's version and its modification time, as listed when the dialog opened. */
    etags: Record<string, string>;
    modified: Record<string, string>;
    failure?: DialogFailure;
  }>({ fragmentId: '', fragmentTitle: '', etags: {}, modified: {} });
  // Whether the pages using the fragment are known: its delete waits until they are shown.
  const [usageSettled, setUsageSettled] = useState(false);

  const [renameDialog, openRenameDialog, closeRenameDialog] = useDialogState<{
    fragmentId: string;
    locale: string;
    currentName: string;
    etag: string;
    failure?: DialogFailure;
  }>({ fragmentId: '', locale: '', currentName: '', etag: '' });
  const [newName, setNewName] = useState('');
  useUnsavedWork(renameDialog.isOpen && newName !== renameDialog.currentName, true);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const [propertiesDialog, openPropertiesDialog, closePropertiesDialog] = useDialogState<{
    fragmentId: string;
    locale: string;
    fragmentTitle: string;
    etag: string;
    /** What the form opened with. */
    currentMeta: FragmentEditable;
    /** What `etag` holds: `currentMeta`, until a refused save read a newer version. */
    seenMeta: FragmentEditable;
  }>({
    fragmentId: '',
    locale: '',
    fragmentTitle: '',
    etag: '',
    currentMeta: { title: '' },
    seenMeta: { title: '' },
  });

  const navigate = useNavigate();
  const deleteContent = useDeleteContent();
  const updateLocalized = useUpdateLocalized();
  // A dialog's request is out, with the reads around it: its dialog stays open and takes no second one.
  const [busy, setBusy] = useState(false);
  const whileBusy = async <T,>(work: () => Promise<T>): Promise<T> => {
    setBusy(true);
    try {
      return await work();
    } finally {
      setBusy(false);
    }
  };

  // Fetch fragments entries
  const { data, isLoading, error: loadError, isPaused, refetch } = useFragments();
  // Offline before the first answer the listing waits paused, neither loading nor failed: it is no empty list. A failed
  // refresh keeps the fragments already shown.
  const loadFailure = data
    ? null
    : (loadError?.message ?? (isPaused ? 'You are offline. Reconnect to load the fragments.' : null));

  // Transform entries into Fragment objects
  const fragments = useMemo<Fragment[]>(() => {
    if (!data?.items) return [];

    return data.items.map((entry: ContentManifest) => {
      // Get the first locale's content for preview
      const firstLocale = Array.from(localesOf(entry))[0];
      if (!firstLocale) {
        return {
          id: entry.id,
          title: entry.id,
          preview: 'No preview available',
          category: 'content',
          locales: [],
          etag: '',
        };
      }

      // Note: We don't have content in ContentManifest, only metadata
      // For fragments, we'll use the title from meta
      const title = firstLocale.meta?.title || firstLocale.name || entry.id;

      const storedCategory = metaString(firstLocale.meta?.category);

      // Use category from metadata, or auto-detect from the fragment name/ID
      const category =
        storedCategory ||
        (entry.id.includes('hero')
          ? 'headers'
          : entry.id.includes('cta')
            ? 'cta'
            : entry.id.includes('footer')
              ? 'footers'
              : 'content');

      return {
        id: entry.id,
        title,
        preview: firstLocale.meta?.description || 'No preview available',
        category,
        locales: Array.from(localesOf(entry)).map((v) => v.locale),
        etag: firstLocale.etag,
        name: firstLocale.name, // Store the actual filename
        meta: editableEntryMeta(firstLocale.meta, title),
      };
    });
  }, [data]);

  // Get unique categories
  const categories = useMemo(() => {
    const cats = new Set<string>();
    fragments.forEach((fragment) => {
      cats.add(fragment.category);
    });
    return ['all', ...Array.from(cats).sort()];
  }, [fragments]);
  // The last fragment of the chosen category is gone: show the others instead of an empty list.
  if (!categories.includes(selectedCategory)) setSelectedCategory('all');

  // Filter fragments by category
  const filteredFragments = useMemo(() => {
    if (selectedCategory === 'all') return fragments;
    return fragments.filter((fragment) => fragment.category === selectedCategory);
  }, [fragments, selectedCategory]);

  const handleNewFragment = () => {
    openCreateDialog({});
  };

  // Fragment created server-side with template MDX as initial content; navigate
  // straight into the full page editor (`/fragments/:id`) where the user gets
  // unsaved-changes guarding, conflict recovery, and locale switching.
  const handleFragmentCreated = ({ id: newId }: { id: string }) => {
    closeCreateDialog();
    releaseWindowText();
    navigate(`/fragments/${newId}`);
  };

  const handleEditFragment = (fragmentId: string) => {
    navigate(`/fragments/${fragmentId}`);
  };

  const handleDeleteFragment = (fragmentId: string) => {
    const fragment = fragments.find((f) => f.id === fragmentId);
    const entry = data?.items.find((item) => item.id === fragmentId);
    if (!fragment || !entry) return;

    const versions = Array.from(localesOf(entry));
    setUsageSettled(false);
    openDeleteDialog({
      fragmentId,
      fragmentTitle: fragment.title,
      etags: Object.fromEntries(versions.map(({ locale, etag }) => [locale, etag])),
      modified: Object.fromEntries(versions.map(({ locale, modified }) => [locale, modified])),
    });
  };

  /** Deletes the fragment as it was listed, in every language; answers why it did not. */
  const deleteListed = async (): Promise<DialogFailure | undefined> => {
    const { fragmentId, etags, modified } = deleteDialog;
    try {
      const etag = await deleteSnapshot(fragmentId, etags, modified);
      if (etag === null) return staleWriteFailure;
      const result = await deleteContent.mutateAsync({ id: fragmentId, etag });
      return result.success ? undefined : resultFailure(result, 'Failed to delete fragment');
    } catch (error) {
      return thrownFailure(error, 'Failed to delete fragment. Please try again.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteDialog.fragmentId || busy) return;
    await whileBusy(async () => {
      const failure = await deleteListed();
      if (failure) {
        // Gone already counts as deleted: from another tab, or by a request whose answer was lost.
        const gone = await getContentAPIClient()
          .getContentManifest(deleteDialog.fragmentId)
          .then(
            (entry) => entry === null,
            () => false,
          );
        if (!gone) {
          openDeleteDialog({ ...deleteDialog, failure });
          return;
        }
        void refetch();
      }
      closeDeleteDialog();
    });
  };

  /** Writes one version. One changed meanwhile comes back as that refusal, whether the server answers or throws it. */
  const write = async (input: Parameters<typeof updateLocalized.mutateAsync>[0]): Promise<UpdateResult> => {
    try {
      return await updateLocalized.mutateAsync(input);
    } catch (error) {
      if (!(error instanceof StaleWriteError)) throw error;
      return { success: false, reason: 'stale_write', currentEtag: error.currentEtag };
    }
  };

  const handleRenameFragment = (fragmentId: string) => {
    const fragment = fragments.find((f) => f.id === fragmentId);
    if (!fragment) return;

    // Use the actual filename from the fragment data
    const currentName = fragment.name || fragment.id.split('/').pop() || fragment.id;

    openRenameDialog({
      fragmentId,
      locale: fragment.locales[0] ?? 'en',
      currentName,
      etag: fragment.etag,
    });
    setNewName(currentName);
  };

  // The field keeps the text as the author types it; the file name is made from it to show and to save.
  const newFileName = slugify(newName);
  const renameUnchanged = newName === renameDialog.currentName || newFileName === renameDialog.currentName;

  const closeRename = () => {
    closeRenameDialog();
    setNewName('');
  };

  const handleConfirmRename = async () => {
    const { fragmentId: id, locale, etag } = renameDialog;
    if (!id || !newFileName || renameUnchanged || busy) return;

    await whileBusy(async () => {
      try {
        const result = await write({ id, locale, data: { name: newFileName }, etag });
        if (result.success) {
          closeRename();
          return;
        }
        let failure = resultFailure(result, 'Failed to rename fragment');
        if (isStaleWrite(result)) {
          // A rename whose answer was lost is refused when it is asked again, yet it is done.
          const latest = await getContentAPIClient()
            .getLocalized(id, locale)
            .catch(() => undefined);
          if (latest?.localized.name === newFileName) {
            void refetch();
            closeRename();
            return;
          }
          if (latest === undefined) failure = { message: 'Failed to rename fragment. Please try again.' };
        }
        openRenameDialog({ ...renameDialog, failure });
      } catch (err) {
        // The content-API router answers a refusal, such as a name another fragment has, with an
        // error status, which the client throws. Trying the same name again never works: say why.
        openRenameDialog({
          ...renameDialog,
          failure: thrownFailure(
            err,
            err instanceof APIClientError ? err.message : 'Failed to rename fragment. Please try again.',
          ),
        });
      }
    });
  };

  const handleEditProperties = (fragmentId: string) => {
    const fragment = fragments.find((f) => f.id === fragmentId);
    if (!fragment) return;

    // Initialize default meta if missing
    const meta = fragment.meta || { title: fragment.title };

    openPropertiesDialog({
      fragmentId,
      locale: fragment.locales[0] ?? 'en',
      fragmentTitle: fragment.title,
      etag: fragment.etag,
      currentMeta: meta,
      seenMeta: meta,
    });
  };

  const saveProperties = async (meta: FragmentEditable): Promise<DialogFailure | undefined> => {
    const { fragmentId: id, locale, fragmentTitle, etag, seenMeta } = propertiesDialog;
    // Cleared fields go over the wire as null: undefined is dropped by
    // JSON.stringify and the server merge would keep the old value.
    const patch = { meta: entryMetaPatch(meta) };

    try {
      let result = await write({ id, locale, data: patch, etag });

      const clash = result.success ? undefined : result.conflictDetails?.conflicts;
      if (clash && clash.length > 0) {
        // The dialog stays open with the other values loaded; the next Save sends against the page as it is now.
        if (result.currentEtag) openPropertiesDialog({ ...propertiesDialog, etag: result.currentEtag });
        throw new ApplyClashError(clash, result.conflictDetails?.changedBy);
      }
      if (isStaleWrite(result)) {
        // Refused without saying what changed. A reload would drop the typed text, so look: only a property changed
        // there is asked about, and anything else, such as a new file name, stays as it is.
        const latest = await getContentAPIClient().getLocalized(id, locale);
        if (!latest) return resultFailure({ reason: 'not_found' }, 'Failed to save properties');
        const theirs = editableEntryMeta(latest.localized.meta, fragmentTitle) ?? { title: fragmentTitle };
        const changed = entryMetaClashes(seenMeta, theirs, meta);
        if (changed.length > 0) {
          openPropertiesDialog({ ...propertiesDialog, etag: latest.localized.etag, seenMeta: theirs });
          throw new ApplyClashError(changed);
        }
        result = await write({ id, locale, data: patch, etag: latest.localized.etag });
        // Changed once more in between: the next Save looks again.
        if (isStaleWrite(result)) return { message: 'Failed to save properties. Please try again.' };
      }
      if (!result.success) return resultFailure(result, 'Failed to save properties');
      closePropertiesDialog();
    } catch (err) {
      if (err instanceof ApplyClashError) throw err;
      return thrownFailure(err, 'Failed to save properties. Please try again.');
    }
    return undefined;
  };

  const handleSaveProperties = async (meta: FragmentEditable) =>
    propertiesDialog.fragmentId && meta.title.trim() ? whileBusy(() => saveProperties(meta)) : undefined;

  return (
    <div className="p-6">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Fragments</h1>
        <div className="flex flex-wrap items-center gap-2">
          {/* Always in place, so the header holds still; disabled while there is nothing to choose. */}
          <Select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            disabled={categories.length <= 2}
            aria-label="Category"
            className="w-auto"
          >
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat === 'all' ? 'All categories' : cat}
              </option>
            ))}
          </Select>
          <Button size="md" onClick={handleNewFragment} data-testid="new-fragment-button">
            <Plus01Icon />
            New fragment
          </Button>
        </div>
      </div>

      {loadFailure ? (
        <div className="flex min-h-[400px] items-center justify-center">
          <div className="max-w-md text-center">
            <Alert01Icon className="mx-auto mb-4 h-12 w-12 text-red-04 dark:text-red-08" />
            <h2 className="mb-2 text-xl font-semibold text-grey-01 dark:text-grey-12">Failed to load fragments</h2>
            <p className="mb-4 text-grey-04 dark:text-grey-07">{loadFailure}</p>
            <Button onClick={() => refetch()}>Try again</Button>
          </div>
        </div>
      ) : isLoading ? (
        <SkeletonGroup label="Loading fragments">
          <div className={FRAGMENT_GRID_CLASS} data-testid="fragment-grid">
            {[0, 1, 2].map((card) => (
              <div key={card} className={FRAGMENT_CARD_CLASS}>
                <div className="mb-3 flex h-6 items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-4 w-4 shrink-0 rounded-full" />
                    <Skeleton className="w-24" />
                  </div>
                  <Skeleton className="h-6 w-16" />
                </div>
                <div className="mb-3 flex h-5 items-center">
                  <Skeleton className="w-32" />
                </div>
                <div className="flex h-7 items-center justify-between">
                  <Skeleton className="h-6 w-10" />
                  <div className="flex gap-2">
                    <Skeleton className="h-7 w-7 rounded-[8px]" />
                    <Skeleton className="h-7 w-7 rounded-[8px]" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </SkeletonGroup>
      ) : fragments.length === 0 ? (
        <div className="flex flex-col items-center justify-center min-h-[50vh] text-center">
          <PackageIcon className="h-12 w-12 text-grey-06 dark:text-grey-05 mb-4" />
          <h2 className="text-xl font-semibold text-grey-01 dark:text-grey-12 mb-2" data-testid="no-fragments-message">
            No fragments yet
          </h2>
          <p className="text-grey-04 dark:text-grey-07 mb-4">Create reusable content fragments for your pages</p>
          <Button onClick={handleNewFragment}>Create Fragment</Button>
        </div>
      ) : (
        /* Card Grid */
        <div className={FRAGMENT_GRID_CLASS} data-testid="fragment-grid">
          {filteredFragments.map((fragment) => (
            <div key={fragment.id} className={cn(FRAGMENT_CARD_CLASS, 'transition-colors hover:border-grey-07')}>
              <div className="flex items-start justify-between gap-2 mb-3">
                <div className="flex min-w-0 items-center gap-2">
                  <PackageIcon className="h-4 w-4 shrink-0 text-grey-04 dark:text-grey-07" />
                  <h3
                    className="font-medium text-grey-01 dark:text-grey-12"
                    data-testid={`fragment-title-${fragment.id}`}
                  >
                    {fragment.title}
                  </h3>
                </div>
                <span className="shrink-0 px-2 py-1 text-xs bg-grey-11 dark:bg-grey-03 rounded-md">
                  {fragment.category}
                </span>
              </div>

              <p
                className="text-sm text-grey-04 dark:text-grey-07 mb-3 line-clamp-3"
                data-testid={`fragment-description-${fragment.id}`}
              >
                {fragment.preview}
              </p>

              <div className="mt-auto flex items-center justify-between">
                <div className="flex gap-1">
                  {fragment.locales.map((locale) => (
                    <span
                      key={locale}
                      data-testid="locale-indicator"
                      className="px-2 py-1 text-xs bg-grey-11 dark:bg-grey-03 rounded-md"
                    >
                      {locale}
                    </span>
                  ))}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleEditFragment(fragment.id)}
                    className="p-1 hover:bg-hover rounded-md transition-colors"
                    title="Edit fragment content"
                  >
                    <Edit01Icon className="h-4 w-4 text-foreground" />
                  </button>
                  <MenuRoot>
                    <MenuTrigger
                      render={<IconButton icon={DotsVerticalIcon} label="More actions" size="sm" tooltipAlign="end" />}
                    />
                    <MenuContent align="end">
                      <MenuItem onClick={() => handleEditProperties(fragment.id)}>
                        <Settings01Icon size={16} aria-hidden />
                        Properties
                      </MenuItem>
                      <MenuItem onClick={() => handleRenameFragment(fragment.id)}>
                        <FileEditIcon size={16} aria-hidden />
                        Rename
                      </MenuItem>
                      <MenuSeparator />
                      <MenuItem danger onClick={() => handleDeleteFragment(fragment.id)}>
                        <Trash01Icon size={16} aria-hidden />
                        Delete
                      </MenuItem>
                    </MenuContent>
                  </MenuRoot>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create Fragment Dialog (metadata-first; navigates to /fragments/:id on success) */}
      <CreateFragmentDialog
        isOpen={createDialog.isOpen}
        onClose={closeCreateDialog}
        onCreated={handleFragmentCreated}
      />

      {/* Rename Fragment Dialog */}
      <WindowRoot open={renameDialog.isOpen} pending={busy} onClose={closeRename}>
        <Dialog.Content size="sm" initialFocus={renameInputRef} data-testid="rename-fragment-dialog">
          <Dialog.Header title="Rename Fragment" closeDisabled={busy} />
          <Dialog.Body>
            <Field
              label="Fragment Name (filename)"
              error={
                newName && !newFileName
                  ? "The name needs letters a–z or digits: it is the fragment's file name."
                  : undefined
              }
              help={
                newName && !newFileName
                  ? undefined
                  : renameUnchanged
                    ? `The file name is already ${renameDialog.currentName}.`
                    : newFileName
                      ? `Will be saved as ${newFileName}`
                      : 'Filename will be auto-formatted (lowercase, hyphens).'
              }
            >
              <Input
                ref={renameInputRef}
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleConfirmRename();
                  }
                }}
                placeholder="Enter new fragment name..."
                data-testid="fragment-name-input"
              />
            </Field>
            {renameDialog.failure && <DialogFailureBanner failure={renameDialog.failure} className="mt-4" />}
          </Dialog.Body>
          <Dialog.Footer>
            <Button variant="ghost" onClick={closeRename} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleConfirmRename}
              disabled={!newFileName || renameUnchanged || busy}
              focusableWhenDisabled={busy}
              data-testid="rename-fragment-submit"
            >
              {busy ? 'Renaming...' : 'Rename'}
            </Button>
          </Dialog.Footer>
        </Dialog.Content>
      </WindowRoot>

      {/* Edit Properties Dialog */}
      <FragmentPropertiesDialog
        isOpen={propertiesDialog.isOpen}
        fragmentTitle={propertiesDialog.fragmentTitle}
        currentMeta={propertiesDialog.currentMeta}
        onSave={handleSaveProperties}
        onCancel={closePropertiesDialog}
        isSaving={busy}
      />

      {/* Delete Confirmation Dialog */}
      <DeleteConfirmDialog
        isOpen={deleteDialog.isOpen}
        onConfirm={handleConfirmDelete}
        onCancel={closeDeleteDialog}
        title="Delete Fragment"
        message="Are you sure you want to delete this fragment?"
        itemName={deleteDialog.fragmentTitle}
        isDeleting={busy}
        confirmDisabled={!usageSettled}
        failure={deleteDialog.failure}
      >
        {deleteDialog.fragmentId && <FragmentUsageList id={deleteDialog.fragmentId} onSettled={setUsageSettled} />}
      </DeleteConfirmDialog>
    </div>
  );
}
