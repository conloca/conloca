import type { FieldConflict } from '@conloca/content-api';
import cn from 'clsx';
import type React from 'react';
/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Form state intentionally mirrors SchemaForm/HintForm's validated Record<string, unknown> contract until schema parsing materializes PageMetadata. */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { pathnameOnlyFields, publishWindowFields, seoPublishingFields } from '../../content-form-fields.js';
import { type PageSchemaDescriptor, resolvePageSchemaEntry, usePageSchemas } from '../../page-schemas.js';
import type { CorePageSettingName } from '../../page-setting-attributes.js';
import type { PageMetadata } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { useUnsavedWork } from '../../unsaved-work.js';
import { ApplyClashError, clashPath, withTheirs } from '../../utils/apply-clash.js';
import {
  flattenForHints,
  fromDatetimeLocalValue,
  toDatetimeLocalValue,
  unflattenFromHints,
} from '../../utils/pageMetadata.js';
import * as Dialog from '../dialog.js';
import { HintForm } from '../forms/HintForm.js';
import { SchemaForm } from '../forms/SchemaForm.js';
import { Banner, Button, Field, Input } from '../ui/index.js';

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
  /** Return the acknowledged snapshot when edits made during this save can continue from it. */
  onSave?: (metadata: PageMetadata, etag: string | undefined) => void | Promise<void | SavedSettings>;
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

  const resolved = useMemo(
    () =>
      resolvePageSchemaEntry(pageSchemas, {
        pathname: page.pathname,
        collection: page.collection,
        type: page.type,
      }),
    [pageSchemas, page.pathname, page.collection, page.type],
  );
  const descriptor: PageSchemaDescriptor | null = resolved?.descriptor ?? null;

  const headerLabel = descriptor?.label ?? 'Page Metadata';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content
        size="lg"
        initialFocus={() => {
          if (focusField === undefined) return true;
          if (focusSettingField(formRef.current, focusField)) return false;
          console.warn(`This page's settings have no "${focusField}" field; Page settings opened at the top.`);
          return true;
        }}
      >
        <Dialog.Header title={headerLabel} />
        {/* Dialog.Content mounts the form on every open, so each open starts from the page's saved
              settings and closing without saving discards the edits. */}
        <PageMetadataForm
          formRef={formRef}
          page={page}
          etag={etag}
          live={live}
          descriptor={descriptor}
          onSave={onSave}
          onSaved={() => onOpenChange?.(false)}
          pathnameNote={pathnameNote}
          publishDateNote={publishDateNote ?? hostNote ?? undefined}
        />
      </Dialog.Content>
    </Dialog.Root>
  );
}

interface PageMetadataFormProps {
  formRef: React.Ref<HTMLFormElement>;
  page: PageMetadata;
  etag?: string;
  live?: boolean;
  descriptor: PageSchemaDescriptor | null;
  onSave?: PageMetadataDialogProps['onSave'];
  onSaved: () => void;
  pathnameNote?: string;
  publishDateNote?: string;
}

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

/** The fields whose value in `shown` is not the one in `opening`. */
function changedFields(shown: Record<string, unknown>, opening: Record<string, unknown>): string[] {
  return Object.keys({ ...opening, ...shown }).filter(
    (path) => JSON.stringify(shown[path]) !== JSON.stringify(opening[path]),
  );
}

/** Start with the saved fields, then retain edits the author made after submitting them. */
function keepLaterEdits(
  saved: Record<string, unknown>,
  sent: Record<string, unknown>,
  current: Record<string, unknown>,
) {
  const values = { ...saved };
  for (const key of Object.keys(sent)) if (!(key in current)) delete values[key];
  for (const [key, value] of Object.entries(current)) {
    if (!Object.is(value, sent[key]))
      Object.defineProperty(values, key, { value, enumerable: true, writable: true, configurable: true });
  }
  return values;
}

