import {
  getContentAPIClient,
  type LocaleVersion,
  metaString,
  StaleWriteError,
  type UpdateResult,
  useContentManifest,
  useLocalizedContent,
  useSitesConfig,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import { AlertTriangleIcon, ArrowLeftIcon, Button, CopyField, EmptyState, IconButton } from '@conloca/ui';
import cn from 'clsx';
import {
  type Dispatch,
  type ElementType,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { parsePath, useHref, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { PageRef } from '../../draft-tools.js';
import { reportNoPage } from '../../editor-chrome.js';
import { notifyEditorDirtyChanged, registerEditorFlushHandler } from '../../editor-flush.js';
import type { ChromeState } from '../../frame/protocol.js';
import { useEditorPref } from '../../hooks/useEditorPref.js';
import { useErrorModal } from '../../hooks/useErrorModal.js';
import { useTheme } from '../../hooks/useTheme.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import { downloadText } from '../../lib/download-text.js';
import { type FrameLiveDoc, useDocChannel } from '../../live/doc-channel.js';
import { heldFragmentEdit, setHeldFragmentEdit, setNotAppliedFragmentEdit } from '../../live/held-fragment-edits.js';
import { useLiveDoc, usePresencePeers } from '../../live/use-live.js';
import { useMdxComponents } from '../../mdx-components.js';
import { setSelectedBlock } from '../../selected-block.js';
import { useSiteRender } from '../../site-render.js';
import type { SaveState } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { DraftNoticeStrip } from '../conflicts/EditorNoticeStrip.js';
import { PageDraftMenu } from '../conflicts/PageDraftMenu.js';
import { PeerAvatars, peoplePresent } from '../conflicts/PeerAvatars.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { ConflictDialog } from '../dialogs/ConflictDialog.js';
import { ErrorModal } from '../dialogs/ErrorModal.js';
import { LiveLeaveGuard, UnsavedChangesDialog } from '../dialogs/UnsavedChangesDialog.js';
import { FrameNoticeOutlet, FrameNoticeScope, FrameNotices } from '../notices/FrameNoticeRow.js';
import type { CMSMDXEditorProps } from './CMSMDXEditor.js';
import { EditorBodySkeleton } from './EditorBodySkeleton.js';
import { EditorChromeToggles } from './EditorChromeToggles.js';
import { EditorHeader } from './EditorHeader.js';
import { TEXT_EDITOR_PREVIEW_PANE_CLASS, TEXT_EDITOR_ROW_WITH_PREVIEW_CLASS } from './editor-layout.js';
import { editorModules, useEditorModule } from './editor-modules.js';
import {
  FRAGMENT_STATUS_ID,
  FragmentEditorHeaderActions,
  FragmentSaveStatus,
  fragmentStatusText,
} from './FragmentEditorHeaderActions.js';
import {
  pendingFragmentSave,
  trackFragmentSave,
  useFragmentContent,
  waitForFragmentSave,
} from './fragment-save-lifetime.js';
import { LocaleSelector } from './LocaleSelector.js';
import { loadFailureMessage } from './load-failure-message.js';
import { fragmentPreviewPathname, MDXLivePreview } from './MDXLivePreview.js';
import { usePeerBlockOutlines } from './MdxPageEditor.js';
import { type HostChromeHandlers, useDraftChromeActions, useHostChrome } from './use-host-chrome.js';

type PersistStatus = 'saved' | 'conflict' | 'error';

/**
 * MDX fragment editor (kind:'fragment').
 *
 * Inline page layout (mirrors MdxPageEditor). Routed via /fragments/:id which
 * lives outside CMSLayout in App.tsx so the editor occupies the full viewport.
 * Inside a parent frame with a doc channel the body is co-edited live and there
 * is nothing to save.
 */
interface FragmentEditorProps {
  /** Editor surface override for parent-state tests of the Save editor; production uses CMSMDXEditor. */
  EditorComponent?: ElementType<CMSMDXEditorProps>;
}

export function FragmentEditor({ EditorComponent }: FragmentEditorProps = {}) {
  const { id } = useParams<{ id: string }>();
  // The guard sits above the loading, missing and failed screens too: a locale switch reopens, and the old doc may still owe work.
  return useDocChannel() ? (
    <>
      <LiveLeaveGuard />
      <LiveFragmentRetries key={id} />
    </>
  ) : (
    <SavedFragmentEditor EditorComponent={EditorComponent} />
  );
}

type NotAppliedEdit = { reason: string; markdown: string; docKey: string };

/**
 * Try again on a failed open mounts the editor afresh, which opens the doc and reads the fragment again. The chosen
 * locale and the edits not applied outlive it: Try again reopens the locale that failed, and a queued edit exists
 * nowhere else.
 */
function LiveFragmentRetries() {
  const [attempt, setAttempt] = useState(0);
  const [chosenLocale, setChosenLocale] = useState<string | null>(null);
  const [notAppliedQueue, setNotAppliedQueue] = useState<NotAppliedEdit[]>([]);
  return (
    <LiveFragmentEditor
      key={attempt}
      onRetry={() => setAttempt((count) => count + 1)}
      chosenLocale={chosenLocale}
      setChosenLocale={setChosenLocale}
      notAppliedQueue={notAppliedQueue}
      setNotAppliedQueue={setNotAppliedQueue}
    />
  );
}

const NOT_MDX = 'This fragment is not MDX, so it cannot be edited here.';

/**
 * The co-editing branch: the body is bound to the fragment's shared doc, an MDX doc as on MDX pages. The site's save
 * check gates each write: an edit it refuses is held in the editor unsent, and the frame reports it held, so flushes
 * answer not ok and leaving asks.
 */
function LiveFragmentEditor({
  onRetry,
  chosenLocale,
  setChosenLocale,
  notAppliedQueue,
  setNotAppliedQueue,
}: {
  onRetry: () => void;
  chosenLocale: string | null;
  setChosenLocale: (locale: string) => void;
  notAppliedQueue: NotAppliedEdit[];
  setNotAppliedQueue: Dispatch<SetStateAction<NotAppliedEdit[]>>;
}) {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { vocabulary } = useSiteRender();
  const descriptors = useMdxComponents();
  const { fromPage, backTarget, backLabel } = fragmentOrigin(searchParams);
  const { defaultLocale, availableLocales } = useFragmentLocales();
  const currentLocale = chosenLocale ?? defaultLocale;
  const [previewOpen, setPreviewOpen] = useEditorPref('conloca.mdxeditor.previewOpen');
  const [formattingOpen, setFormattingOpen] = useState(false);
  const embedded = getUIConfig().embeddedChrome === true;
  // The fragment as stored: its name and type; its body comes from the shared doc, opened only for an MDX row.
  const { data: loaded, isPending, error } = useLocalizedContent(id || '', currentLocale);
  const isMdx = loaded?.type === 'mdx';
  const liveDoc = useLiveDoc(id && isMdx ? { kind: 'mdx', id, locale: currentLocale } : null);
  const live = liveDoc.state === 'ready' ? liveDoc.live : undefined;
  const channel = useDocChannel();
  const [editorRoot, setEditorRoot] = useState<HTMLElement | null>(null);
  usePeerBlockOutlines(live?.docKey ?? '', editorRoot);
  const [preview, setPreview] = useState('');
  // The check reads the site's vocabulary as it is at each edit, without rebinding the editor.
  const checkInput = useRef({ vocabulary, descriptors });
  useLayoutEffect(() => {
    checkInput.current = { vocabulary, descriptors };
  });

  // The entry is the locale the doc was opened in: `live` changes only once a switched locale's doc is open, so a render
  // between the switch and that open must not tag the open editor's holds with the new locale.
  const entry = `${id}:${currentLocale}`;
  const mdxEditor = useEditorModule(editorModules.mdxEditor());
  // biome-ignore lint/correctness/useExhaustiveDependencies: `entry` is read when `live` changes, see above.
  const bound = useMemo(() => {
    if (!live || !mdxEditor) return null;
    const text = live.doc.getText('body');
    const plugin = mdxEditor.markdownLivePlugin({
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
      check: (markdown) =>
        mdxEditor.checkFragmentSave(markdown, checkInput.current.vocabulary, checkInput.current.descriptors)?.message ??
        null,
      onHeld: (notice, markdown) => setHeldFragmentEdit(entry, live.docKey, notice, markdown),
    });
    return { text, value: text.toJSON(), plugins: [plugin], mdxEditor };
  }, [live, channel, mdxEditor]);

  // A held edit from an earlier editor (a replaced doc, a locale switched back) is not put back: written over the body
  // now stored, it could undo a discard or restore or a teammate's change. It is offered to copy instead, still held;
  // a later one queues behind it, so none is dropped unseen.
  const notApplied = notAppliedQueue[0];
  // Leaving asks until each text is copied or dismissed: it exists nowhere else.
  const closeNotApplied = () => {
    if (!notApplied) return;
    const rest = notAppliedQueue.slice(1);
    if (!rest.some((edit) => edit.docKey === notApplied.docKey)) setNotAppliedFragmentEdit(notApplied.docKey, null);
    setNotAppliedQueue(rest);
  };
  const boundEntry = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per new editor; `entry` is its locale, see above.
  useEffect(() => {
    if (!live) return;
    const markdown = heldFragmentEdit(entry);
    const reason =
      boundEntry.current === entry ? 'the fragment was replaced (discarded or restored)' : 'the locale was switched';
    boundEntry.current = entry;
    if (markdown === undefined) return;
    setHeldFragmentEdit(entry, live.docKey, null, null);
    setNotAppliedFragmentEdit(live.docKey, 'Your unsent edit was not applied: copy it before you leave.');
    setNotAppliedQueue((queue) => [...queue, { reason, markdown, docKey: live.docKey }]);
  }, [live]);

  // The preview follows the shared body, teammates' changes included; the editor's own onChange adds a held edit.
  useEffect(() => {
    if (!bound) return undefined;
    const show = () => setPreview(bound.text.toJSON());
    show();
    bound.text.observe(show);
    return () => bound.text.unobserve(show);
  }, [bound]);

  const fragmentName = fragmentDisplayName(loaded, id);
  const filePath = `fragments/${fragmentName}`;
  useEffect(() => {
    const prev = document.title;
    document.title = `Edit: ${filePath} · Conloca CMS`;
    return () => {
      document.title = prev;
    };
  }, [filePath]);
  // A locale with no version is only "missing" after a switch; the locale the editor opens in must exist.
  const absent = !!currentLocale && !isPending && !loaded;
  const failure =
    error?.message ??
    (absent && chosenLocale === null ? 'Not found' : null) ??
    (loaded && !isMdx ? NOT_MDX : null) ??
    (liveDoc.state === 'failed' ? liveDoc.message : null);
  if (failure !== null) {
    // Only a read or an open that failed can go better on another try; a missing or non-MDX fragment stays so.
    const retryable = error !== null || liveDoc.state === 'failed';
    return (
      <FragmentLoadFailure
        message={failure}
        {...(retryable ? { onRetry } : {})}
        onBack={() => navigate('/fragments')}
      />
    );
  }

  const editing = !absent && live && bound ? { live, bound } : null;
  if (!absent && !editing) {
    return <EditorBodySkeleton label="Loading fragment" header="fragment" preview={previewOpen} />;
  }

  const draftPage = editing ? draftToolsPage(id, currentLocale) : null;
  return (
    <div className="conloca-editor-route h-full flex flex-col bg-page">
      <FragmentHostChrome
        id={id}
        loaded={loaded?.localized}
        currentLocale={currentLocale}
        availableLocales={availableLocales}
        backLabel={backLabel}
        live={editing?.live}
        previewOpen={editing ? previewOpen : null}
        save={null}
        draftPage={draftPage}
        handlers={{
          exit: () => navigate(backTarget),
          locale: setChosenLocale,
          preview: () => setPreviewOpen(!previewOpen),
        }}
      >
        <EditorHeader
          back={
            <IconButton
              icon={ArrowLeftIcon}
              label={backLabel}
              tooltipSide="bottom"
              onClick={() => navigate(backTarget)}
            />
          }
          title={`Edit: ${filePath}`}
          formatting={editing ? { open: formattingOpen, onOpenChange: setFormattingOpen } : undefined}
          actions={
            <>
              {editing && <PeerAvatars live={editing.live} />}
              <LocaleSelector
                currentLocale={currentLocale}
                availableLocales={availableLocales}
                onChange={setChosenLocale}
              />
              {editing && (
                <EditorChromeToggles previewOpen={previewOpen} onTogglePreview={() => setPreviewOpen(!previewOpen)} />
              )}
              {draftPage && <PageDraftMenu page={draftPage} label={fragmentName} inHeader />}
            </>
          }
        />
      </FragmentHostChrome>
      {editing ? (
        <FrameNoticeScope>
          <FrameNoticeOutlet />
          <DraftNoticeStrip id={id} locale={currentLocale} docKey={editing.live.docKey} />
          <SharedFragmentBanner fromPage={fromPage} live />
          <FrameNotices
            notices={
              notApplied
                ? [
                    {
                      id: 'held-edit-not-applied',
                      kind: 'unsaved',
                      tone: 'warning',
                      alert: true,
                      testId: 'held-edit-not-applied',
                      text: `Your unsent edit was not applied because ${notApplied.reason}. This shows the fragment as stored now.`,
                      // Copied, the text exists outside the editor, so the notice and the leave guard go.
                      body: (
                        <CopyField
                          value={notApplied.markdown}
                          label="Your unsent edit"
                          copyLabel="Copy changes"
                          onCopied={closeNotApplied}
                        />
                      ),
                      dismiss: closeNotApplied,
                    },
                  ]
                : []
            }
          />
          <FragmentEditorSurface
            EditorComponent={editing.bound.mdxEditor.CMSMDXEditor}
            propsPanel={<editing.bound.mdxEditor.JsxPropsPanel />}
            editorKey={editing.live.docKey}
            content={editing.bound.value}
            // Live writes every change as made: the Diff view compares with the text opened, as the page editor's does.
            savedContent={editing.bound.value}
            preview={preview}
            resolvedTheme={resolvedTheme}
            previewOpen={previewOpen}
            // Embedded, nothing in the frame toggles the formatting row: it is always shown.
            toolbarOpen={embedded || formattingOpen}
            editorClassName={resolvedTheme === 'dark' ? 'dark-theme' : undefined}
            // The live plugin writes every change; there is nothing to save.
            onChange={(next) => setPreview(next)}
            onSave={undefined}
            extraPlugins={editing.bound.plugins}
          />
        </FrameNoticeScope>
      ) : (
        <p className="p-8 text-center text-muted">No {currentLocale} version of this fragment yet.</p>
      )}
    </div>
  );
}

function SavedFragmentEditor({ EditorComponent: override }: FragmentEditorProps) {
  const mdxEditor = useEditorModule(editorModules.mdxEditor());
  const EditorComponent = override ?? mdxEditor?.CMSMDXEditor;
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const contentClient = getContentAPIClient();
  const updateContent = useUpdateLocalized();
  const { resolvedTheme } = useTheme();
  const { vocabulary } = useSiteRender();
  const descriptors = useMdxComponents();
  // Why the last save was refused without writing, for the host flush to report.
  const refusalRef = useRef<string | undefined>(undefined);

  // When the editor is opened from inside the Puck page editor (via the
  // "Open fragment editor" button on the page's right-hand panel), `?from=page`
  // signals we should surface a shared-content warning and offer an explicit
  // back path to the originating page rather than back to /fragments.
  const { fromPage, backTarget, backLabel } = fragmentOrigin(searchParams);
  const backHref = useHref(backTarget);

  const localeConfig = getUIConfig().locales;
  const [currentLocale, setCurrentLocale] = useState<string>(
    () => localeConfig?.defaultLocale ?? localeConfig?.list[0] ?? '',
  );
  const currentEtagRef = useRef('');
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(null);
  const [showLocaleUnsavedDialog, setShowLocaleUnsavedDialog] = useState(false);

  const [conflict, setConflict] = useState<UpdateResult | null>(null);
  const { showError, errorModalProps } = useErrorModal();
  // Set while the conflict dialog's overwrite runs: that dialog shows the save's failure itself, so no modal covers it.
  const saveErrorSinkRef = useRef<((message: string, reason?: string) => void) | null>(null);
  const reportSaveError = (message: string, error?: unknown) =>
    saveErrorSinkRef.current
      ? saveErrorSinkRef.current(message, error instanceof Error ? error.message : undefined)
      : showError(message, error);
  const [errorOperation, setErrorOperation] = useState<'save' | 'locale'>('save');

  const [content, setContent] = useState<string>('');
  // MDXEditorLib only reads `markdown` once on mount, so defer rendering the
  // editor until the loaded value has been written into state.
  const [isContentLoaded, setIsContentLoaded] = useState(false);
  const savedContentRef = useRef<string>('');

  const [saveState, setSaveState] = useState<SaveState>('idle');
  // A save has landed since this fragment and locale were opened: lets the status line keep saying the draft
  // is saved (and not necessarily published) once the button has settled back from "Saved".
  const [savedSinceOpen, setSavedSinceOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useEditorPref('conloca.mdxeditor.previewOpen');
  const [formattingOpen, setFormattingOpen] = useState(false);

  const { defaultLocale, availableLocales } = useFragmentLocales();

  const {
    data: loadedContent,
    isLoading,
    error,
    waitingForSave,
    waitError,
    retrySaveWait,
    markLocaleLoaded,
  } = useFragmentContent(id || '', currentLocale);
  const saveIdentityRef = useFragmentSaveIdentity(id, currentLocale);
  const fragmentIdentityRef = useRef(id);
  const routeIdentityChanged = fragmentIdentityRef.current !== id;

  useEffect(() => {
    if (!routeIdentityChanged) return;
    fragmentIdentityRef.current = id;
    setCurrentLocale(defaultLocale);
    currentEtagRef.current = '';
    setPendingLocaleSwitch(null);
    setShowLocaleUnsavedDialog(false);
    setConflict(null);
    setContent('');
    setIsContentLoaded(false);
    savedContentRef.current = '';
    setSavedSinceOpen(false);
    setSaveState('idle');
  }, [id, routeIdentityChanged, defaultLocale]);

  useEffect(() => {
    if (!currentLocale && defaultLocale) setCurrentLocale(defaultLocale);
  }, [currentLocale, defaultLocale]);

  useEffect(() => {
    // First-load gate: never re-seed from background refetches. TanStack
    // Query emits a new `loadedContent` ref on window-focus refetch, on
    // `useUpdateLocalized.onSuccess` (which calls `setQueryData`), and on
    // any cache invalidation — without this gate, the effect would call
    // `setContent(serverMdx)` and silently overwrite the user's typing.
    // Manual remote-reload remains available via the conflict dialog.
    // Same arrival predicate as MdxPageEditor: an etag is not proof the
    // content arrived — an index that parses only the first 4 KB of each
    // file defers it for anything larger, so a fragment can carry
    // `etag: ''`. The payload itself is the proof. Gating on `localized`
    // alone opens the editor over an envelope whose content has not
    // arrived, seeding an empty buffer that then overwrites the document
    // on the next save.
    if (!routeIdentityChanged && !isContentLoaded && loadedContent?.localized?.content && loadedContent.id === id) {
      currentEtagRef.current = loadedContent.localized.etag;
      const data = loadedContent.localized.content;
      const mdx = data?.mdx || '';
      savedContentRef.current = mdx;
      setContent(mdx);
      setIsContentLoaded(true);
    }
  }, [id, loadedContent, isContentLoaded, routeIdentityChanged]);

  const isDirty = isContentLoaded && content !== savedContentRef.current;
  const {
    save: queueSave,
    pendingRef: pendingSaveRef,
    blocksExit,
  } = useFragmentSaveQueue(saveIdentityRef.current, saveState, isDirty);

  useEffect(() => {
    if (!isDirty && saveState === 'error') setSaveState('idle');
  }, [isDirty, saveState]);
  const blocker = useUnsavedChangesGuard(blocksExit);

  const editorClassName = resolvedTheme === 'dark' ? 'dark-theme' : undefined;
  const fragmentName = fragmentDisplayName(loadedContent, id);
  const filePath = `fragments/${fragmentName}`;

  useEffect(() => {
    const prev = document.title;
    document.title = `Edit: ${filePath} · Conloca CMS`;
    return () => {
      document.title = prev;
    };
  }, [filePath]);
  useEffect(() => {
    if (saveState !== 'saved') return undefined;
    const timer = setTimeout(() => setSaveState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [saveState]);

  const writeContent = async (
    newContent: string,
    saveIdentity: typeof saveIdentityRef.current,
    forceEtag?: string,
  ): Promise<PersistStatus> => {
    if (!id) return 'error';
    setSaveState('saving');

    try {
      const result = await trackFragmentSave(
        contentClient,
        id,
        currentLocale,
        updateContent.mutateAsync({
          id,
          locale: currentLocale,
          data: { content: { mdx: newContent } },
          etag: forceEtag ?? currentEtagRef.current,
        }),
      );

      // A reply for another fragment or locale must not rebaseline this editor.
      if (saveIdentityRef.current !== saveIdentity) return 'error';

      if (result.success && result.etag) {
        currentEtagRef.current = result.etag;
        savedContentRef.current = newContent;
        setSavedSinceOpen(true);
        setSaveState('saved');
        return 'saved';
      }

      if (result.reason === 'stale_write') {
        setConflict(result);
        setSaveState('conflict');
        return 'conflict';
      }

      throw new Error(`Save failed: ${result.reason}`);
    } catch (err) {
      if (saveIdentityRef.current !== saveIdentity) return 'error';
      // HTTP clients throw stale writes; storage adapters may resolve the same conflict as a result.
      if (err instanceof StaleWriteError) {
        setConflict({ success: false, reason: 'stale_write', currentEtag: err.currentEtag });
        setSaveState('conflict');
        return 'conflict';
      }
      console.error('Failed to save fragment:', err);
      setErrorOperation('save');
      reportSaveError('Failed to save fragment', err);
      setSaveState('error');
      return 'error';
    }
  };

  const persist = (newContent: string, forceEtag?: string): Promise<PersistStatus> => {
    const identity = saveIdentityRef.current;
    return queueSave(
      identity,
      () => {
        refusalRef.current = undefined;
        if (
          !mdxEditor ||
          !isContentLoaded ||
          routeIdentityChanged ||
          identity.id !== id ||
          identity.locale !== currentLocale
        ) {
          return Promise.resolve('error');
        }
        if (forceEtag === undefined && newContent === savedContentRef.current) return Promise.resolve('saved');
        const committed = flushRef.current;
        const refusal = mdxEditor.checkFragmentSave(newContent, committed.vocabulary, committed.descriptors);
        if (refusal) {
          setErrorOperation('save');
          reportSaveError(refusal.message);
          setSaveState('error');
          refusalRef.current = refusal.message;
          return Promise.resolve('error');
        }
        return writeContent(newContent, identity, forceEtag);
      },
      () => saveIdentityRef.current === identity,
    );
  };

  const discardedBufferRef = useRef<{ identity: typeof saveIdentityRef.current; content: string } | null>(null);
  const flushRef = useRef({ content, isDirty, persist, waitingForSave, contentClient, vocabulary, descriptors });
  useLayoutEffect(() => {
    // The host must read the committed buffer and request, never an abandoned route render.
    const discarded = discardedBufferRef.current;
    const bufferDiscarded = discarded?.identity === saveIdentityRef.current && discarded.content === content;
    const hostDirty = isDirty && !routeIdentityChanged && !bufferDiscarded;
    const dirtyChanged = flushRef.current.isDirty !== hostDirty;
    flushRef.current = {
      content,
      isDirty: hostDirty,
      persist,
      waitingForSave,
      contentClient,
      vocabulary,
      descriptors,
    };
    if (dirtyChanged) notifyEditorDirtyChanged();
  });

  useEffect(() => {
    return registerEditorFlushHandler(
      async () => {
        const identity = saveIdentityRef.current;
        let committed = flushRef.current;
        // A previous editor's write can be discovered before its queued waiting-state render commits.
        const previousEditorSave =
          pendingSaveRef.current?.identity !== identity &&
          pendingFragmentSave(committed.contentClient, identity.id || '', identity.locale);
        if (committed.waitingForSave || previousEditorSave) {
          return { ok: false, message: 'Fragment changes are still loading.' };
        }
        while (committed.isDirty || pendingSaveRef.current?.identity === identity) {
          // oxlint-disable-next-line no-await-in-loop -- Each write needs the ETag returned by the previous save.
          const status = await committed.persist(committed.content);
          if (status !== 'saved' || saveIdentityRef.current !== identity) {
            return { ok: false, message: refusalRef.current ?? 'Could not save editor changes.' };
          }
          // A completed write changes the baseline before React necessarily commits a new dirty flag.
          committed = flushRef.current;
          const discarded = discardedBufferRef.current;
          const bufferDiscarded = discarded?.identity === identity && discarded.content === committed.content;
          const needsSave = !bufferDiscarded && committed.content !== savedContentRef.current;
          if (!needsSave && pendingSaveRef.current?.identity !== identity) break;
          committed = { ...committed, isDirty: needsSave };
        }
        return { ok: true };
      },
      { isDirty: () => flushRef.current.isDirty },
    );
  }, [pendingSaveRef, saveIdentityRef]);

  const ui = getUIConfig();
  const hideSave = ui.hideEditorSave === true;
  // See MdxPageEditor: when `hosted` is set the host app owns Cmd/Ctrl+S, so
  // the editor drops its shortcut while keeping the visible Save button.
  const bindSaveShortcut = !hideSave && ui.hosted !== true;

  const handleSaveClick = () => {
    void saveDraft(content);
  };

  // Back leaves without saving or publishing. The unsaved-changes guard
  // (`useUnsavedChangesGuard`) intercepts the navigation and opens the
  // dialog if the user has unsaved edits, so we don't duplicate the check.
  const handleBack = () => {
    void navigate(backTarget);
  };

  const revokeLocaleIntent = () => {
    if (exitIntentRef.current?.kind !== 'locale') return;
    exitIntentRef.current = null;
    const discarded = discardedBufferRef.current;
    if (discarded?.identity !== saveIdentityRef.current || discarded.content !== flushRef.current.content) return;
    // Revoking a destination leaves this exact draft visible and owned by Save/Publish again.
    discardedBufferRef.current = null;
    flushRef.current = { ...flushRef.current, isDirty: flushRef.current.content !== savedContentRef.current };
    notifyEditorDirtyChanged();
  };

  const saveDraft = (newContent: string) => {
    // Explicit Save reclaims a discarded draft, but a clean shortcut must leave an ordinary locale read alone.
    const discarded = discardedBufferRef.current;
    if (discarded?.identity === saveIdentityRef.current && discarded.content === newContent) revokeLocaleIntent();
    return persist(newContent);
  };

  const handleLocaleChange = async (newLocale: string) => {
    if (newLocale === currentLocale || blocker.state !== 'unblocked' || routeIdentityChanged) return;
    if (isDirty) {
      revokeLocaleIntent();
      setPendingLocaleSwitch(newLocale);
      setShowLocaleUnsavedDialog(true);
      return;
    }
    await switchLocale(newLocale);
  };

  const switchLocale = async (newLocale: string) => {
    if (!id || routeIdentityChanged) return;
    const identity = saveIdentityRef.current;
    const intent: FragmentExitIntent = { kind: 'locale', locale: newLocale };
    exitIntentRef.current = intent;
    const ownsIntent = () => exitIntentRef.current === intent && saveIdentityRef.current === identity;

    try {
      await waitForFragmentSave(pendingFragmentSave(contentClient, id, newLocale));
      if (!ownsIntent()) return;
      const newLocaleContent = await contentClient.getLocalized(id, newLocale);
      if (!ownsIntent()) return;
      if (newLocaleContent && (newLocaleContent.id !== id || newLocaleContent.localized.locale !== newLocale)) {
        throw new Error('The locale reply does not match the requested fragment and locale.');
      }
      exitIntentRef.current = null;

      if (!newLocaleContent) {
        currentEtagRef.current = '';
        savedContentRef.current = '';
        setContent('');
      } else {
        currentEtagRef.current = newLocaleContent.localized.etag;
        const newData = newLocaleContent.localized.content;
        const mdx = newData?.mdx || '';
        savedContentRef.current = mdx;
        setContent(mdx);
      }

      setSavedSinceOpen(false);
      setSaveState('idle');
      markLocaleLoaded(newLocale);
      setCurrentLocale(newLocale);
      setPendingLocaleSwitch(null);
    } catch (err) {
      if (!ownsIntent()) return;
      revokeLocaleIntent();
      setErrorOperation('locale');
      showError(localeSwitchErrorMessage(flushRef.current.isDirty), err);
      console.error('Failed to switch locale:', err);
    }
  };

  const handleUnsavedSave = async () => {
    if (exitIntentRef.current?.kind === 'proceeding' || exitIntentRef.current?.kind === 'cancelled') return;
    await persist(content);
  };

  const maskBufferFromHost = () => {
    // Mask this committed buffer before the locale read or router transition can yield to host Publish.
    discardedBufferRef.current = { identity: saveIdentityRef.current, content };
    flushRef.current = { ...flushRef.current, isDirty: false };
    notifyEditorDirtyChanged();
  };

  const continueLocaleSwitch = async () => {
    if (!pendingLocaleSwitch) return;
    setShowLocaleUnsavedDialog(false);
    setPendingLocaleSwitch(null);
    await switchLocale(pendingLocaleSwitch);
  };

  const handleLocaleUnsavedDiscard = async () => {
    if (!pendingLocaleSwitch) return;
    maskBufferFromHost();
    await continueLocaleSwitch();
  };

  const handleLocaleUnsavedCancel = () => {
    revokeLocaleIntent();
    setShowLocaleUnsavedDialog(false);
    setPendingLocaleSwitch(null);
  };

  const {
    intentRef: exitIntentRef,
    showNavigationDialog,
    continueNavigation,
    cancelNavigation,
  } = useFragmentExit({
    routeIdentityChanged,
    isDirty,
    saveState,
    blocker,
    onLocaleContinue: continueLocaleSwitch,
    onLocaleCancel: handleLocaleUnsavedCancel,
  });

  // The failure branch must come BEFORE the loading splash: a failed
  // load never produces content, so a splash-first ordering spins
  // forever and the user gets no error and no way back.
  // `getLocalized` resolves null (no error) for a missing entry, so a
  // settled query with nothing loaded is a failure too, not "loading".
  if (
    fragmentLoadFailed({
      routeIdentityChanged,
      currentLocale,
      error,
      isLoading,
      loadedContent,
      savedContent: savedContentRef.current,
    })
  ) {
    return <FragmentLoadFailure message={error?.message || 'Not found'} onBack={() => navigate('/fragments')} />;
  }

  // Render the loading splash until we have the initial markdown — MDXEditorLib
  // only reads `markdown` once on mount, so we can't safely render the editor
  // with a placeholder empty string and update it later.
  if (routeIdentityChanged || !currentLocale || isLoading || !isContentLoaded || !EditorComponent || !mdxEditor) {
    return (
      <FragmentLoading
        previewOpen={previewOpen}
        waitingForSave={waitingForSave}
        waitError={waitError}
        onRetry={retrySaveWait}
        backLabel={backLabel}
        onBack={handleBack}
      />
    );
  }

  return (
    <div className="conloca-editor-route h-full flex flex-col bg-page">
      <FragmentHostChrome
        id={id}
        loaded={loadedContent?.localized}
        currentLocale={currentLocale}
        availableLocales={availableLocales}
        backLabel={backLabel}
        previewOpen={previewOpen}
        save={hideSave ? null : { state: saveState, dirty: isDirty }}
        draftPage={null}
        handlers={{
          exit: handleBack,
          // The header's language switch waited while a save ran; so does the toolbar's.
          locale: (locale) => {
            if (saveState !== 'saving') void handleLocaleChange(locale);
          },
          preview: () => setPreviewOpen(!previewOpen),
          ...(hideSave ? {} : { save: handleSaveClick }),
        }}
      >
        <EditorHeader
          back={<IconButton icon={ArrowLeftIcon} label={backLabel} tooltipSide="bottom" onClick={handleBack} />}
          title={`Edit: ${filePath}`}
          status={
            <p
              id={FRAGMENT_STATUS_ID}
              role="status"
              className="text-xs text-muted truncate"
              data-testid="fragment-editor-status"
            >
              {fragmentStatusText({ saveState, isDirty, savedSinceOpen })}
            </p>
          }
          saveStatus={!hideSave && <FragmentSaveStatus saveState={saveState} isDirty={isDirty} />}
          formatting={{ open: formattingOpen, onOpenChange: setFormattingOpen }}
          actions={
            <>
              <LocaleSelector
                disabled={saveState === 'saving'}
                currentLocale={currentLocale}
                availableLocales={availableLocales}
                onChange={handleLocaleChange}
              />
              <EditorChromeToggles previewOpen={previewOpen} onTogglePreview={() => setPreviewOpen(!previewOpen)} />
              <FragmentEditorHeaderActions
                saveState={saveState}
                isDirty={isDirty}
                saveHidden={hideSave}
                onSave={handleSaveClick}
              />
            </>
          }
        />
      </FragmentHostChrome>
      <DraftNoticeStrip id={id} locale={currentLocale} />
      <SharedFragmentBanner fromPage={fromPage} />
      <FragmentEditorSurface
        EditorComponent={EditorComponent}
        propsPanel={<mdxEditor.JsxPropsPanel />}
        editorKey={`${id}-${currentLocale}`}
        content={content}
        savedContent={savedContentRef.current}
        resolvedTheme={resolvedTheme}
        previewOpen={previewOpen}
        toolbarOpen={ui.embeddedChrome === true || formattingOpen}
        editorClassName={editorClassName}
        onChange={(next, initialNormalize) => {
          if (!initialNormalize && next !== content) discardedBufferRef.current = null;
          if (!initialNormalize && next !== content && exitIntentRef.current?.kind === 'locale') {
            exitIntentRef.current = null;
          }
          setContent(next);
          // Normalize the initial parse without making the fragment dirty.
          if (initialNormalize) savedContentRef.current = next;
        }}
        onSave={bindSaveShortcut ? saveDraft : undefined}
      />

      {showNavigationDialog && (
        <UnsavedChangesDialog
          pageName={fragmentName}
          backNavigation={isFragmentBackNavigation(blocker, backHref)}
          pending={saveState === 'saving'}
          onSave={handleUnsavedSave}
          onDiscard={() => {
            maskBufferFromHost();
            continueNavigation();
          }}
          onCancel={cancelNavigation}
        />
      )}

      {showLocaleUnsavedDialog && blocker.state === 'unblocked' && (
        <UnsavedChangesDialog
          pageName={fragmentName}
          pending={saveState === 'saving'}
          onSave={handleUnsavedSave}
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
            // The server's etag is used for this write only: adopted on success, so a failed overwrite leaves the
            // editor's next plain save refused again rather than silently writing over theirs.
            let failure = 'Your version was not saved.';
            saveErrorSinkRef.current = (message, reason) => {
              failure = `Your version was not saved: ${message}${reason ? ` (${reason})` : ''}.`;
            };
            let status: PersistStatus;
            try {
              status = await persist(content, newEtag);
            } finally {
              saveErrorSinkRef.current = null;
            }
            if (status === 'saved') setConflict(null);
            if (status === 'error') throw new Error(failure);
            return status;
          }}
          onDownload={() => downloadText(`${id}.mdx`, content)}
          onCancel={() => {
            setConflict(null);
            setSaveState('idle');
          }}
        />
      )}
      <ErrorModal {...errorModalProps} title={errorOperation === 'locale' ? 'Locale Switch Failed' : 'Save Failed'} />
    </div>
  );
}

function localeSwitchErrorMessage(isDirty: boolean) {
  return isDirty
    ? 'Failed to switch locale. Your changes are still here.'
    : 'Failed to switch locale. Please try again.';
}

function useFragmentLocales() {
  const localeConfig = getUIConfig().locales;
  const { data: sitesConfig } = useSitesConfig();
  const siteDefaultLocale = Object.values(sitesConfig?.sites ?? {})[0]?.defaultLocale;
  const defaultLocale =
    localeConfig?.defaultLocale ?? siteDefaultLocale ?? sitesConfig?.globalLocales[0] ?? (sitesConfig ? 'en' : '');
  const availableLocales = localeConfig?.list?.length
    ? localeConfig.list
    : sitesConfig?.globalLocales.length
      ? sitesConfig.globalLocales
      : defaultLocale
        ? [defaultLocale]
        : [];

  return { defaultLocale, availableLocales };
}

interface FragmentSaveIdentity {
  id: string | undefined;
  locale: string;
}

function useFragmentSaveIdentity(id: string | undefined, currentLocale: string) {
  const saveIdentityRef = useRef<FragmentSaveIdentity>({ id, locale: currentLocale });
  useLayoutEffect(() => {
    // Only committed identity changes invalidate pending replies; suspended renders can be abandoned.
    if (saveIdentityRef.current.id !== id || saveIdentityRef.current.locale !== currentLocale) {
      saveIdentityRef.current = { id, locale: currentLocale };
    }
  }, [id, currentLocale]);
  useEffect(() => {
    // Passive cleanup runs on unmount, while a Suspense hide only disconnects layout effects.
    return () => {
      saveIdentityRef.current = { ...saveIdentityRef.current };
    };
  }, []);

  return saveIdentityRef;
}

/** Serialize writes for the committed fragment/locale and share each result with concurrent save callers. */
function useFragmentSaveQueue(currentIdentity: FragmentSaveIdentity, saveState: SaveState, isDirty: boolean) {
  const pendingRef = useRef<{ identity: FragmentSaveIdentity; promise: Promise<PersistStatus> } | null>(null);
  const save = async (
    identity: FragmentSaveIdentity,
    write: () => Promise<PersistStatus>,
    isCurrent: () => boolean,
  ): Promise<PersistStatus> => {
    while (pendingRef.current?.identity === identity) {
      // oxlint-disable-next-line no-await-in-loop -- Wait for this identity's active write before enqueueing another.
      const status = await pendingRef.current.promise;
      if (!isCurrent()) return 'error';
      if (status !== 'saved') return status;
    }
    if (!isCurrent()) return 'error';
    const promise = write().finally(() => {
      if (pendingRef.current?.promise === promise) pendingRef.current = null;
    });
    pendingRef.current = { identity, promise };
    return promise;
  };
  return {
    save,
    pendingRef,
    // The previous baseline cannot make an exit safe while a write for this identity is still settling.
    blocksExit: isDirty || (saveState === 'saving' && pendingRef.current?.identity === currentIdentity),
  };
}

type FragmentExitIntent =
  | { kind: 'navigation' | 'proceeding' | 'cancelled'; blocker: ReturnType<typeof useUnsavedChangesGuard> }
  | { kind: 'locale'; locale: string }
  | null;

/** A save completes only the intent still owned by the committed UI; Cancel removes that intent. */
function useFragmentExit({
  routeIdentityChanged,
  isDirty,
  saveState,
  blocker,
  onLocaleContinue,
  onLocaleCancel,
}: {
  routeIdentityChanged: boolean;
  isDirty: boolean;
  saveState: SaveState;
  blocker: ReturnType<typeof useUnsavedChangesGuard>;
  onLocaleContinue: () => Promise<void>;
  onLocaleCancel: () => void;
}) {
  const intentRef = useRef<FragmentExitIntent>(null);
  const [dismissedBlocker, setDismissedBlocker] = useState<typeof blocker | null>(null);

  const navigationConsumed = useCallback(
    () =>
      intentRef.current?.kind !== 'locale' &&
      intentRef.current?.blocker === blocker &&
      (intentRef.current.kind === 'proceeding' || intentRef.current.kind === 'cancelled'),
    [blocker],
  );

  const continueNavigation = useCallback(() => {
    if (blocker.state !== 'blocked' || navigationConsumed()) return;
    intentRef.current = { kind: 'proceeding', blocker };
    setDismissedBlocker(blocker);
    onLocaleCancel();
    blocker.proceed();
  }, [blocker, navigationConsumed, onLocaleCancel]);

  const cancelNavigation = useCallback(() => {
    if (blocker.state !== 'blocked' || navigationConsumed()) return;
    // RouterProvider commits reset in a transition; revoke ownership before that render can suspend.
    intentRef.current = { kind: 'cancelled', blocker };
    setDismissedBlocker(blocker);
    blocker.reset();
  }, [blocker, navigationConsumed]);

  useEffect(() => {
    if (routeIdentityChanged || saveState === 'conflict') {
      // Conflict consumes a pending navigation through the same synchronous owner as Cancel.
      cancelNavigation();
      onLocaleCancel();
      return;
    }
    if (blocker.state !== 'unblocked') {
      onLocaleCancel();
      if (blocker.state !== 'blocked') return;
      if (navigationConsumed()) return;
      intentRef.current = { kind: 'navigation', blocker };
      if (isDirty || saveState === 'saving') return;
      continueNavigation();
      return;
    }
    if (intentRef.current?.kind !== 'locale') intentRef.current = null;
    if (!isDirty && saveState !== 'saving') void onLocaleContinue();
  }, [
    routeIdentityChanged,
    isDirty,
    saveState,
    blocker,
    onLocaleContinue,
    onLocaleCancel,
    navigationConsumed,
    continueNavigation,
    cancelNavigation,
  ]);
  return {
    intentRef,
    showNavigationDialog: blocker.state === 'blocked' && dismissedBlocker !== blocker,
    continueNavigation,
    cancelNavigation,
  };
}

function FragmentLoading({
  waitingForSave,
  waitError,
  onRetry,
  backLabel,
  onBack,
  previewOpen,
}: {
  waitingForSave: boolean;
  waitError: string | undefined;
  onRetry: () => void;
  backLabel: string;
  onBack: () => void;
  previewOpen: boolean;
}) {
  // No editor is coming until Try again: the embedding shell's toolbar lets the fragment's places go meanwhile.
  useEffect(() => (waitError ? reportNoPage() : undefined), [waitError]);
  if (!waitError) {
    return (
      <div className="relative h-full">
        {/* The skeleton's one status region names the wait; the notice below is what a sighted author reads. */}
        <EditorBodySkeleton
          label={waitingForSave ? 'Finishing previous save' : 'Loading fragment'}
          header="fragment"
          preview={previewOpen}
        />
        {/* Laid over the canvas, so the skeleton does not move when the save finishes and the notice goes. */}
        {waitingForSave && (
          <div className="absolute inset-x-4 top-1/2 flex -translate-y-1/2 flex-wrap items-center justify-center gap-3 rounded-[8px] border border-line bg-overlay px-4 py-2 text-muted">
            <span>Finishing previous save…</span>
            <Button variant="ghost" onClick={onBack}>
              {backLabel}
            </Button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={cn('flex flex-col items-center justify-center h-full bg-page gap-4')}>
      <p className={cn('px-4 text-center text-muted')} role="alert">
        {waitError}
      </p>
      <Button onClick={onRetry}>Try again</Button>
      {waitingForSave && (
        <Button variant="ghost" onClick={onBack}>
          {backLabel}
        </Button>
      )}
    </div>
  );
}

type FragmentLoad = ReturnType<typeof useFragmentContent>;

function fragmentLoadFailed({
  routeIdentityChanged,
  currentLocale,
  error,
  isLoading,
  loadedContent,
  savedContent,
}: {
  routeIdentityChanged: boolean;
  currentLocale: string;
  error: FragmentLoad['error'];
  isLoading: boolean;
  loadedContent: FragmentLoad['data'];
  savedContent: string;
}) {
  return !routeIdentityChanged && currentLocale && (error || !isLoading) && !loadedContent && !savedContent;
}

function fragmentDisplayName(loadedContent: FragmentLoad['data'], id: string | undefined) {
  return loadedContent?.localized?.name || id || 'fragment';
}

/**
 * With `embeddedChrome`, hands the fragment's header to the embedding shell's toolbar in place of `children` (the
 * header it draws on its own): what the toolbar shows and what its buttons do. Embedded it renders only the Recent
 * versions dialog the toolbar's ⋯ opens. Mounted only with the loaded editor, so a failure screen's `reportNoPage`
 * stands.
 */
function FragmentHostChrome({
  id,
  loaded,
  currentLocale,
  availableLocales,
  backLabel,
  live,
  previewOpen,
  save,
  draftPage,
  handlers,
  children,
}: {
  id: string | undefined;
  /** This locale's stored version; none while it has none. */
  loaded: LocaleVersion | undefined;
  currentLocale: string;
  availableLocales: string[];
  backLabel: string;
  /** The shared doc while the fragment is edited live: its people are on the fragment too. */
  live?: Pick<FrameLiveDoc, 'docKey' | 'user'>;
  /** Whether the preview pane is open; `null` while there is nothing to preview. */
  previewOpen: boolean | null;
  save: ChromeState['save'];
  draftPage: PageRef | null;
  handlers: Required<Pick<HostChromeHandlers, 'exit' | 'locale' | 'preview'>> & Pick<HostChromeHandlers, 'save'>;
  children: ReactNode;
}) {
  const embedded = getUIConfig().embeddedChrome === true;
  // A locale with no version yet has no name of its own: it takes the fragment's name from another locale. Until those
  // are read nothing is reported, rather than name the fragment by the id in its address.
  const { data: manifest, isPending } = useContentManifest(embedded && !loaded?.name ? (id ?? '') : '');
  const version = loaded?.name ? loaded : Object.values(manifest?.locales ?? {}).find((other) => other?.name);
  const name = version?.name || (isPending ? undefined : id);
  // Named as the fragments list names it: its title, else its file name.
  const title = metaString(version?.meta.title) || name;
  const presence = usePresencePeers(live?.docKey ?? '');
  const draftActions = useDraftChromeActions(draftPage, title ?? '');
  useHostChrome(
    embedded && name !== undefined && title !== undefined
      ? {
          page: { title, path: `fragments/${name}`, back: backLabel, settings: false },
          save,
          preview: previewOpen === null ? null : { pending: false, pressed: previewOpen },
          locale: { current: currentLocale, available: availableLocales },
          peers: live ? peoplePresent(presence, live.user.id).map((peer) => ({ name: peer.user.name })) : [],
          drafts: draftPage !== null,
        }
      : null,
    {
      ...handlers,
      locale: (locale) => {
        if (availableLocales.includes(locale)) handlers.locale(locale);
      },
      versions: draftActions.versions,
      discard: draftActions.discard,
    },
  );
  return embedded ? draftActions.dialog : children;
}

function SharedFragmentBanner({ fromPage, live = false }: { fromPage: boolean; live?: boolean }) {
  return (
    fromPage && (
      <div
        className="flex items-start gap-2 px-4 py-2 border-b border-yellow-08 dark:border-yellow-03 bg-yellow-11 dark:bg-yellow-02 text-sm text-yellow-02 dark:text-yellow-09 shrink-0"
        role="status"
        data-testid="shared-fragment-banner"
      >
        <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          {live
            ? 'This is a shared fragment. Your changes reach every page that uses it.'
            : 'This is a shared fragment. Saving updates every page that uses it.'}
        </span>
      </div>
    )
  );
}

interface FragmentEditorSurfaceProps {
  EditorComponent: ElementType<CMSMDXEditorProps>;
  propsPanel: ReactNode;
  editorKey: string;
  content: string;
  savedContent: string;
  resolvedTheme: ReturnType<typeof useTheme>['resolvedTheme'];
  previewOpen: boolean;
  editorClassName: string | undefined;
  toolbarOpen: boolean;
  onChange: CMSMDXEditorProps['onChange'];
  onSave: CMSMDXEditorProps['onSave'];
  /** What the live preview renders; `content` by default. */
  preview?: string;
  extraPlugins?: CMSMDXEditorProps['extraPlugins'];
}

function FragmentEditorSurface({
  EditorComponent,
  propsPanel,
  editorKey,
  content,
  savedContent,
  resolvedTheme,
  previewOpen,
  toolbarOpen,
  editorClassName,
  onChange,
  onSave,
  preview = content,
  extraPlugins,
}: FragmentEditorSurfaceProps) {
  // The props panel reads a selection shared across editors; a block from another or a disposed editor must not show.
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear again when the editor remounts under a new key.
  useEffect(() => {
    setSelectedBlock(null);
    return () => setSelectedBlock(null);
  }, [editorKey]);
  return (
    <div
      className={cn(
        'flex-1 overflow-hidden flex flex-row max-md:flex-col min-h-0',
        previewOpen && TEXT_EDITOR_ROW_WITH_PREVIEW_CLASS,
      )}
    >
      {/* `conloca-mdx-editor-surround` paints the area around the
            prose card with the host site's body bg (via the
            `--conloca-host-body-bg` bridge in site-styles). Same class
            MdxPageEditor uses — the two surfaces now share the
            surround treatment so a fragment visually matches the page
            it'll ultimately appear in. */}
      <div
        className={`flex-1 min-w-0 overflow-hidden conloca-mdx-editor-surround${resolvedTheme === 'dark' ? ' dark' : ''}`}
        data-theme={resolvedTheme}
      >
        <EditorComponent
          // Re-mount on locale switch so the editor re-initializes with
          // the new locale's markdown — `value` is read once on first
          // mount (the underlying BaseMDXEditor seeds its Lexical state
          // from the initial prop and doesn't reactively swap it).
          key={editorKey}
          value={content}
          toolbarOpen={toolbarOpen}
          fragment
          // Fragment content has no canonical page route, so we
          // synthesize one from the integration's
          // `fragmentPreviewRoute` option (defaults to `/` — see
          // `ConlocaCMSOptions` in `plugin-spa.ts`). The editor
          // then fetches that route's CSS and content-root wrapper
          // the same way it does for pages, so authoring a fragment
          // visually matches the host site instead of falling back
          // to the editor's bare chrome. Per-fragment overrides via
          // frontmatter (`previewRoute`) are on the roadmap for the
          // case where one fragment is tied to a specific layout.
          diffMarkdown={savedContent}
          previewRouteUrl={fragmentPreviewPathname()}
          onChange={onChange}
          onSave={onSave}
          extraPlugins={extraPlugins}
          className={editorClassName}
          autoFocus
          placeholder="Start writing your fragment…"
        />
      </div>
      {propsPanel}
      {previewOpen && (
        <div className={cn(TEXT_EDITOR_PREVIEW_PANE_CLASS, 'overflow-auto')}>
          <MDXLivePreview markdown={preview} />
        </div>
      )}
    </div>
  );
}

function isFragmentBackNavigation(blocker: ReturnType<typeof useUnsavedChangesGuard>, backHref: string) {
  const blockedPath = blocker.location?.pathname;
  const targetPath = parsePath(backHref).pathname;
  if (!blockedPath || !targetPath) return false;
  // Browser history percent-encodes Unicode; memory history may keep the same path literal.
  const pathBase = 'http://localhost';
  return new URL(blockedPath, pathBase).pathname === new URL(targetPath, pathBase).pathname;
}

function fragmentOrigin(searchParams: URLSearchParams) {
  const fromPage = searchParams.get('from') === 'page';
  const returnPageId = searchParams.get('pageId') || '';
  const returnsToPage = fromPage && returnPageId !== '';
  const backTarget = returnsToPage ? `/pages/${encodeURIComponent(returnPageId)}` : '/fragments';
  const backLabel = returnsToPage ? 'Back to page' : 'Back to fragments';
  return { fromPage, backTarget, backLabel };
}

/** The fragment editor's load failure, as the page editor's: the reason, Try again when it may help, the way back. */
function FragmentLoadFailure({
  message,
  onRetry,
  onBack,
}: {
  message: string;
  onRetry?: () => void;
  onBack: () => void;
}) {
  // No editor is coming: the embedding shell's toolbar lets the fragment's places go.
  useEffect(reportNoPage, []);
  return (
    <div className="flex h-full items-center justify-center bg-page p-6">
      <EmptyState
        eyebrow="ERROR"
        tone="danger"
        title="This fragment didn't load"
        description={loadFailureMessage(message)}
        actions={
          <>
            {onRetry && <Button onClick={onRetry}>Try again</Button>}
            <Button variant={onRetry ? 'secondary' : 'primary'} onClick={onBack}>
              Back to fragments
            </Button>
          </>
        }
      />
    </div>
  );
}
