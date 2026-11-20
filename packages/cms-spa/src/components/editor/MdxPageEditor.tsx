import {
  getContentAPIClient,
  StaleWriteError,
  type UpdateResult,
  useLocalizedContent,
  useSitesConfig,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import cn from 'clsx';
import { ExternalLink, Settings } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { notifyEditorDirtyChanged, registerEditorFlushHandler } from '../../editor-flush.js';
import { useSiteBaseUrl } from '../../hooks/index.js';
import { useErrorModal } from '../../hooks/useErrorModal.js';
import { useTheme } from '../../hooks/useTheme.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import { useDocChannel } from '../../live/doc-channel.js';
import { hasHeldWork, markdownLivePlugin } from '../../live/markdown-live-plugin.js';
import { useLiveDoc, useLiveStatus, usePresencePeers } from '../../live/use-live.js';
import type { PageMetadata } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { buildMetadataUpdate, extractPageMetadata, pageSettingsSaveError } from '../../utils/pageMetadata.js';
import { DraftNoticeStrip } from '../conflicts/EditorNoticeStrip.js';
import { PageDraftMenu } from '../conflicts/PageDraftMenu.js';
import { PeerAvatars } from '../conflicts/PeerAvatars.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { ConflictDialog } from '../dialogs/ConflictDialog.js';
import { ErrorModal } from '../dialogs/ErrorModal.js';
import { PageMetadataDialog } from '../dialogs/PageMetadataDialog.js';
import { UnsavedChangesDialog } from '../dialogs/UnsavedChangesDialog.js';
import { shouldBlockLeave } from '../dialogs/unsaved-guard.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';
import { DocsPreviewButton } from './DocsPreviewButton.js';
import { JsxPropsPanel } from './JsxPropsPanel.js';
import { LocaleSelector } from './LocaleSelector.js';
import { useLivePageSettings } from './use-live-page-settings.js';

type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';
type PersistStatus = 'saved' | 'conflict' | 'error';

function firstLoadFailureMessage(error: Error | null, isPaused: boolean): string {
  if (error?.message) return error.message;
  return isPaused ? 'Reconnect to load this page version.' : 'Not found';
}

/**
 * Page editor for kind:'page' + type:'mdx' entries.
 *
 * Inline page layout. Routed via /pages/:id which lives outside CMSLayout,
 * so the editor occupies the full viewport. The sister flow for fragments
 * lives in FragmentEditor.tsx — same shape, different back target and
 * filePath label. Inside a parent frame with a doc channel the body is
 * co-edited live and there is nothing to save.
 */
export function MdxPageEditor({
  initialLocale = 'en',
  existingLocales = [],
}: {
  initialLocale?: string;
  existingLocales?: readonly string[];
} = {}) {
  // Each mode renders its own leave dialog in its loading, failed and ready screens: a locale switch reopens, and the
  // old doc may still owe work.
  return useDocChannel() ? (
    <LiveMdxPageEditor initialLocale={initialLocale} existingLocales={existingLocales} />
  ) : (
    <SavedMdxPageEditor initialLocale={initialLocale} existingLocales={existingLocales} />
  );
}

const LIVE_PATHNAME_NOTE = "The URL path can't be changed while the page is edited live.";

/** Outlines each top-level block a teammate has selected, with their name, in this editor's content root. */
export function usePeerBlockOutlines(docKey: string, root: HTMLElement | null): void {
  const peers = usePresencePeers(docKey);
  useEffect(() => {
    if (!root) return undefined;
    const marked = new Set<HTMLElement>();
    const clear = () => {
      for (const element of marked) {
        element.style.outline = '';
        delete element.dataset.peerName;
      }
      marked.clear();
    };
    const apply = () => {
      clear();
      for (const peer of peers) {
        const index = /^block:(\d+)$/.exec(peer.selection.blockId ?? '')?.[1];
        const element = index === undefined ? null : root.children.item(Number(index));
        if (!(element instanceof HTMLElement)) continue;
        element.style.outline = '2px solid var(--color-azure-04, #2563eb)';
        element.dataset.peerName = peer.user.name;
        marked.add(element);
      }
    };
    apply();
    // A remote apply rebuilds the blocks; outline the new ones.
    const observer = new MutationObserver(apply);
    observer.observe(root, { childList: true });
    return () => {
      observer.disconnect();
      clear();
    };
  }, [peers, root]);
}

/** Keeps a live translation mounted until its unsynced work is kept or the author confirms leaving. */
function useLiveLocaleNavigation(initialLocale: string) {
  const [currentLocale, setCurrentLocale] = useState<string>(initialLocale);
  const status = useLiveStatus();
  const blocker = useUnsavedChangesGuard(false, true);
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(null);
  const handleLocaleChange = (locale: string) => {
    if (locale === currentLocale) return;
    if (shouldBlockLeave(status, false, true)) setPendingLocaleSwitch(locale);
    else setCurrentLocale(locale);
  };
  const continueNavigation = () => {
    setPendingLocaleSwitch(null);
    if (blocker.state === 'blocked') blocker.proceed();
    else if (pendingLocaleSwitch !== null) setCurrentLocale(pendingLocaleSwitch);
  };
  const leaveDialog = (pendingLocaleSwitch !== null || blocker.state === 'blocked') && (
    <UnsavedChangesDialog
      live
      onSave={continueNavigation}
      onDiscard={continueNavigation}
      onCancel={() => {
        setPendingLocaleSwitch(null);
        blocker.reset?.();
      }}
    />
  );
  return { currentLocale, handleLocaleChange, leaveDialog };
}

/**
 * The co-editing branch: the body is bound to the page's shared doc. Page settings are the page's own, not in that doc
 * (it holds the body only), and are read and written as on a live Puck page.
 */
function LiveMdxPageEditor({
  initialLocale,
  existingLocales,
}: {
  initialLocale: string;
  existingLocales: readonly string[];
}) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { currentLocale, handleLocaleChange, leaveDialog } = useLiveLocaleNavigation(initialLocale);
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  const { data: sitesConfig } = useSitesConfig();
  const availableLocales = Array.from(new Set([...(sitesConfig?.globalLocales || ['en']), ...existingLocales]));
  // The page as stored: its identity (pathname, collection) and its settings; its body comes from the shared doc.
  const { data: loadedContent } = useLocalizedContent(id || '', currentLocale);
  const liveDoc = useLiveDoc(id ? { kind: 'mdx', id, locale: currentLocale } : null);
  const live = liveDoc.state === 'ready' ? liveDoc.live : undefined;
  const liveSettings = useLivePageSettings(id || '', currentLocale);
  const channel = useDocChannel();
  const docKey = live?.docKey ?? '';
  const [editorRoot, setEditorRoot] = useState<HTMLElement | null>(null);
  usePeerBlockOutlines(docKey, editorRoot);
  const { buildUrl } = useSiteBaseUrl();
  const publishedPathname = loadedContent?.localized?.pathname;
  const pagePathname = publishedPathname || id || 'page';

  const bound = useMemo(() => {
    if (!live) return null;
    const text = live.doc.getText('body');
    const plugin = markdownLivePlugin({
      text,
      undoScope: [text],
      onSelectionBlock: (block) => channel?.setSelection(live.docKey, block === null ? null : `block:${block}`),
      onRootElement: setEditorRoot,
      held: channel
        ? {
            notice: () => (live.held ? channel.held() : null),
            content: () => channel.heldContent(live.docKey)?.mdx ?? '',
            subscribe: (onChange) => channel.on('status', onChange),
          }
        : undefined,
    });
    return { value: text.toJSON(), plugins: [plugin] };
  }, [live, channel]);

  const pageMetadata = useMemo(
    () => (loadedContent?.localized ? extractPageMetadata(loadedContent) : null),
    [loadedContent],
  );

  useEffect(() => {
    const prev = document.title;
    document.title = `Edit: ${pagePathname} · Conloca CMS`;
    return () => {
      document.title = prev;
    };
  }, [pagePathname]);

  if (liveDoc.state === 'failed') {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-page gap-4">
        <div className="text-red-04 dark:text-red-08">Failed to load page: {liveDoc.message}</div>
        <button
          type="button"
          onClick={() => navigate('/pages')}
          className="px-4 py-2 bg-azure-04 text-white rounded-md hover:bg-azure-03 transition-colors"
        >
          Back to Pages
        </button>
        {leaveDialog}
      </div>
    );
  }

  if (!live || !bound) {
    return (
      <div className="flex items-center justify-center h-full bg-page">
        <div className="flex items-center gap-3 text-muted">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-azure-04" />
          <span>Loading page…</span>
        </div>
        {leaveDialog}
      </div>
    );
  }

  const draftPage = draftToolsPage(id, currentLocale);
  return (
    <div className="h-full flex flex-col bg-page">
      <header className="flex items-center justify-between gap-4 px-4 py-2 border-b border-line bg-overlay shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/pages')}
            aria-label="Back to pages"
            className="p-2 rounded text-muted hover:bg-hover"
          >
            ←
          </button>
          <h1 className="text-base font-medium text-foreground truncate">Edit: {pagePathname}</h1>
        </div>
        <div className="flex items-center gap-2">
          <PeerAvatars live={live} />
          <LocaleSelector
            currentLocale={currentLocale}
            availableLocales={availableLocales}
            onChange={handleLocaleChange}
          />
          <DocsPreviewButton />
          {publishedPathname && (
            <a
              href={buildUrl(publishedPathname)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open published page in a new tab"
              title="Open published page"
              className="p-2 rounded text-muted hover:bg-hover"
            >
              <ExternalLink size={16} aria-hidden />
            </a>
          )}
          <button
            type="button"
            onClick={() => liveSettings.openLatest(() => setMetadataDialogOpen(true))}
            aria-label="Page settings"
            title="Page settings"
            className="p-2 rounded text-muted hover:bg-hover"
            data-testid="mdx-page-settings"
          >
            <Settings size={16} aria-hidden />
          </button>
          {draftPage && <PageDraftMenu page={draftPage} label={pageMetadata?.title || pagePathname} />}
        </div>
      </header>
      <DraftNoticeStrip id={id} locale={currentLocale} docKey={live.docKey} />
      <div className="flex-1 overflow-hidden flex flex-row min-h-0">
        <div
          className={cn('flex-1 min-w-0 overflow-hidden conloca-mdx-editor-surround', {
            dark: resolvedTheme === 'dark',
          })}
          data-theme={resolvedTheme}
        >
          <CMSMDXEditor
            key={live.docKey}
            value={bound.value}
            previewRouteUrl={publishedPathname || undefined}
            // The live plugin writes every change; there is nothing to save.
            onChange={() => {}}
            extraPlugins={bound.plugins}
            className={resolvedTheme === 'dark' ? 'dark-theme' : undefined}
            autoFocus
            placeholder="Start writing your page…"
          />
        </div>
        <JsxPropsPanel />
      </div>
      {pageMetadata && (
        <PageMetadataDialog
          open={metadataDialogOpen}
          onOpenChange={setMetadataDialogOpen}
          page={pageMetadata}
          etag={loadedContent?.localized?.etag}
          onSave={async (metadata, formEtag) => {
            await liveSettings.save(metadata, formEtag ?? loadedContent?.localized?.etag ?? '');
          }}
          pathnameNote={LIVE_PATHNAME_NOTE}
          live
        />
      )}
      {leaveDialog}
    </div>
  );
}

