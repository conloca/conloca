import { isContentLocale } from '@conloca/content-api/content-path';
import {
  getContentAPIClient,
  type LocaleVersion,
  metaString,
  StaleWriteError,
  type UpdateResult,
  useContentManifest,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import { AlertTriangleIcon, ArrowLeftIcon, Button, CopyField, EmptyState, IconButton } from '@conloca/ui';
import { useQuery } from '@tanstack/react-query';
import cn from 'clsx';
import {
  type Dispatch,
  type ElementType,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useEffect,
  useId,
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
import { usePagesAutosave } from '../../hooks/usePagesAutosave.js';
import { useTheme } from '../../hooks/useTheme.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import type { NoLook } from '../../host-style-probe.js';
import { downloadText } from '../../lib/download-text.js';
import { type FrameLiveDoc, useDocChannel } from '../../live/doc-channel.js';
import { heldFragmentEdit, setHeldFragmentEdit, setNotAppliedFragmentEdit } from '../../live/held-fragment-edits.js';
import { useLiveDoc, usePresencePeers } from '../../live/use-live.js';
import { useMdxComponents } from '../../mdx-components.js';
import { holdsDrafts, saveDrafts, setSelectedBlock } from '../../selected-block.js';
import { useSiteLanguages } from '../../site-languages.js';
import { useSiteRender } from '../../site-render.js';
import type { SaveState } from '../../types.js';
import { fragmentPreviewPathname, getUIConfig } from '../../ui-config.js';
import { isUnanswered, NOT_SAVED_UNANSWERED, SERVER_NOT_ANSWERING } from '../../utils/unanswered-save.js';
import { DraftNoticeStrip } from '../conflicts/EditorNoticeStrip.js';
import { PageDraftMenu } from '../conflicts/PageDraftMenu.js';
import { PeerAvatars, peoplePresent } from '../conflicts/PeerAvatars.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { ConflictDialog, OVERWRITE_KEEPS_LESS } from '../dialogs/ConflictDialog.js';
import { ErrorModal } from '../dialogs/ErrorModal.js';
import { LiveLeaveGuard, UnsavedChangesDialog } from '../dialogs/UnsavedChangesDialog.js';
import { useAskBeforeLocaleChange } from '../dialogs/WindowLeaveGuard.js';
import { FrameNoticeOutlet, FrameNoticeScope, FrameNotices } from '../notices/FrameNoticeRow.js';
import type { CMSMDXEditorProps } from './CMSMDXEditor.js';
import { EditorBodySkeleton } from './EditorBodySkeleton.js';
import { EditorChromeToggles } from './EditorChromeToggles.js';
import { EditorHeader, type LookPicker } from './EditorHeader.js';
import { TEXT_EDITOR_PREVIEW_PANE_CLASS, TEXT_EDITOR_ROW_WITH_PREVIEW_CLASS } from './editor-layout.js';
import { editorModules, useEditorModule } from './editor-modules.js';
import {
  FRAGMENT_STATUS_ID,
  FragmentEditorHeaderActions,
  FragmentSaveStatus,
  fragmentStatusText,
} from './FragmentEditorHeaderActions.js';
import {
  hasPendingFragmentSave,
  isMdxFragment,
  NOT_MDX_FRAGMENT,
  pendingFragmentSave,
  RECONNECT,
  trackFragmentSave,
  useFragmentContent,
  waitForFragmentSave,
} from './fragment-save-lifetime.js';
import { LocaleSelector } from './LocaleSelector.js';
import { loadFailureMessage } from './load-failure-message.js';
import type { FragmentPage } from './MDXLivePreview.js';
import { usePeerBlockOutlines } from './MdxPageEditor.js';
import type { Overwrite, StoredText } from './overwrite-clashes.js';
import { ChangedElsewhereNotice, useChangedElsewhere } from './use-changed-elsewhere.js';
import { useEntryDeadline } from './use-entry-deadline.js';
import { type HostChromeHandlers, useDraftChromeActions, useHostChrome } from './use-host-chrome.js';
import { useLiveFragmentBody } from './use-live-fragment-body.js';
import { useHoldsDrafts } from './use-page-body.js';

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

export function FragmentEditor(props: FragmentEditorProps = {}) {
  const { id = '' } = useParams();
  const [search] = useSearchParams();
  const locale = search.get('locale') ?? '';
  const requested = isContentLocale(locale) ? locale : '';
  const key = `${id}:${requested}`;
  const opening = { id, requested, search };
  // Only navigation replaces the write owner, never a lookup failure or retry.
  if (!useDocChannel()) return <SavedFragmentEditor key={key} {...props} opening={opening} />;
  return (
    <>
      <LiveLeaveGuard />
      <LiveFragmentRetries key={key} opening={opening} />
    </>
  );
}

const READ_TIMEOUT = 'The fragment took too long to load.';

type NotAppliedEdit = { reason: string; markdown: string; docKey: string };

/**
 * Try again on a failed open mounts the editor afresh, which opens the doc and reads the fragment again. The chosen
 * locale and the edits not applied outlive it: Try again reopens the locale that failed, and a queued edit exists
 * nowhere else.
 */
function LiveFragmentRetries({ opening }: { opening: FragmentOpening }) {
  const [attempt, setAttempt] = useState(0);
  const route = useFragmentRoute(opening);
  const [notAppliedQueue, setNotAppliedQueue] = useState<NotAppliedEdit[]>([]);
  // Leaving asks until each text is copied or dismissed: it exists nowhere else. Let go of here, from the queue as it
  // is, since a copy can end after its editor is gone.
  const shownQueue = useRef(notAppliedQueue);
  useLayoutEffect(() => {
    const closed = shownQueue.current[0];
    shownQueue.current = notAppliedQueue;
    if (closed && !notAppliedQueue.some((edit) => edit.docKey === closed.docKey)) {
      setNotAppliedFragmentEdit(closed.docKey, null);
    }
  }, [notAppliedQueue]);
  if (route.failure) return route.failure;
  return (
    <LiveFragmentEditor
      key={`${attempt}:${route.chosenLocale}`}
      route={route}
      onRetry={() => {
        if (!route.currentLocale) route.retryLookup();
        setAttempt((count) => count + 1);
      }}
      notAppliedQueue={notAppliedQueue}
      setNotAppliedQueue={setNotAppliedQueue}
    />
  );
}

/**
 * The co-editing branch: the body is bound to the fragment's shared doc, an MDX doc as on MDX pages. The site's save
 * check gates each write: an edit it refuses is held in the editor unsent, and the frame reports it held, so flushes
 * answer not ok and leaving asks.
 */
function LiveFragmentEditor({
  route,
  onRetry,
  notAppliedQueue,
  setNotAppliedQueue,
}: {
  route: FragmentRoute;
  onRetry: () => void;
  notAppliedQueue: NotAppliedEdit[];
  setNotAppliedQueue: Dispatch<SetStateAction<NotAppliedEdit[]>>;
}) {
  const { id, currentLocale, availableLocales, fromPage, backTarget, backLabel } = route;
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const { vocabulary } = useSiteRender();
  const descriptors = useMdxComponents();
  const [previewOpen, setPreviewOpen] = useEditorPref('conloca.mdxeditor.previewOpen');
  const [formattingOpen, setFormattingOpen] = useState(false);
  const embedded = getUIConfig().embeddedChrome === true;
  // The fragment as stored: its name and type; its body comes from the shared doc, opened only for an MDX row.
  const { data, isLoading, error, waitError, pendingOnArrival } = useFragmentContent(id, currentLocale);
  // Follow renames, but a missing or invalid refresh must not take the live replica away.
  const [lastMdx, setLastMdx] = useState<FragmentLoad['data']>(null);
  const mdx = data ?? lastMdx;
  if (mdx !== lastMdx) setLastMdx(mdx);
  const liveDoc = useLiveDoc(mdx ? { kind: 'mdx', id, locale: currentLocale } : null);
  const live = liveDoc.state === 'ready' ? liveDoc.live : undefined;
  useLiveFragmentBody(id || '', currentLocale, live);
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
  // A copy can end once its edit was dismissed or others queued behind it: it closes the edit it copied, or nothing.
  const closeNotApplied = () => setNotAppliedQueue((queue) => (queue[0] === notApplied ? queue.slice(1) : queue));
  const boundEntry = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per new editor; `entry` is its locale, see above.
  useEffect(() => {
    if (!live) return;
    const markdown = heldFragmentEdit(entry)?.markdown;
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

  const fragmentName = fragmentDisplayName(mdx, id);
  const title = useFragmentTitle(fragmentName);
  const deadline = useEntryDeadline(currentLocale, !mdx && isLoading && (!currentLocale || !pendingOnArrival));
  const failure =
    liveDoc.state === 'failed' ? liveDoc.message : mdx ? null : deadline.expired ? READ_TIMEOUT : (waitError ?? error);
  const absent = !isLoading && !mdx;
  // After a switch keep the picker mounted: the previous language may still have unsent edits to copy.
  if (!route.chosenLocale && (failure || absent)) return <FragmentLoadFailure message={failure} onRetry={onRetry} />;

  const editing = !!mdx && !!live && !!bound;
  if (!absent && !failure && !editing) {
    return <EditorBodySkeleton label="Loading fragment" header="fragment" preview={previewOpen} />;
  }

  const draftPage = editing ? draftToolsPage(id, currentLocale) : null;
  return (
    <div className="conloca-editor-route h-full flex flex-col bg-page">
      <FragmentHostChrome
        route={route}
        loaded={mdx?.localized}
        live={live}
        previewOpen={editing ? previewOpen : null}
        save={null}
        draftPage={draftPage}
        handlers={{
          exit: () => navigate(backTarget),
          locale: route.setChosenLocale,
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
          title={title}
          looks={editing ? route.look.picker : undefined}
          formatting={editing ? { open: formattingOpen, onOpenChange: setFormattingOpen } : undefined}
          actions={
            <>
              {editing && <PeerAvatars live={live} />}
              <LocaleSelector
                currentLocale={currentLocale}
                availableLocales={availableLocales}
                onChange={route.setChosenLocale}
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
          <DraftNoticeStrip id={id} locale={currentLocale} docKey={live.docKey} />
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
                          source={notApplied}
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
            EditorComponent={bound.mdxEditor.CMSMDXEditor}
            mdxEditor={bound.mdxEditor}
            id={id}
            look={route.look}
            editorKey={live.docKey}
            content={bound.value}
            // Live writes every change as made: the Diff view compares with the text opened, as the page editor's does.
            savedContent={bound.value}
            preview={preview}
            resolvedTheme={resolvedTheme}
            previewOpen={previewOpen}
            // Embedded, nothing in the frame toggles the formatting row: it is always shown.
            toolbarOpen={embedded || formattingOpen}
            editorClassName={resolvedTheme === 'dark' ? 'dark-theme' : undefined}
            // The live plugin writes every change; there is nothing to save.
            onChange={(next) => setPreview(next)}
            onSave={undefined}
            extraPlugins={bound.plugins}
          />
        </FrameNoticeScope>
      ) : (
        <div className="p-8 text-center text-muted">
          {failure ? loadFailureMessage(failure) : `No ${currentLocale} version of this fragment yet.`}
          {failure && <Button onClick={onRetry}>Try again</Button>}
        </div>
      )}
    </div>
  );
}

function SavedFragmentEditor({
  EditorComponent: override,
  opening,
}: FragmentEditorProps & { opening: FragmentOpening }) {
  const route = useFragmentRoute(opening);
  const mdxEditor = useEditorModule(editorModules.mdxEditor());
  const EditorComponent = override ?? mdxEditor?.CMSMDXEditor;
  const { id, currentLocale, availableLocales, fromPage, backTarget, backLabel } = route;
  const navigate = useNavigate();
  const contentClient = getContentAPIClient();
  const updateContent = useUpdateLocalized();
  const { resolvedTheme } = useTheme();
  const { vocabulary } = useSiteRender();
  const descriptors = useMdxComponents();
  // Why the last save was refused without writing, for the host flush to report.
  const refusalRef = useRef<string | undefined>(undefined);

  const backHref = useHref(backTarget);
  const currentEtagRef = useRef('');
  const [pendingLocaleSwitch, setPendingLocaleSwitch] = useState<string | null>(null);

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
  const [errorOperation, setErrorOperation] = useState<'save' | 'locale'>('save');

  const [content, setContent] = useState<string>('');
  // MDXEditorLib only reads `markdown` once on mount, so defer rendering the
  // editor until the loaded value has been written into state.
  const [isContentLoaded, setIsContentLoaded] = useState(false);
  const savedContentRef = useRef<string>('');
  const storedRef = useRef<StoredText>({ mdx: '', shown: '', opened: '' });

  const [saveState, setSaveState] = useState<SaveState>('idle');
  // A save has landed since this fragment and locale were opened: lets the status line keep saying the draft
  // is saved (and not necessarily published) once the button has settled back from "Saved".
  const [savedSinceOpen, setSavedSinceOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useEditorPref('conloca.mdxeditor.previewOpen');
  const [formattingOpen, setFormattingOpen] = useState(false);

  const {
    data: loadedContent,
    isLoading,
    error,
    pendingOnArrival,
    waitError,
    retrySaveWait,
    markLocaleLoaded,
  } = useFragmentContent(id, currentLocale);
  // Until selection, flush checks the outstanding writes, not the opening's recovery notice.
  const waitingForSave = pendingOnArrival && !!currentLocale;
  const deadline = useEntryDeadline(currentLocale, isLoading && !route.failure && !waitingForSave && !isContentLoaded);
  const saveIdentityRef = useFragmentSaveIdentity(id, currentLocale);

  useEffect(() => {
    // First-load gate: never re-seed from background refetches. TanStack
    // Query emits a new `loadedContent` ref on window-focus refetch, on
    // `useUpdateLocalized.onSuccess` (which calls `setQueryData`), and on
    // any cache invalidation — without this gate, the effect would call
    // `setContent(serverMdx)` and silently overwrite the user's typing.
    // Manual remote-reload remains available via the conflict dialog.
    // The confirmed payload, not a nonempty ETag or markdown string, proves the document arrived.
    if (!isContentLoaded && loadedContent) {
      currentEtagRef.current = loadedContent.localized.etag;
      const mdx = loadedContent.localized.content.mdx;
      storedRef.current = { mdx, shown: mdx, opened: mdx };
      savedContentRef.current = mdx;
      setContent(mdx);
      setIsContentLoaded(true);
    }
  }, [loadedContent, isContentLoaded]);

  const holdsTyped = useHoldsDrafts();
  const isDirty = isContentLoaded && (content !== savedContentRef.current || holdsTyped);
  const {
    save: queueSave,
    pendingRef: pendingSaveRef,
    blocksExit,
  } = useFragmentSaveQueue(saveIdentityRef.current, saveState, isDirty);
  const { newer, unseen } = useChangedElsewhere({
    read: loadedContent,
    etag: currentEtagRef.current,
    dirty: isDirty,
    busy: blocksExit,
  });
  // Counts the versions put in place of the text on screen.
  const [textVersion, setTextVersion] = useState(0);
  // Before the browser takes the next key, which would otherwise go into the text being replaced.
  useLayoutEffect(() => {
    if (!isContentLoaded || !isMdxFragment(newer, id, currentLocale) || holdsDrafts()) return;
    const { mdx } = newer.localized.content;
    const stored = storedRef.current;
    currentEtagRef.current = newer.localized.etag;
    // With the same text, as after a change to the front matter alone, the caret and the undo steps stay.
    if (mdx === stored.mdx && content === stored.shown) return;
    storedRef.current = mdxEditor?.storedAfterReload(stored, mdx) ?? { mdx, shown: mdx, opened: mdx };
    savedContentRef.current = mdx;
    if (mdx === content) return;
    setContent(mdx);
    setTextVersion((count) => count + 1);
  }, [newer, isContentLoaded, id, currentLocale, content, mdxEditor]);

  useEffect(() => {
    if (!isDirty && saveState === 'error') setSaveState('idle');
  }, [isDirty, saveState]);
  const blocker = useUnsavedChangesGuard(blocksExit);

  const editorClassName = resolvedTheme === 'dark' ? 'dark-theme' : undefined;
  const fragmentName = fragmentDisplayName(loadedContent, id);
  const title = useFragmentTitle(fragmentName);
  useEffect(() => {
    if (saveState !== 'saved') return undefined;
    const timer = setTimeout(() => setSaveState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [saveState]);

  const writeContent = async (
    newContent: string,
    saveIdentity: typeof saveIdentityRef.current,
    overwrite?: Overwrite,
  ): Promise<PersistStatus> => {
    if (!id || !mdxEditor) return 'error';
    setSaveState('saving');
    const reportConflict = async (refused: UpdateResult): Promise<PersistStatus> => {
      const text = await mdxEditor.textStoredUnder(contentClient, id, currentLocale, refused.currentEtag);
      if (saveIdentityRef.current !== saveIdentity) return 'error';
      setTheirs(text);
      setConflict(refused);
      setSaveState('conflict');
      return 'conflict';
    };

    let answered = false;
    try {
      const stored = storedRef.current;
      const mine = mdxEditor.editedMarkdown(stored.mdx, stored.shown, newContent);
      const mdx = overwrite?.mdx ?? mine;
      const result = await trackFragmentSave(
        contentClient,
        id,
        currentLocale,
        updateContent.mutateAsync({
          id,
          locale: currentLocale,
          data: { content: { mdx } },
          etag: overwrite?.etag ?? currentEtagRef.current,
        }),
      );
      answered = true;

      // A reply for another fragment or locale must not rebaseline this editor.
      if (saveIdentityRef.current !== saveIdentity) return 'error';

      if (result.success && result.etag) {
        // Otherwise text the author has not seen came along: the editor keeps its version until it shows that one.
        if (mdx === mine) currentEtagRef.current = result.etag;
        storedRef.current = { ...stored, mdx: mine, shown: newContent };
        savedContentRef.current = newContent;
        setSavedSinceOpen(true);
        setSaveState('saved');
        return 'saved';
      }

      if (result.reason === 'stale_write') return await reportConflict(result);

      throw new Error(`Save failed: ${result.reason}`);
    } catch (err) {
      if (saveIdentityRef.current !== saveIdentity) return 'error';
      // HTTP clients throw stale writes; storage adapters may resolve the same conflict as a result.
      if (err instanceof StaleWriteError) {
        return reportConflict({ success: false, reason: 'stale_write', currentEtag: err.currentEtag });
      }
      console.error('Failed to save fragment:', err);
      setErrorOperation('save');
      if (answered || !local || !isUnanswered(err)) reportSaveError('Failed to save fragment', err);
      else if (saveErrorSinkRef.current) saveErrorSinkRef.current(SERVER_NOT_ANSWERING);
      else showError(NOT_SAVED_UNANSWERED, err);
      setSaveState('error');
      return 'error';
    }
  };

  const persist = (newContent: string, overwrite?: Overwrite): Promise<PersistStatus> => {
    const identity = saveIdentityRef.current;
    return queueSave(
      identity,
      () => {
        refusalRef.current = undefined;
        if (!mdxEditor || !isContentLoaded || identity.id !== id || identity.locale !== currentLocale) {
          return Promise.resolve('error');
        }
        if (!overwrite && newContent === savedContentRef.current) return Promise.resolve('saved');
        const committed = flushRef.current;
        const refusal =
          mdxEditor.checkPicturesSave(newContent) ??
          mdxEditor.checkFragmentSave(newContent, committed.vocabulary, committed.descriptors);
        if (refusal) {
          setErrorOperation('save');
          reportSaveError(refusal.message);
          setSaveState('error');
          refusalRef.current = refusal.message;
          return Promise.resolve('error');
        }
        return writeContent(newContent, identity, overwrite);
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
    const hostDirty = isDirty && !bufferDiscarded;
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
          hasPendingFragmentSave(committed.contentClient, identity.id, identity.locale);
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
    void save();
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

  /** Saves the text as it is now, with what the field the caret is in holds. */
  const persistTyped = () => {
    saveDrafts();
    return flushRef.current.persist(flushRef.current.content);
  };

  const save = () => {
    // Explicit Save reclaims a discarded draft, but a clean shortcut must leave an ordinary locale read alone.
    const discarded = discardedBufferRef.current;
    if (discarded?.identity === saveIdentityRef.current && discarded.content === flushRef.current.content) {
      revokeLocaleIntent();
    }
    return persistTyped();
  };

  const handleLocaleChange = async (newLocale: string) => {
    if (newLocale === currentLocale || blocker.state !== 'unblocked') return;
    if (isDirty) {
      revokeLocaleIntent();
      setPendingLocaleSwitch(newLocale);
      return;
    }
    await switchLocale(newLocale);
  };

  const switchLocale = async (newLocale: string) => {
    if (!id) return;
    const identity = saveIdentityRef.current;
    const intent: FragmentExitIntent = { kind: 'locale', locale: newLocale };
    exitIntentRef.current = intent;
    const ownsIntent = () => exitIntentRef.current === intent && saveIdentityRef.current === identity;

    try {
      await waitForFragmentSave(pendingFragmentSave(contentClient, id, newLocale));
      if (!ownsIntent()) return;
      const newLocaleContent = await contentClient.getLocalized(id, newLocale);
      if (!ownsIntent()) return;
      if (!isMdxFragment(newLocaleContent, id, newLocale)) {
        throw new Error(newLocaleContent ? NOT_MDX_FRAGMENT : 'Not found');
      }
      exitIntentRef.current = null;
      currentEtagRef.current = newLocaleContent.localized.etag;
      const mdx = newLocaleContent.localized.content.mdx;
      storedRef.current = { mdx, shown: mdx, opened: mdx };
      savedContentRef.current = mdx;
      setContent(mdx);
      setSavedSinceOpen(false);
      setSaveState('idle');
      markLocaleLoaded(newLocaleContent);
      route.setChosenLocale(newLocale);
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
    await persistTyped();
  };

  const maskBufferFromHost = () => {
    // Mask this committed buffer before the locale read or router transition can yield to host Publish.
    discardedBufferRef.current = { identity: saveIdentityRef.current, content };
    flushRef.current = { ...flushRef.current, isDirty: false };
    notifyEditorDirtyChanged();
  };

  const continueLocaleSwitch = async () => {
    if (!pendingLocaleSwitch) return;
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
    setPendingLocaleSwitch(null);
  };

  const {
    intentRef: exitIntentRef,
    showNavigationDialog,
    continueNavigation,
    cancelNavigation,
  } = useFragmentExit({
    isDirty,
    saveState,
    blocker,
    onLocaleContinue: continueLocaleSwitch,
    onLocaleCancel: handleLocaleUnsavedCancel,
  });

  const timeout = deadline.expired ? READ_TIMEOUT : waitError;
  // Release the embedding shell's toolbar while the author decides whether to retry.
  useEffect(() => (timeout ? reportNoPage() : undefined), [timeout]);

  // The failure branch must come BEFORE the loading splash: a failed
  // load never produces content, so a splash-first ordering spins
  // forever and the user gets no error and no way back.
  // `getLocalized` resolves null (no error) for a missing entry, so a
  // settled query with nothing loaded is a failure too, not "loading".
  if (route.failure) return route.failure;
  if (currentLocale && !isLoading && !loadedContent && !isContentLoaded) {
    return <FragmentLoadFailure message={error} onRetry={retrySaveWait} />;
  }

  // Render the loading splash until we have the initial markdown — MDXEditorLib
  // only reads `markdown` once on mount, so we can't safely render the editor
  // with a placeholder empty string and update it later.
  if (!currentLocale || isLoading || !isContentLoaded || !EditorComponent || !mdxEditor) {
    const back = (pendingOnArrival || timeout) && (
      <Button variant="ghost" onClick={handleBack}>
        {backLabel}
      </Button>
    );
    if (timeout) {
      const retry = () => {
        deadline.restart();
        if (currentLocale) retrySaveWait();
        else route.retryLookup();
      };
      return (
        <div className="flex flex-col items-center justify-center h-full bg-page gap-4">
          <p className="px-4 text-center text-muted" role="alert">
            {timeout}
          </p>
          <Button onClick={retry}>Try again</Button>
          {back}
        </div>
      );
    }
    return (
      <div className="relative h-full">
        <EditorBodySkeleton
          label={back ? 'Finishing previous save' : 'Loading fragment'}
          header="fragment"
          preview={previewOpen}
        />
        {/* Overlay the notice so the skeleton does not move when the save finishes. */}
        {back && (
          <div className="absolute inset-x-4 top-1/2 flex -translate-y-1/2 flex-wrap items-center justify-center gap-3 rounded-[8px] border border-line bg-overlay px-4 py-2 text-muted">
            <span>Finishing previous save…</span>
            {back}
          </div>
        )}
      </div>
    );
  }

  // What "Overwrite theirs" stores for `mine` on screen; null for all of it.
  const mergedWith = (mine: string) =>
    conflict && theirs !== null && mdxEditor ? mdxEditor.overwriteClashes(storedRef.current, mine, theirs) : null;
  const merged = mergedWith(content);
  return (
    <div className="conloca-editor-route h-full flex flex-col bg-page">
      <FragmentHostChrome
        route={route}
        loaded={loadedContent?.localized}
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
          title={title}
          looks={route.look.picker}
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
      {unseen && <ChangedElsewhereNotice what="fragment" />}
      <SharedFragmentBanner fromPage={fromPage} />
      <FragmentEditorSurface
        EditorComponent={EditorComponent}
        mdxEditor={mdxEditor}
        id={id}
        look={route.look}
        editorKey={`${id}-${currentLocale}`}
        textVersion={textVersion}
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
          if (initialNormalize) {
            savedContentRef.current = next;
            storedRef.current.shown = next;
          }
        }}
        onSave={bindSaveShortcut ? handleSaveClick : undefined}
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

      {pendingLocaleSwitch && blocker.state === 'unblocked' && (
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
          what="fragment"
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
              const mine = flushRef.current.content;
              const mdx = mergedWith(mine);
              // The dialog promised to keep their other changes. It is drawn anew now and says that all of theirs goes.
              if (merged !== null && mdx === null) throw new Error(OVERWRITE_KEEPS_LESS);
              status = await flushRef.current.persist(mine, { etag: newEtag, mdx });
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

interface FragmentSaveIdentity {
  id: string;
  locale: string;
}

function useFragmentSaveIdentity(id: string, currentLocale: string) {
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
  isDirty,
  saveState,
  blocker,
  onLocaleContinue,
  onLocaleCancel,
}: {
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
    if (saveState === 'conflict') {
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

type FragmentLoad = ReturnType<typeof useFragmentContent>;

function fragmentDisplayName(loadedContent: FragmentLoad['data'], id: string | undefined) {
  return loadedContent?.localized?.name || id || 'fragment';
}

function useFragmentTitle(name: string) {
  const title = `Edit: fragments/${name}`;
  useEffect(() => {
    const prev = document.title;
    document.title = `${title} · Conloca CMS`;
    return () => {
      document.title = prev;
    };
  }, [title]);
  return title;
}

/**
 * With `embeddedChrome`, hands the fragment's header to the embedding shell's toolbar in place of `children` (the
 * header it draws on its own): what the toolbar shows and what its buttons do. Embedded it renders only the Recent
 * versions dialog the toolbar's ⋯ opens. Mounted only with the loaded editor, so a failure screen's `reportNoPage`
 * stands.
 */
function FragmentHostChrome({
  route,
  loaded,
  live,
  previewOpen,
  save,
  draftPage,
  handlers,
  children,
}: {
  route: FragmentRoute;
  /** This locale's stored version; none while it has none. */
  loaded: LocaleVersion | undefined;
  /** The shared doc while the fragment is edited live: its people are on the fragment too. */
  live?: Pick<FrameLiveDoc, 'docKey' | 'user'>;
  /** Whether the preview pane is open; `null` while there is nothing to preview. */
  previewOpen: boolean | null;
  save: ChromeState['save'];
  draftPage: PageRef | null;
  handlers: Required<Pick<HostChromeHandlers, 'exit' | 'locale' | 'preview'>> & Pick<HostChromeHandlers, 'save'>;
  children: ReactNode;
}) {
  const { id, currentLocale, availableLocales, backLabel } = route;
  const embedded = getUIConfig().embeddedChrome === true;
  // A missing version borrows another locale's name, but the picker must not wait for that lookup.
  const { data: manifest } = useContentManifest(embedded && !loaded?.name ? id : '');
  const version = loaded?.name ? loaded : Object.values(manifest?.locales ?? {}).find((other) => other?.name);
  const name = version?.name || id;
  // Named as the fragments list names it: its title, else its file name.
  const title = metaString(version?.meta.title) || name;
  const presence = usePresencePeers(live?.docKey ?? '');
  const draftActions = useDraftChromeActions(draftPage, title);
  const [changeLocale, localeQuestion] = useAskBeforeLocaleChange(handlers.locale);
  const picker = previewOpen === null ? undefined : route.look.picker;
  useHostChrome(
    embedded
      ? {
          page: { title, path: `fragments/${name}`, back: backLabel, settings: false },
          save,
          preview: previewOpen === null ? null : { pending: false, pressed: previewOpen },
          locale: { current: currentLocale, available: availableLocales },
          ...(picker && { looks: { current: picker.current, available: picker.available } }),
          peers: live ? peoplePresent(presence, live.user.id).map((peer) => ({ name: peer.user.name })) : [],
          drafts: draftPage !== null,
        }
      : null,
    {
      ...handlers,
      ...(picker && { look: picker.onChange }),
      locale: (locale) => {
        if (locale !== currentLocale && availableLocales.includes(locale)) changeLocale(locale);
      },
      versions: draftActions.versions,
      discard: draftActions.discard,
    },
  );
  if (!embedded) return children;
  return (
    <>
      {draftActions.dialog}
      {localeQuestion}
    </>
  );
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
  /** Loaded with the editor, not before the app shows. */
  mdxEditor: Pick<typeof import('./mdx-editor-bundle.js'), 'JsxPropsPanel' | 'MDXLivePreview' | 'rememberSelection'>;
  id: string;
  look: FragmentLook;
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
  textVersion?: CMSMDXEditorProps['textVersion'];
}

function FragmentEditorSurface({
  EditorComponent,
  mdxEditor,
  id,
  look,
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
  textVersion,
}: FragmentEditorSurfaceProps) {
  // The props panel reads a selection shared across editors; a block from another or a disposed editor must not show.
  // biome-ignore lint/correctness/useExhaustiveDependencies: clear again when the editor remounts under a new key.
  useEffect(() => {
    setSelectedBlock(null);
    return () => setSelectedBlock(null);
  }, [editorKey]);
  const { page, loading, namedPath, notice } = look;
  // Another look's wrapper can detach the text while focus is on the menu. Its selection comes back only when the
  // writer returns by keyboard, never over a click.
  const resume = useRef<{ target: Element; restore: () => void } | null>(null);
  return (
    <>
      {(notice || look.picker || page || loading) && (
        <p role="status" className={cn('shrink-0 text-xs text-muted', notice && 'px-4 py-2')}>
          {notice}
        </p>
      )}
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
          onBlurCapture={
            look.picker &&
            (({ target }) => {
              const restore = mdxEditor.rememberSelection(target);
              if (restore) resume.current = { target, restore };
            })
          }
          onPointerDownCapture={() => {
            resume.current = null;
          }}
          onFocusCapture={({ target }) => {
            if (target !== resume.current?.target) return;
            resume.current.restore();
            resume.current = null;
          }}
        >
          <EditorComponent
            // Re-mount on locale switch so the editor re-initializes with
            // the new locale's markdown — `value` is read once on first
            // mount (the underlying BaseMDXEditor seeds its Lexical state
            // from the initial prop and doesn't reactively swap it).
            key={editorKey}
            value={content}
            textVersion={textVersion}
            toolbarOpen={toolbarOpen}
            fragment
            diffMarkdown={savedContent}
            // A look changes only the styles. Putting it in the key would drop the caret and undo history.
            previewRouteUrl={loading ? null : (page?.pathname ?? namedPath ?? fragmentPreviewPathname())}
            fragmentId={page ? id : undefined}
            namedLook={namedPath !== undefined}
            onNoLook={look.onNoLook}
            onChange={onChange}
            onSave={onSave}
            extraPlugins={extraPlugins}
            className={editorClassName}
            autoFocus
            placeholder="Start writing your fragment…"
          />
        </div>
        <mdxEditor.JsxPropsPanel />
        {previewOpen && (
          <div className={cn(TEXT_EDITOR_PREVIEW_PANE_CLASS, 'overflow-auto')}>
            <mdxEditor.MDXLivePreview
              markdown={preview}
              page={loading ? 'loading' : page}
              fragmentId={page ? id : undefined}
              namedPath={namedPath}
            />
          </div>
        )}
      </div>
    </>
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

interface FragmentOpening {
  id: string;
  requested: string;
  search: URLSearchParams;
}

/**
 * The page a fragment was opened from. `'loading'` while it is read; `'unreadable'` when it cannot be, or has no
 * address in the fragment's language or the site's default one. Null without a page, or with one the site does not know.
 */
type OpenedFrom = FragmentPage | 'loading' | 'unreadable' | null;

interface FragmentLook {
  picker: LookPicker | undefined;
  namedPath: string | undefined;
  page: FragmentPage | null;
  loading: boolean;
  notice: string | null;
  onNoLook: (reason: NoLook) => void;
}

/** A page takes precedence over the browser's choice. Keep its failure separate: the chosen page can fail too. */
function useFragmentLook(openedFrom: OpenedFrom, fromPage: boolean): FragmentLook {
  const { dataBindings, siteBaseUrl } = getUIConfig();
  const looks = dataBindings?.fragmentLooks;
  const key = `conloca-fragment-look:${siteBaseUrl ?? ''}`;
  const [chosen, setChosen] = useState(() => (looks ? localStorage.getItem(key) : null));
  const [failedName, setFailedName] = useState<string>();
  const [failedPage, setFailedPage] = useState<{ pathname: string; reason: NoLook } | null>(null);
  const known = typeof openedFrom === 'object' ? openedFrom : null;
  const noLook = known && failedPage?.pathname === known.pathname ? failedPage.reason : null;
  const page = noLook ? null : known;
  const unreadable = openedFrom === 'unreadable' || noLook === 'unreadable';
  const available = useMemo(() => looks?.map(({ name }) => name), [looks]);
  const first = looks?.[0];
  const canChoose = !fromPage || unreadable;
  const current = canChoose && !failedName ? (looks?.find(({ name }) => name === chosen) ?? first) : first;
  const picker =
    canChoose && current && available
      ? {
          current: current.name,
          available,
          onChange(name: string) {
            if (!available.includes(name)) return;
            setFailedName(undefined);
            setChosen(name);
            localStorage.setItem(key, name);
          },
        }
      : undefined;
  const loading = openedFrom === 'loading';
  const notice =
    canChoose && failedName
      ? `The ${failedName} page could not be loaded. Showing the usual look.`
      : unreadable
        ? 'The look of this page could not be loaded. Showing the usual look.'
        : null;
  return {
    page,
    loading,
    picker,
    notice,
    namedPath: page || loading ? undefined : current?.path,
    onNoLook(reason: NoLook) {
      if (page) setFailedPage({ pathname: page.pathname, reason });
      else if (current && current !== first) setFailedName(current.name);
    },
  };
}

interface FragmentRoute {
  id: string;
  currentLocale: string;
  chosenLocale: string | null;
  setChosenLocale: (locale: string) => void;
  availableLocales: string[];
  retryLookup: () => void;
  failure: ReactNode;
  fromPage: boolean;
  look: FragmentLook;
  backTarget: string;
  backLabel: string;
}

function useFragmentRoute({ id, requested, search }: FragmentOpening): FragmentRoute {
  const fromPage = search.get('from') === 'page';
  const page = fromPage && search.get('pageId');
  const suffix = requested ? `?locale=${encodeURIComponent(requested)}` : '';
  const backTarget = page ? `/pages/${encodeURIComponent(page)}${suffix}` : '/fragments';
  const backLabel = page ? 'Back to page' : 'Back to fragments';

  // An opening must not join an older in-flight read or accept a warm cache as confirmation.
  const opening = useId();
  const client = getContentAPIClient();
  // A list that arrives later changes what the picker offers, never the language already open.
  const config = useSiteLanguages();
  const [initialLocale, setInitialLocale] = useState(requested);
  const [chosenLocale, setChosenLocale] = useState<string | null>(null);
  const [siteAttempt, setSiteAttempt] = useState(0);
  const [manifestAttempt, setManifestAttempt] = useState(0);
  const sites = useQuery({
    queryKey: ['sites', opening, siteAttempt],
    queryFn: () => client.getSitesConfig(),
    enabled: !config?.list?.length || !config.defaultLocale,
    gcTime: 0,
    staleTime: 'static',
  });
  const manifest = useQuery({
    queryKey: ['fragment', opening, id, manifestAttempt],
    queryFn: () => client.getContentManifest(id),
    enabled: !initialLocale,
    gcTime: 0,
  });
  const locales = sites.data?.globalLocales;
  const preferred =
    config?.defaultLocale ??
    Object.values(sites.data?.sites ?? {})[0]?.defaultLocale ??
    locales?.[0] ??
    (sites.data ? 'en' : '');
  // Replace only unanswered mandatory reads. The picker needs the successful list for the entire opening.
  const retryLookup = () => {
    if (!preferred) setSiteAttempt(siteAttempt + 1);
    if (!manifest.isSuccess) setManifestAttempt(manifestAttempt + 1);
  };
  const configured = config?.list?.length ? config.list : locales?.length ? locales : preferred ? [preferred] : [];
  // A shared fragment can open outside the site's languages, and a list that arrives late may lack one chosen before it
  // came. Keep a way back to those versions after switching.
  const availableLocales = [...new Set([...configured, initialLocale, chosenLocale ?? ''])].filter(Boolean);
  let failure = null;
  if (!initialLocale) {
    const error = manifest.error ?? (!preferred && sites.error);
    if (error) {
      failure = <FragmentLoadFailure message={error.message} onRetry={retryLookup} />;
    } else if ((manifest.isPending && manifest.isPaused) || (!preferred && sites.isPaused)) {
      failure = <FragmentLoadFailure message={RECONNECT} />;
    } else if (preferred && manifest.isSuccess) {
      const versions = manifest.data?.locales;
      const version = versions && (versions[preferred] ?? Object.values(versions).find(Boolean));
      if (version) setInitialLocale(version.locale);
      else failure = <FragmentLoadFailure message={null} />;
    }
  }
  const currentLocale = chosenLocale ?? initialLocale;
  const pageRead = useContentManifest(page || '');
  const pageDeadline = useEntryDeadline(page || '', pageRead.isLoading);
  let openedFrom: OpenedFrom = null;
  if (page && pageRead.data === undefined) {
    openedFrom = pageRead.isLoading && !pageDeadline.expired ? 'loading' : 'unreadable';
  } else if (pageRead.data?.kind === 'page') {
    const { collection, locales: versions } = pageRead.data;
    const pathname = versions[currentLocale]?.pathname ?? versions[preferred]?.pathname;
    if (pathname) openedFrom = { pathname, collection };
    else openedFrom = !preferred && sites.isLoading ? 'loading' : 'unreadable';
  }
  return {
    id,
    currentLocale,
    chosenLocale,
    setChosenLocale,
    availableLocales,
    retryLookup,
    failure,
    fromPage,
    look: useFragmentLook(openedFrom, fromPage),
    backTarget,
    backLabel,
  };
}

/** The fragment editor's load failure, as the page editor's: the reason, Try again when it may help, the way back. */
function FragmentLoadFailure({ message, onRetry }: { message: string | null; onRetry?: () => void }) {
  const navigate = useNavigate();
  const retry = message && onRetry;
  // No editor is coming: the embedding shell's toolbar lets the fragment's places go.
  useEffect(reportNoPage, []);
  return (
    <div className="flex h-full items-center justify-center bg-page p-6">
      <EmptyState
        eyebrow="ERROR"
        tone="danger"
        title="This fragment didn't load"
        description={loadFailureMessage(message || 'Not found')}
        actions={
          <>
            {retry && <Button onClick={retry}>Try again</Button>}
            <Button variant={retry ? 'secondary' : 'primary'} onClick={() => navigate('/fragments')}>
              Back to fragments
            </Button>
          </>
        }
      />
    </div>
  );
}
