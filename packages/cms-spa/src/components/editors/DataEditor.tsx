import {
  type DataCollectionEntry,
  getContentAPIClient,
  useLocalizedContent,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import {
  Alert01Icon,
  Banner,
  Button,
  CodeSquare01Icon,
  InlineCode,
  SaveIcon,
  Skeleton,
  SkeletonGroup,
  Spinner,
} from '@conloca/ui';
import { useEffect, useRef, useState } from 'react';
import { notifyEditorDirtyChanged, registerEditorFlushHandler } from '../../editor-flush.js';
import { type HostSchema, isHostSchema } from '../../host-schema.js';
import { dropHeldDataValues, heldDataKeys, type LiveDataValues, useLiveDataValues } from '../../live/data-binding.js';
import { type FrameLiveDoc, useDocChannel } from '../../live/doc-channel.js';
import { useLiveDoc } from '../../live/use-live.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { validateEntryData } from '../../utils/data-entry-validation.js';
import { DraftNoticeStrip } from '../conflicts/EditorNoticeStrip.js';
import { PageDraftMenu } from '../conflicts/PageDraftMenu.js';
import { PeerAvatars } from '../conflicts/PeerAvatars.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { DeleteConfirmDialog } from '../dialogs/DeleteConfirmDialog.js';
import type { DialogFailure } from '../dialogs/DialogFailure.js';
import { LiveLeaveGuard, UnsavedChangesDialog } from '../dialogs/UnsavedChangesDialog.js';
import { LocaleSelector } from '../editor/LocaleSelector.js';
import { SchemaForm } from '../forms/SchemaForm.js';

/**
 * The entry's form while it loads: four label-and-field pairs in the form's spacing, under the locale row's shape
 * when that row is not on screen yet (`toolbar`).
 */
function DataEditorSkeleton({ toolbar = false }: { toolbar?: boolean }) {
  return (
    <SkeletonGroup label="Loading data" className="space-y-6">
      {toolbar && (
        <div data-testid="data-skeleton-toolbar" className="flex items-center gap-3 border-b border-line pb-4">
          <Skeleton className="w-1/4" />
          <Skeleton shape="block" className="ml-auto h-[34px] w-20" />
        </div>
      )}
      {[0, 1, 2, 3].map((field) => (
        <div key={field} className="space-y-1">
          <Skeleton className="w-1/4" />
          <Skeleton shape="row" />
        </div>
      ))}
    </SkeletonGroup>
  );
}

interface DataEditorProps {
  /** The entry's id, or '' for a new entry, which `create` writes on the first Save. */
  id: string;
  collection: string;
  initialLocale: string;
  existingLocales: string[];
  schema: HostSchema | null;
  /** Writes a new entry holding `data`; resolves its id and etag once created, rejects with why it was refused. */
  create?: (data: DataCollectionEntry['data']) => Promise<{ id?: string; etag?: string }>;
  onSave?: () => void;
  onCancel?: () => void;
  /** Deletes the entry; resolves why it did not, or nothing once deleted. Without it there is no Delete. */
  onDelete?: () => Promise<DialogFailure | undefined>;
}

/** Delete, which asks first; a failed delete keeps the question open with the reason. */
function DeleteEntryButton({
  itemName,
  onDelete,
}: {
  itemName: string;
  onDelete: NonNullable<DataEditorProps['onDelete']>;
}) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<DialogFailure>();
  return (
    <>
      <Button
        variant="danger"
        size="sm"
        onClick={() => {
          setFailure(undefined);
          setOpen(true);
        }}
      >
        Delete
      </Button>
      <DeleteConfirmDialog
        isOpen={open}
        title="Delete data entry"
        message="Are you sure you want to delete this data entry?"
        itemName={itemName}
        isDeleting={deleting}
        failure={failure}
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          setDeleting(true);
          const failed = await onDelete();
          setDeleting(false);
          setFailure(failed);
          if (!failed) setOpen(false);
        }}
      />
    </>
  );
}

/**
 * Editor for data entry content.
 * Uses collection-specific schema for form generation if available.
 * Supports locale switching similar to FragmentEditor.
 */
