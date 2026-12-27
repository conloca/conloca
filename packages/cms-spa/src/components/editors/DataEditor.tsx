import {
  APIClientError,
  type DataCollectionEntry,
  ErrorCodes,
  isAccessRefusal,
  useLocalizedContent,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import { Banner, Button, Input, SaveIcon, Skeleton, SkeletonGroup, Spinner } from '@conloca/ui';
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { notifyEditorDirtyChanged, registerEditorFlushHandler } from '../../editor-flush.js';
import type { UnsavedDataEdit } from '../../frame/protocol.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import { type HostSchema, isHostSchema } from '../../host-schema.js';
import { dropHeldDataValues, type LiveDataValues, useLiveDataValues } from '../../live/data-binding.js';
import { type FrameLiveDoc, useDocChannel } from '../../live/doc-channel.js';
import { useLiveDoc, useLiveStatus } from '../../live/use-live.js';
import { getUIConfig } from '../../ui-config.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { entryFieldErrors, heldProblems, validateEntryData } from '../../utils/data-entry-validation.js';
import { fieldsOfHostSchema, formatFieldLabel, isReadOnlyField, readOnlySummary } from '../../utils/schema-fields.js';
import { editorWriteAccess } from '../../write-access.js';
import { DraftNoticeStrip } from '../conflicts/EditorNoticeStrip.js';
import { PageDraftMenu } from '../conflicts/PageDraftMenu.js';
import { PeerAvatars } from '../conflicts/PeerAvatars.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { DiscardDialog } from '../dialogs/DiscardDialog.js';
import { LiveLeaveGuard, UnsavedChangesDialog } from '../dialogs/UnsavedChangesDialog.js';
import { useHoldsDrafts } from '../editor/use-page-body.js';
import { OutdatedSchemaNotice, SchemaForm } from '../forms/SchemaForm.js';

/**
 * Where an entry's edits stand: written into the shared draft, being written, held back until the field labelled
 * `held` is fixed (`locked`: only the site's code can change it), kept in this tab because the draft stopped taking
 * them, or, saving with Save, unsaved or saved.
 */
export type PanelStatus =
  | 'saved-draft'
  | 'saving'
  | { held: string; locked: boolean }
  | 'not-saved'
  | 'unsaved'
  | 'saved';

const STATUS_TEXT = {
  'saved-draft': 'Saved as draft',
  'not-saved': 'Not saved',
  saving: 'Saving…',
  unsaved: 'Unsaved changes',
  saved: 'Saved',
} satisfies Record<Exclude<PanelStatus, object>, string>;

/** What a status line says for `status`. */
export function statusText(status: PanelStatus): string {
  if (typeof status !== 'object') return STATUS_TEXT[status];
  return status.locked
    ? `Not saved: only the site's code can change ${status.held} for now`
    : `Not saved: fix ${status.held}`;
}

/**
 * The entry's form while it loads: four label-and-field pairs in the form's spacing, under the Save row's shape when
 * that row is not on screen yet (`toolbar`).
 */
export function DataEditorSkeleton({ toolbar = false }: { toolbar?: boolean }) {
  return (
    <SkeletonGroup label="Loading data" className="space-y-6">
      {toolbar && (
        <div data-testid="data-skeleton-toolbar" className="flex items-center gap-3 border-b border-line pb-4">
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
  /** The entry's id, or '' for a new entry, which `create` writes on Create. */
  id: string;
  /** The language it edits; another takes another editor (key it by language). */
  locale: string;
  /** The entry's languages, whose held values go once it is gone. */
  existingLocales: string[];
  schema: HostSchema | null;
  /** The entry's title where it is listed; the questions about it name it so. */
  title: string;
  /**
   * Called each time the edits' {@link PanelStatus} changes; the caller then shows it, so the editor does not. A new
   * entry nothing was typed in has no status until it is created.
   */
  onStatus?: (status: PanelStatus) => void;
  /**
   * Called with the form's values, and the language they are in, once the entry has loaded and each time they change,
   * however they changed.
   */
  onValues?: (values: DataCollectionEntry['data'], locale: string) => void;
  /**
   * Called as the user changes the form, with its values, the values before the change and their language; values
   * that arrive from elsewhere (a teammate's edit, a restored version, a load) are not input.
   */
  onInput?: (values: DataCollectionEntry['data'], previous: DataCollectionEntry['data'], locale: string) => void;
  /** Called once reading or saving the entry finds nothing: it was deleted or renamed outside the editor. */
  onGone?: () => void;
  /** Writes a new entry holding `data`; resolves its id and etag once created, rejects with why it was refused. */
  create?: (data: DataCollectionEntry['data']) => Promise<{ id?: string; etag?: string }>;
  /** Called once the form edits the entry `create` made, with its id; a move to that entry's address leaves nothing. */
  onEntryCreated?: (id: string) => void;
  onCancel?: () => void;
  /** Called once Discard changes deleted the entry, as it does one nothing was published from. */
  onDiscarded?: () => void;
  /**
   * Whether the form shows the entry's draft menu (Discard changes, Recent versions); a caller that puts those in the
   * entry's own menu passes false.
   */
  draftMenu?: boolean;
  /** What shows under a field of the form that Save stores, by field name. */
  fieldNotes?: Record<string, ReactNode>;
  /** Whether something is typed in `fieldNotes`: text the form does not hold, which leaving drops with it. */
  notesUnsaved?: boolean;
}

/**
 * Editor for one language of a data entry's content, its form generated from the collection's schema when there is
 * one. The language is its caller's to change, by giving another editor (keyed by language) the new one.
 */
export function DataEditor(props: DataEditorProps) {
  // The entry's id: a new entry gets one once created, and from then on is bound like any other.
  const [id, setId] = useState(props.id);
  // Left unsaved by the page this one replaced, for this very entry and language.
  const [left] = useState(() => getUIConfig().unsavedData?.get(props.id, props.locale) ?? null);
  // Stored by nothing yet: `left`, or typed during the create of an entry made here (see `EntryEditor`'s `takeCarried`).
  const [carrying, setCarrying] = useState(left !== null);
  // Above the loading and error screens too: a locale switch reloads, and the old doc may still owe work.
  const bound = useDocChannel() !== null && id !== '';
  return (
    <>
      {bound && <LiveLeaveGuard unsaved={carrying} entry={id} />}
      <EntryEditor
        {...props}
        id={id}
        left={left}
        carrying={carrying}
        onCreated={(created, carried) => {
          setId(created);
          setCarrying(carried);
          props.onEntryCreated?.(created);
        }}
        onCarried={() => setCarrying(false)}
      />
    </>
  );
}

function EntryEditor({
  id,
  locale: currentLocale,
  existingLocales,
  schema,
  title,
  onStatus,
  onValues,
  onInput,
  onGone,
  create,
  onCancel,
  onDiscarded,
  draftMenu = true,
  fieldNotes,
  notesUnsaved = false,
  left,
  carrying,
  onCreated,
  onCarried,
}: DataEditorProps & {
  /** What the form opens with, unsaved, in place of the stored values. */
  left: UnsavedDataEdit | null;
  carrying: boolean;
  /** The entry was created; `carried` when it holds typing the create did not store. */
  onCreated: (id: string, carried: boolean) => void;
  onCarried: () => void;
}) {
  // null: the version is not known (nothing loaded, or a create that returned no tag); '' is a real, loaded tag.
  const [currentEtag, setCurrentEtag] = useState(left?.etag ?? null);

  // Track saved values to detect changes
  const savedValuesRef = useRef<Record<string, unknown>>({});
  // The values as typed, current even inside a save's await (state is only current after the next render).
  const latestValuesRef = useRef(left?.values ?? savedValuesRef.current);
  // What each field the user changed here held before the first change, for the page that replaces this one.
  const beforeRef = useRef(left?.before ?? {});
  // Typed during the create of an entry made here, not stored yet: the form keeps it, with Save, until the entry's
  // doc opens and takes it, once; a doc that fails to open leaves it to Save.
  const carryingRef = useRef(carrying);
  const takeCarried = (shared: LiveDataValues['values']) => {
    if (!carryingRef.current) return null;
    carryingRef.current = false;
    onCarried();
    const created = savedValuesRef.current;
    const typed = latestValuesRef.current;
    // Only the fields typed since the create: the doc may hold a teammate's change to any other.
    const changed = [...new Set([...Object.keys(created), ...Object.keys(typed)])].filter(
      (key) => created[key] !== typed[key],
    );
    if (changed.length === 0) return null;
    const kept = Object.entries(shared).filter(([key]) => !changed.includes(key));
    return Object.fromEntries([...kept, ...Object.entries(typed).filter(([key]) => changed.includes(key))]);
  };

  const { data: entry, isLoading, isFetching, error: loadError, refetch } = useLocalizedContent(id, currentLocale);
  // A refused read turns the form off until a good read. The field in use is left first: a list or image field keeps
  // what is typed to itself until then, and a field turned off while in use is never told it was left.
  const readRefused = isAccessRefusal(loadError);
  const [formOff, setFormOff] = useState(false);
  const formRef = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const field = document.activeElement;
    if (readRefused && field instanceof HTMLElement && formRef.current?.contains(field)) field.blur();
    setFormOff(readRefused);
  }, [readRefused]);
  const updateLocalized = useUpdateLocalized();
  // A save that found nothing to update; a read that finds nothing answers `null`.
  const [saveFoundNothing, setSaveFoundNothing] = useState(false);
  // The form stays, frozen, so what was typed can still be read; nothing is ever written again, or created.
  const gone = id !== '' && (entry === null || saveFoundNothing);
  useEffect(() => {
    if (gone) onGone?.();
  }, [gone, onGone]);
  // Values held back in an entry that is gone would make every later leave ask about it. The locales are read when it
  // goes: the caller hands a new list each render.
  const localesRef = useRef(existingLocales);
  localesRef.current = existingLocales;
  useEffect(() => {
    if (!gone) return;
    for (const code of new Set([currentLocale, ...localesRef.current])) dropHeldDataValues(`${id}:${code}`);
  }, [gone, id, currentLocale]);
  // Local state for form values
  // The same object the refs hold, so a save of untouched values is not taken for typing during it.
  const [values, setValues] = useState(latestValuesRef.current);
  // The values before the entry loads stand for nothing, so they are not reported.
  const [unloaded] = useState(savedValuesRef.current);
  const [hasChanges, setHasChanges] = useState(left !== null);
  // A save stored what the form holds, so the form stays even if no read of the entry ever answered.
  const [stored, setStored] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Once Save refuses the values, each field the schema refuses says why on it, as it is typed.
  const [checkFields, setCheckFields] = useState(false);
  const [saving, setSaving] = useState(false);
  // Without `onStatus`, the editor shows where a live entry's edits stand itself.
  const [ownStatus, setOwnStatus] = useState<PanelStatus>();
  const isNew = id === '';
  // An editor that may not write shows the entry's fields to read only.
  const { writable } = editorWriteAccess();
  // Bound to the entry's shared doc, each valid change is written as it is typed; a new entry has no doc until created,
  // and one whose collection has no form never takes one of the frame's few docs.
  const channel = useDocChannel();
  const docWanted = channel !== null && id !== '' && isHostSchema(schema);
  // What an earlier page left goes nowhere but through Save, so the doc waits for that.
  const leftToSave = left !== null && carrying;
  const liveDoc = useLiveDoc(docWanted && !leftToSave ? { kind: 'data', id, locale: currentLocale } : null);
  // Opening the live form writes what is carried, which waits for write access.
  const bound = docWanted && (!carrying || (writable && liveDoc.state === 'ready'));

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
    const previous = latestValuesRef.current;
    onInput?.(newValues, previous, currentLocale);
    const changed = Object.keys({ ...previous, ...newValues }).filter((key) => previous[key] !== newValues[key]);
    beforeRef.current = { ...Object.fromEntries(changed.map((key) => [key, previous[key]])), ...beforeRef.current };
    latestValuesRef.current = newValues;
    setValues(newValues);
    setHasChanges(true);
  };

  /**
   * Writes the form once it passes the schema, as the build validates the entry; resolves whether it
   * was written.
   */
  const handleSave = async (): Promise<boolean> => {
    if (saving || gone || readRefused || !isHostSchema(schema)) return false;
    // The host's flush and the leave dialog save without the button, which is off while the editor may not write.
    const access = editorWriteAccess();
    if (!access.writable) {
      setSaveError(access.refusal.reason);
      return false;
    }
    const invalid = validateEntryData(schema, values);
    setSaveError(invalid);
    if (invalid) {
      setCheckFields(true);
      return false;
    }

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
        // From here the form edits the created entry, so a second Save updates it instead of creating another.
        if (created.id) {
          setCurrentEtag(created.etag ?? null);
          // Typing during the create is not stored yet: keep it open; bound, the doc takes it, else the next save does.
          carryingRef.current = latestValuesRef.current !== values;
          onCreated(created.id, carryingRef.current);
        }
        if (!carryingRef.current) setHasChanges(false);
        return true;
      }

      // Never write unchecked: a tag fetched now would match a teammate's later save and overwrite it.
      if (currentEtag === null) {
        setSaveError("Could not confirm this entry's version. Close it, reopen it and enter your changes again.");
        return false;
      }
      const result = await updateLocalized
        .mutateAsync({
          id,
          locale: currentLocale,
          data: {
            content: { data: values },
          },
          etag: currentEtag,
        })
        .catch((thrown: unknown) => ({ thrown }));

      // A refusal the client throws says why here, as an answered one does, so every caller of Save shows it.
      if ('thrown' in result) {
        // The content API answers an entry that is gone with an error status.
        if (result.thrown instanceof APIClientError && result.thrown.code === ErrorCodes.CONTENT_NOT_FOUND) {
          setSaveFoundNothing(true);
        } else {
          setSaveError(
            result.thrown instanceof Error ? result.thrown.message : 'Failed to save data. Please try again.',
          );
        }
        return false;
      }
      if (!result.success && result.reason === 'not_found') {
        setSaveFoundNothing(true);
        return false;
      }
      if (!result.success) {
        setSaveError(contentFailureMessage(result, 'Failed to save data'));
        return false;
      }
      savedValuesRef.current = values;
      setStored(true);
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
      }
      return true;
    } finally {
      setSaving(false);
    }
  };

  // The host's Save, Cmd+S and status pill read and flush this edit; bound, the shared doc is already synced.
  const hasChangesRef = useRef(hasChanges);
  hasChangesRef.current = hasChanges;
  // One save at a time: the button, the leave dialog and the host's flush all join the save already running.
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
  // Layout effects, so a host hears an edit is saved before any effect reports the form clean.
  const unsaved = !bound && hasChanges && !gone && id !== '';
  useLayoutEffect(() => {
    const edit = unsaved ? { values, before: beforeRef.current, etag: currentEtag } : null;
    getUIConfig().unsavedData?.set(id, currentLocale, edit);
  }, [id, currentLocale, unsaved, values, currentEtag]);
  // The user left a form that closes here; one whose page is replaced never gets to say so.
  useLayoutEffect(() => () => getUIConfig().unsavedData?.set(id, currentLocale, null), [id, currentLocale]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the input it was in the page before this one.
  useEffect(() => {
    if (left) onInput?.(left.values, { ...left.values, ...left.before }, currentLocale);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The dependency change is the event; handlers read current state through refs.
  useEffect(() => {
    notifyEditorDirtyChanged();
  }, [hasChanges]);
  const holdsTyped = useHoldsDrafts();
  const localStatus = saving ? 'saving' : hasChanges || holdsTyped ? 'unsaved' : 'saved';
  // Only a form Save stores has a status; an entry with no form has nothing to save.
  const saves = !bound && isHostSchema(schema);
  useEffect(() => {
    if (saves && !(isNew && localStatus === 'saved')) onStatus?.(localStatus);
  }, [saves, isNew, localStatus, onStatus]);
  // Typed or loaded: whatever the form shows now.
  useEffect(() => {
    if (!bound && values !== unloaded) onValues?.(values, currentLocale);
  }, [bound, values, unloaded, onValues, currentLocale]);

  // Loading state; an entry just created here keeps its unsaved form while it loads. A bound entry shows its own
  // row at once, with the form's skeleton under it until the doc is ready.
  if (isLoading && !hasChanges && !stored && !bound) {
    return <DataEditorSkeleton toolbar />;
  }

  // Error state - show if we have an error and no entry loaded; what was typed during Create stays, with Save
  if (loadError && !entry && !hasChanges && !stored) {
    return (
      <div className="text-center py-8 text-red-04 dark:text-red-08">
        <p>Failed to load entry: {loadError.message}</p>
      </div>
    );
  }

  // A collection the site's code does not describe has no form: its values show to read. Nor does one it describes in
  // a way the editor cannot read; with no form there is no Save, nor its status or its question on leaving.
  if (!isHostSchema(schema)) {
    if (schema) return <OutdatedSchemaNotice />;
    return (
      <div className="space-y-6">
        <p className="text-sm leading-5 text-muted">
          The site's code needs to describe this collection before it can be edited here.
        </p>
        <ReadOnlyValues schema={null} values={values} />
      </div>
    );
  }

  const refusedNotice = readRefused && !gone && <RefusedNotice retry={() => void refetch()} retrying={isFetching} />;

  if (bound) {
    const draftPage = draftMenu ? draftToolsPage(id, currentLocale) : null;
    return (
      <div className="space-y-6">
        <DraftNoticeStrip
          id={id}
          locale={currentLocale}
          docKey={liveDoc.state === 'ready' ? liveDoc.live.docKey : undefined}
        />
        {gone && <GoneNotice />}
        {refusedNotice}
        {/* Hidden while empty: with nobody else on the entry and no draft menu here, it has nothing to show. */}
        <div className="flex items-center justify-end gap-2 pb-4 border-b border-line empty:hidden">
          {liveDoc.state === 'ready' && <PeerAvatars live={liveDoc.live} />}
          {draftPage && (
            <PageDraftMenu
              page={draftPage}
              label={title}
              menuLabel="Entry actions"
              // Discarding a draft nothing was published from deletes the entry; the caller moves on.
              onDiscarded={() =>
                void refetch().then(({ data }) => {
                  if (data === null) onDiscarded?.();
                })
              }
            />
          )}
        </div>
        {liveDoc.state === 'ready' ? (
          <fieldset ref={formRef} disabled={!writable || formOff} className="min-w-0">
            <LiveDataForm
              key={liveDoc.live.docKey}
              live={liveDoc.live}
              schema={schema}
              entry={`${id}:${currentLocale}`}
              locale={currentLocale}
              takeCarried={takeCarried}
              onStatus={onStatus ?? setOwnStatus}
              onValues={onValues}
              onInput={onInput}
              gone={gone}
            />
          </fieldset>
        ) : liveDoc.state === 'failed' ? (
          <p className="text-red-04 dark:text-red-08">{liveDoc.message}</p>
        ) : (
          <DataEditorSkeleton />
        )}
        {/* A gone entry can no longer be saved, so nothing says whether it is. */}
        {!onStatus && !gone && ownStatus && (
          <p aria-live="polite" className="text-sm text-muted">
            {statusText(ownStatus)}
          </p>
        )}
      </div>
    );
  }

  // Schema exists - render form
  return (
    <>
      {/* Wanting the shared doc, `DataEditor`'s live guard asks instead, Save's typing included. */}
      {!docWanted && (
        <SaveLeaveGuard
          dirty={(hasChanges || notesUnsaved) && !gone}
          creating={isNew && saving}
          id={id}
          name={title}
          save={save}
        />
      )}
      <div className="space-y-6">
        {!isNew && <DraftNoticeStrip id={id} locale={currentLocale} />}
        {gone && <GoneNotice />}
        {refusedNotice}
        <div className="flex items-center gap-3 pb-4 border-b border-line">
          <div className="ml-auto flex items-center gap-2">
            {/* Create until the entry exists, then Save; never renamed mid-save: the spinner and aria-busy say it is
                working, and the footer says whether anything is left to save. */}
            <Button
              onClick={save}
              disabled={!writable || (!hasChanges && !isNew) || saving || gone || readRefused}
              aria-busy={saving}
            >
              {saving ? <Spinner decorative /> : <SaveIcon />}
              {isNew ? 'Create' : 'Save'}
            </Button>
          </div>
        </div>

        {gone ? (
          <ReadOnlyValues schema={schema} values={values} />
        ) : (
          <fieldset ref={formRef} disabled={!writable || formOff} className="min-w-0">
            <SchemaForm
              schema={schema}
              values={values}
              onChange={handleChange}
              fieldErrors={checkFields ? entryFieldErrors(schema, values) : undefined}
              fieldNotes={fieldNotes}
            />
          </fieldset>
        )}

        {/* A gone entry can no longer be saved, so nothing says what to fix before saving it. */}
        {saveError && !gone && (
          <Banner variant="danger" layout="inline">
            {saveError}
          </Banner>
        )}

        <div className="flex items-center justify-between pt-4 border-t border-line">
          {!onStatus && !gone && (
            <p aria-live="polite" className="text-sm text-muted">
              {isNew && !hasChanges ? 'Not saved yet' : statusText(localStatus)}
            </p>
          )}

          {onCancel && (
            <Button variant="secondary" className="ml-auto" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

/** Says the entry went away while its form was open; the form keeps what was typed to read. */
function GoneNotice() {
  return (
    <p role="alert" className="text-sm leading-5 text-danger">
      This entry was deleted or renamed outside the editor
    </p>
  );
}

/** Says the open entry's last read was refused; the form keeps what was typed to read. */
function RefusedNotice({ retry, retrying }: { retry: () => void; retrying: boolean }) {
  return (
    <Banner
      variant="danger"
      layout="inline"
      actions={
        <Button size="sm" variant="secondary" onClick={retry} disabled={retrying}>
          {retrying ? 'Trying again...' : 'Try again'}
        </Button>
      }
    >
      Access to this entry was refused, so it can't be edited now. Anything you typed is still here.
    </Banner>
  );
}

/**
 * An entry's values to read and copy, as for one gone, not in the page language or of a collection the site's code
 * does not describe: nothing edits them.
 */
export function ReadOnlyValues({ schema, values }: { schema: HostSchema | null; values: DataCollectionEntry['data'] }) {
  const id = useId();
  const fields = isHostSchema(schema) ? fieldsOfHostSchema(schema) : null;
  const names = fields ? Object.keys(fields) : Object.keys(values);
  return (
    <div className="space-y-6">
      {names.map((name) => {
        const value = values[name];
        const info = fields?.[name];
        return (
          <div key={name}>
            <label htmlFor={`${id}-${name}`} className="block text-sm font-medium mb-1 text-foreground">
              {formatFieldLabel(name)}
            </label>
            <Input
              id={`${id}-${name}`}
              readOnly
              value={
                info && isReadOnlyField(info)
                  ? readOnlySummary(info, value)
                  : typeof value === 'string'
                    ? value
                    : value === undefined
                      ? ''
                      : JSON.stringify(value)
              }
            />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Asks before a move away drops edits only Save stores; its Save saves, and leaves once that went through. A new
 * entry, which has nothing stored, asks to discard it instead; while its Create runs, nothing leaves it, since what the
 * create makes is about to be there.
 */
function SaveLeaveGuard({
  dirty,
  creating,
  id,
  name,
  save,
}: {
  dirty: boolean;
  /** A new entry's Create is under way. */
  creating: boolean;
  /** The entry's id; '' while it is new. */
  id: string;
  name: string;
  save: () => Promise<boolean>;
}) {
  const blocker = useUnsavedChangesGuard(dirty || creating, false, id);
  useEffect(() => {
    if (creating && blocker.state === 'blocked') blocker.reset();
  }, [creating, blocker]);
  if (blocker.state !== 'blocked' || creating) return null;
  if (id === '') {
    return (
      <DiscardDialog
        title="Discard this new entry?"
        discardLabel="Discard"
        onDiscard={() => blocker.proceed()}
        onCancel={() => blocker.reset()}
      >
        It hasn't been created yet, so what you typed will be lost.
      </DiscardDialog>
    );
  }
  return (
    <UnsavedChangesDialog
      pageName={name}
      onSave={() => void save().then((saved) => (saved ? blocker.proceed() : blocker.reset()))}
      onDiscard={() => blocker.proceed()}
      onCancel={() => blocker.reset()}
    />
  );
}

/** The form over the entry's replica: what it shows is the doc's data, with the values the schema rejected held. */
function LiveDataForm({
  live,
  schema,
  entry,
  locale,
  takeCarried,
  onStatus,
  onValues,
  onInput,
  gone,
}: {
  live: FrameLiveDoc;
  schema: HostSchema;
  entry: string;
  /** The language the form shows, reported with its values. */
  locale: string;
  takeCarried: (shared: LiveDataValues['values']) => LiveDataValues['values'] | null;
  /** The entry went away: its values show to read only, and nothing writes them. */
  gone: boolean;
} & Pick<DataEditorProps, 'onStatus' | 'onValues' | 'onInput'>) {
  const { values, change, errors } = useLiveDataValues(
    live,
    (next) => (isHostSchema(schema) ? validateEntryData(schema, next) : null),
    entry,
  );
  // Each held field says why on it. The status names the first refused field in form order, which may be one the user
  // did not type in: each change is checked against the whole entry.
  const { fields: fieldErrors, fix } = isHostSchema(schema)
    ? heldProblems(schema, values, Object.keys(errors))
    : { fields: errors, fix: null };
  const [firstHeld] = Object.keys(fieldErrors);
  const fixLabel = fix?.label ?? (firstHeld === undefined ? undefined : formatFieldLabel(firstHeld));
  const locked = fix?.locked === true;
  const pending = useLiveStatus()?.pending === true;
  // A replica whose write failed or that the host stopped taking keeps every change in this tab, unsaved.
  const frozen = live.held;
  useEffect(() => {
    onStatus?.(frozen ? 'not-saved' : fixLabel ? { held: fixLabel, locked } : pending ? 'saving' : 'saved-draft');
  }, [frozen, fixLabel, locked, pending, onStatus]);
  // Typed, a teammate's, or a replaced draft's: whatever the form shows now.
  useEffect(() => {
    onValues?.(values, locale);
  }, [values, locale, onValues]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: written once, into the doc of the entry just created.
  useEffect(() => {
    const carried = takeCarried(values);
    if (carried) change(carried);
  }, []);
  return gone ? (
    <ReadOnlyValues schema={schema} values={values} />
  ) : (
    <SchemaForm
      schema={schema}
      values={values}
      onChange={(next) => {
        onInput?.(next, values, locale);
        change(next);
      }}
      fieldErrors={fieldErrors}
    />
  );
}
