import type { DataContext, LocalizedEntry, UpdateResult } from '@conloca/content-api-client';
import { Monitor01Icon, Phone01Icon, Phone02Icon } from '@conloca/ui';
import { type Config, createUsePuck, type Permissions, type Plugin } from '@puckeditor/core';
import cn from 'clsx';
import React, { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushOpenEditor, notifyEditorDirtyChanged, registerEditorFlushHandler } from '../../editor-flush.js';
import { useCanvasSaveShortcut } from '../../frame/save-shortcut.js';
import { useCanvasTheme } from '../../hooks/useCanvasTheme.js';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard.js';
import { downloadText } from '../../lib/download-text.js';
import type { FrameLiveDoc } from '../../live/doc-channel.js';
import {
  createPuckBinding,
  PeerOutline,
  type PuckBinding,
  PuckBindingProvider,
  PuckHeldNotice,
  PuckLiveBridge,
  trackFieldResolves,
  useCanvasUndoKeys,
} from '../../live/puck-binding.js';
import { useLiveStatus, usePresencePeers } from '../../live/use-live.js';
import { mergeDefaultProps } from '../../merge-default-props.js';
import { saveDraftsSettled } from '../../selected-block.js';
import { wrapSiteCSS } from '../../site-css-layer.js';
import { useSiteStyles } from '../../site-styles.js';
import type { SaveState } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { peoplePresent } from '../conflicts/PeerAvatars.js';
import { DraftPageContext, PuckNoticeStrip, takePageFieldsRequest } from '../conflicts/PuckConflicts.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { ConflictDialog } from '../dialogs/ConflictDialog.js';
import { UnsavedChangesDialog } from '../dialogs/UnsavedChangesDialog.js';
import { ImageFieldRender } from '../fields/ImageField.js';
import { decisionCount } from '../notices/frame-notices.js';
import { toast } from '../toast.js';
import { type ClosedDraft, ClosedPageDraft } from './closed-draft.js';
import { DrawerItemOverride, PUCK_ROOT_DROP_ZONE } from './DrawerItemOverride.js';
import { withDraftMediaRendering } from './draft-media-config.js';
import { CanvasPageContext, EditorFrameBoundary } from './EditorFrame.js';
import { PUCK_LAYOUT_GEOMETRY_CLASS } from './editor-layout.js';
import { PageEditorHeaderActions } from './PageEditorHeaderActions.js';
import { BoundDataProvider, PuckBoundDataBridge } from './PuckBoundData.js';
import { PuckUndoRedo } from './PuckUndoRedo.js';
import { PuckWithUntouchedMetadata } from './PuckWithUntouchedMetadata.js';
import {
  AutosaveNotices,
  createPuckAutosave,
  PuckAutosaveBridge,
  PuckAutosaveContext,
  useAutosaveShortcut,
  useSaveBeforeLeaving,
} from './page-autosave.js';
import {
  FieldsWithPageSettingsHint,
  PageSettingTargetsProvider,
  usePageSettingTargets,
} from './page-setting-targets.js';
import { ACTION_BAR_CANVAS_CSS, PuckActionBar } from './puck-action-bar.js';
import { withConlocaLabelIcons } from './puck-label-icons.js';
import type { PutWriter, WriterState } from './put-writer.js';
import { useDraftChromeActions, useHostChrome } from './use-host-chrome.js';
import { useHoldsDrafts } from './use-page-body.js';
import { usePagePreview } from './usePagePreview.js';

export { usePutWriter } from './use-put-writer.js';

interface PageEditorProps {
  entry: LocalizedEntry; // The full localized entry
  config: Config; // Puck config
  /** The part of `config` a new list of fragments leaves as it is, so its blocks stay mounted on the canvas. */
  siteConfig?: Config;
  metadata?: DataContext; // The page's data context, for every block's resolveData and render
  resolvedWith?: DataContext; // The data context the entry's blocks were resolved with
  availableLocales: string[];
  onSave: (data: any, forceEtag?: string) => Promise<UpdateResult>;
  /** Puck reported a change of a page saved with Save, other than new bound data. Keep it stable. */
  onEdit?: () => void;
  onBack: () => void;
  /** Opens Page settings; `field` is a page setting a block showed on the canvas, to open the dialog at. */
  onOpenMetadata: (field?: string) => void;
  onLocaleChange?: (locale: string) => void;
  onReload?: () => void;
  /** Set while the page is closed over its unsaved edits, which this editor keeps. */
  closed?: ClosedDraft | null;
  onPublish?: () => void;
  /** The page's live replica: edits go into it as they happen, and there is no Save. */
  live?: FrameLiveDoc;
  /** Saves the page by itself: there is no Save, and `onSave` is not used. */
  autosave?: PutWriter;
  /** The autosave's last save still has no answer after a while. */
  answerLate?: boolean;
}

/** Saves what the autosave still holds, answered as a Save. */
async function saveNow(writer: PutWriter): Promise<'saved' | 'conflict' | 'error'> {
  if ((await flushOpenEditor()).ok) return 'saved';
  return writer.state().conflicts.length > 0 ? 'conflict' : 'error';
}

const NOTHING_TO_SAVE: WriterState = { status: 'idle', pending: false, conflicts: [], refusal: null };
const noWriterState = () => NOTHING_TO_SAVE;
const noWriter = () => () => {};

/** What the editor says when a save is refused for the page's size or the server's memory; the edits stay unsaved. */
const SAVE_REFUSAL_MESSAGES = new Map<string, string>([
  ['page_too_large', 'This page is too large to save. Remove some content, then save again.'],
  ['busy', 'Too many large pages are open on this branch. Try again in a moment.'],
]);

