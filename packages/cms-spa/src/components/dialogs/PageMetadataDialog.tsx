import type { FieldConflict } from '@conloca/content-api';
import cn from 'clsx';
import type React from 'react';
/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Form state intentionally mirrors SchemaForm/HintForm's validated Record<string, unknown> contract until schema parsing materializes PageMetadata. */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { pathnameOnlyFields, publishWindowFields, seoPublishingFields } from '../../content-form-fields.js';
import { inPageSettings, isSaveCombo } from '../../frame/save-shortcut.js';
import {
  getPageSchemas,
  type PageSchemaDescriptor,
  resolvePageSchemaEntry,
  usePageSchemas,
} from '../../page-schemas.js';
import type { CorePageSettingName } from '../../page-setting-attributes.js';
import type { PageMetadata } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { useUnsavedWork } from '../../unsaved-work.js';
import {
  flattenForHints,
  fromDatetimeLocalValue,
  PageSettingsChangedError,
  toDatetimeLocalValue,
  unflattenFromHints,
} from '../../utils/pageMetadata.js';
import { formatFieldLabel } from '../../utils/schema-fields.js';
import { type ConflictChoice, FieldConflictPicker } from '../conflicts/FieldConflictPicker.js';
import * as Dialog from '../dialog.js';
import { useHoldsDrafts } from '../editor/use-page-body.js';
import { HintForm } from '../forms/HintForm.js';
import { SchemaForm } from '../forms/SchemaForm.js';
import { Banner, Button, Field, Input } from '../ui/index.js';
import { WindowRoot } from './WindowRoot.js';

type Assert<T extends true> = T;
type DialogCoreField = 'title' | keyof typeof pathnameOnlyFields | keyof typeof seoPublishingFields;
/** A block can name exactly the core fields this dialog renders (CorePageSettingName): renaming a field here breaks the typecheck. */
export type CoreFieldNamesProof = Assert<
  [DialogCoreField] extends [CorePageSettingName]
    ? [CorePageSettingName] extends [DialogCoreField]
      ? true
      : false
    : false
>;

/**
 * Focuses the control of the form field named `name` and scrolls the field into view, label included; false
 * when the form has no such field. The label names the control both ways a form here pairs them: `for` and
 * `id`, and a label wrapping its checkbox. A field without one (a group of controls) focuses its first control.
 */
function focusSettingField(form: HTMLFormElement | null, name: string): boolean {
  const field = Array.from(form?.querySelectorAll<HTMLElement>('[data-field-name]') ?? []).find(
    (candidate) => candidate.dataset.fieldName === name,
  );
  const control =
    field?.querySelector('label')?.control ?? field?.querySelector<HTMLElement>('input, textarea, select, button');
  if (!field || !control) return false;
  control.focus({ preventScroll: true });
  field.scrollIntoView({ block: 'center' });
  return true;
}

/** The version a save left the form at; without `page`, it holds exactly what the form sent. */
type SavedSettings = { page?: PageMetadata; etag: string };

interface PageMetadataDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  page: PageMetadata;
  /** The version `page` was read from; once edited, the form keeps the one its values came from through a refetch. */
  etag?: string;
  /**
   * Return the acknowledged snapshot when edits made during this save can continue from it. A page handed back, there or
   * in a PageSettingsChangedError, must be read with `descriptor`, the open form's: its fields hold the author's edits.
   */
  onSave?: (
    metadata: PageMetadata,
    etag: string | undefined,
    descriptor: PageSchemaDescriptor | null,
  ) => void | Promise<void | SavedSettings>;
  /** The field to open at: focused and scrolled into view. */
  focusField?: string;
  /** Disables the URL path field and says why under it. */
  pathnameNote?: string;
  /** Shown under the publish dates; without it, each open asks the host's `UIConfig.publishDateNote`. */
  publishDateNote?: string;
  /** Edited live: the form keeps the page it opened with and takes no edits while a save is out. */
  live?: boolean;
}

