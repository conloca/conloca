import {
  getContentAPIClient,
  normalizeAndValidatePathname,
  type PathnameValidationResult,
  type SitesConfig,
} from '@conloca/content-api-client';
import { Alert01Icon } from '@conloca/ui';
import type React from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { usePuckConfig } from '../../puck-config.js';
import type { CreatePageData } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { useUnsavedWork } from '../../unsaved-work.js';
import { slugify } from '../../utils/slugify.js';
import { localeLabel } from '../data/locale-label.js';
import * as Dialog from '../dialog.js';
import { Banner, Button, ChoiceRow, Input, RadioGroup, Select } from '../ui/index.js';
import { WindowRoot } from './WindowRoot.js';

interface CreatePageDialogProps {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Rejects with why the page was not created; the dialog stays open, shows it, and closes once it resolves. */
  onCreatePage?: (data: CreatePageData) => void | Promise<void>;
  site?: string; // Site identifier for pathname validation
  /** The branch's answer for `site`; until it arrives the startup languages stand in. */
  siteConfig?: SitesConfig['sites'][string];
  /** Creates a page in the site's external documentation folder: always MDX, so no page type or template is asked. */
  documentation?: boolean;
}

/** The answer of the latest finished pathname check; only 'available' lets the page be created. */
type PathnameCheck = 'available' | 'taken' | 'failed';

/**
 * The path a new page is created at: the typed path, tidied, under the template's `pathPrefix`
 * when it is not already under it. The availability check and the create both use it, so the
 * dialog never checks one path while the page is created at another.
 */
function newPagePath(typed: PathnameValidationResult, pathPrefix: string | undefined): PathnameValidationResult {
  if (!typed.valid || !pathPrefix) return typed;
  const prefix = prefixOf(pathPrefix);
  if (isUnder(typed.value, prefix)) return typed;
  // The prefix comes from the site's config: tidy and check the joined path as a typed one.
  return normalizeAndValidatePathname(`${prefix}${typed.value}`);
}

/** A template's `pathPrefix` as the paths under it start, without the trailing slash: '/blog/' is '/blog'. */
function prefixOf(pathPrefix: string | undefined): string {
  return pathPrefix?.endsWith('/') ? pathPrefix.slice(0, -1) : (pathPrefix ?? '');
}

/** Under the prefix means the prefix itself or below it: '/blogging' is not under '/blog'. */
function isUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * `path` under the `to` template prefix instead of the `from` one when it is under `from`, as a path
 * made from the title would be: '/blog/hello-2' goes from '/blog/' to '/news/' as '/news/hello-2'.
 * The path is judged tidied, as `newPagePath` judges it: 'blog/hello-2' is under '/blog/' too.
 */
function movePathPrefix(path: string, from: string | undefined, to: string | undefined): string {
  const oldPrefix = prefixOf(from);
  const tidied = normalizeAndValidatePathname(path);
  if (!oldPrefix || !tidied.valid || !isUnder(tidied.value, oldPrefix)) return path;
  return `${prefixOf(to)}${tidied.value.slice(oldPrefix.length)}` || '/';
}

const warnedTemplateComponents = new Set<string>();
function warnUnknownTemplateComponentOnce(key: string, component: string, registered: string[]): void {
  if (warnedTemplateComponents.has(key)) return;
  warnedTemplateComponents.add(key);
  console.warn(
    `[conloca] template '${key}' names component '${component}', which is not in the Puck config — ` +
      `the template is hidden from the create dialog. Registered components: ${registered.join(', ')}`,
  );
}

/**
 * Each opening starts a new form: a draft left with Escape, Cancel or the close button does not come back. The form is
 * made afresh once the dialog has finished closing, so the next opening mounts it closed and its opening animation runs.
 */
export function CreatePageDialog(props: CreatePageDialogProps) {
  const [closings, setClosings] = useState(0);
  return <CreatePageForm key={closings} {...props} onClosed={() => setClosings((count) => count + 1)} />;
}