const viewports = [
  { width: 375, height: 'auto' as const, label: 'Mobile', icon: <Phone01Icon size={16} /> },
  { width: 768, height: 'auto' as const, label: 'Tablet', icon: <Phone02Icon size={16} /> },
  { width: 1280, height: 'auto' as const, label: 'Desktop', icon: <Monitor01Icon size={16} /> },
];

/**
 * The canvas options, a module constant on purpose. `<Puck>` re-runs its canvas viewport effect whenever `iframe`
 * changes identity (https://github.com/puckeditor/puck/pull/1864, open against 0.23), and while the undo history
 * still holds only its first entry that effect overwrites the entry with the page as it is by then. This editor
 * re-renders on every edit, so an inline object would replace the loaded page in the history with the result of the
 * first edit before Puck records that edit: Undo would then flip the history buttons and leave the edit on the canvas.
 *
 * The canvas shows the SITE, so it gets the site's stylesheets and nothing else. Puck's default mirrors this admin
 * document's head into the iframe, which for a consumer whose editor and site are separate apps means the CMS
 * chrome's own CSS lands on top of the page being edited — Tailwind's preflight there flattens headings the site
 * styles by element rather than by utility class.
 */
const CANVAS_IFRAME = { syncHostStyles: false };

/**
 * No plugins, a module constant on purpose. Without the prop `<Puck>` 0.23 makes a new empty list each time `config` or
 * `metadata` changes, as after every save, and builds each slot anew for it: the blocks in a container mount again on
 * the canvas, and the text being typed there loses the caret and the keys that follow.
 */
const NO_PLUGINS: Plugin[] = [];

/**
 * Stable field type overrides for Puck.
 * Defined at module level to maintain referential stability across renders.
 * This prevents Puck from re-creating field components on every render,
 * which would cause input focus loss on each keystroke.
 */
const fieldTypeOverrides = {
  image: ({ onChange, value }: { onChange: (val: string) => void; value: string }) => (
    <ImageFieldRender value={value || ''} onChange={onChange} />
  ),
  text: ({
    value,
    onChange,
    children,
    field,
  }: {
    value: string;
    onChange: (val: string) => void;
    children: React.ReactNode;
    field: { metadata?: { fieldKind?: string } };
  }) => {
    if (field?.metadata?.fieldKind === 'image') {
      return <ImageFieldRender value={value || ''} onChange={onChange} />;
    }
    // Non-image text fields: render default Puck field
    return <>{children}</>;
  },
};

const drawerItemOverride = ({ children, name }: { children: React.ReactNode; name: string }) => (
  <DrawerItemOverride name={name}>{children}</DrawerItemOverride>
);

/**
 * With `embeddedChrome` Puck's right panel follows the selection: shown while a block is selected, hidden otherwise so
 * the canvas gets its width, unless Review just opened the page's own fields there.
 */
function RightPanelFollowsSelection() {
  const selected = usePuck((state) => state.appState.ui.itemSelector !== null);
  const dispatch = usePuck((state) => state.dispatch);
  React.useEffect(() => {
    // Taken on every change, so a request is never left over for a later deselect.
    const pageFields = takePageFieldsRequest();
    dispatch({ type: 'setUi', ui: { rightSideBarVisible: selected || pageFields } });
  }, [dispatch, selected]);
  return null;
}

/**
 * Puck copies the config's categories as it mounts, and an undo brings back the copy of its step. The fragments in them
 * change while the page is open, so this shows the current ones in the block list.
 */
function BlockListBridge() {
  const categories = usePuck((state) => state.config.categories);
  const shown = usePuck((state) => state.appState.ui.componentList);
  const dispatch = usePuck((state) => state.dispatch);
  React.useEffect(() => {
    const componentList = { ...shown };
    let changed = false;
    for (const [name, { title, visible, components }] of Object.entries(categories ?? {})) {
      if (shown[name]?.components === components) continue;
      componentList[name] = { title, visible, ...shown[name], components };
      changed = true;
    }
    if (changed) dispatch({ type: 'setUi', ui: { componentList } });
  }, [categories, shown, dispatch]);
  return null;
}

/**
 * Inside <Puck>, beside its UI: the bridges of the live binding and of the autosave (inert without one), the bridges that
 * show changed bound data and fragments, the right panel's selection rule and the canvas's Undo and Redo with
 * `embeddedChrome`, and, with draft tools, the notices above it. Without draft tools the layout stays exactly as it was.
 */
const livePuck = ({ children }: { children: React.ReactNode }) => {
  const { draftTools, embeddedChrome } = getUIConfig();
  const bridges = (
    <>
      <PuckLiveBridge />
      <PuckBoundDataBridge />
      <PuckAutosaveBridge />
      <BlockListBridge />
      {embeddedChrome && (
        <>
          <RightPanelFollowsSelection />
          <PuckUndoRedo />
        </>
      )}
    </>
  );
  return draftTools ? (
    <div className="flex h-full flex-col">
      {bridges}
      <PuckNoticeStrip />
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  ) : (
    <>
      {bridges}
      {children}
    </>
  );
};

/** With `embeddedChrome` the shell's toolbar shows the header's actions, so Puck renders no header. */
const NO_HEADER = () => <></>;

/** A held replica takes no more edits: Puck shows it read-only. */
const NO_EDITS: Partial<Permissions> = { drag: false, duplicate: false, delete: false, edit: false, insert: false };

/** On the canvas's scaled-down view (about half size) this still reads at a normal text size. */
const EMPTY_PAGE_HINT_FONT_SIZE = '24px';

const EMPTY_PAGE_HINT = 'Drag a block here, or double-click one in the list';

