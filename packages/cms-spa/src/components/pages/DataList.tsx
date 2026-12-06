import type { CreateResult, DataCollectionEntry, DataEditable } from '@conloca/content-api-client';
import {
  APIClientError,
  type ContentManifest,
  ErrorCodes,
  getContentAPIClient,
  localesOf,
  useCreateContent,
  useData,
  useDataCollections,
  useDeleteContent,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import {
  Alert01Icon,
  buttonClasses,
  CodeSquare01Icon,
  Database01Icon,
  Plus01Icon,
  Skeleton,
  SkeletonGroup,
  Tooltip,
} from '@conloca/ui';
import { useId, useMemo, useState } from 'react';
import type { DataSchemas } from '../../data-schemas.js';
import { useDialogState } from '../../hooks/index.js';
import type { DataEntry } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { ApplyClashError } from '../../utils/apply-clash.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { editableEntryMeta, entryMetaPatch } from '../../utils/entry-meta.js';
import { untitledName, untitledNameNote } from '../../utils/entry-name.js';
import { slugify } from '../../utils/slugify.js';
import { DATA_ENTRY_CARD_CLASS, DataEntryCard } from '../cards/DataEntryCard.js';
import * as Dialog from '../dialog.js';
import { CreateDataDialog } from '../dialogs/CreateDataDialog.js';
import { DataPropertiesDialog } from '../dialogs/DataPropertiesDialog.js';
import { DeleteConfirmDialog } from '../dialogs/DeleteConfirmDialog.js';
import { type DialogFailure, resultFailure, thrownFailure } from '../dialogs/DialogFailure.js';
import { DataEditor } from '../editors/DataEditor.js';
import { Button, Select } from '../ui/index.js';

const DATA_GRID_CLASS = 'grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3';

/**
 * Generates a VSCode URI to open the schemas file.
 */
function getSchemasEditorLink(projectRoot: string, schemasPath: string): string {
  // Convert relative path (./src/...) to absolute
  const relativePath = schemasPath.startsWith('./') ? schemasPath.slice(2) : schemasPath;
  return `vscode://file${projectRoot}/${relativePath}`;
}

interface DataListProps {
  dataSchemas: DataSchemas;
}

export function DataList({ dataSchemas }: DataListProps) {
  const [selectedCollection, setSelectedCollection] = useState<string | 'all'>('all');
  const [createDialog, openCreateDialog, closeCreateDialog] = useDialogState({});

  // Get config for editor links
  const config = getUIConfig();
  // A page reads the data entries of its own language only: create one in the language the editor
  // offers first, as a new page or fragment is.
  const newEntryLocale = config.locales?.defaultLocale ?? config.locales?.list[0] ?? 'en';
  const schemasEditorLink =
    config.projectRoot && config.schemasPath ? getSchemasEditorLink(config.projectRoot, config.schemasPath) : null;
  const [deleteDialog, openDeleteDialog, closeDeleteDialog] = useDialogState<{
    entryId: string;
    entryTitle: string;
    etag: string;
    failure?: DialogFailure;
  }>({ entryId: '', entryTitle: '', etag: '' });

  const [propertiesDialog, openPropertiesDialog, closePropertiesDialog] = useDialogState({
    entryId: '',
    locale: '',
    etag: '',
    currentMeta: { title: '' } as DataEditable,
  });

  const [editDataDialog, openEditDataDialog, closeEditDataDialog] = useDialogState({
    entryId: '',
    entryTitle: '',
    collection: '',
    locale: '',
    existingLocales: [] as string[],
    name: '',
    description: '',
  });

  const createContent = useCreateContent();
  // From the Create click until the collection's names are read: a second click meanwhile would open
  // a second editor.
  const [creating, setCreating] = useState(false);
  const deleteContent = useDeleteContent();
  const updateLocalized = useUpdateLocalized();

  // Fetch data entries
  const {
    data,
    isLoading,
    error: loadError,
    isPaused,
    refetch,
  } = useData(selectedCollection === 'all' ? undefined : selectedCollection);
  // Offline before the first answer the listing waits paused, neither loading nor failed: it is no empty list. A failed
  // refresh keeps the entries already shown.
  const loadFailure = data
    ? null
    : (loadError?.message ?? (isPaused ? 'You are offline. Reconnect to load the data entries.' : null));

  const newEntryReasonId = useId();
  // Fetch available collections from filesystem and merge with schema-defined collections
  const { data: collectionsData } = useDataCollections();
  const collections = useMemo(() => {
    const filesystemCollections = collectionsData ?? [];
    const schemaCollections = Object.keys(dataSchemas);
    // Merge and dedupe - schema collections should appear even without data files
    return [...new Set([...filesystemCollections, ...schemaCollections])].sort();
  }, [collectionsData, dataSchemas]);
  // Why New entry is disabled, or '' while it works.
  const newEntryBlocked =
    collections.length === 0 ? 'Create a data collection folder first (e.g., content/data/authors/)' : '';

  // Transform entries into DataEntry objects
  const entries = useMemo<DataEntry[]>(() => {
    if (!data?.items) return [];

    return data.items.map((entry: ContentManifest) => {
      const firstLocale = Array.from(localesOf(entry))[0];
      if (!firstLocale) {
        return {
          id: entry.id,
          title: entry.id,
          collection: entry.collection || 'unknown',
          locales: [],
          etag: '',
        };
      }

      const title = firstLocale.meta?.title || firstLocale.name || entry.id;

      return {
        id: entry.id,
        title,
        description: firstLocale.meta?.description,
        collection: entry.collection || 'unknown',
        locales: Array.from(localesOf(entry)).map((v) => v.locale),
        etag: firstLocale.etag,
        name: firstLocale.name,
        meta: editableEntryMeta(firstLocale.meta, title),
      };
    });
  }, [data]);

  // Filter entries by collection
  const filteredEntries = useMemo(() => {
    if (selectedCollection === 'all') return entries;
    return entries.filter((entry) => entry.collection === selectedCollection);
  }, [entries, selectedCollection]);

  // Opens the editor on a new entry; `createEntry` writes it once the author saves valid data.
  const handleCreateEntry = async (collection: string, values: Record<string, unknown>) => {
    const title = ((values.title as string) || '').trim();
    if (!title || !collection) return;

    let name = slugify(title);
    const description = typeof values.description === 'string' ? values.description.trim() : '';

    let items: ContentManifest[];
    setCreating(true);
    try {
      items = (await getContentAPIClient().getData(collection)).items;
    } catch {
      throw new Error('Failed to create data entry. Please try again.');
    } finally {
      setCreating(false);
    }

    // A title with no a–z or 0–9 (Фото, 照片) makes no name: take an untitled one no entry has.
    name ||= untitledName(items);
    // Names that differ only in letter case share one file on a case-insensitive disk.
    const nameTaken = items.some((entry) =>
      Array.from(localesOf(entry)).some((locale) => locale.name?.toLowerCase() === name.toLowerCase()),
    );
    if (nameTaken) throw new Error(`Data name ${name} already exists in collection ${collection}`);

    closeCreateDialog();
    openEditDataDialog({
      entryId: '',
      entryTitle: title,
      collection,
      locale: newEntryLocale,
      existingLocales: [newEntryLocale],
      name,
      description,
    });
  };

  /** Writes the new entry the editor is open on, holding `entryData`; resolves its id and etag once created. */
  const createEntry = async (entryData: DataCollectionEntry['data']) => {
    const { collection, entryTitle: title, locale, name } = editDataDialog;
    const description = editDataDialog.description || undefined;
    // The author never typed a name made up for a title with none to give: when that name is refused
    // as taken, say where it came from. Any other failure is not about the name.
    const withNameNote = (message: string, nameTaken: boolean) =>
      slugify(title) || !nameTaken ? message : `${untitledNameNote(name)} ${message}`;

    let result: CreateResult | undefined;
    // Told when the create is refused before it answers with a result.
    let refusal = 'Failed to create data entry. Please try again.';
    try {
      result = await createContent.mutateAsync({
        kind: 'data',
        collection,
        type: 'json',
        name,
        meta: {
          title,
          description,
        },
        locales: {
          [locale]: {
            meta: {
              title,
              description,
            },
            content: { data: entryData },
          },
        },
      });
    } catch (error) {
      // The content-API router answers a refusal, such as a name another entry has, with an error
      // status, which the client throws: say why, as for a refusal the result carries.
      if (error instanceof APIClientError) {
        const nameTaken = error.code === ErrorCodes.NAME_TAKEN || error.code === ErrorCodes.ALREADY_EXISTS;
        refusal = withNameNote(error.message, nameTaken);
      }
    }

    if (!result) throw new Error(refusal);
    if (!result.success) {
      const nameTaken = result.reason === 'name_taken' || result.reason === 'already_exists';
      throw new Error(withNameNote(contentFailureMessage(result, 'Failed to create data entry'), nameTaken));
    }
    return { id: result.id, etag: result.etag };
  };

  const handleDeleteEntry = (entryId: string) => {
    const entry = entries.find((e) => e.id === entryId);
    if (!entry) return;

    openDeleteDialog({
      entryId,
      entryTitle: entry.title,
      etag: entry.etag,
    });
  };

  /** Deletes the entry at `etag`; resolves why it did not, or nothing once deleted. */
  const deleteEntry = async (id: string, etag: string): Promise<DialogFailure | undefined> => {
    try {
      const result = await deleteContent.mutateAsync({ id, etag });
      return result.success ? undefined : resultFailure(result, 'Failed to delete entry');
    } catch (err) {
      return thrownFailure(err, 'Failed to delete entry. Please try again.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteDialog.entryId) return;
    const failure = await deleteEntry(deleteDialog.entryId, deleteDialog.etag);
    if (failure) openDeleteDialog({ ...deleteDialog, failure });
    else closeDeleteDialog();
  };

  /**
   * Delete from inside the entry's editor: the editor asks first, and closes once the entry is gone. Edits made in the
   * editor move the entry's version past the one the list read, so the version is read again at confirm time: the
   * person's own edits are not refused as someone else's. A refusal still left is a change made since that read, and
   * confirming again reads again.
   */
  const deleteEditedEntry = async (): Promise<DialogFailure | undefined> => {
    const { entryId: id, locale } = editDataDialog;
    let etag: string;
    try {
      const current = await getContentAPIClient().getLocalized(id, locale);
      if (!current) return { message: 'This entry no longer exists.' };
      etag = current.localized.etag;
    } catch (err) {
      return thrownFailure(err, 'Failed to delete entry. Please try again.');
    }
    const failure = await deleteEntry(id, etag);
    if (!failure) closeEditDataDialog();
    return failure?.reload
      ? { message: 'This entry changed just now. Confirm Delete again to delete it as it is now.' }
      : failure;
  };

  const handleEditProperties = (entryId: string) => {
    const entry = entries.find((e) => e.id === entryId);
    if (!entry) return;

    openPropertiesDialog({
      entryId,
      locale: entry.locales[0] || 'en',
      etag: entry.etag,
      currentMeta: entry.meta || { title: entry.title },
    });
  };

  const handleSaveProperties = async (meta: DataEditable): Promise<DialogFailure | undefined> => {
    if (!propertiesDialog.entryId || !meta.title.trim()) return undefined;

    try {
      const result = await updateLocalized.mutateAsync({
        id: propertiesDialog.entryId,
        locale: propertiesDialog.locale,
        // Cleared fields go over the wire as null: undefined is dropped by
        // JSON.stringify and the server merge would keep the old value.
        data: { meta: entryMetaPatch(meta) },
        etag: propertiesDialog.etag,
      });

      const clash = result.success ? undefined : result.conflictDetails?.conflicts;
      if (clash && clash.length > 0) {
        // The dialog stays open with the other values loaded; the next Save sends against the page as it is now.
        if (result.currentEtag) openPropertiesDialog({ ...propertiesDialog, etag: result.currentEtag });
        throw new ApplyClashError(clash, result.conflictDetails?.changedBy);
      }
      if (!result.success) return resultFailure(result, 'Failed to save properties');
      closePropertiesDialog();
    } catch (err) {
      if (err instanceof ApplyClashError) throw err;
      return thrownFailure(err, 'Failed to save properties. Please try again.');
    }
    return undefined;
  };

  const handleEditData = (entryId: string) => {
    const entry = entries.find((e) => e.id === entryId);
    if (!entry) return;

    openEditDataDialog({
      entryId,
      entryTitle: entry.title,
      collection: entry.collection,
      locale: entry.locales[0] || 'en',
      existingLocales: entry.locales,
      name: entry.name || '',
    });
  };

  return (
    <div className="p-6">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl leading-8 font-semibold text-foreground">Data</h1>
        <div className="flex flex-wrap items-center gap-2">
          {schemasEditorLink && (
            <a
              href={schemasEditorLink}
              className={buttonClasses({ variant: 'secondary' })}
              title="Open data schemas file in editor"
            >
              <CodeSquare01Icon />
              Edit schemas
            </a>
          )}
          {/* Always in place, so the header holds still; disabled while there is nothing to choose. */}
          <Select
            value={selectedCollection}
            onChange={(e) => setSelectedCollection(e.target.value)}
            disabled={collections.length <= 1}
            aria-label="Collection"
            className="w-auto"
          >
            <option value="all">All collections</option>
            {collections.map((col) => (
              <option key={col} value={col}>
                {col}
              </option>
            ))}
          </Select>
          {/* Always wrapped, so the button keeps its element (and focus) as the reason comes and goes. */}
          <Tooltip content={newEntryBlocked} side="bottom" align="end" multiline>
            <Button
              size="md"
              onClick={() => openCreateDialog({})}
              disabled={newEntryBlocked !== ''}
              focusableWhenDisabled
              aria-describedby={newEntryBlocked ? newEntryReasonId : undefined}
              data-testid="new-data-button"
            >
              <Plus01Icon />
              New entry
            </Button>
            {newEntryBlocked && (
              <span id={newEntryReasonId} className="sr-only">
                {newEntryBlocked}
              </span>
            )}
          </Tooltip>
        </div>
      </div>

      {loadFailure ? (
        <div className="flex min-h-[400px] items-center justify-center">
          <div className="max-w-md text-center">
            <Alert01Icon className="mx-auto mb-4 h-12 w-12 text-red-04 dark:text-red-08" />
            <h2 className="mb-2 text-xl font-semibold text-grey-01 dark:text-grey-12">Failed to load data entries</h2>
            <p className="mb-4 text-grey-04 dark:text-grey-07">{loadFailure}</p>
            <Button onClick={() => refetch()}>Try again</Button>
          </div>
        </div>
      ) : isLoading ? (
        <SkeletonGroup label="Loading data">
          <div className={DATA_GRID_CLASS} data-testid="data-grid">
            {[0, 1, 2].map((card) => (
              <div key={card} className={DATA_ENTRY_CARD_CLASS}>
                <div className="mb-3 flex h-6 items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-4 w-4 shrink-0 rounded-full" />
                    <Skeleton className="w-20" />
                  </div>
                  <Skeleton className="h-6 w-16" />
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
      ) : entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center min-h-[50vh] text-center">
          <Database01Icon className="h-12 w-12 text-grey-06 dark:text-grey-05 mb-4" />
          <h2 className="text-xl font-semibold text-grey-01 dark:text-grey-12 mb-2" data-testid="no-data-message">
            No data entries yet
          </h2>
          <p className="text-grey-04 dark:text-grey-07 mb-4">
            {newEntryBlocked || 'Create data entries to store structured content'}
          </p>
          {collections.length > 0 && <Button onClick={() => openCreateDialog({})}>Create Entry</Button>}
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="flex items-center justify-center min-h-[40vh] text-center">
          <p className="text-grey-04 dark:text-grey-07" data-testid="no-data-collection-message">
            No entries found in collection "{selectedCollection}"
          </p>
        </div>
      ) : (
        <div className={DATA_GRID_CLASS} data-testid="data-grid">
          {filteredEntries.map((entry) => (
            <DataEntryCard
              key={entry.id}
              id={entry.id}
              title={entry.title}
              description={entry.description}
              collection={entry.collection}
              name={entry.name}
              locales={entry.locales}
              onEditData={() => handleEditData(entry.id)}
              onEditProperties={() => handleEditProperties(entry.id)}
              onDelete={() => handleDeleteEntry(entry.id)}
            />
          ))}
        </div>
      )}

      {/* Create Entry Dialog */}
      {createDialog.isOpen && (
        <CreateDataDialog
          collections={collections}
          isPending={creating}
          onClose={closeCreateDialog}
          onCreate={handleCreateEntry}
        />
      )}

      {/* Edit Properties Dialog */}
      {propertiesDialog.isOpen && (
        <DataPropertiesDialog
          initialMeta={propertiesDialog.currentMeta}
          isPending={updateLocalized.isPending}
          onClose={closePropertiesDialog}
          onSave={handleSaveProperties}
        />
      )}

      {/* Delete Confirmation Dialog */}
      <DeleteConfirmDialog
        isOpen={deleteDialog.isOpen}
        onConfirm={handleConfirmDelete}
        onCancel={closeDeleteDialog}
        title="Delete Data Entry"
        message="Are you sure you want to delete this data entry?"
        itemName={deleteDialog.entryTitle}
        isDeleting={deleteContent.isPending}
        failure={deleteDialog.failure}
      />

      {/* Edit Data Dialog */}
      {/* A new entry's create shows its refusal in the editor, so the dialog stays until the create answers. */}
      <Dialog.Root
        open={editDataDialog.isOpen}
        onOpenChange={(open) => open || createContent.isPending || closeEditDataDialog()}
      >
        <Dialog.Content size="lg" data-testid="edit-data-dialog">
          <Dialog.Header
            title={editDataDialog.entryTitle}
            description={`${editDataDialog.collection} · ${editDataDialog.locale}`}
            closeDisabled={createContent.isPending}
          />
          <Dialog.Body className="pb-6">
            {/* Closing resets the entry while the popup fades out; an editor for no entry would load nothing. */}
            {editDataDialog.isOpen && (
              <DataEditor
                id={editDataDialog.entryId}
                collection={editDataDialog.collection}
                initialLocale={editDataDialog.locale}
                existingLocales={editDataDialog.existingLocales}
                schema={dataSchemas[editDataDialog.collection] ?? null}
                create={createEntry}
                onSave={closeEditDataDialog}
                onCancel={closeEditDataDialog}
                onDelete={editDataDialog.entryId ? deleteEditedEntry : undefined}
              />
            )}
          </Dialog.Body>
        </Dialog.Content>
      </Dialog.Root>
    </div>
  );
}