export function DataEditor(props: DataEditorProps) {
  // The entry's id: a new entry gets one once created, and from then on is bound like any other.
  const [id, setId] = useState(props.id);
  // Typed during the create of an entry made here and stored by nothing yet; see `EntryEditor`'s `takeCarried`.
  const [carrying, setCarrying] = useState(false);
  // Above the loading and error screens too: a locale switch reloads, and the old doc may still owe work.
  const bound = useDocChannel() !== null && id !== '';
  return (
    <>
      {bound && <LiveLeaveGuard unsaved={carrying} />}
      <EntryEditor
        {...props}
        id={id}
        carrying={carrying}
        onCreated={(created) => {
          setId(created);
          setCarrying(true);
        }}
        onCarried={() => setCarrying(false)}
      />
    </>
  );
}

function EntryEditor({
  id,
  collection,
  initialLocale,
  existingLocales,
  schema,
  create,
  onSave,
  onCancel,
  onDelete,
  carrying,
  onCreated,
  onCarried,
}: DataEditorProps & { carrying: boolean; onCreated: (id: string) => void; onCarried: () => void }) {
  // Locale state
  const [currentLocale, setCurrentLocale] = useState(initialLocale);
  // null: the version is not known (nothing loaded, or a create that returned no tag); '' is a real, loaded tag.
  const [currentEtag, setCurrentEtag] = useState<string | null>(null);
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(null);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);

  // Track saved values to detect changes
  const savedValuesRef = useRef<Record<string, unknown>>({});
  // The values as typed, current even inside a save's await (state is only current after the next render).
  const latestValuesRef = useRef(savedValuesRef.current);
  // Typed during the create of an entry made here, not stored yet: the form keeps it, with Save, until the entry's
  // doc opens and takes it, once; a doc that fails to open leaves it to Save.
  const carryingRef = useRef(false);
  const takeCarried = () => {
    if (!carryingRef.current) return null;
    carryingRef.current = false;
    onCarried();
    return latestValuesRef.current === savedValuesRef.current ? null : latestValuesRef.current;
  };

  const { data: entry, isLoading, error } = useLocalizedContent(id, currentLocale);
  const updateLocalized = useUpdateLocalized();

  // Local state for form values
  // The same object the refs hold, so a save of untouched values is not taken for typing during it.
  const [values, setValues] = useState(savedValuesRef.current);
  const [hasChanges, setHasChanges] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isNew = id === '';
  // Bound to the entry's shared doc, each valid change is written as it is typed; a new entry has no doc until created.
  const channel = useDocChannel();
  const docWanted = channel !== null && id !== '';
  const liveDoc = useLiveDoc(docWanted ? { kind: 'data', id, locale: currentLocale } : null);
  const bound = docWanted && (!carrying || liveDoc.state === 'ready');
  const [dropSwitch, setDropSwitch] = useState<{ locale: string; keys: string[] } | null>(null);

  // Initialize form values and etag when entry loads. A save's cache update or a refetch also emits a
  // new entry; an edit not yet stored is kept, and so is the etag it was based on, so its save conflicts
  // with a newer server version instead of overwriting it.
  useEffect(() => {
    if (entry?.localized && latestValuesRef.current === savedValuesRef.current) {
      // An entry stored with no data still loads, so its etag is taken and its first save is checked.
      const data = entry.localized.content?.data ?? {};
      setValues(data);
      savedValuesRef.current = data;
      latestValuesRef.current = data;
      setHasChanges(false);
      setCurrentEtag(entry.localized.etag ?? null);
    }
  }, [entry]);

  // Track changes
  const handleChange = (newValues: Record<string, unknown>) => {
    latestValuesRef.current = newValues;
    setValues(newValues);
    setHasChanges(true);
  };

  /**
   * Writes the form once it passes the schema, as the build validates the entry; resolves whether it
   * was written.
   */
  const handleSave = async (): Promise<boolean> => {
    if (saving || !isHostSchema(schema)) return false;
    const invalid = validateEntryData(schema, values);
    setSaveError(invalid);
    if (invalid) return false;

    setSaving(true);
    try {
      if (isNew) {
        let created: { id?: string; etag?: string } | undefined;
        try {
          created = await create?.(values);
        } catch (refused) {
          setSaveError(refused instanceof Error ? refused.message : 'Failed to create data entry. Please try again.');
          return false;
        }
        if (!created) return false;
        savedValuesRef.current = values;
        // Typing during the create is not stored yet: keep it open; bound, the doc takes it, else the next save does.
        if (latestValuesRef.current !== values && created.id) {
          setCurrentEtag(created.etag ?? null);
          carryingRef.current = true;
          onCreated(created.id);
        } else {
          setHasChanges(false);
          onSave?.();
        }
        return true;
      }

      // Never write unchecked: a tag fetched now would match a teammate's later save and overwrite it.
      if (currentEtag === null) {
        setSaveError("Could not confirm this entry's version. Close it, reopen it and enter your changes again.");
        return false;
      }
      const result = await updateLocalized.mutateAsync({
        id,
        locale: currentLocale,
        data: {
          content: { data: values },
        },
        etag: currentEtag,
      });

      if (!result.success) {
        setSaveError(contentFailureMessage(result, 'Failed to save data'));
        return false;
      }
      savedValuesRef.current = values;
      if (result.etag) {
        setCurrentEtag(result.etag);
      }
      // Typing during the write is not stored yet: the edit stays unsaved and the editor stays open.
      if (latestValuesRef.current === values) {
        setHasChanges(false);
        // The carried typing is stored now: nothing is left for the doc to take or for leaving to lose.
        if (carryingRef.current) {
          carryingRef.current = false;
          onCarried();
        }
        onSave?.();
      }
      return true;
    } finally {
      setSaving(false);
    }
  };

  // The host's Save, Cmd+S and status pill read and flush this edit; bound, the shared doc is already synced.
  const hasChangesRef = useRef(hasChanges);
  hasChangesRef.current = hasChanges;
  // One save at a time: the button, the locale dialog and the host's flush all join the save already running.
  const activeSaveRef = useRef<Promise<boolean> | null>(null);
  const save = (): Promise<boolean> => {
    if (activeSaveRef.current) return activeSaveRef.current;
    const running = handleSave().finally(() => {
      activeSaveRef.current = null;
    });
    activeSaveRef.current = running;
    return running;
  };
  // save is recreated each render; the flush runs the latest.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (bound) return undefined;
    return registerEditorFlushHandler(
      async () => {
        const active = activeSaveRef.current;
        if (!active && !hasChangesRef.current) return { ok: true };
        const saved = await (active ?? saveRef.current()).catch(() => false);
        // A joined save wrote older values; the edit typed since is not stored, so this flush did not save it.
        if (saved && latestValuesRef.current !== savedValuesRef.current) {
          return { ok: false, message: 'The editor changed while saving; save again.' };
        }
        return saved ? { ok: true } : { ok: false, message: 'Could not save editor changes.' };
      },
      { isDirty: () => hasChangesRef.current },
    );
  }, [bound]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The dependency change is the event; handlers read current state through refs.
  useEffect(() => {
    notifyEditorDirtyChanged();
  }, [hasChanges]);

  // Locale switching handlers
  const handleLocaleChange = async (newLocale: string) => {
    if (newLocale === currentLocale) return;

    if (hasChanges) {
      // Show unsaved changes dialog
      setPendingLocaleSwitch(newLocale);
      setShowUnsavedDialog(true);
      return;
    }

    // Switch immediately if no unsaved changes
    await switchLocale(newLocale);
  };

  const switchLocale = async (newLocale: string) => {
    try {
      // Fetch the new locale content
      const client = getContentAPIClient();
      const newLocaleContent = await client.getLocalized(id, newLocale);

      if (newLocaleContent) {
        const newData = (newLocaleContent.localized.content?.data as Record<string, unknown>) || {};
        setValues(newData);
        savedValuesRef.current = newData;
        latestValuesRef.current = newData;
        setCurrentEtag(newLocaleContent.localized.etag);
        setHasChanges(false);
        setCurrentLocale(newLocale);
      }

      setPendingLocaleSwitch(null);
    } catch (error) {
      console.error('Failed to switch locale:', error);
    }
  };

  const handleUnsavedDialogSave = async () => {
    if (!pendingLocaleSwitch) return;

    // Save current content first; a refused save keeps the locale and the edits, with the reason shown.
    try {
      const saved = await save();
      setShowUnsavedDialog(false);
      if (saved) await switchLocale(pendingLocaleSwitch);
      else setPendingLocaleSwitch(null);
    } catch (error) {
      // Don't switch if save failed
      console.error('Failed to save before locale switch:', error);
    }
  };

  const handleUnsavedDialogDiscard = async () => {
    if (!pendingLocaleSwitch) return;

    setShowUnsavedDialog(false);
    setHasChanges(false);
    await switchLocale(pendingLocaleSwitch);
  };

  const handleUnsavedDialogCancel = () => {
    setShowUnsavedDialog(false);
    setPendingLocaleSwitch(null);
  };

  // Loading state; an entry just created here keeps its unsaved form while it loads. A bound entry shows its own
  // locale row at once, with the form's skeleton under it until the doc is ready.
  if (isLoading && !hasChanges && !bound) {
    return <DataEditorSkeleton toolbar />;
  }

  // Error state - show if we have an error and no entry loaded
  if (error && !entry) {
    return (
      <div className="text-center py-8 text-red-04 dark:text-red-08">
        <p>Failed to load entry: {error.message}</p>
      </div>
    );
  }

  // No schema - show fallback message
  if (!schema) {
    return (
      <div className="text-center py-8">
        <CodeSquare01Icon className="h-12 w-12 text-grey-04 dark:text-grey-07 mx-auto mb-4" />
        <h3 className="text-lg font-medium text-grey-01 dark:text-grey-12 mb-2">No Schema Defined</h3>
        <p className="text-grey-04 dark:text-grey-07 mb-4">
          The "{collection}" collection doesn't have a schema defined.
        </p>
        <p className="text-xs text-grey-04 dark:text-grey-07">
          To enable form editing, add a schema for "{collection}" in your
          <br />
          <InlineCode>dataSchemas</InlineCode> config file and set <InlineCode>schemasPath</InlineCode> in
          astro.config.mjs
        </p>
      </div>
    );
  }

  if (bound) {
    // The doc is already synced, so a locale switch saves nothing first; it only asks before dropping held values.
    const switchLiveLocale = (locale: string) => {
      if (locale === currentLocale) return;
      const keys = heldDataKeys(`${id}:${currentLocale}`);
      if (keys.length > 0) setDropSwitch({ locale, keys });
      else setCurrentLocale(locale);
    };
    const draftPage = draftToolsPage(id, currentLocale);
    return (
      <div className="space-y-6">
        <DraftNoticeStrip
          id={id}
          locale={currentLocale}
          docKey={liveDoc.state === 'ready' ? liveDoc.live.docKey : undefined}
        />
        <div className="flex items-center gap-3 pb-4 border-b border-line">
          <span className="text-sm text-muted">Locale:</span>
          <LocaleSelector
            currentLocale={currentLocale}
            availableLocales={existingLocales}
            onChange={switchLiveLocale}
          />
          <div className="ml-auto flex items-center gap-2">
            {liveDoc.state === 'ready' && <PeerAvatars live={liveDoc.live} />}
            {draftPage && <PageDraftMenu page={draftPage} label={entry?.localized?.meta?.title || id} />}
            {onDelete && <DeleteEntryButton itemName={entry?.localized?.meta?.title || id} onDelete={onDelete} />}
          </div>
        </div>
        {liveDoc.state === 'ready' ? (
          <LiveDataForm
            key={liveDoc.live.docKey}
            live={liveDoc.live}
            schema={schema}
            entry={`${id}:${currentLocale}`}
            takeCarried={takeCarried}
          />
        ) : liveDoc.state === 'failed' ? (
          <p className="text-red-04 dark:text-red-08">{liveDoc.message}</p>
        ) : (
          <DataEditorSkeleton />
        )}
        {onCancel && (
          <div className="flex justify-end pt-4 border-t border-line">
            <Button variant="secondary" onClick={onCancel}>
              Close
            </Button>
          </div>
        )}
        {dropSwitch && (
          <div role="alertdialog" aria-label="Values not saved" className="p-3 border border-yellow-08 rounded-md">
            <p className="text-sm">
              These values are not valid, so they were never saved, and switching locale drops them:{' '}
              {dropSwitch.keys.join(', ')}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" size="sm" onClick={() => setDropSwitch(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  dropHeldDataValues(`${id}:${currentLocale}`);
                  setDropSwitch(null);
                  setCurrentLocale(dropSwitch.locale);
                }}
              >
                Drop them and switch
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Schema exists - render form
  return (
    <>
      <div className="space-y-6">
        {!isNew && <DraftNoticeStrip id={id} locale={currentLocale} />}
        <div className="flex items-center gap-3 pb-4 border-b border-line">
          {/* Only existing locales; a new entry has one, the one it is created in */}
          {!isNew && (
            <>
              <span className="text-sm text-muted">Locale:</span>
              <LocaleSelector
                currentLocale={currentLocale}
                availableLocales={existingLocales}
                onChange={handleLocaleChange}
              />
            </>
          )}
          <div className="ml-auto flex items-center gap-2">
            {onDelete && !isNew && (
              <DeleteEntryButton itemName={entry?.localized?.meta?.title || id} onDelete={onDelete} />
            )}
            {/* Always says Save, so it neither resizes nor changes name mid-save; the spinner and aria-busy say it is
                working, and the footer says whether anything is left to save. */}
            <Button
              onClick={save}
              disabled={(!hasChanges && !isNew) || saving || !isHostSchema(schema)}
              aria-busy={saving}
            >
              {saving ? <Spinner decorative /> : <SaveIcon />}
              Save
            </Button>
          </div>
        </div>

        <SchemaForm schema={schema} values={values} onChange={handleChange} />

        {saveError && (
          <Banner variant="danger" layout="inline">
            {saveError}
          </Banner>
        )}

        <div className="flex items-center justify-between pt-4 border-t border-line">
          <div className="text-sm text-muted">
            {hasChanges ? (
              <span className="text-warning">Unsaved changes</span>
            ) : (
              <span>{isNew ? 'Not saved yet' : 'No changes'}</span>
            )}
          </div>

          {onCancel && (
            <Button variant="secondary" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
          )}
        </div>
      </div>

      {/* Unsaved changes dialog */}
      {showUnsavedDialog && (
        <UnsavedChangesDialog
          pageName={entry?.localized?.meta?.title || id}
          onSave={handleUnsavedDialogSave}
          onDiscard={handleUnsavedDialogDiscard}
          onCancel={handleUnsavedDialogCancel}
        />
      )}
    </>
  );
}

/** The form over the entry's replica: what it shows is the doc's data, with the values the schema rejected held. */
function LiveDataForm({
  live,
  schema,
  entry,
  takeCarried,
}: {
  live: FrameLiveDoc;
  schema: HostSchema;
  entry: string;
  takeCarried: () => LiveDataValues['values'] | null;
}) {
  const { values, change, errors } = useLiveDataValues(
    live,
    (next) => (isHostSchema(schema) ? validateEntryData(schema, next) : null),
    entry,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: written once, into the doc of the entry just created.
  useEffect(() => {
    const carried = takeCarried();
    if (carried) change(carried);
  }, []);
  const messages = [...new Set(Object.values(errors))];
  return (
    <>
      <SchemaForm schema={schema} values={values} onChange={change} />
      {messages.length > 0 && (
        <div className="flex items-center gap-2 p-3 bg-red-11 dark:bg-red-02 border border-red-08 dark:border-red-03 rounded-md text-red-04 dark:text-red-08 text-sm">
          <Alert01Icon className="h-4 w-4 flex-shrink-0" />
          <span>Not saved until fixed. {messages.join(' ')}</span>
        </div>
      )}
    </>
  );
}