const EMPTY_PAGE_HINT_DECLARATIONS = [
  `content: ${JSON.stringify(EMPTY_PAGE_HINT)}`,
  'display: flex',
  'align-items: center',
  'justify-content: center',
  'box-sizing: border-box',
  'height: 100%',
  'min-height: inherit',
  'padding: 16px',
  'text-align: center',
  'font-family: var(--puck-font-family)',
  `font-size: ${EMPTY_PAGE_HINT_FONT_SIZE}`,
  'color: var(--puck-color-grey-05)',
].join('; ');

const CAN_INSERT_ATTRIBUTE = 'data-conloca-can-insert';
const CAN_INSERT_SELECTOR = `html[${CAN_INSERT_ATTRIBUTE}]`;

/**
 * An editing rule the preview canvas gets from the CMS. The <Puck> below
 * opts out of Puck's host-style mirror, so main.css never reaches the canvas;
 * IframeBridge injects this instead.
 *
 * Puck paints an empty drop area with its selection tint so it reads as a drop
 * target. On a new page the empty root area fills the canvas, so that tint
 * reads as a blue page background. An empty area keeps only Puck's dashed
 * outline, in grey. The colours are set through Puck's slot theming tokens,
 * which Puck's own drop-area rules read, and only on `:empty` areas: an area
 * holding blocks, or one showing a drop preview (Puck inserts the preview as
 * a child), keeps Puck's highlight. `[data-puck-dropzone]` is the attribute
 * Puck puts on every drop area; matching class names would also catch Puck's
 * drop-position line and hide it.
 *
 * A page with no blocks also says how to add one: the empty root area is the
 * whole canvas, so a line of text centred in it is where an author looks first.
 * It is the area's `::before`, so it goes as soon as the area holds a block or
 * a drop preview, and it never becomes content that can be saved. It is sized
 * for the canvas's scaled-down view, where it must stay readable. It shows in
 * edit mode only (the interactive preview renders the published page) and only
 * while the editor marks the canvas as one that can take a block, because both
 * ways the hint names do nothing when no block may be inserted.
 */
const EMPTY_DROP_AREA_CSS = [
  '[data-puck-dropzone]:empty { --puck-slot-color-bg: transparent; --puck-slot-color-border: var(--puck-color-grey-06); }',
  `${CAN_INSERT_SELECTOR} [data-puck-entry][data-puck-preview-mode="edit"] [data-puck-dropzone="${PUCK_ROOT_DROP_ZONE}"]:empty::before { ${EMPTY_PAGE_HINT_DECLARATIONS} }`,
].join('\n');

/**
 * The selected block's outline gets a halo of the opposite tone, so one of the two reaches 3:1 on whatever the
 * block paints behind it (WCAG 1.4.11). Puck insets the 2px outline, so the outer halo never touches the block's fill;
 * on the dark canvas, where the light outline falls to 2:1 on a mid-tone fill, a second band inside it does.
 */
const SELECTION_HALO =
  '[class*="_DraggableComponent--isSelected_"] > [class*="_DraggableComponent-overlayWrapper_"] > [class*="_DraggableComponent-overlay_"]';

/**
 * A block's overlay before Puck has measured the block: it has no size yet. A block that renders again meanwhile (the
 * pointer enters it, the canvas zoom changes) made Puck take the action bar for one off the page's left edge and pin
 * it there, stretched over the whole block and taking its clicks for as long as the block stayed selected.
 */
const UNMEASURED_OVERLAY = '[data-puck-overlay]:not([style*="width"])';

/**
 * Puck's colours for the canvas iframe, which gets no host styles (`CANVAS_IFRAME`): the `--puck-color-*` overrides
 * of `main.css` (its "Puck re-skinned" `:root` and `.dark` blocks), resolved to literals because the iframe has neither
 * `--color-grey-*` nor `--conloca-ds-*`. Keyed to the iframe's own `.dark`, the canvas theme. Never fonts or
 * `--color-*`: those would reach the site's page. `CanvasPuckColoursMatchTheEditor` fails if these drift.
 */
const PUCK_CANVAS_TOKENS_CSS = `:root {
  --puck-color-grey-01: #1c1917; --puck-color-grey-02: #292524; --puck-color-grey-03: #44403c;
  --puck-color-grey-04: #57534e; --puck-color-grey-05: #78716c; --puck-color-grey-06: #928c87;
  --puck-color-grey-07: #bab6b2; --puck-color-grey-08: #d6d3d1; --puck-color-grey-09: #e7e5e4;
  --puck-color-grey-10: #eeedec; --puck-color-grey-11: #f5f5f4; --puck-color-grey-12: #fafaf9;
  --puck-color-white: #fff; --puck-color-black: #0c0a09;
  --puck-color-azure-01: #0c0a09; --puck-color-azure-02: #0c0a09; --puck-color-azure-03: #44403c;
  --puck-color-azure-04: #292524; --puck-color-azure-05: #292524; --puck-color-azure-06: #78716c;
  --puck-color-azure-07: #a8a29e; --puck-color-azure-08: #44403c; --puck-color-azure-09: #d8f999;
  --puck-color-azure-10: #ecfcca; --puck-color-azure-11: #f7fee7; --puck-color-azure-12: #f7fee7;
}
:root.dark {
  --puck-color-grey-01: #fafaf9; --puck-color-grey-02: #eeedec; --puck-color-grey-03: #e7e5e4;
  --puck-color-grey-04: #d6d3d1; --puck-color-grey-05: #bab6b2; --puck-color-grey-06: #928c87;
  --puck-color-grey-07: #78716c; --puck-color-grey-08: #57534e; --puck-color-grey-09: #44403c;
  --puck-color-grey-10: #292524; --puck-color-grey-11: #221f1d; --puck-color-grey-12: #1c1917;
  --puck-color-white: #1c1917; --puck-color-black: #fafaf9;
  --puck-color-azure-01: #d6d3d1; --puck-color-azure-02: #d6d3d1; --puck-color-azure-03: #e7e5e4;
  --puck-color-azure-04: #f5f5f4; --puck-color-azure-05: #e7e5e4; --puck-color-azure-06: #a8a29e;
  --puck-color-azure-07: #78716c; --puck-color-azure-08: #e7e5e4; --puck-color-azure-09: #40472d;
  --puck-color-azure-10: #303523; --puck-color-azure-11: #1c2013; --puck-color-azure-12: #1c2013;
}
${SELECTION_HALO} { box-shadow: 0 0 0 2px #fff; }
:root.dark ${SELECTION_HALO} { box-shadow: 0 0 0 2px #0c0a09, inset 0 0 0 4px #0c0a09; }
${UNMEASURED_OVERLAY} { display: none; }`;