const SAVE_BUTTON_LABELS = {
  idle: 'Save',
  saving: 'Saving…',
  saved: '✓ Saved',
  error: 'Retry save',
  conflict: 'Conflict',
} satisfies Record<SaveState, string>;

interface SavedMdxPageToolbarProps {
  id: string | undefined;
  currentLocale: string;
  availableLocales: string[];
  localeLoading: boolean;
  publishedPathname: string | undefined;
  pagePathname: string;
  pageMetadata: PageMetadata | null;
  saveState: SaveState;
  isDirty: boolean;
  hideSave: boolean;
  onCancel: () => void;
  onLocaleChange: (locale: string) => void;
  onOpenMetadata: () => void;
  onSave: () => void;
}

function SavedMdxPageToolbar({
  id,
  currentLocale,
  availableLocales,
  localeLoading,
  publishedPathname,
  pagePathname,
  pageMetadata,
  saveState,
  isDirty,
  hideSave,
  onCancel,
  onLocaleChange,
  onOpenMetadata,
  onSave,
}: SavedMdxPageToolbarProps) {
  const { buildUrl } = useSiteBaseUrl();
  const draftPage = draftToolsPage(id, currentLocale);
  return (
    <header className="flex items-center justify-between gap-4 px-4 py-2 border-b border-line bg-overlay shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onCancel}
          aria-label="Back to pages"
          className="p-2 rounded text-muted hover:bg-hover"
        >
          ←
        </button>
        <h1 className="text-base font-medium text-foreground truncate">Edit: {pagePathname}</h1>
      </div>
      <div className="flex items-center gap-2">
        <LocaleSelector
          currentLocale={currentLocale}
          availableLocales={availableLocales}
          onChange={onLocaleChange}
          disabled={localeLoading}
        />
        <DocsPreviewButton />
        {publishedPathname && (
          <a
            // Resolve against the site (siteBaseUrl), not
            // the editor origin — the same rule Puck's preview links follow.
            // A bare relative pathname here would open the page on the
            // editor's own origin instead of the site.
            href={buildUrl(publishedPathname)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open published page in a new tab"
            title="Open published page"
            className="p-2 rounded text-muted hover:bg-hover"
          >
            <ExternalLink size={16} aria-hidden />
          </a>
        )}
        <button
          type="button"
          onClick={() => onOpenMetadata()}
          aria-label="Page settings"
          title="Page settings"
          className="p-2 rounded text-muted hover:bg-hover"
          data-testid="mdx-page-settings"
          disabled={localeLoading}
        >
          <Settings size={16} aria-hidden />
        </button>
        {draftPage && <PageDraftMenu page={draftPage} label={pageMetadata?.title || pagePathname} />}
        <button
          type="button"
          onClick={onCancel}
          disabled={saveState === 'saving'}
          className="px-3 py-1.5 text-sm border border-line rounded text-foreground hover:bg-hover disabled:opacity-50"
        >
          Cancel
        </button>
        {!hideSave && (
          <button
            type="button"
            onClick={onSave}
            disabled={localeLoading || saveState === 'saving' || (!isDirty && saveState === 'idle')}
            className="px-3 py-1.5 text-sm bg-accent text-accent-foreground rounded hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {SAVE_BUTTON_LABELS[saveState]}
          </button>
        )}
      </div>
    </header>
  );
}

interface SavedMdxPageLoadStateProps {
  children: ReactNode;
  isContentLoaded: boolean;
  hasLoadedContent: boolean;
  isLoading: boolean;
  error: Error | null;
  isPaused: boolean;
  onBack: () => void;
}

function SavedMdxPageLoadState({
  children,
  isContentLoaded,
  hasLoadedContent,
  isLoading,
  error,
  isPaused,
  onBack,
}: SavedMdxPageLoadStateProps) {
  // The failure branch must come BEFORE the loading splash: a failed load
  // never produces content, so a splash-first ordering spins forever and the
  // user gets no error and no way back. `getLocalized` resolves null (no
  // error) for a missing entry, so a SETTLED query with nothing loaded is a
  // failure too, not "loading". FragmentEditor and PageEditorWrapper were
  // both corrected this way (see test/editor-load-failure.test.tsx); this
  // editor was missed, which is the second reason an unopenable page here
  // showed an eternal spinner instead of an error.
  //
  // `!isContentLoaded` scopes this to the FIRST load. After a locale switch
  // to an untranslated locale the query also settles null, and that is not a
  // failure — `switchLocale` deliberately clears the buffer so the user can
  // author the new locale in place.
  if (!isContentLoaded && (error || !isLoading) && !hasLoadedContent) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-page gap-4">
        <div className="text-red-04 dark:text-red-08">
          Failed to load page: {firstLoadFailureMessage(error, isPaused)}
        </div>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 bg-azure-04 text-white rounded-md hover:bg-azure-03 transition-colors"
        >
          Back to Pages
        </button>
      </div>
    );
  }

  // Render the loading splash until we have the initial markdown — MDXEditorLib
  // only reads `markdown` once on mount, so we can't safely render the editor
  // with a placeholder empty string and update it later.
  if (isLoading || !isContentLoaded) {
    return (
      <div className="flex items-center justify-center h-full bg-page">
        <div className="flex items-center gap-3 text-muted">
          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-azure-04" />
          <span>Loading page…</span>
        </div>
      </div>
    );
  }

  return children;
}