/** Edits a copy of the page's settings taken when the form mounts; unmounting it discards unsaved edits. */
function PageMetadataForm({
  formRef,
  page: pageProp,
  etag,
  live,
  descriptor,
  onSave,
  onSaved,
  pathnameNote,
  publishDateNote,
}: PageMetadataFormProps) {
  const mode = descriptor?.coreFields?.mode ?? 'full';

  // Convert PageMetadata to form values (flatten dates to strings).
  // In 'full' mode the conloca sections own title/description/robots/canonical
  // (read from explicit PageMetadata fields). In 'minimal'/'none' modes those
  // come from customMeta — extractPageMetadata already routed them there.
  const [coreValues, setCoreValues] = useState<Record<string, unknown>>(() => coreFormValues(pageProp));
  const [customValues, setCustomValues] = useState<Record<string, unknown>>(() =>
    flattenForHints(pageProp.customMeta || {}, new Set(Object.keys(descriptor?.ui ?? {}))),
  );
  // The version the form's values came from: a refetch moves it only together with those values.
  const version = useRef(etag);
  // Live, the page the form opened with (or last reloaded): a refetch's newer schedule text must not reach the save.
  const opened = useRef(pageProp);
  // The values the form showed at open (or at the last clash reload), to tell the alert which fields the person changed.
  const opening = useRef({ ...coreValues, ...customValues });
  useUnsavedWork(changedFields({ ...coreValues, ...customValues }, opening.current).length > 0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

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

  /** Moves the whole form to `page` as it was at version `pageEtag`. */
  const showPage = (page: PageMetadata, pageEtag: string | undefined) => {
    const core = coreFormValues(page);
    const custom = flattenForHints(page.customMeta || {}, new Set(Object.keys(descriptor?.ui ?? {})));
    setCoreValues(core);
    setCustomValues(custom);
    opening.current = { ...core, ...custom };
    version.current = pageEtag;
    opened.current = page;
  };

  // A form nobody has edited follows the page. Live, it keeps the page it opened with.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page's new version is the event; the rest is read when it comes.
  useEffect(() => {
    if (!live && !pending.current && revision.current === 0 && etag !== version.current) showPage(pageProp, etag);
  }, [etag]);

  const loadTheirs = ({ fields, latest }: ApplyClashError) => {
    const hintKeys = new Set(Object.keys(descriptor?.ui ?? {}));
    if (latest) {
      // Live, the next Apply then sends nothing older than that read; the alert says what the person had tried to set.
      showPage(latest.page, latest.etag);
      return;
    }
    // The keys conloca's own sections show; in 'minimal' and 'none' the site's schema holds the title and the rest.
    const coreKeys = new Set(mode === 'full' ? Object.keys(coreValues) : ['pathname', 'publishAt', 'unpublishAt']);
    const isCore = (field: FieldConflict) => coreKeys.has(clashPath(field.anchor));
    changeCoreValues(withTheirs(coreValues, fields.filter(isCore)));
    changeCustomValues(
      withTheirs(
        customValues,
        fields.filter((field) => !isCore(field)),
        hintKeys,
      ),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Guard the operation itself: a disabled button does not guard every submit path.
    if (pending.current || titleMissing) return;
    const submittedRevision = revision.current;
    setSaveError(null);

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
      const saved = await onSave?.(metadata, version.current);
      if (saved && mounted.current && revision.current !== submittedRevision) {
        const savedPage = saved.page ?? metadata;
        const core = coreFormValues(savedPage);
        const custom = flattenForHints(savedPage.customMeta ?? {}, new Set(Object.keys(descriptor?.ui ?? {})));
        opened.current = savedPage;
        version.current = saved.etag;
        opening.current = { ...core, ...custom };
        setCoreValues((current) => keepLaterEdits(core, coreValues, current));
        setCustomValues((current) => keepLaterEdits(custom, customValues, current));
      }
    } catch (error) {
      if (mounted.current) {
        // A clash loads the other value of each clashing field, so the next Apply starts from it.
        if (error instanceof ApplyClashError) {
          const shown = { ...coreValues, ...customValues };
          const changed = error.latest
            ? changedFields(shown, opening.current).map((path) => ({ path, value: shown[path] }))
            : undefined;
          loadTheirs(error);
          setSaveError(error.describe((path) => descriptor?.ui?.[path]?.label, changed));
        } else {
          setSaveError(
            error instanceof Error ? error.message : 'Saving failed. Your changes are still here — try again.',
          );
        }
      }
      return;
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }

    // Closing abandons this form, not a later form opened while its write was in flight.
    if (mounted.current && revision.current === submittedRevision) onSaved();
  };

  const publishDateNoteId = useId();
  // Named only while shown, so the date fields never point at an element that is not there.
  const datesDescribedBy = mode !== 'none' && publishDateNote ? publishDateNoteId : undefined;

  return (
    <form
      ref={formRef}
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
        {saveError && (
          <Banner variant="danger" layout="inline" className="mt-6">
            {saveError}
          </Banner>
        )}
      </Dialog.Body>

      <Dialog.Footer>
        <Dialog.Close render={<Button variant="ghost">Cancel</Button>} />
        <Button type="submit" variant="primary" disabled={saving || titleMissing} focusableWhenDisabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </Dialog.Footer>
    </form>
  );
}