const usePuck = createUsePuck();

/** Whether any block may be added to the page: the hint's two ways of adding one both need it. */
function usePageCanTakeAnInsert(): boolean {
  return usePuck((state) => Object.keys(state.config.components).some((type) => state.getPermissions({ type }).insert));
}

/** Reports the colour scheme the canvas page is drawn in, which decides the surface behind it (`data-canvas-surface`). */
const CanvasSurfaceContext = React.createContext<(scheme: 'light' | 'dark') => void>(() => {});
/**
 * Where the canvas surface the page was last drawn on is kept between editor openings, per site: an embedding app may
 * serve several sites' editors from one origin, so they are told apart by the configured site URL.
 */
const canvasSurfaceKey = () => `conloca-canvas-surface:${getUIConfig().siteBaseUrl ?? ''}`;

/**
 * Bridges CMS editor state into Puck's preview iframe.
 *
 * 1. Propagates the author's canvas theme (light/dark) onto the iframe's
 *    `<html>` via the `.dark` class, `data-theme` and, where the site has a
 *    dark mode of its own, `color-scheme` — the iframe has its own document
 *    so the host theme does not cascade in automatically.
 *
 * 2. Injects host-site CSS (registered via `useSiteStyles`) directly into
 *    the iframe `<head>` as `<style data-conloca-site-styles>` tags. This
 *    keeps the site's CSS out of the CMS admin's parent document, so host
 *    rules (e.g. `body { color: var(...) }`) cannot cascade into Puck's
 *    chrome — the iframe is the only intended consumer.
 *
 *    The `<Puck>` below turns off Puck's host-style mirror (`CANVAS_IFRAME`),
 *    so the iframe head holds only Puck's own interaction CSS, the
 *    empty-drop-area rule (point 3), the page-setting cursor rule (point 4)
 *    and these tags. Nothing else touches them, so they are appended on
 *    every `siteStyles` or canvas theme change and removed on cleanup.
 *
 * 3. Injects Puck's colours (`PUCK_CANVAS_TOKENS_CSS`), `EMPTY_DROP_AREA_CSS` and `ACTION_BAR_CANVAS_CSS` once per
 *    iframe document.
 *
 * 4. Makes the parts blocks mark with pageSettingAttributes clickable in edit
 *    mode: Puck overlay portals with a pointer cursor; a click opens Page
 *    settings at that field (for example `publishAt` for a printed post date).
 *
 * Defined at module scope so `overrides` keeps a stable reference (see
 * the `useMemo` below); state flows in via React context / subscribers,
 * not via closures — this keeps field components from remounting on
 * every keystroke.
 */
export function IframeBridge({ children, document: iframeDoc }: { children: React.ReactNode; document?: Document }) {
  const { canvasTheme } = useCanvasTheme();
  const siteStyles = useSiteStyles();
  usePageSettingTargets(iframeDoc);
  useCanvasSaveShortcut(iframeDoc);

  const setSurface = React.useContext(CanvasSurfaceContext);

  React.useEffect(() => {
    const view = iframeDoc?.defaultView;
    if (!iframeDoc?.head || !view) return undefined;
    const head = iframeDoc.head;

    // Site CSS is re-homed into one top-level `conloca-site` layer. Puck's
    // tokens live in `@layer puck-tokens` and its overlay and selection
    // rules are unlayered, so a site wrapped in one layer can never override
    // the editing controls. The site's own layers keep their internal order
    // as `conloca-site.*`.
    //
    // The hoisting rules live in `wrapSiteCSS` — see that module for why
    // `@import` and `@property` must escape the layer block. Extracted so
    // they can be unit-tested: both were silently dropping real declarations
    // here, which made a correctly served stylesheet look inert.
    const tags = siteStyles.map((css) => {
      const tag = iframeDoc.createElement('style');
      tag.setAttribute('data-conloca-site-styles', '');
      tag.textContent = wrapSiteCSS(css);
      head.appendChild(tag);
      return tag;
    });

    // The canvas theme, after the site's styles are in so the scheme the site declares can be read.
    const html = iframeDoc.documentElement;
    // Many Astro sites key dark tokens off `[data-theme="dark"]` (Starlight,
    // shadcn patterns, custom theme setups). Set both so the preview matches
    // the site's active scheme regardless of which convention it uses. A site
    // with neither has no dark mode, and these change nothing on it.
    const switchTo = (theme: 'light' | 'dark') => {
      html.classList.toggle('dark', theme === 'dark');
      html.setAttribute('data-theme', theme);
    };
    // The page's paper and ink, which a site dark by its class switch alone changes without any colour scheme.
    const look = () =>
      [html, iframeDoc.body]
        .map((el) => `${view.getComputedStyle(el).color}${view.getComputedStyle(el).backgroundColor}`)
        .join();
    html.style.colorScheme = '';
    switchTo('light');
    const lightLook = look();
    switchTo(canvasTheme);
    // `color-scheme` only where the site declares the canvas theme among its own (`light dark`), as the host-style
    // probe does: forced dark, a light-only page would show the browser's dark canvas and ink, which its published
    // page never does.
    if (view.getComputedStyle(html).colorScheme.split(/\s+/).includes(canvasTheme)) {
      html.style.colorScheme = canvasTheme;
    }
    const darkScheme = view.getComputedStyle(html).colorScheme.split(/\s+/).includes('dark');
    setSurface(darkScheme || (canvasTheme === 'dark' && look() !== lightLook) ? 'dark' : 'light');

    return () => {
      for (const tag of tags) tag.remove();
    };
  }, [iframeDoc, siteStyles, canvasTheme, setSurface]);

  // Its own tag, not a site-styles one: this is the editor's rule, present
  // whether or not the site registers styles. It stays unlayered, so no site
  // rule in `conloca-site` can override it.
  React.useEffect(() => {
    if (!iframeDoc?.head) return undefined;
    const tag = iframeDoc.createElement('style');
    tag.setAttribute('data-conloca-empty-drop-area', '');
    tag.textContent = `${PUCK_CANVAS_TOKENS_CSS}\n${EMPTY_DROP_AREA_CSS}\n${ACTION_BAR_CANVAS_CSS}`;
    iframeDoc.head.appendChild(tag);
    return () => tag.remove();
  }, [iframeDoc]);

  return <>{children}</>;
}