function SavedMdxPageEditor({
  initialLocale,
  existingLocales,
}: {
  initialLocale: string;
  existingLocales: readonly string[];
}) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const updateContent = useUpdateLocalized();
  const { resolvedTheme } = useTheme();

  const [currentLocale, setCurrentLocale] = useState<string>(initialLocale);
  const [currentEtag, setCurrentEtag] = useState<string>('');
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(null);
  const [showLocaleUnsavedDialog, setShowLocaleUnsavedDialog] = useState(false);

  const [conflict, setConflict] = useState<UpdateResult | null>(null);
  const { showError, errorModalProps } = useErrorModal();

  // Live editor content. Hoisted up here (vs. inside the modal) so Cmd+S in
  // BaseMDXEditor and the click-Save button both read the latest value — the
  // ref-only pattern would silently save stale content because BaseMDXEditor's
  // keydown effect closes over the `value` prop.
  const [content, setContent] = useState<string>('');
  const [discardVersion, setDiscardVersion] = useState(0);
  const [localeLoading, setLocaleLoading] = useState(false);
  const [localeLoadError, setLocaleLoadError] = useState<string | null>(null);
  // We can't safely render <CMSMDXEditor value=""> until the loaded content
  // has been written into state — MDXEditorLib only consumes its `markdown`
  // prop on first mount, so a placeholder empty value would never update.
  const [isContentLoaded, setIsContentLoaded] = useState(false);
  // Mirror of the saved-on-disk content, used only as the dirty-check anchor.
  // Force Save persists the current editor content.
  const savedContentRef = useRef<string>('');

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  // Live preview is intentionally omitted for pages: page-level MDX often
  // imports JSX components scoped by the host site's MDX provider, which
  // the in-browser compiler used by the preview pane can't resolve.
  // Fragment-level editing keeps its preview. See ../MDXLivePreview.tsx and
  // FragmentEditor.tsx.

  const { data: sitesConfig } = useSitesConfig();
  // Existing translations remain reachable while configured locales still allow creating a new version.
  const availableLocales = Array.from(new Set([...(sitesConfig?.globalLocales || ['en']), ...existingLocales]));

  const { data: loadedContent, isLoading, error, isPaused } = useLocalizedContent(id || '', currentLocale);

  useEffect(() => {
    // First-load gate: never re-seed from background refetches. TanStack
    // Query emits a new `loadedContent` ref on window-focus refetch, on
    // `useUpdateLocalized.onSuccess` (which calls `setQueryData`), and on
    // any cache invalidation — without this gate, the effect would call
    // `setContent(serverMdx)` and silently overwrite the user's typing.
    // Manual remote-reload remains available via the conflict dialog.
    //
    // The predicate is "the localized payload ARRIVED", not "it carries an
    // etag". An etag is NOT proof of arrival: an index that parses only
    // the first 4 KB of each file defers the etag for anything larger
    // (`parseContentHeader`, `complete: false` → `etag: ''`), so any doc over
    // that window is served with `etag: ''`, and gating on a truthy etag would
    // never open. PageEditorWrapper does not gate on the etag either.
    //
    // Arrival is proven by the payload, not by the envelope around it:
    // `localized` alone is present on a response whose content has not
    // arrived, and opening there seeds an empty buffer that the next save
    // writes over the real document.
    if (!isContentLoaded && loadedContent?.localized?.content) {
      setCurrentEtag(loadedContent.localized.etag);
      const data = loadedContent.localized.content as { mdx?: string } | undefined;
      const mdx = data?.mdx || '';
      savedContentRef.current = mdx;
      setContent(mdx);
      setIsContentLoaded(true);
    }
  }, [loadedContent, isContentLoaded]);

  const isDirty = isContentLoaded && content !== savedContentRef.current;

  const blocker = useUnsavedChangesGuard(isDirty);
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  const navigationAttempt = useRef(0);
  const localeLoadAttempt = useRef(0);
  // Counts the locale reads applied to the editor. A save belongs to the read it started on: switching away and back
  // to the same locale replaces the text and etag, so that save must not set the new read's etag or baseline.
  const appliedLocaleLoads = useRef(0);
  useEffect(() => {
    return () => {
      navigationAttempt.current += 1;
      localeLoadAttempt.current += 1;
    };
  }, []);

  const editorClassName = resolvedTheme === 'dark' ? 'dark-theme' : undefined;
  const publishedPathname = loadedContent?.localized?.pathname;
  const pagePathname = publishedPathname || id || 'page';

  // Snapshot of the page's frontmatter for the metadata dialog. Recomputes
  // whenever the loaded entry changes — including after a successful
  // metadata save, when TanStack Query refetches.
  const pageMetadata = useMemo(
    () => (loadedContent?.localized ? extractPageMetadata(loadedContent) : null),
    [loadedContent],
  );

  useEffect(() => {
    const prev = document.title;
    document.title = `Edit: ${pagePathname} · Conloca CMS`;
    return () => {
      document.title = prev;
    };
  }, [pagePathname]);

  // Auto-fade the "Saved" pill back to idle.
  useEffect(() => {
    if (saveState !== 'saved') return;
    const timer = setTimeout(() => setSaveState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [saveState]);

  const persist = async (newContent: string, forceEtag?: string): Promise<PersistStatus> => {
    if (!id) return 'error';
    setSaveState('saving');
    // A locale switch may land while this save runs; its etag, baseline, conflict and error belong to the locale read
    // it saved, not to the one on screen when it ends, even when that is the same locale read again.
    const startedOnLoad = appliedLocaleLoads.current;
    const switchedAway = () => appliedLocaleLoads.current !== startedOnLoad;
    const reportConflict = (refused: UpdateResult): PersistStatus => {
      if (switchedAway()) {
        showError(`The ${currentLocale} version changed elsewhere, so this save was not applied`);
        setSaveState('idle');
      } else {
        // Don't throw: the conflict dialog handles recovery and the editor stays mounted on the same route. Throwing
        // would also flip saveState to 'error', which fights the conflict pill.
        setConflict(refused);
        setSaveState('conflict');
      }
      return 'conflict';
    };

    try {
      const result = await updateContent.mutateAsync({
        id,
        locale: currentLocale,
        data: { content: { mdx: newContent } },
        etag: forceEtag ?? currentEtag,
      });

      if (result.success && result.etag) {
        if (switchedAway()) {
          setSaveState('idle');
          return 'saved';
        }
        setCurrentEtag(result.etag);
        savedContentRef.current = newContent;
        setSaveState('saved');
        return 'saved';
      }

      if (result.reason === 'stale_write') return reportConflict(result);

      throw new Error(`Save failed: ${result.reason}`);
    } catch (err) {
      if (err instanceof StaleWriteError) {
        return reportConflict({ success: false, reason: 'stale_write', currentEtag: err.currentEtag });
      }
      console.error('Failed to save mdx page:', err);
      showError(switchedAway() ? `Failed to save the ${currentLocale} version` : 'Failed to save page', err);
      setSaveState(switchedAway() ? 'idle' : 'error');
      return 'error';
    }
  };

  const contentRef = useRef(content);
  contentRef.current = content;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const persistRef = useRef(persist);
  // persist is recreated each render; keep the latest for the flush bridge.
  persistRef.current = persist;

  useEffect(() => {
    return registerEditorFlushHandler(
      async () => {
        if (!isDirtyRef.current) return { ok: true };
        const status = await persistRef.current(contentRef.current);
        if (status === 'error' || status === 'conflict') {
          return { ok: false, message: 'Could not save editor changes.' };
        }
        return { ok: true };
      },
      // Keys held for a component body on its way back, and a stale Source fix held to copy, are in no doc: the
      // shell's leave asks for them too.
      { isDirty: () => isDirtyRef.current || hasHeldWork() },
    );
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The dependency change is the event; handlers read current state through refs.
  useEffect(() => {
    notifyEditorDirtyChanged();
  }, [isDirty]);

  const ui = getUIConfig();
  const hideSave = ui.hideEditorSave === true;
  // When `hosted` is set, the host app owns Cmd/Ctrl+S (its window binding
  // fires once the editor leaves the combo alone), so drop the editor-level shortcut
  // there — the visible Save button above stays unless hideEditorSave.
  const bindSaveShortcut = !hideSave && ui.hosted !== true;

  const handleSaveClick = () => {
    void persist(content);
  };

  // Metadata save uses the same etag the body save does — server-side, both
  // save paths reconcile against a single per-locale version, so a successful
  // metadata save bumps the etag we'd hand to the next body save. We don't
  // touch `content`/`savedContentRef` here: this write only updates the
  // YAML head, body is rebuilt from the existing on-disk file.
  const handleSaveMetadata = async (metadata: PageMetadata) => {
    if (!id) return;
    const result = await updateContent.mutateAsync({
      id,
      locale: currentLocale,
      data: buildMetadataUpdate(metadata),
      etag: currentEtag,
    });

    if (result.success && result.etag) {
      setCurrentEtag(result.etag);
    }
    // A failure must throw, like a rejected write does: the dialog then stays
    // open with the author's edits and says what happened.
    if (!result.success) throw pageSettingsSaveError(result);
  };

  const handleCancel = () => {
    if (isDirty) {
      // Trigger the same blocker dialog the navigation guard uses by trying
      // to navigate — useBlocker intercepts and opens the dialog.
      navigate('/pages');
      return;
    }
    navigate('/pages');
  };

  const handleLocaleChange = async (newLocale: string) => {
    if (newLocale === currentLocale || localeLoading) return;
    navigationAttempt.current += 1;
    localeLoadAttempt.current += 1;

    if (isDirty) {
      setPendingLocaleSwitch(newLocale);
      setShowLocaleUnsavedDialog(true);
      return;
    }

    await switchLocale(newLocale);
  };

  const switchLocale = async (newLocale: string) => {
    if (!id) return;
    navigationAttempt.current += 1;
    const attempt = ++localeLoadAttempt.current;
    setLocaleLoading(true);
    setLocaleLoadError(null);

    try {
      const client = getContentAPIClient();
      const newLocaleContent = await client.getLocalized(id, newLocale);
      if (attempt !== localeLoadAttempt.current) return;
      // A save that ended during this read moved the baseline, so the text on screen may be unsaved work again: ask
      // before replacing it.
      if (contentRef.current !== savedContentRef.current) {
        setPendingLocaleSwitch(newLocale);
        setShowLocaleUnsavedDialog(true);
        return;
      }

      if (!newLocaleContent) {
        // Missing locale → clear so the dirty-check doesn't misfire and the
        // unsaved-changes dialog can't write OLD content under the NEW locale.
        setCurrentEtag('');
        savedContentRef.current = '';
        setContent('');
      } else {
        setCurrentEtag(newLocaleContent.localized.etag);
        const newData = newLocaleContent.localized.content as { mdx?: string } | undefined;
        const mdx = newData?.mdx || '';
        savedContentRef.current = mdx;
        setContent(mdx);
      }

      // Count it now: a save finishing before the next render must already see the switch.
      appliedLocaleLoads.current += 1;
      setCurrentLocale(newLocale);
      setPendingLocaleSwitch(null);
    } catch (err) {
      console.error('Failed to switch locale:', err);
      if (attempt === localeLoadAttempt.current) {
        setLocaleLoadError(`Could not load ${newLocale}: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      if (attempt === localeLoadAttempt.current) setLocaleLoading(false);
    }
  };

  const handleLocaleUnsavedSave = async () => {
    if (!pendingLocaleSwitch) return;
    const attempt = ++navigationAttempt.current;
    const status = await persist(content);
    if (attempt !== navigationAttempt.current) return;
    if (status === 'saved') {
      setShowLocaleUnsavedDialog(false);
      await switchLocale(pendingLocaleSwitch);
    } else if (status === 'conflict') {
      // Conflict dialog has opened; back out of the locale-switch flow so
      // the two dialogs don't stack. User resolves the conflict first,
      // then can re-attempt the locale switch.
      setShowLocaleUnsavedDialog(false);
      setPendingLocaleSwitch(null);
    }
  };

  const handleLocaleUnsavedDiscard = async () => {
    if (!pendingLocaleSwitch) return;
    setShowLocaleUnsavedDialog(false);
    // Discard is final now, even when the next translation takes time to load. The host must not save it later.
    setContent(savedContentRef.current);
    // The switch below checks for unsaved work before this render lands.
    contentRef.current = savedContentRef.current;
    setDiscardVersion((version) => version + 1);
    setSaveState('idle');
    await switchLocale(pendingLocaleSwitch);
  };

  const handleLocaleUnsavedCancel = () => {
    navigationAttempt.current += 1;
    localeLoadAttempt.current += 1;
    setShowLocaleUnsavedDialog(false);
    setPendingLocaleSwitch(null);
  };

  return (
    <SavedMdxPageLoadState
      isContentLoaded={isContentLoaded}
      hasLoadedContent={Boolean(loadedContent)}
      isLoading={isLoading}
      error={error}
      isPaused={isPaused}
      onBack={() => navigate('/pages')}
    >
      <div className="h-full flex flex-col bg-page">
        <SavedMdxPageToolbar
          id={id}
          currentLocale={currentLocale}
          availableLocales={availableLocales}
          localeLoading={localeLoading}
          publishedPathname={publishedPathname}
          pagePathname={pagePathname}
          pageMetadata={pageMetadata}
          saveState={saveState}
          isDirty={isDirty}
          hideSave={hideSave}
          onCancel={handleCancel}
          onLocaleChange={handleLocaleChange}
          onOpenMetadata={() => setMetadataDialogOpen(true)}
          onSave={handleSaveClick}
        />
        <DraftNoticeStrip id={id} locale={currentLocale} />
        {localeLoadError && (
          <p role="alert" className="px-4 py-2 text-sm text-red-04 dark:text-red-08">
            {localeLoadError}
          </p>
        )}
        {/* `min-h-0` is required on flex children that themselves overflow —
          without it the editor pane can't shrink past its content height
          and the page-level scrollbar takes over instead of the editor's. */}
        <div className="flex-1 overflow-hidden flex flex-row min-h-0" inert={localeLoading}>
          {/* `conloca-mdx-editor-surround` — paints the area around the
            prose card with the host body bg (set by the
            useInjectHostStyles bridge after auto-discovered host CSS
            loads). Inside this surround, `hostWrapperPlugin` mirrors
            the host's content-root element (eg `<main>`) around the
            contenteditable. Result: when the host paints the wrapper
            (eg a card surface), the wrapper paints; when the host's
            wrapper is transparent (Starlight's `<main>`), the
            surround's body bg shows through. */}
          <div
            className={cn('flex-1 min-w-0 overflow-hidden conloca-mdx-editor-surround', {
              dark: resolvedTheme === 'dark',
            })}
            data-theme={resolvedTheme}
          >
            <CMSMDXEditor
              // Re-mount on locale switch or Discard so the editor re-initializes with
              // the chosen saved markdown — `value` is read once on first
              // mount (the underlying BaseMDXEditor seeds its Lexical state
              // from the initial prop and doesn't reactively swap it).
              key={`${id}-${currentLocale}-${discardVersion}`}
              value={content}
              readOnly={localeLoading}
              // Pull the host's real CSS for this page's published route.
              // The id (`vx-…`) is Conloca's storage key, not a URL — the
              // host renders the page at `loadedContent.localized.pathname`
              // (frontmatter `pathname`), which may differ from the id
              // entirely. Using the id here used to feed the content-wrapper
              // endpoint a 404 URL, making it discover the 404 page's
              // wrapper instead of the real one.
              previewRouteUrl={publishedPathname || undefined}
              onChange={(next, initialNormalize) => {
                setContent(next);
                // First parse pass round-trips the on-disk markdown through the
                // library's mdast→lexical→markdown pipeline (e.g. bullet style
                // and trailing-newline normalization). Treat that as the new
                // saved baseline rather than a user edit, otherwise isDirty
                // flips true the moment the editor mounts.
                if (initialNormalize) {
                  savedContentRef.current = next;
                }
              }}
              onSave={bindSaveShortcut ? persist : undefined}
              className={editorClassName}
              autoFocus
              placeholder="Start writing your page…"
            />
          </div>
          {/* Right-side panel showing prop fields for the currently-selected
            MDX JSX block. Reads from the shared registry that GenericBlock
            publishes to on selection. Renders nothing visible-but-empty
            when no block is selected. */}
          <JsxPropsPanel />
        </div>

        {/* In-app navigation guard (sidebar click, back button, programmatic
          navigate). beforeunload handles reload / tab close inside the hook. */}
        {blocker.state === 'blocked' && !conflict && (
          <UnsavedChangesDialog
            pending={saveState === 'saving'}
            onSave={async () => {
              localeLoadAttempt.current += 1;
              // The invalidated locale request will no longer clear this state.
              setLocaleLoading(false);
              const attempt = ++navigationAttempt.current;
              const destination = blocker.location.key;
              const status = await persist(content);
              const current = blockerRef.current;
              if (
                attempt !== navigationAttempt.current ||
                current.state !== 'blocked' ||
                current.location.key !== destination
              )
                return;
              if (status === 'saved') {
                current.proceed();
              } else if (status === 'conflict') {
                // Conflict dialog took over; release the blocker so it
                // doesn't sit underneath the conflict modal.
                current.reset();
              }
            }}
            onDiscard={() => {
              navigationAttempt.current += 1;
              localeLoadAttempt.current += 1;
              blocker.proceed();
            }}
            onCancel={() => {
              // Staying on this route must not cancel a locale load already confirmed by the author.
              navigationAttempt.current += 1;
              blocker.reset();
            }}
          />
        )}

        {/* Locale-switch dirty dialog (separate flow — the user's still on the
          page after dismissing). */}
        {showLocaleUnsavedDialog && !conflict && (
          <UnsavedChangesDialog
            pending={saveState === 'saving'}
            onSave={handleLocaleUnsavedSave}
            onDiscard={handleLocaleUnsavedDiscard}
            onCancel={handleLocaleUnsavedCancel}
          />
        )}

        {conflict && conflict.reason === 'stale_write' && (
          <ConflictDialog
            conflict={conflict}
            onReload={() => {
              setConflict(null);
              window.location.reload();
            }}
            onForceSave={async (newEtag) => {
              setConflict(null);
              setCurrentEtag(newEtag);
              await persist(content, newEtag);
            }}
            onCancel={() => {
              setConflict(null);
              setSaveState('idle');
            }}
          />
        )}
        {pageMetadata && (
          <PageMetadataDialog
            open={metadataDialogOpen}
            onOpenChange={setMetadataDialogOpen}
            page={pageMetadata}
            onSave={handleSaveMetadata}
          />
        )}

        <ErrorModal {...errorModalProps} title="Save Failed" />
      </div>
    </SavedMdxPageLoadState>
  );
}