export function PageMetadataDialog({
  open,
  onOpenChange,
  page,
  etag,
  onSave,
  focusField,
  pathnameNote,
  publishDateNote,
  live,
}: PageMetadataDialogProps) {
  const pageSchemas = usePageSchemas();
  const formRef = useRef<HTMLFormElement>(null);
  const [hostNote, setHostNote] = useState<string | null>(null);
  useEffect(() => {
    setHostNote(null);
    const read = getUIConfig().publishDateNote;
    if (!open || publishDateNote !== undefined || !read) return undefined;
    let current = true;
    // A refusal, or an answer that lands after the dialog closed, shows nothing.
    read().then(
      (note) => {
        if (current && note) setHostNote(note);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [open, publishDateNote]);

  const descriptor = useMemo(
    () =>
      resolvePageSchemaEntry(pageSchemas, {
        pathname: page.pathname,
        collection: page.collection,
        type: page.type,
      })?.descriptor ?? null,
    [pageSchemas, page.pathname, page.collection, page.type],
  );

  return (
    <WindowRoot open={open} onClose={() => onOpenChange?.(false)}>
      <Dialog.Content
        size="lg"
        initialFocus={() => {
          if (focusField === undefined) return true;
          if (focusSettingField(formRef.current, focusField)) return false;
          console.warn(`This page's settings have no "${focusField}" field; Page settings opened at the top.`);
          return true;
        }}
      >
        {/* Dialog.Content mounts the form on every open, so each open starts from the page's saved
              settings and closing without saving discards the edits. */}
        <PageMetadataForm
          formRef={formRef}
          page={page}
          etag={etag}
          live={live}
          descriptor={descriptor}
          onSave={onSave}
          onClose={() => onOpenChange?.(false)}
          pathnameNote={pathnameNote}
          publishDateNote={publishDateNote ?? hostNote ?? undefined}
        />
      </Dialog.Content>
    </WindowRoot>
  );
}

interface PageMetadataFormProps {
  formRef: React.Ref<HTMLFormElement>;
  page: PageMetadata;
  etag?: string;
  live?: boolean;
  descriptor: PageSchemaDescriptor | null;
  onSave?: PageMetadataDialogProps['onSave'];
  onClose: () => void;
  pathnameNote?: string;
  publishDateNote?: string;
}

const modeOf = (descriptor: PageSchemaDescriptor | null) => descriptor?.coreFields?.mode ?? 'full';

/** Whether Page settings shows the same fields for both. */
const sameFields = (a: PageSchemaDescriptor | null, b: PageSchemaDescriptor | null) =>
  a?.schema === b?.schema && a?.ui === b?.ui && modeOf(a) === modeOf(b);

/** The values conloca's own sections show for `page`, dates as the datetime-local text their inputs edit. */
function coreFormValues(page: PageMetadata) {
  return {
    title: page.title,
    pathname: page.pathname,
    description: page.description,
    publishAt: toDatetimeLocalValue(page.publishDate),
    unpublishAt: toDatetimeLocalValue(page.unpublishDate),
    robots: page.robots || '',
    canonical: page.canonical || '',
  };
}

/** A form's values by field: conloca's own sections, and the site's schema. */
interface FormValues {
  core: Record<string, unknown>;
  custom: Record<string, unknown>;
}

/** Equal as stored; a field emptied in the form holds undefined where the page has an empty text. */
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

/** The fields whose value in `shown` is not the one in `opening`. */
function changedFields(shown: Record<string, unknown>, opening: Record<string, unknown>): string[] {
  return Object.keys({ ...opening, ...shown }).filter((path) => !sameValue(shown[path], opening[path]));
}

/** A setting changed in the form and on the page to different values, waiting for the author's choice. */
interface Clash {
  part: keyof FormValues;
  path: string;
  theirs: unknown;
}

function clashesIn(part: Clash['part'], shown: FormValues, opening: FormValues, latest: FormValues): Clash[] {
  const theirs = latest[part];
  const changedThere = new Set(changedFields(theirs, opening[part]));
  return changedFields(shown[part], opening[part])
    .filter((path) => changedThere.has(path) && !sameValue(shown[part][path], theirs[path]))
    .map((path) => ({ part, path, theirs: theirs[path] }));
}

/** The clash as the picker shows it: the author's side is what the form holds now. */
function conflictOf({ part, path, theirs }: Clash, shown: FormValues): FieldConflict {
  // SAFETY: the form holds JSON, read from the page and written back to it as JSON (see buildMetadataUpdate).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see the SAFETY note.
  return { anchor: path, base: undefined, ours: shown[part][path], theirs } as FieldConflict;
}

/** Start with the saved fields, then retain edits the author made after submitting them. */
function keepLaterEdits(
  saved: Record<string, unknown>,
  sent: Record<string, unknown>,
  current: Record<string, unknown>,
) {
  const values = { ...saved };
  for (const key of changedFields(current, sent)) {
    if (key in current)
      Object.defineProperty(values, key, { value: current[key], enumerable: true, writable: true, configurable: true });
    else delete values[key];
  }
  return values;
}

const shortcutNotice = { variant: 'info', text: 'Page settings are not saved. Press Save in this dialog.' } as const;

/** Edits a copy of the page's settings taken when the form mounts; unmounting it discards unsaved edits. */
function PageMetadataForm({
  formRef,
  page: pageProp,
  etag,
  live,
  descriptor: pageDescriptor,
  onSave,
  onClose,
  pathnameNote,
  publishDateNote,
}: PageMetadataFormProps) {
  // Held with the values read for it: a page moved to a path with other settings must not change the fields under them.
  const [descriptor, setDescriptor] = useState(pageDescriptor);
  const mode = modeOf(descriptor);

  // Convert PageMetadata to form values (flatten dates to strings).
  // In 'full' mode the conloca sections own title/description/robots/canonical
  // (read from explicit PageMetadata fields). In 'minimal'/'none' modes those
  // come from customMeta — extractPageMetadata already routed them there.
  const formValues = (page: PageMetadata, ui = descriptor?.ui): FormValues => ({
    core: coreFormValues(page),
    custom: flattenForHints(page.customMeta || {}, new Set(Object.keys(ui ?? {}))),
  });
  const [coreValues, setCoreValues] = useState<Record<string, unknown>>(() => coreFormValues(pageProp));
  const [customValues, setCustomValues] = useState<Record<string, unknown>>(() => formValues(pageProp).custom);
  // For a save that ends after more was typed.
  const shown = useRef<FormValues>({ core: coreValues, custom: customValues });
  shown.current = { core: coreValues, custom: customValues };
  // The version the form's values came from: a refetch moves it only together with those values.
  const version = useRef(etag);
  // Live, the page the form opened with (or last moved to): a refetch's newer schedule text must not reach the save.
  const opened = useRef(pageProp);
  // The values of that page, to tell which fields the person changed.
  const opening = useRef(shown.current);
  const drafts = useHoldsDrafts();
  const unsaved =
    drafts ||
    changedFields(coreValues, opening.current.core).length > 0 ||
    changedFields(customValues, opening.current.custom).length > 0;
  useUnsavedWork(unsaved, true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ variant: 'danger' | 'info'; text: string } | null>(null);
  if (!unsaved && notice === shortcutNotice) setNotice(null);
  const [clashes, setClashes] = useState<Clash[]>([]);
  // The path the refused page is at now, when Page settings has other fields there than this form.
  const [movedTo, setMovedTo] = useState<string | null>(null);

  const revision = useRef(0);
  const changeCoreValues = (values: Record<string, unknown>) => {
    revision.current += 1;
    setCoreValues(values);
  };
  const changeCustomValues = (values: Record<string, unknown>) => {
    revision.current += 1;
    setCustomValues(values);
  };
  const pending = useRef(false);

  useEffect(() => {
    if (!unsaved) return undefined;
    // Before the text editor's document capture listener can save just the body.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSaveCombo(event) || !inPageSettings(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!pending.current) setNotice((current) => current ?? shortcutNotice);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [unsaved]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Every backend refuses a page without a title, so say so before Save sends one. In the
  // 'minimal' and 'none' modes the site's schema may hold the title, and Save sends it as is.
  const titleMissing = mode === 'full' ? !coreValues.title : 'title' in customValues && !customValues.title;

  /** Moves the whole form to `page` as it was at version `pageEtag`, with the fields it has there. */
  const showPage = (page: PageMetadata, pageEtag: string | undefined) => {
    const values = formValues(page, pageDescriptor?.ui ?? {});
    setDescriptor(pageDescriptor);
    setMovedTo(null);
    setCoreValues(values.core);
    setCustomValues(values.custom);
    opening.current = values;
    version.current = pageEtag;
    opened.current = page;
  };

  // A form nobody has edited follows the page. Live, it keeps the page it opened with.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page's new version is the event; the rest is read when it comes.
  useEffect(() => {
    if (!live && !pending.current && revision.current === 0 && etag !== version.current) showPage(pageProp, etag);
  }, [etag]);

  /**
   * Moves the form to the page as it is now, with the author's edits on it. Of a setting changed on both sides, the form
   * keeps the author's value until they choose.
   */
  const moveEdits = ({ latest, message }: PageSettingsChangedError) => {
    // An image field reports its text once it is left; until then its clash would go unseen.
    const { activeElement } = document;
    if (activeElement instanceof HTMLInputElement)
      flushSync(() => {
        activeElement.blur();
        activeElement.focus();
      });
    const [mine, before, theirs] = [shown.current, opening.current, formValues(latest.page)];
    const found = [...clashesIn('core', mine, before, theirs), ...clashesIn('custom', mine, before, theirs)];
    setCoreValues(keepLaterEdits(theirs.core, before.core, mine.core));
    setCustomValues(keepLaterEdits(theirs.custom, before.custom, mine.custom));
    opening.current = theirs;
    version.current = latest.etag;
    opened.current = latest.page;
    setClashes(found);
    const there = resolvePageSchemaEntry(getPageSchemas(), latest.page)?.descriptor ?? null;
    setMovedTo(sameFields(there, descriptor) ? null : latest.page.pathname);
    const next = found.length
      ? 'Choose which value to keep, then press Save.'
      : 'Your changes are still here. Press Save again to keep both.';
    setNotice({ variant: 'danger', text: `${message} ${next}` });
  };

  const choose = (clash: Clash, choice: ConflictChoice) => {
    if (choice === 'theirs') {
      if (clash.part === 'core') changeCoreValues({ ...coreValues, [clash.path]: clash.theirs });
      else changeCustomValues({ ...customValues, [clash.path]: clash.theirs });
    }
    const left = clashes.filter((other) => other !== clash);
    setClashes(left);
    if (left.length === 0)
      setNotice({ variant: 'info', text: 'Nothing is saved yet. Press Save to save your choice.' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Guard the operation itself: a disabled button does not guard every submit path.
    if (pending.current || titleMissing || clashes.length > 0) return;
    const submittedRevision = revision.current;
    setNotice(null);

    const materializedCustom = descriptor?.ui ? unflattenFromHints(customValues) : customValues;
    // Untouched fields come from the snapshot that supplied this form's write precondition.
    const page = opened.current;

    const metadata: PageMetadata = {
      title:
        mode === 'full'
          ? (coreValues.title as string) || ''
          : (materializedCustom.title as string | undefined) || page.title || '',
      description:
        mode === 'full'
          ? (coreValues.description as string) || ''
          : (materializedCustom.description as string | undefined) || page.description || '',
      pathname: (coreValues.pathname as string) || '',
      publishDate: mode === 'none' ? page.publishDate : fromDatetimeLocalValue(coreValues.publishAt),
      unpublishDate: mode === 'none' ? page.unpublishDate : fromDatetimeLocalValue(coreValues.unpublishAt),
      publishAtText: page.publishAtText,
      unpublishAtText: page.unpublishAtText,
      robots: mode === 'full' ? (coreValues.robots as string) || undefined : page.robots,
      canonical: mode === 'full' ? (coreValues.canonical as string) || undefined : page.canonical,
      customMeta: materializedCustom,
      collection: page.collection,
      type: page.type,
    };

    // Await the save. A rejected write with the dialog already gone looks like success.
    try {
      pending.current = true;
      setSaving(true);
      const saved = await onSave?.(metadata, version.current, descriptor);
      if (saved && mounted.current && revision.current !== submittedRevision) {
        const savedPage = saved.page ?? metadata;
        const values = formValues(savedPage);
        opened.current = savedPage;
        version.current = saved.etag;
        opening.current = values;
        setCoreValues((current) => keepLaterEdits(values.core, coreValues, current));
        setCustomValues((current) => keepLaterEdits(values.custom, customValues, current));
      }
    } catch (error) {
      if (mounted.current) {
        if (error instanceof PageSettingsChangedError) moveEdits(error);
        else
          setNotice({
            variant: 'danger',
            text: error instanceof Error ? error.message : 'Saving failed. Your changes are still here — try again.',
          });
      }
      return;
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }

    // Closing abandons this form, not a later form opened while its write was in flight.
    if (mounted.current && revision.current === submittedRevision) onClose();
  };

  const publishDateNoteId = useId();
  // Named only while shown, so the date fields never point at an element that is not there.
  const datesDescribedBy = mode !== 'none' && publishDateNote ? publishDateNoteId : undefined;

  return (
    <>
      <Dialog.Header title={descriptor?.label ?? 'Page Metadata'} />
      <form
        ref={formRef}
        data-page-settings={unsaved || undefined}
        onSubmit={handleSubmit}
        // Typed text counts as an edit at once: an image field reports its text only on Enter or when it loses focus.
        onInput={() => {
          revision.current += 1;
        }}
        className="flex min-h-0 flex-col"
      >
        <Dialog.Body>
          {/* Live, no edits while a save is out: the form would hold values the next save sends from a version that is gone. */}
          <fieldset disabled={live && saving}>
            {/* Rendered here rather than by SchemaForm so the field can point at its error. */}
            {mode === 'full' && (
              <div data-field-name="title">
                <Field
                  label={
                    <>
                      Title<span className="ml-1 text-danger">*</span>
                    </>
                  }
                  error={titleMissing && 'Enter a page title before saving.'}
                >
                  <Input
                    type="text"
                    value={typeof coreValues.title === 'string' ? coreValues.title : ''}
                    onChange={(e) => changeCoreValues({ ...coreValues, title: e.target.value || undefined })}
                  />
                </Field>
              </div>
            )}
            <fieldset disabled={pathnameNote !== undefined} className={cn({ 'mt-6': mode === 'full' })}>
              <SchemaForm fields={pathnameOnlyFields} values={coreValues} onChange={changeCoreValues} />
              {pathnameNote && <p className="mt-1 text-sm text-muted">{pathnameNote}</p>}
            </fieldset>

            {descriptor &&
              (descriptor.ui ? (
                <HintForm
                  className="mt-6"
                  hints={descriptor.ui}
                  groups={descriptor.groups}
                  values={customValues}
                  onChange={changeCustomValues}
                  disabled={live && saving}
                />
              ) : (
                <SchemaForm
                  className="mt-6"
                  schema={descriptor.schema}
                  values={customValues}
                  onChange={changeCustomValues}
                />
              ))}

            {mode === 'full' && (
              <SchemaForm
                className="mt-6"
                fields={seoPublishingFields}
                values={coreValues}
                onChange={changeCoreValues}
                datesDescribedBy={datesDescribedBy}
              />
            )}
            {mode === 'minimal' && (
              <SchemaForm
                className="mt-6"
                fields={publishWindowFields}
                values={coreValues}
                onChange={changeCoreValues}
                datesDescribedBy={datesDescribedBy}
              />
            )}
            {datesDescribedBy && (
              <p id={datesDescribedBy} className="mt-1 text-sm text-muted">
                {publishDateNote}
              </p>
            )}
          </fieldset>

          {titleMissing && mode !== 'full' && (
            <p role="alert" className="mt-6 text-sm text-danger">
              Enter a page title before saving.
            </p>
          )}
        </Dialog.Body>

        {/* Outside the scrolling fields, beside Save, which the author has just pressed. */}
        {notice && (
          <div className="max-h-[calc(var(--conloca-ds-visual-height,100dvh)/2)] min-h-[3.25rem] overflow-y-auto px-6 pt-4 pb-px @max-[12rem]:px-[8px]">
            <Banner variant={notice.variant} layout="inline">
              {notice.text}
              {movedTo !== null &&
                ` The page is now at ${movedTo}, where Page settings has other fields. Save stores what this form shows. Open Page settings again to see the other fields.`}
            </Banner>
            {clashes.map((clash) => (
              <div key={`${clash.part}:${clash.path}`} className="mt-3">
                <FieldConflictPicker
                  conflict={conflictOf(clash, shown.current)}
                  label={{
                    component: null,
                    field:
                      descriptor?.ui?.[clash.path]?.label ??
                      formatFieldLabel(clash.path.split('.').pop() ?? clash.path),
                  }}
                  sourceLabel="changed elsewhere"
                  theirsBy="The other version"
                  // The field in the form takes another value.
                  editable={false}
                  onPick={(choice) => choose(clash, choice)}
                />
              </div>
            ))}
          </div>
        )}

        <Dialog.Footer>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={saving || titleMissing || clashes.length > 0}
            focusableWhenDisabled={saving || clashes.length > 0}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </Dialog.Footer>
      </form>
    </>
  );
}