/**
 * `IframeBridge` for the canvas inside <Puck>: also marks the canvas document while the page can take a block, which
 * the empty-page hint in `EMPTY_DROP_AREA_CSS` waits for, and shows the page in its editor frame. Separate because the
 * marker reads Puck's state, so it only works inside <Puck>, while the bridge also renders on its own.
 */
function IframeWithInsertMarker({ children, document: iframeDoc }: { children: React.ReactNode; document?: Document }) {
  const canTakeAnInsert = usePageCanTakeAnInsert();
  useCanvasUndoKeys(iframeDoc);
  useAutosaveShortcut(iframeDoc, React.useContext(PuckAutosaveContext)?.writer);
  React.useEffect(() => {
    const html = iframeDoc?.documentElement;
    if (!html) return undefined;
    html.toggleAttribute(CAN_INSERT_ATTRIBUTE, canTakeAnInsert);
    return () => html.removeAttribute(CAN_INSERT_ATTRIBUTE);
  }, [iframeDoc, canTakeAnInsert]);

  return (
    <IframeBridge document={iframeDoc}>
      <EditorFrameBoundary>{children}</EditorFrameBoundary>
    </IframeBridge>
  );
}

export function PageEditor({
  entry,
  config,
  siteConfig = config,
  metadata,
  resolvedWith = metadata,
  availableLocales,
  onSave,
  onEdit,
  onBack,
  onOpenMetadata,
  onLocaleChange,
  onReload,
  closed = null,
  onPublish,
  live,
  autosave,
  answerLate,
}: PageEditorProps) {
  const bindingRef = useRef<PuckBinding | null>(null);
  // As pageReferenceOf gives the page to its data context.
  const canvasPage = useMemo(
    () => ({ pathname: entry.localized.pathname || '/', collection: entry.collection }),
    [entry.localized.pathname, entry.collection],
  );
  // The scheme the page was last drawn in until it reports its own, so a dark page does not flash light while it
  // loads; light (the browser's default, and every light-only site's) when there is none.
  const [canvasSurface, setCanvasSurfaceState] = useState<'light' | 'dark'>(() =>
    localStorage.getItem(canvasSurfaceKey()) === 'dark' ? 'dark' : 'light',
  );
  const setCanvasSurface = useCallback((scheme: 'light' | 'dark') => {
    setCanvasSurfaceState(scheme);
    localStorage.setItem(canvasSurfaceKey(), scheme);
  }, []);
  const draftPage = useMemo(() => {
    const page = draftToolsPage(entry.id, entry.localized.locale);
    return page ? { page, ...(live ? { docKey: live.docKey } : {}) } : null;
  }, [entry.id, entry.localized.locale, live]);
  const [data, setData] = useState(entry.localized.content.puckData);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one per writer; `data` is read once, as Puck reads it.
  const puckAutosave = useMemo(() => (autosave ? createPuckAutosave(autosave, data) : null), [autosave]);
  const writerState = useSyncExternalStore(autosave?.subscribe ?? noWriter, autosave?.state ?? noWriterState);
  // Each field change's resolveData tells the binding which props the user changed (see trackFieldResolves), and the
  // autosave that a change is on its way.
  const siteRenderConfig = useMemo(
    () =>
      trackFieldResolves(
        withDraftMediaRendering(withConlocaLabelIcons(siteConfig)),
        () => bindingRef.current ?? puckAutosave,
      ),
    [siteConfig, puckAutosave],
  );
  const renderConfig = useMemo<Config>(
    () => ({
      ...siteRenderConfig,
      categories: config.categories,
      components: { ...config.components, ...siteRenderConfig.components },
    }),
    [config, siteRenderConfig],
  );
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [isDirty, setIsDirty] = useState(false);
  const [conflict, setConflict] = useState<UpdateResult | null>(null);
  const configRef = useRef(config);
  configRef.current = config;
  // Live: the binding takes Puck's changes. A remount on the same replica gets a new one, shown what Puck is shown. A
  // re-seed hands Puck the load's shape: the doc's blocks with default props merged in, as the wrapper loads them.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a binding per replica; `data` is read once, as Puck reads it.
  const binding = useMemo(
    () => (live ? createPuckBinding(live, data, (next) => mergeDefaultProps(next, configRef.current)) : null),
    [live],
  );
  bindingRef.current = binding;
  // The binding's undo lets go of the replica's doc once this editor unmounts.
  React.useEffect(() => binding?.retain(), [binding]);
  // Timing mark for scripted page-open runs: PageEditor mounts with the loaded page.
  React.useEffect(() => {
    performance.mark('cms:page-content-shown');
  }, []);
  // Re-renders on a refusal (the status says so) and on a write that threw (the binding holds without one).
  useLiveStatus();
  const [, setWriteFailed] = useState(false);
  const held = binding?.live.held ?? false;

  // Use ref for data in handleSave to keep handleSave referentially stable.
  // Without this, handleSave would depend on `data` (which changes every keystroke),
  // causing the memoized overrides to invalidate and Puck to remount field components.
  const dataRef = useRef(data);
  dataRef.current = data;
  // Counts the author's edits: new bound data changes `data` too, and leaves nothing to save.
  const editsRef = useRef(0);
  const showingBoundData = useRef(false);
  const boundData = useMemo(
    () => ({
      config,
      metadata,
      resolvedWith,
      withoutEdit(show: () => void) {
        if (puckAutosave) {
          puckAutosave.show(() => {
            show();
            return dataRef.current;
          });
          return;
        }
        showingBoundData.current = true;
        show();
        showingBoundData.current = false;
      },
    }),
    [config, metadata, resolvedWith, puckAutosave],
  );
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  // Returns a status so the unsaved-changes blocker can decide whether to
  // proceed (only on 'saved') or hand off to the conflict dialog without
  // sitting underneath it. Mirrors the PersistStatus pattern in FragmentEditor /
  // MdxPageEditor. Existing callers that ignore the return value are
  // unaffected.
  type PersistStatus = 'saved' | 'conflict' | 'error';
  const activeSaveRef = useRef<Promise<PersistStatus> | null>(null);
  // Why the latest save failed, for the conflict dialog to show when its overwrite is the save that failed.
  const saveFailureRef = useRef<string | null>(null);
  const closedRef = useRef(closed);
  closedRef.current = closed;

  const handleSave = useCallback(
    (forceEtag?: string): Promise<PersistStatus> => {
      if (closedRef.current) return Promise.resolve('error');
      // Coalescing only holds while nothing new has been asked for. A forced
      // save carries an etag the in-flight one does not, so handing back that
      // promise would silently drop the override; queue behind it instead.
      const inFlight = activeSaveRef.current;
      if (inFlight) {
        if (!forceEtag) return inFlight;
        return inFlight.then(() => handleSaveRef.current(forceEtag));
      }

      setSaveState('saving');
      const savePromise = Promise.resolve().then(async (): Promise<PersistStatus> => {
        saveFailureRef.current = null;
        await saveDraftsSettled();
        try {
          // Snapshot the payload we send. Later keystrokes must not be marked saved when this response lands.
          const sent = dataRef.current;
          const sentEdits = editsRef.current;
          const result = await onSave(sent, forceEtag);
          if (result.success) {
            setConflict(null);
            if (editsRef.current === sentEdits) {
              setSaveState('saved');
              setIsDirty(false);
              isDirtyRef.current = false;
              return 'saved';
            }
            // Edited mid-flight: still dirty, and the caller must not treat
            // this as a completed save. 'idle' matches what the keystroke's
            // handleDataChange set — flipping to 'saved' here painted a green
            // check over keystrokes that were never sent.
            setSaveState('idle');
            setIsDirty(true);
            isDirtyRef.current = true;
            return 'error';
          }
          if (result.reason === 'stale_write') {
            setSaveState('conflict');
            setConflict(result);
            return 'conflict';
          }
          const refusal = result.reason === undefined ? undefined : SAVE_REFUSAL_MESSAGES.get(result.reason);
          // Refused for the page's size or the server's memory: the edits stay unsaved here, to fix or send again.
          if (refusal !== undefined) toast.error(refusal);
          saveFailureRef.current = refusal ?? result.error?.message ?? `the server refused it (${result.reason})`;
          setSaveState('error');
          return 'error';
        } catch (error: unknown) {
          console.error('[PageEditor] Save failed:', error);
          saveFailureRef.current = error instanceof Error ? error.message : 'the save did not reach the server';
          setSaveState('error');
          return 'error';
        }
      });
      activeSaveRef.current = savePromise;
      void savePromise.then(() => {
        if (activeSaveRef.current === savePromise) activeSaveRef.current = null;
      });
      return savePromise;
    },
    [onSave],
  );
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  // Host Save calls flushOpenEditor → this handler. Keep stable via refs so
  // re-registering does not thrash on every keystroke dirty flip.
  React.useEffect(() => {
    // Live: the parent saves the doc; there is nothing for a host Save to flush here.
    if (binding) return undefined;
    if (autosave) {
      return registerEditorFlushHandler(
        async () => {
          if (await autosave.flush()) return { ok: true };
          const left = autosave.state();
          if (left.conflicts.length > 0) return { ok: false, message: decisionCount(left.conflicts.length) };
          return { ok: false, message: left.refusal ?? 'Could not save editor changes.' };
        },
        { isDirty: () => autosave.state().pending },
      );
    }
    return registerEditorFlushHandler(
      async () => {
        const activeSave = activeSaveRef.current;
        if (!activeSave && !isDirtyRef.current) return { ok: true };
        const status = await (activeSave ?? handleSave());
        if (status === 'error' || status === 'conflict') {
          return { ok: false, message: 'Could not save editor changes.' };
        }
        return { ok: true };
      },
      { isDirty: () => isDirtyRef.current },
    );
  }, [handleSave, binding, autosave]);
  const holdsTyped = useHoldsDrafts();
  const unsaved = holdsTyped || (autosave ? writerState.pending : isDirty);
  const ownState = autosave ? writerState.status : saveState;
  const shownState = unsaved && ownState === 'saved' ? 'idle' : ownState;

  // biome-ignore lint/correctness/useExhaustiveDependencies: The dependency change is the event; handlers read current state through refs.
  React.useEffect(() => {
    notifyEditorDirtyChanged();
  }, [unsaved]);

  const handleDataChange = useCallback(
    (newData: any) => {
      if (binding) {
        binding.change(newData);
        if (binding.live.held) setWriteFailed(true);
        return;
      }
      setData(newData);
      // Not left to the next render: a save starting before it must send the data its edit count stands for.
      dataRef.current = newData;
      if (puckAutosave) {
        puckAutosave.change(newData);
        return;
      }
      // Puck hands a change over while it takes it.
      if (showingBoundData.current) return;
      onEdit?.();
      editsRef.current += 1;
      setIsDirty(true);
      setSaveState('idle');
    },
    [binding, puckAutosave, onEdit],
  );

  // Block in-app navigations (sidebar click, "Open fragment editor" from
  // MDXEditField, programmatic navigate) and warn on browser-level
  // unloads when the page has unsaved Puck edits. Same hook used by
  // FragmentEditor / MdxPageEditor — keeps unsaved-protection consistent
  // across the editor surface.
  const blocker = useUnsavedChangesGuard(unsaved, binding !== null);
  const autosaveAsks = useSaveBeforeLeaving(autosave, blocker);
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  const navigationSaveAttempt = useRef(0);
  React.useEffect(() => {
    return () => {
      navigationSaveAttempt.current += 1;
    };
  }, []);

  const {
    blockedReason: previewBlockedReason,
    pending: previewPending,
    open: handlePreview,
  } = usePagePreview(entry.localized.pathname);

  // With `embeddedChrome` the shell's toolbar shows this header, Save included.
  const embeddedChrome = getUIConfig().embeddedChrome === true;
  const showsSave = binding === null && !autosave && getUIConfig().hideEditorSave !== true;
  const peers = usePresencePeers(binding?.live.docKey ?? '');
  const people = useMemo(() => (binding ? peoplePresent(peers, binding.live.user.id) : []), [peers, binding]);
  const title = entry.localized.meta.title || 'Untitled Page';
  const draftActions = useDraftChromeActions(draftPage?.page ?? null, title);
  // The toolbar's buttons do what the header's did: Exit still leaves through the unsaved-changes guard, and Discard
  // through the draft tools, whose host confirms it.
  useHostChrome(
    {
      // A page with no address yet has nothing to show in the name's tooltip.
      page: { title, path: entry.localized.pathname ?? '', back: 'Back to pages', settings: true },
      save: showsSave ? { state: shownState, dirty: unsaved } : null,
      preview: { ...(previewBlockedReason ? { disabledReason: previewBlockedReason } : {}), pending: previewPending },
      locale: { current: entry.localized.locale, available: availableLocales },
      peers: people.map((peer) => ({ name: peer.user.name })),
      drafts: draftPage !== null,
    },
    {
      preview: handlePreview,
      locale: (locale) => {
        if (availableLocales.includes(locale)) onLocaleChange?.(locale);
      },
      pageSettings: () => onOpenMetadata(),
      exit: onBack,
      ...(showsSave ? { save: () => void handleSave() } : {}),
      versions: draftActions.versions,
      discard: draftActions.discard,
    },
    closed !== null,
  );

  // Store headerActions props in a ref so the overrides object can remain referentially stable.
  // Puck's internals use the overrides reference as a useMemo dependency for field component selection.
  // If overrides changes, ALL field components unmount/remount, causing input focus loss.
  // By using a ref, headerActions always renders with current props without changing the overrides reference.
  const headerActionsPropsRef = useRef({
    onPublish,
    handlePreview,
    id: entry.id,
    locale: entry.localized.locale,
    availableLocales,
    onLocaleChange,
    autosaves: autosave !== undefined,
    saveState: shownState,
    isDirty: unsaved,
    handleSave,
    onOpenMetadata,
    onBack,
    previewBlockedReason,
    live: binding?.live,
    previewPending,
    title: entry.localized.meta.title || 'Untitled Page',
  });
  headerActionsPropsRef.current = {
    onPublish,
    handlePreview,
    id: entry.id,
    locale: entry.localized.locale,
    availableLocales,
    onLocaleChange,
    autosaves: autosave !== undefined,
    saveState: shownState,
    isDirty: unsaved,
    handleSave,
    onOpenMetadata,
    onBack,
    previewBlockedReason,
    live: binding?.live,
    previewPending,
    title: entry.localized.meta.title || 'Untitled Page',
  };

  // Memoize overrides with NO dependencies so the reference never changes.
  // This prevents Puck from re-creating field components on every render.
  // Without this, each keystroke triggers: onChange -> setData -> re-render -> new overrides ref ->
  // Puck store update -> field component unmount/remount -> focus loss.
  const overrides = useMemo(
    () => ({
      fieldTypes: fieldTypeOverrides,
      headerActions: () => {
        const p = headerActionsPropsRef.current;
        return (
          <PageEditorHeaderActions
            onPublish={p.onPublish}
            onPreview={p.handlePreview}
            currentLocale={p.locale}
            availableLocales={p.availableLocales}
            onLocaleChange={p.onLocaleChange}
            // Live or saving by itself, there is no Save button; the second still says where its edits stand.
            {...(p.live ? {} : { saveState: p.saveState })}
            {...(p.live || p.autosaves ? {} : { isDirty: p.isDirty, onSave: () => p.handleSave() })}
            // Called with no field: the button's click event would otherwise arrive as one.
            onOpenMetadata={() => p.onOpenMetadata()}
            onBack={p.onBack}
            draftPage={draftToolsPage(p.id, p.locale)}
            draftLabel={p.title}
            live={p.live}
            previewDisabledReason={p.previewBlockedReason ?? undefined}
            previewPending={p.previewPending}
          />
        );
      },
      drawerItem: drawerItemOverride,
      actionBar: PuckActionBar,
      fields: FieldsWithPageSettingsHint,
      iframe: IframeWithInsertMarker,
      puck: livePuck,
      componentOverlay: PeerOutline,
      ...(getUIConfig().embeddedChrome ? { header: NO_HEADER } : {}),
    }),
    [],
  );

  // Handle keyboard shortcuts. When `hosted` is set, Cmd/Ctrl+S belongs to the
  // host app (which calls flushOpenEditor first); hideEditorSave suppresses editor
  // save UI entirely. Either way the editor must not double-handle the combo.
  React.useEffect(() => {
    const ui = getUIConfig();
    if (autosave || ui.hosted || ui.hideEditorSave) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault();
        handleSave();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleSave, autosave]);
  useAutosaveShortcut(document, autosave);

  const downloadMine = () => downloadText(`${entry.id}.json`, JSON.stringify(dataRef.current, null, 2));
  if (closed) return <ClosedPageDraft closed={closed} blocker={blocker} onDownload={downloadMine} onBack={onBack} />;

  return (
    <div className="h-full min-h-0 overflow-y-auto flex flex-col bg-page">
      {binding && <PuckHeldNotice binding={binding} />}
      {autosave && (
        <AutosaveNotices writer={autosave} state={writerState} answerLate={answerLate} data={data} config={config} />
      )}
      {/* Keep a usable canvas on very short screens; this region scrolls instead of crushing Puck's iframe. */}
      {/* The surface behind the canvas follows the scheme the site's page is drawn in on the canvas, never the admin theme: see `[data-canvas-surface]` in main.css. */}
      {/* `data-embedded-chrome`: no Puck header, so main.css keeps no room for its sidebar toggles. */}
      <div
        className={cn(PUCK_LAYOUT_GEOMETRY_CLASS, 'flex-1 min-h-[400px] overflow-hidden')}
        data-canvas-surface={canvasSurface}
        data-embedded-chrome={embeddedChrome ? '' : undefined}
      >
        <CanvasSurfaceContext.Provider value={setCanvasSurface}>
          <CanvasPageContext.Provider value={canvasPage}>
            <DraftPageContext.Provider value={draftPage}>
              <PageSettingTargetsProvider onOpen={onOpenMetadata}>
                <PuckAutosaveContext.Provider value={puckAutosave}>
                  <PuckBindingProvider binding={binding}>
                    <BoundDataProvider value={boundData}>
                      {/* Not <Puck> itself: on the canvas Puck rewrites the page data it hands blocks; see PuckWithUntouchedMetadata.tsx. */}
                      <PuckWithUntouchedMetadata
                        config={renderConfig}
                        data={binding?.shadow ?? data}
                        metadata={metadata}
                        onChange={handleDataChange}
                        headerTitle={entry.localized.meta.title || 'Untitled Page'}
                        viewports={viewports}
                        overrides={overrides}
                        plugins={NO_PLUGINS}
                        iframe={CANVAS_IFRAME}
                        permissions={held ? NO_EDITS : undefined}
                      />
                    </BoundDataProvider>
                  </PuckBindingProvider>
                </PuckAutosaveContext.Provider>
              </PageSettingTargetsProvider>
            </DraftPageContext.Provider>
          </CanvasPageContext.Provider>
        </CanvasSurfaceContext.Provider>
      </div>

      {/* In-app navigation guard. beforeunload handles reload / tab close
          inside useUnsavedChangesGuard. */}
      {blocker.state === 'blocked' && (autosave ? autosaveAsks : !conflict) && (
        <UnsavedChangesDialog
          pageName={title}
          live={binding !== null}
          pending={shownState === 'saving'}
          onSave={async () => {
            const attempt = ++navigationSaveAttempt.current;
            const destination = blocker.location.key;
            const status = await (autosave ? saveNow(autosave) : handleSave());
            const current = blockerRef.current;
            // Cancel or a newer navigation owns the screen even if this save succeeds later.
            if (
              attempt !== navigationSaveAttempt.current ||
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
            // 'error' → keep the blocker so the user can retry or cancel;
            // matches FragmentEditor's behavior.
          }}
          onDiscard={() => {
            navigationSaveAttempt.current += 1;
            autosave?.dispose();
            blocker.proceed();
          }}
          onCancel={() => {
            navigationSaveAttempt.current += 1;
            blocker.reset();
          }}
        />
      )}

      {/* Conflict Dialog */}
      {conflict && conflict.reason === 'stale_write' && (
        <ConflictDialog
          conflict={conflict}
          onReload={() => {
            setConflict(null);
            setSaveState('idle');
            onReload?.();
          }}
          onForceSave={async (etag) => {
            const status = await handleSave(etag);
            if (status === 'error' && saveFailureRef.current) {
              throw new Error(`Your version was not saved: ${saveFailureRef.current}.`);
            }
            return status;
          }}
          onDownload={downloadMine}
          config={config}
          onCancel={() => {
            setConflict(null);
            setSaveState('idle');
          }}
        />
      )}
      {draftActions.dialog}
    </div>
  );
}