function CreatePageForm({
  open,
  onOpenChange,
  onCreatePage,
  site = 'default',
  siteConfig,
  documentation = false,
  onClosed,
}: CreatePageDialogProps & { onClosed: () => void }) {
  const config = getUIConfig();
  const templates = config.templates || {};
  // A typo in templates.<key>.component fails silently otherwise: the dialog
  // offers the template, creating from it scaffolds a component Puck cannot
  // render, and nothing names the mistake. Offer only templates whose
  // component is registered, and say which ones were dropped and why.
  // The shared config defaults to `{ components: {} }` until the host installs
  // the real one (a host app may do so asynchronously) — an empty registry means "not
  // installed yet", never "no components", so nothing is filtered against it.
  const { components: registeredComponents } = usePuckConfig();
  const configReady = Object.keys(registeredComponents).length > 0;
  const templateEntries = Object.entries(templates).filter(([key, template]) => {
    if (!configReady || template.component in registeredComponents) return true;
    warnUnknownTemplateComponentOnce(key, template.component, Object.keys(registeredComponents));
    return false;
  });
  const configuredLocales = siteConfig?.locales ?? config.locales?.list ?? ['en'];
  const defaultLocale = (siteConfig ?? config.locales)?.defaultLocale ?? configuredLocales[0] ?? 'en';

  const [title, setTitle] = useState('');
  const titleRef = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState('');
  // Whether the author typed the path: it is theirs then, and a later title or template change must
  // not replace it. Clearing the field hands the path back to the title.
  const pathTyped = useRef(false);
  const [template, setTemplate] = useState<string>('blank');
  // Only an explicit choice is held, so a late answer moves an untouched default and never a valid choice.
  const [chosenLocale, setChosenLocale] = useState<string>();
  const locale = chosenLocale && configuredLocales.includes(chosenLocale) ? chosenLocale : defaultLocale;
  const [format, setFormat] = useState<'' | 'puck' | 'mdx'>(documentation ? 'mdx' : '');
  const formatLabelId = useId();
  const formatErrorId = useId();
  // Only collected/shown for MDX pages. Optional — leaving it empty is
  // valid; renderers that surface a description use it when present.
  const [description, setDescription] = useState('');
  useUnsavedWork(open && [title, path, description].some((text) => text !== ''), true);

  const [pathnameCheck, setPathnameCheck] = useState<PathnameCheck>('available');
  const [pathnameLoading, setPathnameLoading] = useState(false);
  const [showLoadingText, setShowLoadingText] = useState(false);
  const [pathShapeError, setPathShapeError] = useState<string | null>(null);
  // Bumped by "Try again" to repeat a failed check for the same path.
  const [pathnameRetries, setPathnameRetries] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createFailure, setCreateFailure] = useState<string | null>(null);

  // Only a visual page takes a template, so only its path takes the template's prefix.
  const pathPrefix = format === 'puck' ? templates[template]?.pathPrefix : undefined;
  const typedPath = normalizeAndValidatePathname(path);
  const { valid: newPathValid, value: newPathValue, message: newPathMessage } = newPagePath(typedPath, pathPrefix);

  // Create pressed while the path is checked: the draft it was pressed for, sent once that path proves free.
  const [pendingDraft, setPendingDraft] = useState<string | null>(null);
  const draft = JSON.stringify([site, title, path, newPathValue, locale, format, template]);
  const busy = creating || pendingDraft !== null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: A "Try again" click is the event; it repeats the check for the same path.
  useLayoutEffect(() => {
    if (!path) {
      setPathnameCheck('available');
      setPathnameLoading(false);
      setShowLoadingText(false);
      setPathShapeError(null);
      return;
    }

    // Run shape validation before hitting the network. If the shape is
    // invalid, surface the error inline and skip the availability check —
    // the backend would reject it anyway with the same reason.
    if (!newPathValid) {
      setPathShapeError(newPathMessage ?? 'Invalid path');
      setPathnameCheck('available');
      setPathnameLoading(false);
      setShowLoadingText(false);
      return;
    }
    setPathShapeError(null);

    // A newer path or locale supersedes this check: its late answer and its
    // loading text must not overwrite the newer check's, whichever comes first.
    let superseded = false;

    // The last answer was for another path or locale: from now on, not only
    // once the debounced request below goes out, a pressed Create waits for
    // this check's answer.
    setPathnameLoading(true);

    // Add a small debounce to avoid rapid consecutive requests
    const timeoutId = setTimeout(async () => {
      // Show loading text after 500ms delay
      const loadingTextTimeout = setTimeout(() => {
        if (!superseded) setShowLoadingText(true);
      }, 500);

      try {
        // Ask the installed content client, never a hardcoded route: hosts
        // that install their own client do not serve the local API paths.
        const available = await getContentAPIClient().isPathnameAvailable(site, newPathValue, undefined, locale);
        if (!superseded) setPathnameCheck(available ? 'available' : 'taken');
      } catch (error) {
        console.error('Failed to check pathname availability:', error);
        // A failed check says nothing about the path, so it must not let the
        // page be created: the path may already belong to another page.
        if (!superseded) setPathnameCheck('failed');
      } finally {
        clearTimeout(loadingTextTimeout);
        if (!superseded) {
          setPathnameLoading(false);
          setShowLoadingText(false);
        }
      }
    }, 100); // 100ms debounce

    return () => {
      superseded = true;
      clearTimeout(timeoutId);
    };
  }, [path, newPathValid, newPathValue, newPathMessage, site, locale, pathnameRetries]);

  // Auto-generate path from title, including template prefix if applicable,
  // until the author types a path of their own.
  useEffect(() => {
    if (pathTyped.current) return;
    const slug = slugify(title);
    if (!slug) {
      setPath('');
      return;
    }

    setPath(`${prefixOf(pathPrefix)}/${slug}`);
  }, [title, pathPrefix]);

  // Template change handler - path update handled by useEffect above, until the author types a
  // path: a typed one under the old template's prefix moves to the new one's.
  const handleTemplateChange = (newTemplate: string) => {
    if (pathTyped.current) setPath(movePathPrefix(path, pathPrefix, templates[newTemplate]?.pathPrefix));
    setTemplate(newTemplate);
  };

  // Only a visual page takes the template's prefix, so a typed path under it moves off it as on a change to Blank.
  const handleFormatChange = (next: CreatePageData['format']) => {
    const nextPrefix = next === 'puck' ? templates[template]?.pathPrefix : undefined;
    if (pathTyped.current) setPath(movePathPrefix(path, pathPrefix, nextPrefix));
    setFormat(next);
  };

  const createPage = async () => {
    if (!format) return;
    setCreating(true);
    try {
      await onCreatePage?.({
        title,
        path: newPathValue,
        locale,
        ...(format === 'puck'
          ? { format, template }
          : { format, mdxPageSource: documentation ? 'external' : 'native', ...(description ? { description } : {}) }),
      });
      onOpenChange?.(false);
    } catch (error) {
      setCreateFailure(error instanceof Error ? error.message : 'Failed to create page. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!format || creating) return;
    // Submit the path that was checked: tidied (missing leading slash,
    // doubled slashes, trailing slash) and under the template's prefix.
    if (!newPathValid) {
      setPathShapeError(newPathMessage ?? 'Invalid path');
      return;
    }
    setCreateFailure(null);
    if (pathnameLoading) setPendingDraft(draft);
    else void createPage();
  };

  // A changed draft drops the pending create; so does an answer other than 'available', which the dialog shows.
  useLayoutEffect(() => {
    if (pendingDraft === null || (pendingDraft === draft && pathnameLoading)) return;
    setPendingDraft(null);
    if (pendingDraft === draft && pathnameCheck === 'available') void createPage();
  });

  const close = () => {
    setPendingDraft(null);
    setCreateFailure(null);
    onOpenChange?.(false);
  };

  const pathError = Boolean(pathShapeError || (pathnameCheck === 'taken' && path));
  // A title such as 'Фото' makes no path, so the field stays empty until the author types one.
  const titleMakesNoPath = title.trim() !== '' && !slugify(title);
  // Focus starts in Title, below the page type: say why Create stays disabled once the author has typed one.
  const formatMissing = !format && title !== '';

  return (
    <WindowRoot
      open={open}
      // The create's answer belongs to this dialog: it shows here, so the dialog stays until it arrives.
      pending={creating}
      // Asked to close, the dialog makes no page of a Create still waiting for the path check.
      onAsk={() => setPendingDraft(null)}
      onClose={close}
      onClosed={onClosed}
    >
      <Dialog.Content size="md" initialFocus={titleRef} data-testid="create-page-dialog">
        <Dialog.Header title={documentation ? 'New documentation page' : 'Create New Page'} closeDisabled={creating} />
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
          {/* The bottom padding is the last field's focus outline (2px, 2px out), which the scrolling body would clip. */}
          <Dialog.Body className="space-y-4 pb-1">
            {!documentation && (
              <div className="flex flex-col gap-[6px]">
                <span id={formatLabelId} className="text-sm font-medium text-foreground">
                  Page type (required)
                </span>
                <RadioGroup
                  aria-labelledby={formatLabelId}
                  aria-describedby={formatMissing ? formatErrorId : undefined}
                  aria-invalid={formatMissing || undefined}
                  name="format"
                  value={format}
                  required
                  onValueChange={(value) => handleFormatChange(value === 'mdx' ? 'mdx' : 'puck')}
                >
                  <ChoiceRow
                    value="puck"
                    title="Visual page (Puck)"
                    meta="Drag-and-drop blocks on a canvas."
                    data-testid="page-format-puck"
                  />
                  <ChoiceRow
                    value="mdx"
                    title="Document page (MDX)"
                    meta="Markdown and components registered by this site."
                    data-testid="page-format-mdx"
                  />
                </RadioGroup>
                {formatMissing && (
                  <p id={formatErrorId} role="alert" className="text-sm text-red-04 dark:text-red-08">
                    Choose a page type
                  </p>
                )}
              </div>
            )}

            <div>
              <label htmlFor="title" className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
                Title
              </label>
              <Input
                ref={titleRef}
                id="title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.currentTarget.value)}
                required
                data-testid="page-title-input"
              />
            </div>

            {format === 'mdx' && (
              <div>
                <label htmlFor="description" className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
                  Description <span className="text-grey-04 dark:text-grey-07 font-normal">(optional)</span>
                </label>
                <Input
                  id="description"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.currentTarget.value)}
                  data-testid="page-description-input"
                />
                <p className="text-xs text-grey-04 dark:text-grey-07 mt-1">
                  Shown in search results and at the top of the page. You can edit it later in the frontmatter.
                </p>
              </div>
            )}

            <div>
              <label htmlFor="path" className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
                URL Path
              </label>
              <div className="relative">
                <Input
                  id="path"
                  type="text"
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value);
                    pathTyped.current = e.target.value !== '';
                  }}
                  aria-invalid={pathError}
                  required
                  data-testid="page-path-input"
                />
                {pathError && (
                  <div className="absolute right-2 top-1/2 -translate-y-1/2">
                    <Alert01Icon className="h-5 w-5 text-red-04 dark:text-red-08" />
                  </div>
                )}
              </div>
              {newPathValid && newPathValue !== typedPath.value && (
                <p className="text-sm text-grey-04 dark:text-grey-07 mt-1">
                  The page will be created at {newPathValue}
                </p>
              )}
              <div className="h-5 mt-1">
                {pathShapeError && <p className="text-sm text-red-04 dark:text-red-08">{pathShapeError}</p>}
                {!pathShapeError && pathnameCheck === 'taken' && path && (
                  <p className="text-sm text-red-04 dark:text-red-08">This pathname is already in use</p>
                )}
                {/* Hidden while a newer check runs: that check will replace the failure. */}
                {!pathShapeError && pathnameCheck === 'failed' && !pathnameLoading && path && (
                  <p className="text-sm text-red-04 dark:text-red-08">
                    Could not check if this path is free.{' '}
                    <button
                      type="button"
                      className="font-medium underline cursor-pointer"
                      onClick={() => setPathnameRetries((retries) => retries + 1)}
                    >
                      Try again
                    </button>
                  </p>
                )}
                {!pathShapeError && pathnameLoading && showLoadingText && path && (
                  <p className="text-sm text-grey-04 dark:text-grey-07">Checking availability...</p>
                )}
                {!path && titleMakesNoPath && (
                  <p className="text-sm text-grey-04 dark:text-grey-07">
                    Type a path: the title has no letters a–z or digits.
                  </p>
                )}
              </div>
            </div>

            {format === 'puck' && (
              <div>
                <label htmlFor="template" className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
                  Template
                </label>
                <Select id="template" value={template} onChange={(e) => handleTemplateChange(e.target.value)}>
                  <option value="blank">Blank</option>
                  {templateEntries.map(([key, templateConfig]) => (
                    <option key={key} value={key}>
                      {templateConfig.label}
                      {templateConfig.description ? ` - ${templateConfig.description}` : ''}
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {configuredLocales.length > 1 && (
              <div>
                <label htmlFor="locale" className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
                  Primary Locale
                </label>
                <Select id="locale" value={locale} onChange={(e) => setChosenLocale(e.target.value)}>
                  {configuredLocales.map((code) => (
                    <option key={code} value={code}>
                      {localeLabel(code)}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            {createFailure && (
              <Banner variant="danger" layout="inline">
                {createFailure}
              </Banner>
            )}
          </Dialog.Body>
          <Dialog.Footer>
            <Button variant="ghost" onClick={close} disabled={creating}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={
                Boolean(pathShapeError) ||
                (pathnameCheck !== 'available' && !pathnameLoading) ||
                !format ||
                !title ||
                !path ||
                busy
              }
              focusableWhenDisabled={busy}
              data-testid="create-page-submit"
            >
              {busy ? 'Creating...' : 'Create'}
            </Button>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </WindowRoot>
  );
}
