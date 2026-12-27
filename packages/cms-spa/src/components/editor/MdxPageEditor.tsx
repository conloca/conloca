import {
  getContentAPIClient,
  isRetryableReadFailure,
  metaString,
  StaleWriteError,
  type UpdateResult,
  useContentManifest,
  useSitesConfig,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import {
  ArrowLeftIcon,
  Banner,
  Button,
  CopyField,
  EmptyState,
  IconButton,
  Settings01Icon,
  Textarea,
} from '@conloca/ui';
import cn from 'clsx';
import { type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { reportNoPage } from '../../editor-chrome.js';
import { notifyEditorDirtyChanged, registerEditorFlushHandler } from '../../editor-flush.js';
import type { ChromeState } from '../../frame/protocol.js';
import { useSiteBaseUrl } from '../../hooks/index.js';
import { useErrorModal } from '../../hooks/useErrorModal.js';
import { usePagesAutosave } from '../../hooks/usePagesAutosave.js';
import { useTheme } from '../../hooks/useTheme.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import { downloadText } from '../../lib/download-text.js';
import { type FrameLiveDoc, useDocChannel } from '../../live/doc-channel.js';
import { type HeldFragmentEdit, heldFragmentEdit, setHeldFragmentEdit } from '../../live/held-fragment-edits.js';
import { hasHeldWork } from '../../live/held-work.js';
import { useLiveDoc, usePresencePeers } from '../../live/use-live.js';
import type { PageSchemaDescriptor } from '../../page-schemas.js';
import { holdsDrafts, saveDrafts, setSelectedBlock } from '../../selected-block.js';
import type { PageMetadata } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { extractPageMetadata } from '../../utils/pageMetadata.js';
import { isUnanswered, NOT_SAVED_UNANSWERED, SERVER_NOT_ANSWERING } from '../../utils/unanswered-save.js';
import { DraftNoticeStrip } from '../conflicts/EditorNoticeStrip.js';
import { PageDraftMenu } from '../conflicts/PageDraftMenu.js';
import { PeerAvatars, peoplePresent } from '../conflicts/PeerAvatars.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { ConflictDialog, OVERWRITE_KEEPS_LESS } from '../dialogs/ConflictDialog.js';
import { ErrorModal } from '../dialogs/ErrorModal.js';
import { PageMetadataDialog } from '../dialogs/PageMetadataDialog.js';
import { UnsavedChangesDialog } from '../dialogs/UnsavedChangesDialog.js';
import { shouldBlockLeave } from '../dialogs/unsaved-guard.js';
import { useAskBeforeLocaleChange } from '../dialogs/WindowLeaveGuard.js';
import { ClosedPageDraft, useClosedDraft } from './closed-draft.js';
import { DocsPreviewButton } from './DocsPreviewButton.js';
import { HoldPageSkeleton } from './EditorBodySkeleton.js';
import { EditorHeader, PublishedPageLink, SaveButton, SaveStatusSlot } from './EditorHeader.js';
import { editorModules, useEditorModule } from './editor-modules.js';
import { LocaleSelector } from './LocaleSelector.js';
import { loadFailureMessage } from './load-failure-message.js';
import type { Overwrite, StoredText } from './overwrite-clashes.js';
import { PageBodyRetryNotice } from './PageBodyRetryNotice.js';
import { PagePreviewButton } from './PageEditorHeaderActions.js';
import { MDX_PREVIEW_NO_ADDRESS } from './preview-availability.js';
import { ChangedElsewhereNotice, useChangedElsewhere } from './use-changed-elsewhere.js';
import { type HostChromeHandlers, useDraftChromeActions, useHostChrome } from './use-host-chrome.js';
import { useLivePageSettings } from './use-live-page-settings.js';
import { PageBodyVersions, useHoldsDrafts, usePageBody, useReadPageLocale } from './use-page-body.js';
import { usePagePreview } from './usePagePreview.js';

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
  // Try again on a failed open mounts the live editor afresh, which opens the page's doc again in the locale that failed.
  const [retry, setRetry] = useState<{ attempt: number; locale?: string }>({ attempt: 0 });
  // Each mode renders its own leave dialog in its loading, failed and ready screens: a locale switch reopens, and the
  // old doc may still owe work.
  return useDocChannel() ? (
    <LiveMdxPageEditor
      key={retry.attempt}
      initialLocale={retry.locale ?? initialLocale}
      existingLocales={existingLocales}
      onRetry={(locale) => setRetry(({ attempt }) => ({ attempt: attempt + 1, locale }))}
    />
  ) : (
    <SavedMdxPageEditor initialLocale={initialLocale} existingLocales={existingLocales} />
  );
}

const LIVE_PATHNAME_NOTE = "The URL path can't be changed while the page is edited live.";

/** A replaced replica cannot replay an unsent edit onto the replacement. Keep the original available to copy. */
function DocumentRecovery({ entry, docKey, children }: { entry: string; docKey: string; children: ReactNode }) {
  // Null until read. The replaced editor records text still in its typing pause as it closes, which is after this first
  // renders: read in a layout effect, that text is there, and no editor opens here before it is shown.
  const [left, setLeft] = useState<{ held: HeldFragmentEdit | undefined } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per document; a locale switch changes `entry` before its document opens.
  useLayoutEffect(() => setLeft({ held: heldFragmentEdit(entry) }), []);
  if (left === null) return null;
  const { held } = left;
  if (held === undefined) return children;
  const release = () => {
    // A copy can end once its edit was discarded and a newer one is held: it lets go of the edit it copied, or nothing.
    if (heldFragmentEdit(entry) === held) setHeldFragmentEdit(entry, docKey, null, null);
    setLeft({ held: undefined });
  };
  return (
    <div role="alert" className="space-y-3 p-4">
      <p>This document was reopened before your last edit could be saved. Copy the edit before continuing.</p>
      <CopyField value={held.markdown} label="Your unsent edit" copyLabel="Copy changes" onCopied={release} />
      <Button variant="secondary" onClick={release}>
        Discard unsent edit
      </Button>
    </div>
  );
}

/** Outlines each top-level block a teammate has selected, with their name, in this editor's content root. */
export function usePeerBlockOutlines(docKey: string, root: HTMLElement | null): void {
  const peers = usePresencePeers(docKey);
  useEffect(() => {
    if (!root) return undefined;
    const marked = new Set<HTMLElement>();
    const clear = () => {
      for (const element of marked) {
        element.style.outline = '';
        element.style.outlineOffset = '';
        element.style.boxShadow = '';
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
        element.style.outline = '2px solid var(--conloca-ds-overlay-ring)';
        element.style.outlineOffset = '2px';
        element.style.boxShadow = '0 0 0 2px var(--conloca-ds-overlay-ring-halo)';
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

/**
 * The props panel reads a selection shared across editors; a block from another or a disposed editor must not show.
 * Cleared on mount, on unmount and whenever the editor remounts under a new `editorKey`.
 */
function useOwnBlockSelection(editorKey: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear again when the editor remounts under a new key.
  useEffect(() => {
    setSelectedBlock(null);
    return () => setSelectedBlock(null);
  }, [editorKey]);
}

/** Keeps a live translation mounted until its unsynced work is kept or the author confirms leaving. */
function useLiveLocaleNavigation(initialLocale: string) {
  const [currentLocale, setCurrentLocale] = useState<string>(initialLocale);
  const blocker = useUnsavedChangesGuard(false, true);
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(null);
  const handleLocaleChange = (locale: string) => {
    if (locale === currentLocale) return;
    if (shouldBlockLeave(getUIConfig().docChannel?.status() ?? null, false, true)) setPendingLocaleSwitch(locale);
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

interface MdxPageChrome {
  nativeDocument: boolean;
  /** The page's stored data has been read: until then its name and address are not known. */
  loaded: boolean;
  id: string | undefined;
  currentLocale: string;
  availableLocales: string[];
  publishedPathname: string | undefined;
  pagePathname: string;
  pageMetadata: PageMetadata | null;
  peers: ChromeState['peers'];
  save: ChromeState['save'];
  handlers: Required<Pick<HostChromeHandlers, 'locale' | 'pageSettings' | 'exit'>> & Pick<HostChromeHandlers, 'save'>;
}

/** One path segment percent-encoded; encodeURIComponent leaves !'()*~, which a site path does not carry bare either. */
function encodeSegment(part: string): string {
  return encodeURIComponent(part).replace(/[!'()*~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** `pathname` as the shell takes a site path: each segment percent-encoded, as a browser sends it (`/c++` → `/c%2B%2B`). */
function sitePath(pathname: string): string {
  const path = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return path.split('/').map(encodeSegment).join('/');
}

/**
 * With `embeddedChrome`, hands the MDX page's header to the embedding shell's toolbar: what it shows and what its
 * buttons do. Returns the dialogs it opens: Recent versions, and the question before a language change drops typed text.
 */
function useMdxPageChrome({
  nativeDocument,
  loaded,
  id,
  currentLocale,
  availableLocales,
  publishedPathname,
  pagePathname,
  pageMetadata,
  peers,
  save,
  handlers,
}: MdxPageChrome) {
  const preview = usePagePreview(publishedPathname);
  const draftPage = draftToolsPage(id, currentLocale);
  // A locale with no stored version yet (a translation being written) has no name of its own: it takes the page's
  // name from another locale. Until the page's versions are read, the id is all there is to name it by.
  const { takeBody, confirmed, cached } = useContext(PageBodyVersions);
  const titleVersions = useContentManifest(!takeBody && !pageMetadata?.title && !publishedPathname ? (id ?? '') : '');
  const manifest = takeBody ? (confirmed ?? cached) : titleVersions.data;
  const manifestPending = takeBody ? !manifest : titleVersions.isPending;
  const otherName = Object.values(manifest?.locales ?? {})
    .map((version) => metaString(version?.meta.title) || version?.pathname)
    .find(Boolean);
  const name = pageMetadata?.title || publishedPathname || otherName || (manifestPending ? undefined : pagePathname);
  const draftActions = useDraftChromeActions(draftPage, name ?? '');
  const [changeLocale, localeQuestion] = useAskBeforeLocaleChange(handlers.locale);
  // Built only for a shell to read: the standalone header shows all of this itself. Until the page is read and named
  // the shell keeps its places, rather than name the page by its id.
  const embedded = getUIConfig().embeddedChrome === true && loaded && name !== undefined;
  useHostChrome(
    embedded
      ? {
          // The tooltip's address: none yet, never the page's id.
          page: { title: name, path: publishedPathname ?? '', back: 'Back to pages', settings: true },
          save,
          // The shell opens this path on the site it is bound to, itself: never an address the page names.
          preview:
            nativeDocument && publishedPathname
              ? {
                  pending: preview.pending,
                  ...(preview.blockedReason ? { disabledReason: preview.blockedReason } : {}),
                }
              : publishedPathname
                ? { pending: false, path: sitePath(publishedPathname) }
                : { pending: false, path: '', disabledReason: MDX_PREVIEW_NO_ADDRESS },
          locale: { current: currentLocale, available: availableLocales },
          peers,
          drafts: draftPage !== null,
        }
      : null,
    {
      ...handlers,
      ...(nativeDocument && publishedPathname ? { preview: preview.open } : {}),
      locale: (locale) => {
        if (locale !== currentLocale && availableLocales.includes(locale)) changeLocale(locale);
      },
      versions: draftActions.versions,
      discard: draftActions.discard,
    },
  );
  return {
    dialog: (
      <>
        {draftActions.dialog}
        {localeQuestion}
      </>
    ),
    previewButton: nativeDocument ? (
      publishedPathname && (
        <PagePreviewButton
          onPreview={preview.open}
          previewPending={preview.pending}
          previewDisabledReason={preview.blockedReason ?? undefined}
        />
      )
    ) : (
      <DocsPreviewButton />
    ),
  };
}

/**
 * The live MDX page's header: drawn here, or with `embeddedChrome` handed to the embedding shell's toolbar instead.
 */
function LiveMdxPageToolbar({
  nativeDocument,
  loaded,
  id,
  live,
  currentLocale,
  availableLocales,
  publishedPathname,
  pagePathname,
  pageMetadata,
  formattingOpen,
  onFormattingOpenChange,
  onLocaleChange,
  onOpenSettings,
  onBack,
}: {
  loaded: boolean;
  id: string | undefined;
  live: FrameLiveDoc;
  nativeDocument: boolean;
  currentLocale: string;
  availableLocales: string[];
  publishedPathname: string | undefined;
  pagePathname: string;
  pageMetadata: PageMetadata | null;
  formattingOpen: boolean;
  onFormattingOpenChange: (open: boolean) => void;
  onLocaleChange: (locale: string) => void;
  onOpenSettings: () => void;
  onBack: () => void;
}) {
  const { buildUrl } = useSiteBaseUrl();
  const peers = usePresencePeers(live.docKey);
  const { dialog, previewButton } = useMdxPageChrome({
    nativeDocument,
    loaded,
    id,
    currentLocale,
    availableLocales,
    publishedPathname,
    pagePathname,
    pageMetadata,
    peers: peoplePresent(peers, live.user.id).map((peer) => ({ name: peer.user.name })),
    save: null,
    handlers: { locale: onLocaleChange, pageSettings: onOpenSettings, exit: onBack },
  });
  if (getUIConfig().embeddedChrome === true) return dialog;
  const draftPage = draftToolsPage(id, currentLocale);
  return (
    <EditorHeader
      back={<IconButton icon={ArrowLeftIcon} label="Back to pages" tooltipSide="bottom" onClick={onBack} />}
      title={`Edit: ${pagePathname}`}
      formatting={{ open: formattingOpen, onOpenChange: onFormattingOpenChange }}
      actions={
        <>
          <PeerAvatars live={live} />
          <LocaleSelector currentLocale={currentLocale} availableLocales={availableLocales} onChange={onLocaleChange} />
          {previewButton}
          {publishedPathname && <PublishedPageLink href={buildUrl(publishedPathname)} />}
          <IconButton
            icon={Settings01Icon}
            label="Page settings"
            tooltipSide="bottom"
            onClick={onOpenSettings}
            data-testid="mdx-page-settings"
          />
          {draftPage && <PageDraftMenu page={draftPage} label={pageMetadata?.title || pagePathname} inHeader />}
        </>
      }
    />
  );
}

/**
 * The co-editing branch: the body is bound to the page's shared doc. Page settings are the page's own, not in that doc
 * (it holds the body only), and are read and written as on a live Puck page.
 */
function LiveMdxPageEditor({
  initialLocale,
  existingLocales,
  onRetry,
}: {
  initialLocale: string;
  existingLocales: readonly string[];
  onRetry: (locale: string) => void;
}) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { currentLocale, handleLocaleChange, leaveDialog } = useLiveLocaleNavigation(initialLocale);
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  const [formattingOpen, setFormattingOpen] = useState(false);
  const embedded = getUIConfig().embeddedChrome === true;
  const { data: sitesConfig } = useSitesConfig();
  const availableLocales = Array.from(new Set([...(sitesConfig?.globalLocales || ['en']), ...existingLocales]));
  // The page as stored: its identity (pathname, collection); its body comes from the shared doc. `settings` is the
  // version last read, which `data` can lag behind: a save from an older one may have no base on the server.
  const {
    data: loadedContent,
    settings,
    error: bodyError,
    retryableError,
    retry,
    isRetrying,
  } = usePageBody(id || '', currentLocale);
  const { readHint, confirmed } = useContext(PageBodyVersions);
  const versions = confirmed ?? readHint;
  const sourceVersion =
    loadedContent?.localized ??
    versions?.locales[currentLocale] ??
    Object.values(versions?.locales ?? {}).find(Boolean);
  const nativeDocument = sourceVersion?.mdxPageSource === 'native';
  const entryKey = `${id}:${currentLocale}`;
  const liveDoc = useLiveDoc(id ? { kind: 'mdx', id, locale: currentLocale } : null);
  const live = liveDoc.state === 'ready' ? liveDoc.live : undefined;
  const liveSettings = useLivePageSettings(id || '', currentLocale);
  const channel = useDocChannel();
  const docKey = live?.docKey ?? '';
  const [editorRoot, setEditorRoot] = useState<HTMLElement | null>(null);
  useOwnBlockSelection(docKey);
  usePeerBlockOutlines(docKey, editorRoot);
  const publishedPathname = loadedContent?.localized?.pathname;
  const pagePathname = publishedPathname || id || 'page';

  const mdxEditor = useEditorModule(editorModules.mdxEditor());
  const bound = useMemo(() => {
    if (!live || !mdxEditor) return null;
    const text = live.doc.getText('body');
    const plugin = mdxEditor.markdownLivePlugin({
      text,
      undoScope: [text],
      ...(nativeDocument
        ? {
            nativeDocument: true,
            check: (markdown: string) => mdxEditor.checkDocumentSave(markdown)?.message ?? null,
          }
        : {}),
      replaced: () => live.replaced,
      onHeld: (notice, markdown) => {
        // Without a save check, only what a replacement left unsent is offered to copy (see `DocumentRecovery`).
        if (nativeDocument || live.replaced) setHeldFragmentEdit(entryKey, live.docKey, notice, markdown);
      },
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
  }, [live, channel, mdxEditor, nativeDocument, entryKey]);

  const pageMetadata = useMemo(() => (settings ? extractPageMetadata(settings) : null), [settings]);

  useEffect(() => {
    const prev = document.title;
    document.title = `Edit: ${pagePathname} · Conloca CMS`;
    return () => {
      document.title = prev;
    };
  }, [pagePathname]);

  const refused = bodyError && !isRetryableReadFailure(bodyError);
  const failureMessage =
    bodyError && (refused || !versions) ? bodyError.message : liveDoc.state === 'failed' ? liveDoc.message : undefined;
  if (failureMessage !== undefined) {
    return (
      <>
        <MdxPageLoadFailure
          message={failureMessage}
          onRetry={refused ? undefined : () => onRetry(currentLocale)}
          onBack={() => navigate('/pages')}
        />
        {leaveDialog}
      </>
    );
  }

  if (!live || !bound || !mdxEditor || (!versions && loadedContent === undefined && !bodyError)) {
    return (
      <>
        <HoldPageSkeleton header="mdx" page={{ existingLocales, pathname: publishedPathname }} />
        {leaveDialog}
      </>
    );
  }

  return (
    <div className="conloca-editor-route h-full flex flex-col bg-page">
      <LiveMdxPageToolbar
        nativeDocument={nativeDocument}
        // The body comes from the shared doc, which may open before the page's stored data is read.
        loaded={loadedContent !== undefined}
        id={id}
        live={live}
        currentLocale={currentLocale}
        availableLocales={availableLocales}
        publishedPathname={publishedPathname}
        pagePathname={pagePathname}
        pageMetadata={pageMetadata}
        formattingOpen={formattingOpen}
        onFormattingOpenChange={setFormattingOpen}
        onLocaleChange={handleLocaleChange}
        onOpenSettings={() => liveSettings.openLatest(() => setMetadataDialogOpen(true))}
        onBack={() => navigate('/pages')}
      />
      <DraftNoticeStrip id={id} locale={currentLocale} docKey={live.docKey} />
      {/* A `bodyError` that gets here is a passing one on this translation's first read: the toolbar waits for that read. */}
      {(retryableError || bodyError) && <PageBodyRetryNotice retry={retry} isRetrying={isRetrying} />}
      <div className="flex-1 overflow-hidden flex flex-row max-md:flex-col min-h-0">
        <div
          className={cn('flex-1 min-w-0 overflow-hidden conloca-mdx-editor-surround', {
            dark: resolvedTheme === 'dark',
          })}
          data-theme={resolvedTheme}
        >
          <DocumentRecovery key={live.docKey} entry={entryKey} docKey={live.docKey}>
            <mdxEditor.CMSMDXEditor
              nativeDocument={nativeDocument}
              value={bound.value}
              // Embedded, nothing in the frame toggles the formatting row: it is always shown.
              toolbarOpen={embedded || formattingOpen}
              previewRouteUrl={publishedPathname || undefined}
              // The live plugin writes every change; there is nothing to save.
              onChange={() => {}}
              extraPlugins={bound.plugins}
              className={resolvedTheme === 'dark' ? 'dark-theme' : undefined}
              autoFocus
              placeholder="Start writing your page…"
            />
          </DocumentRecovery>
        </div>
        <mdxEditor.JsxPropsPanel />
      </div>
      {pageMetadata && (
        <PageMetadataDialog
          open={metadataDialogOpen}
          onOpenChange={setMetadataDialogOpen}
          page={pageMetadata}
          etag={settings?.localized.etag}
          onSave={async (metadata, formEtag, descriptor) => {
            await liveSettings.save(metadata, formEtag ?? settings?.localized.etag ?? '', descriptor);
          }}
          pathnameNote={LIVE_PATHNAME_NOTE}
          live
        />
      )}
      {leaveDialog}
    </div>
  );
}

interface SavedMdxPageToolbarProps {
  nativeDocument: boolean;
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
  formattingOpen: boolean;
  onFormattingOpenChange: (open: boolean) => void;
  onCancel: () => void;
  onLocaleChange: (locale: string) => void;
  onOpenMetadata: () => void;
  onSave: () => void;
}

function SavedMdxPageToolbar({
  nativeDocument,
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
  formattingOpen,
  onFormattingOpenChange,
  onCancel,
  onLocaleChange,
  onOpenMetadata,
  onSave,
}: SavedMdxPageToolbarProps) {
  const { buildUrl } = useSiteBaseUrl();
  // The toolbar's buttons do what the header's did, and wait like them while a locale loads.
  // Mounted once the page is read.
  const { dialog, previewButton } = useMdxPageChrome({
    nativeDocument,
    loaded: true,
    id,
    currentLocale,
    availableLocales,
    publishedPathname,
    pagePathname,
    pageMetadata,
    peers: [],
    save: hideSave ? null : { state: saveState, dirty: isDirty },
    handlers: {
      locale: onLocaleChange,
      pageSettings: () => {
        if (!localeLoading) onOpenMetadata();
      },
      exit: onCancel,
      ...(hideSave
        ? {}
        : {
            save: () => {
              if (!localeLoading) onSave();
            },
          }),
    },
  });
  if (getUIConfig().embeddedChrome === true) return dialog;
  const draftPage = draftToolsPage(id, currentLocale);
  return (
    <EditorHeader
      back={<IconButton icon={ArrowLeftIcon} label="Back to pages" tooltipSide="bottom" onClick={onCancel} />}
      title={`Edit: ${pagePathname}`}
      saveStatus={!hideSave && <SaveStatusSlot saveState={saveState} />}
      formatting={{ open: formattingOpen, onOpenChange: onFormattingOpenChange }}
      actions={
        <>
          <LocaleSelector
            currentLocale={currentLocale}
            availableLocales={availableLocales}
            onChange={onLocaleChange}
            disabled={localeLoading}
          />
          {previewButton}
          {publishedPathname && <PublishedPageLink href={buildUrl(publishedPathname)} />}
          <IconButton
            icon={Settings01Icon}
            label="Page settings"
            tooltipSide="bottom"
            onClick={() => onOpenMetadata()}
            data-testid="mdx-page-settings"
            disabled={localeLoading}
          />
          {draftPage && <PageDraftMenu page={draftPage} label={pageMetadata?.title || pagePathname} inHeader />}
          <Button variant="secondary" onClick={onCancel} disabled={saveState === 'saving'}>
            Cancel
          </Button>
          {!hideSave && <SaveButton saveState={saveState} isDirty={isDirty} onSave={onSave} disabled={localeLoading} />}
        </>
      }
    />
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
  existingLocales: readonly string[];
}

function SavedMdxPageLoadState({
  children,
  isContentLoaded,
  hasLoadedContent,
  isLoading,
  error,
  isPaused,
  onBack,
  existingLocales,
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
    return <MdxPageLoadFailure message={firstLoadFailureMessage(error, isPaused)} onBack={onBack} />;
  }

  // Render the loading splash until we have the initial markdown — MDXEditorLib
  // only reads `markdown` once on mount, so we can't safely render the editor
  // with a placeholder empty string and update it later.
  if (isLoading || !isContentLoaded) {
    return <HoldPageSkeleton header="mdx" page={{ existingLocales }} />;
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
  const mdxEditor = useEditorModule(editorModules.mdxEditor());
  const updateContent = useUpdateLocalized();
  const { resolvedTheme } = useTheme();

  const [currentLocale, setCurrentLocale] = useState<string>(initialLocale);
  const { save: saveSettings } = useLivePageSettings(id || '', currentLocale);
  // Read by a save that waited for another, before React renders what that one stored.
  const currentEtagRef = useRef('');
  const [nativeDocument, setNativeDocument] = useState(false);
  // Never normalize an invalid source into a different document, or hide its imports from the author.
  const [sourceProblem, setSourceProblem] = useState<string>();
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(null);
  const [showLocaleUnsavedDialog, setShowLocaleUnsavedDialog] = useState(false);

  const [conflict, setConflict] = useState<UpdateResult | null>(null);
  // The text that refused the save; null when it is not known.
  const [theirs, setTheirs] = useState<string | null>(null);
  const { showError, errorModalProps } = useErrorModal();
  // Set while the conflict dialog's overwrite runs: that dialog shows the save's failure itself, so no modal covers it.
  const saveErrorSinkRef = useRef<((message: string, reason?: string) => void) | null>(null);
  const reportSaveError = (message: string, error?: unknown) =>
    saveErrorSinkRef.current
      ? saveErrorSinkRef.current(message, error instanceof Error ? error.message : undefined)
      : showError(message, error);
  const local = usePagesAutosave();

  // Live editor content. Hoisted up here (vs. inside the modal) so Cmd+S in
  // BaseMDXEditor and the click-Save button both read the latest value — the
  // ref-only pattern would silently save stale content because BaseMDXEditor's
  // keydown effect closes over the `value` prop.
  const [content, setContent] = useState<string>('');
  const [discardVersion, setDiscardVersion] = useState(0);
  // Counts the versions put in place of the text on screen.
  const [textVersion, setTextVersion] = useState(0);
  useOwnBlockSelection(`${id}-${currentLocale}-${discardVersion}`);
  const [localeLoading, setLocaleLoading] = useState(false);
  const [localeLoadError, setLocaleLoadError] = useState<string | null>(null);
  // We can't safely render <CMSMDXEditor value=""> until the loaded content
  // has been written into state — MDXEditorLib only consumes its `markdown`
  // prop on first mount, so a placeholder empty value would never update.
  const [isContentLoaded, setIsContentLoaded] = useState(false);
  const contentRef = useRef(content);
  contentRef.current = content;
  // Mirror of the saved-on-disk content, used only as the dirty-check anchor.
  // Force Save persists the current editor content.
  const savedContentRef = useRef<string>('');
  const storedRef = useRef<StoredText>({ mdx: '', shown: '', opened: '' });

  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  const [formattingOpen, setFormattingOpen] = useState(false);
  // Live preview is intentionally omitted for pages: page-level MDX often
  // imports JSX components scoped by the host site's MDX provider, which
  // the in-browser compiler used by the preview pane can't resolve.
  // Fragment-level editing keeps its preview. See ../MDXLivePreview.tsx and
  // FragmentEditor.tsx.

  const { data: sitesConfig } = useSitesConfig();
  // Existing translations remain reachable while configured locales still allow creating a new version.
  const availableLocales = Array.from(new Set([...(sitesConfig?.globalLocales || ['en']), ...existingLocales]));

  const {
    data: loadedContent,
    settings,
    isLoading,
    error,
    isPaused,
    timedOut,
    retry,
    retryableError,
    isRetrying,
    reconciled,
    acknowledgeSettings,
  } = usePageBody(id || '', currentLocale, local);
  const refused = error && !isRetryableReadFailure(error);
  const closed = useClosedDraft(refused ? error : null, retry, isRetrying);
  const holdsTyped = useHoldsDrafts();
  const isDirty = isContentLoaded && (content !== savedContentRef.current || holdsTyped);
  const shownSaveState = isDirty && saveState === 'saved' ? 'idle' : saveState;
  const seenReconciliation = useRef<typeof reconciled>(null);
  const { newer, unseen } = useChangedElsewhere({
    read: settings,
    etag: currentEtagRef.current,
    dirty: isDirty,
    busy: isDirty || saveState === 'saving' || metadataDialogOpen,
  });

  // Before the browser takes the next key, which would otherwise go into the text being replaced.
  useLayoutEffect(() => {
    // A background cache update must not reinitialize the editor. Only the explicit entry reconciliation and, on local
    // files, a newer version may replace the text, and never while the author has unsaved edits in it.
    const newReconciliation = reconciled && reconciled !== seenReconciliation.current;
    seenReconciliation.current = reconciled;
    if (isContentLoaded && !newer && (!newReconciliation || reconciled !== loadedContent || isDirty)) return;
    if (isContentLoaded && newer && holdsDrafts()) return;
    const version = (isContentLoaded && newer) || loadedContent;
    // A large file can have no indexed etag. The localized payload, not its etag, proves arrival.
    if (!version?.localized?.content || !mdxEditor) return;
    const { mdx = '' } = version.localized.content;
    setSourceProblem(
      version.localized.mdxPageSource === 'native' ? mdxEditor.checkDocumentSave(mdx)?.message : undefined,
    );
    // With the same text, as after a change to the front matter alone, the caret and the undo steps stay.
    const stored = storedRef.current;
    if (!isContentLoaded || mdx !== stored.mdx || contentRef.current !== stored.shown) {
      if (isContentLoaded && mdx !== contentRef.current) setTextVersion((count) => count + 1);
      storedRef.current = isContentLoaded ? mdxEditor.storedAfterReload(stored, mdx) : { mdx, shown: mdx, opened: mdx };
      savedContentRef.current = mdx;
      setContent(mdx);
    }
    setNativeDocument(version.localized.mdxPageSource === 'native');
    currentEtagRef.current = version.localized.etag;
    setIsContentLoaded(true);
  }, [loadedContent, isContentLoaded, isDirty, reconciled, mdxEditor, newer]);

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
      appliedLocaleLoads.current += 1;
    };
  }, []);

  const editorClassName = resolvedTheme === 'dark' ? 'dark-theme' : undefined;
  const publishedPathname = settings?.localized.pathname;
  const pagePathname = publishedPathname || id || 'page';

  // Snapshot of the page's frontmatter for the metadata dialog. Recomputes
  // whenever the loaded entry changes — including after a successful
  // metadata save, when TanStack Query refetches.
  const pageMetadata = useMemo(() => (settings ? extractPageMetadata(settings) : null), [settings]);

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

  const saveRefusal = useRef<string | undefined>(undefined);
  const writeContent = async (newContent: string, overwrite?: Overwrite): Promise<PersistStatus> => {
    saveRefusal.current = undefined;
    if (!id || refused || closed || !mdxEditor) return 'error';
    const problem =
      mdxEditor.checkPicturesSave(newContent) ?? (nativeDocument ? mdxEditor.checkDocumentSave(newContent) : undefined);
    if (problem) {
      saveRefusal.current = problem.message;
      reportSaveError(problem.message);
      setSaveState('error');
      return 'error';
    }
    setSaveState('saving');
    // A locale switch may land while this save runs; its etag, baseline, conflict and error belong to the locale read
    // it saved, not to the one on screen when it ends, even when that is the same locale read again.
    const startedOnLoad = appliedLocaleLoads.current;
    const switchedAway = () => appliedLocaleLoads.current !== startedOnLoad;
    const reportConflict = async (conflictResult: UpdateResult): Promise<PersistStatus> => {
      const { currentEtag: etag } = conflictResult;
      const text = await mdxEditor.textStoredUnder(getContentAPIClient(), id, currentLocale, etag);
      if (switchedAway()) {
        showError(`The ${currentLocale} version changed elsewhere, so this save was not applied`);
        setSaveState('idle');
      } else {
        // Don't throw: the conflict dialog handles recovery and the editor stays mounted on the same route. Throwing
        // would also flip saveState to 'error', which fights the conflict pill.
        setTheirs(text);
        setConflict(conflictResult);
        setSaveState('conflict');
      }
      return 'conflict';
    };

    let answered = false;
    try {
      const stored = storedRef.current;
      const mine = mdxEditor.editedMarkdown(stored.mdx, stored.shown, newContent);
      const mdx = overwrite?.mdx ?? mine;
      const result = await updateContent.mutateAsync({
        id,
        locale: currentLocale,
        data: { content: { mdx } },
        etag: overwrite?.etag ?? currentEtagRef.current,
      });
      answered = true;

      if (result.success && result.etag) {
        if (switchedAway()) {
          setSaveState('idle');
          return 'saved';
        }
        // Otherwise text the author has not seen came along: the editor keeps its version until it shows that one.
        if (mdx === mine) currentEtagRef.current = result.etag;
        storedRef.current = { ...stored, mdx: mine, shown: newContent };
        savedContentRef.current = newContent;
        if (contentRef.current === newContent) setSourceProblem(undefined);
        setSaveState('saved');
        return 'saved';
      }

      if (result.reason === 'stale_write') return await reportConflict(result);

      throw new Error(`Save failed: ${result.reason}`);
    } catch (err) {
      if (err instanceof StaleWriteError) {
        return reportConflict({ success: false, reason: 'stale_write', currentEtag: err.currentEtag });
      }
      console.error('Failed to save mdx page:', err);
      if (switchedAway()) reportSaveError(`Failed to save the ${currentLocale} version`, err);
      else if (answered || !local || !isUnanswered(err)) reportSaveError('Failed to save page', err);
      else if (saveErrorSinkRef.current) saveErrorSinkRef.current(SERVER_NOT_ANSWERING);
      else showError(NOT_SAVED_UNANSWERED, err);
      setSaveState(switchedAway() ? 'idle' : 'error');
      return 'error';
    }
  };

  const runningSave = useRef<Promise<PersistStatus> | null>(null);
  /** Saves one at a time: a save made from the version before the one still running would clash with the author's own. */
  const persist = async (newContent: string, overwrite?: Overwrite): Promise<PersistStatus> => {
    while (runningSave.current) {
      // oxlint-disable-next-line no-await-in-loop -- Another waiting save may have started first.
      const status = await runningSave.current;
      if (status !== 'saved') return status;
      if (!overwrite && newContent === savedContentRef.current) return 'saved';
    }
    runningSave.current = writeContent(newContent, overwrite).finally(() => {
      runningSave.current = null;
    });
    return runningSave.current;
  };

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const persistRef = useRef(persist);
  // persist is recreated each render; keep the latest for the flush bridge.
  persistRef.current = persist;
  /** Saves the text as it is now, with what the field the caret is in holds. */
  const save = () => {
    saveDrafts();
    return persistRef.current(contentRef.current);
  };

  useEffect(() => {
    return registerEditorFlushHandler(
      async () => {
        if (!isDirtyRef.current) return { ok: true };
        const status = await persistRef.current(contentRef.current);
        if (status === 'error' || status === 'conflict') {
          return { ok: false, message: saveRefusal.current ?? 'Could not save editor changes.' };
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
  const embedded = ui.embeddedChrome === true;
  const hideSave = ui.hideEditorSave === true;
  // When `hosted` is set, the host app owns Cmd/Ctrl+S (its window binding
  // fires once the editor leaves the combo alone), so drop the editor-level shortcut
  // there — the visible Save button above stays unless hideEditorSave.
  const bindSaveShortcut = !hideSave && ui.hosted !== true;

  const handleSaveClick = () => {
    void save();
  };

  // Metadata save uses the same etag the body save does — server-side, both
  // save paths reconcile against a single per-locale version, so a successful
  // metadata save bumps the etag we'd hand to the next body save. We don't
  // touch `content`/`savedContentRef` here: this write only updates the
  // YAML head, body is rebuilt from the existing on-disk file.
  const handleSaveMetadata = async (
    metadata: PageMetadata,
    formEtag: string | undefined,
    descriptor: PageSchemaDescriptor | null,
  ) => {
    if (!id) return undefined;
    if (formEtag === undefined) throw new Error('Reload page settings before saving.');
    const startedOnLoad = appliedLocaleLoads.current;
    const result = await saveSettings(metadata, formEtag, descriptor);
    if (result.etag !== undefined && startedOnLoad === appliedLocaleLoads.current)
      return acknowledgeSettings(
        currentEtagRef.current,
        formEtag,
        result.etag,
        'updatedContent' in result ? result.updatedContent : undefined,
        (etag) => {
          currentEtagRef.current = etag;
        },
        descriptor,
      );
    return undefined;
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

  const readLocale = useReadPageLocale(id ?? '');
  const switchLocale = async (newLocale: string) => {
    if (!id) return;
    navigationAttempt.current += 1;
    const attempt = ++localeLoadAttempt.current;
    setLocaleLoading(true);
    setLocaleLoadError(null);

    try {
      const newLocaleContent = await readLocale(newLocale);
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
        currentEtagRef.current = '';
        setSourceProblem(undefined);
        storedRef.current = { mdx: '', shown: '', opened: '' };
        savedContentRef.current = '';
        setContent('');
      } else {
        currentEtagRef.current = newLocaleContent.localized.etag;
        setNativeDocument(newLocaleContent.localized.mdxPageSource === 'native');
        const newData = newLocaleContent.localized.content as { mdx?: string } | undefined;
        const mdx = newData?.mdx || '';
        setSourceProblem(
          newLocaleContent.localized.mdxPageSource === 'native'
            ? mdxEditor?.checkDocumentSave(mdx)?.message
            : undefined,
        );
        storedRef.current = { mdx, shown: mdx, opened: mdx };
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
    const status = await save();
    if (attempt !== navigationAttempt.current) return;
    if (status === 'saved' && !holdsDrafts()) {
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

  if (closed)
    return (
      <ClosedPageDraft
        closed={closed}
        blocker={blocker}
        onDownload={() => downloadText(`${id || 'page'}.mdx`, content)}
        onBack={() => navigate('/pages')}
      />
    );
  if (timedOut || refused || (error && !isContentLoaded))
    return (
      <MdxPageLoadFailure
        message={timedOut ? 'The page took too long to load.' : firstLoadFailureMessage(error, isPaused)}
        onRetry={timedOut ? retry : undefined}
        onBack={() => navigate('/pages')}
      />
    );
  // What "Overwrite theirs" stores for `mine` on screen; null for all of it.
  const mergedWith = (mine: string) =>
    conflict && theirs !== null && mdxEditor ? mdxEditor.overwriteClashes(storedRef.current, mine, theirs) : null;
  const merged = mergedWith(content);
  return (
    <SavedMdxPageLoadState
      isContentLoaded={isContentLoaded}
      hasLoadedContent={Boolean(loadedContent)}
      isLoading={isLoading}
      error={error}
      isPaused={isPaused}
      onBack={() => navigate('/pages')}
      existingLocales={existingLocales}
    >
      {!mdxEditor ? (
        <HoldPageSkeleton header="mdx" page={{ existingLocales }} />
      ) : (
        <div className="conloca-editor-route h-full flex flex-col bg-page">
          <SavedMdxPageToolbar
            nativeDocument={nativeDocument}
            id={id}
            currentLocale={currentLocale}
            availableLocales={availableLocales}
            localeLoading={localeLoading}
            publishedPathname={publishedPathname}
            pagePathname={pagePathname}
            pageMetadata={pageMetadata}
            saveState={shownSaveState}
            isDirty={isDirty}
            hideSave={hideSave}
            formattingOpen={formattingOpen}
            onFormattingOpenChange={setFormattingOpen}
            onCancel={handleCancel}
            onLocaleChange={handleLocaleChange}
            onOpenMetadata={() => setMetadataDialogOpen(true)}
            onSave={handleSaveClick}
          />
          <DraftNoticeStrip id={id} locale={currentLocale} />
          {unseen && <ChangedElsewhereNotice what="page" />}
          {retryableError && <PageBodyRetryNotice retry={retry} isRetrying={isRetrying} />}
          {localeLoadError && (
            <p role="alert" className="px-4 py-2 text-sm text-red-04 dark:text-red-08">
              {localeLoadError}
            </p>
          )}
          {/* `min-h-0` is required on flex children that themselves overflow —
          without it the editor pane can't shrink past its content height
          and the page-level scrollbar takes over instead of the editor's. */}
          <div className="flex-1 overflow-hidden flex flex-row max-md:flex-col min-h-0" inert={localeLoading}>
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
              {sourceProblem ? (
                <div className="flex h-full flex-col gap-2 p-4">
                  <Banner variant="danger" layout="inline">
                    {sourceProblem} Edit the source, then save to return to the editor.
                  </Banner>
                  <Textarea
                    aria-label="Document source"
                    className="min-h-40 flex-1 font-mono"
                    value={content}
                    readOnly={localeLoading}
                    onChange={(event) => setContent(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (bindSaveShortcut && (event.ctrlKey || event.metaKey) && event.key === 's') {
                        event.preventDefault();
                        void persist(content);
                      }
                    }}
                  />
                </div>
              ) : (
                <mdxEditor.CMSMDXEditor
                  // Re-mount on locale switch or Discard so the editor re-initializes with
                  // the chosen saved markdown — `value` is read once on first
                  // mount (the underlying BaseMDXEditor seeds its Lexical state
                  // from the initial prop and doesn't reactively swap it).
                  // A native document has an editor of its own kind.
                  key={`${id}-${currentLocale}-${discardVersion}-${nativeDocument}`}
                  textVersion={textVersion}
                  nativeDocument={nativeDocument}
                  value={content}
                  toolbarOpen={embedded || formattingOpen}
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
                    // flips true the moment the editor mounts. Mounted again over
                    // unsaved edits, once a closed page opens, it is no saved text.
                    if (initialNormalize && !isDirtyRef.current) {
                      savedContentRef.current = next;
                      storedRef.current.shown = next;
                    }
                  }}
                  onSave={bindSaveShortcut ? handleSaveClick : undefined}
                  className={editorClassName}
                  autoFocus
                  placeholder="Start writing your page…"
                />
              )}
            </div>
            {/* Right-side panel showing prop fields for the currently-selected
            MDX JSX block. Reads from the shared registry that GenericBlock
            publishes to on selection. Renders nothing visible-but-empty
            when no block is selected. */}
            <mdxEditor.JsxPropsPanel />
          </div>

          {/* In-app navigation guard (sidebar click, back button, programmatic
          navigate). beforeunload handles reload / tab close inside the hook. */}
          {blocker.state === 'blocked' && !conflict && (
            <UnsavedChangesDialog
              pageName={pageMetadata?.title || pagePathname}
              pending={saveState === 'saving'}
              onSave={async () => {
                localeLoadAttempt.current += 1;
                // The invalidated locale request will no longer clear this state.
                setLocaleLoading(false);
                const attempt = ++navigationAttempt.current;
                const destination = blocker.location.key;
                const status = await save();
                const current = blockerRef.current;
                if (
                  attempt !== navigationAttempt.current ||
                  current.state !== 'blocked' ||
                  current.location.key !== destination
                )
                  return;
                if (status === 'saved' && !holdsDrafts()) {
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
              pageName={pageMetadata?.title || pagePathname}
              pending={saveState === 'saving'}
              onSave={handleLocaleUnsavedSave}
              onDiscard={handleLocaleUnsavedDiscard}
              onCancel={handleLocaleUnsavedCancel}
            />
          )}

          {conflict && conflict.reason === 'stale_write' && (
            <ConflictDialog
              conflict={conflict}
              keepsOtherChanges={merged !== null}
              onReload={() => {
                setConflict(null);
                window.location.reload();
              }}
              onForceSave={async (newEtag) => {
                // The server's etag is used for this write only: adopted on success, so a failed overwrite leaves the
                // editor's next plain save refused again rather than silently writing over theirs.
                let failure = 'Your version was not saved.';
                saveErrorSinkRef.current = (message, reason) => {
                  failure = `Your version was not saved: ${message}${reason ? ` (${reason})` : ''}.`;
                };
                let status: PersistStatus;
                try {
                  // A field typed in since the refused save is written first: what of theirs can stay depends on it too.
                  saveDrafts();
                  const mine = contentRef.current;
                  const mdx = mergedWith(mine);
                  // The dialog promised to keep their other changes. It is drawn anew now and says that all of theirs goes.
                  if (merged !== null && mdx === null) throw new Error(OVERWRITE_KEEPS_LESS);
                  status = await persistRef.current(mine, { etag: newEtag, mdx });
                } finally {
                  saveErrorSinkRef.current = null;
                }
                if (status === 'saved') setConflict(null);
                if (status === 'error') throw new Error(failure);
                return status;
              }}
              onDownload={() => downloadText(`${id || 'page'}.mdx`, content)}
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
              etag={settings?.localized.etag}
              onSave={handleSaveMetadata}
            />
          )}

          <ErrorModal {...errorModalProps} title="Save Failed" />
        </div>
      )}
    </SavedMdxPageLoadState>
  );
}

/** The MDX page editor's load failure: the reason, Try again when it may help, and the way back to the list. */
function MdxPageLoadFailure({
  message,
  onRetry,
  onBack,
}: {
  message: string;
  onRetry?: () => void;
  onBack: () => void;
}) {
  // No page editor follows, so an embedding shell's toolbar holds no places for its actions.
  useEffect(reportNoPage, []);
  return (
    <div className="flex h-full items-center justify-center bg-page p-6">
      <EmptyState
        eyebrow="ERROR"
        tone="danger"
        title="This page didn't load"
        description={loadFailureMessage(message)}
        actions={
          <>
            {onRetry && <Button onClick={onRetry}>Try again</Button>}
            <Button variant={onRetry ? 'secondary' : 'primary'} onClick={onBack}>
              Back to pages
            </Button>
          </>
        }
      />
    </div>
  );
}
