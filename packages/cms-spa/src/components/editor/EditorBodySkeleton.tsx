import { useSitesConfig } from '@conloca/content-api-client';
import {
  ArrowLeftIcon,
  Button,
  DotsHorizontalIcon,
  EyeIcon,
  IconButton,
  Plus01Icon,
  Settings01Icon,
  Skeleton,
  SkeletonGroup,
  Sun01Icon,
  X01Icon,
} from '@conloca/ui';
import cn from 'clsx';
import { createContext, type ReactNode, useContext, useLayoutEffect, useReducer, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useDocChannel } from '../../live/doc-channel.js';
import { getUIConfig } from '../../ui-config.js';
import { draftToolsPage } from '../conflicts/use-page-conflicts.js';
import { DocsPreviewButton } from './DocsPreviewButton.js';
import { EditorHeader, HEADER_WIDE_ONLY, PublishedPageLink, SaveStatusSlot } from './EditorHeader.js';
import {
  PUCK_LAYOUT_GEOMETRY_CLASS,
  PUCK_SKELETON_PANE_CLASS,
  TEXT_EDITOR_PREVIEW_PANE_CLASS,
  TEXT_EDITOR_ROW_WITH_PREVIEW_CLASS,
} from './editor-layout.js';
import { LocaleSelector } from './LocaleSelector.js';

/**
 * `mdx` and `fragment` draw that editor's real header with its controls as skeletons, so it is as tall as the loaded
 * one at any text size; `puck` draws Puck's header anatomy with the page's real actions as skeletons; `none` draws
 * the body, Undo and Redo on the canvas controls, for a headerless (embedded) editor; `unknown` waits for the page kind
 * without a movable shape.
 */
export type EditorSkeletonHeader = 'puck' | 'mdx' | 'fragment' | 'none' | 'unknown';

/** What is known of an MDX page before it loads: its pathname (the title and the published link) and its locales. */
export interface MdxHeaderHint {
  pathname?: string;
  existingLocales?: readonly string[];
}

/** What the page list or the create flow knows of a page it opens, passed as the editor route's state. */
export interface PageOpenHint {
  site?: string;
  type: 'mdx' | 'puck';
  pathname?: string;
}

/** The skeleton's controls are inert; they need a handler only to render. */
const noop = () => {};

/** The route state as a page hint, if it is one: router state is whatever a link put there. */
export function readPageOpenHint(state: unknown): PageOpenHint | null {
  if (typeof state !== 'object' || state === null || !('page' in state)) return null;
  const { page } = state;
  if (typeof page !== 'object' || page === null || !('type' in page)) return null;
  if (page.type !== 'mdx' && page.type !== 'puck') return null;
  const pathname = 'pathname' in page && typeof page.pathname === 'string' ? page.pathname : undefined;
  const site = 'site' in page && typeof page.site === 'string' ? page.site : undefined;
  return { type: page.type, pathname, site };
}
/** A control at its real size, drawn as a skeleton shape. */
function Ghost({ children }: { children: ReactNode }) {
  return (
    <span className="relative inline-flex align-middle">
      <span className="invisible inline-flex">{children}</span>
      <Skeleton shape="block" className="absolute inset-0 h-auto" />
    </span>
  );
}

/** A line of text at its real size, drawn as a skeleton shape; inline, so its line is as tall as the loaded one. */
function TextGhost({ children }: { children: ReactNode }) {
  return (
    <span className="relative">
      <span className="invisible">{children}</span>
      <Skeleton shape="block" className="absolute inset-0 h-auto" />
    </span>
  );
}

/**
 * The MDX editor's header with the controls it will show, known before the page loads: live or saved mode, the site's
 * locales, the docs preview and draft tools. It wraps exactly as the loaded header does. Hidden from assistive tech
 * and focus: the skeleton's status names the wait.
 */
function MdxHeaderSkeleton({ pathname, existingLocales = [] }: MdxHeaderHint) {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const live = useDocChannel() !== null;
  const showSave = !live && getUIConfig().hideEditorSave !== true;
  const { data: sitesConfig } = useSitesConfig();
  const locale = searchParams.get('locale') ?? 'en';
  const locales = Array.from(new Set([...(sitesConfig?.globalLocales || ['en']), ...existingLocales]));
  return (
    <div aria-hidden="true" inert data-testid="editor-skeleton-header" className="shrink-0">
      <EditorHeader
        back={
          <Ghost>
            <IconButton icon={ArrowLeftIcon} label="Back to pages" onClick={noop} />
          </Ghost>
        }
        title={<Ghost>{`Edit: ${pathname || id || 'page'}`}</Ghost>}
        saveStatus={showSave && <SaveStatusSlot saveState="idle" />}
        actions={
          <>
            {locales.length > 1 && (
              <Ghost>
                <LocaleSelector currentLocale={locale} availableLocales={locales} onChange={noop} />
              </Ghost>
            )}
            <Ghost>
              <DocsPreviewButton />
            </Ghost>
            {/* shortcut: a page opened without a hint is taken to have a pathname, as nearly every page does. */}
            <Ghost>
              <PublishedPageLink href="#" />
            </Ghost>
            <Ghost>
              <IconButton icon={Settings01Icon} label="Page settings" onClick={noop} />
            </Ghost>
            {draftToolsPage(id, locale) && (
              <Ghost>
                <IconButton icon={DotsHorizontalIcon} label="Page draft" size="sm" />
              </Ghost>
            )}
            {!live && (
              <Ghost>
                <Button variant="secondary">Cancel</Button>
              </Ghost>
            )}
            {showSave && (
              <Ghost>
                <Button variant="secondary">Save</Button>
              </Ghost>
            )}
          </>
        }
      />
    </div>
  );
}

/**
 * The fragment editor's header: its status line and Save while it saves explicitly, the live preview toggle, and while
 * it edits live the draft tools' ⋯.
 */
function FragmentHeaderSkeleton() {
  const { id } = useParams<{ id: string }>();
  const live = useDocChannel() !== null;
  const showSave = !live && getUIConfig().hideEditorSave !== true;
  return (
    <div aria-hidden="true" inert data-testid="editor-skeleton-header" className="shrink-0">
      <EditorHeader
        back={
          <Ghost>
            <IconButton icon={ArrowLeftIcon} label="Back to fragments" onClick={noop} />
          </Ghost>
        }
        title={<TextGhost>Edit: fragment</TextGhost>}
        status={
          live ? undefined : (
            <p className="truncate text-xs">
              <TextGhost>No unsaved changes.</TextGhost>
            </p>
          )
        }
        saveStatus={showSave && <SaveStatusSlot saveState="idle" />}
        actions={
          <>
            <Ghost>
              <IconButton icon={EyeIcon} label="Show live preview" onClick={noop} />
            </Ghost>
            {/* The page draft menu shows only while the fragment is edited live; whether it shows needs no locale. */}
            {live && draftToolsPage(id, '') && (
              <span className={cn('inline-flex', HEADER_WIDE_ONLY)}>
                <Ghost>
                  <IconButton icon={DotsHorizontalIcon} label="Page draft" size="sm" />
                </Ghost>
              </span>
            )}
            {showSave && (
              <Ghost>
                <Button variant="secondary">Save</Button>
              </Ghost>
            )}
          </>
        }
      />
    </div>
  );
}

/** Puck's inert palette, canvas, fields and plugin rail, on the same geometry contract as the live editor. */
function PuckBodySkeleton({ header, page }: { header: 'puck' | 'none'; page?: MdxHeaderHint }) {
  return (
    <div
      aria-hidden="true"
      inert
      data-puck-skeleton=""
      className={cn(PUCK_LAYOUT_GEOMETRY_CLASS, 'min-h-0 flex-1 overflow-hidden', {
        '[--conloca-puck-right-sidebar-width:0px]': header === 'none',
      })}
    >
      {header === 'puck' && <PuckHeaderSkeleton {...page} />}
      <div data-testid="editor-skeleton-nav" className={PUCK_SKELETON_PANE_CLASS.nav}>
        {/* main.css moves Puck's tabs below its header toggles (56px), or near the top when the header is embedded. */}
        <div
          className={cn(
            'flex gap-[8px] min-[638px]:flex-col min-[638px]:gap-[16px]',
            header === 'none' ? 'min-[638px]:pt-[8px]' : 'min-[638px]:pt-[56px]',
          )}
        >
          <PuckNavItemSkeleton label="Blocks" />
          <PuckNavItemSkeleton label="Outline" />
          {/* Fields is a tab on a phone only; from 638px it is the right sidebar. */}
          <PuckNavItemSkeleton label="Fields" className="min-[638px]:hidden" />
        </div>
      </div>
      <div data-testid="editor-skeleton-palette" className={PUCK_SKELETON_PANE_CLASS.palette}>
        <Skeleton shape="block" className="h-full" />
      </div>
      <div data-testid="editor-skeleton-editor" className={PUCK_SKELETON_PANE_CLASS.editor}>
        <PuckCanvasControlsSkeleton undo={header === 'none'} />
        <div data-testid="editor-skeleton-frame" className={PUCK_SKELETON_PANE_CLASS.editorFrame}>
          <Skeleton shape="block" className="h-full" />
        </div>
      </div>
      <div
        data-testid="editor-skeleton-properties"
        className={cn(PUCK_SKELETON_PANE_CLASS.properties, {
          [PUCK_SKELETON_PANE_CLASS.propertiesShown]: header === 'puck',
        })}
      >
        <Skeleton shape="block" className="h-full" />
      </div>
    </div>
  );
}

/** A divider between Puck's canvas controls: its 1px line, 8px clear of the bar's top and bottom. */
function PuckCanvasControlsDivider() {
  return <div className="my-[8px] border-e border-line" />;
}

/**
 * The bar Puck draws above the canvas frame, at every width: with `undo` (embedded, `PuckUndoRedo`) Undo and Redo and a
 * divider, then a 40px button per device size (`PageEditor`'s three viewports), zoom out and in, then the zoom menu,
 * centred and clipped to the canvas column; embedded, a row wider than the column starts at its first control. Below
 * 638px Puck lays the zoom menu out as a line of text, so its height follows the text size there.
 */
// shortcut: copies Puck 0.23's ViewportControls CSS in px; re-measure on any Puck upgrade or viewport change (the Puck loading stories compare every control).
function PuckCanvasControlsSkeleton({ undo }: { undo: boolean }) {
  const button = <Skeleton shape="block" className="size-[40px] shrink-0" />;
  return (
    <div data-testid="editor-skeleton-canvas-controls" className="shrink-0 pb-[8px]">
      <div className="flex">
        {/* Embedded, the row scrolls when wider than the canvas, from its first control (main.css). */}
        <div className={cn('mx-auto flex overflow-hidden', undo ? 'justify-center-safe' : 'justify-center')}>
          {undo && (
            <>
              {/* The kit's 34px icon buttons, centred on the 40px bar. */}
              <Skeleton shape="block" className="size-[34px] shrink-0 self-center" />
              <Skeleton shape="block" className="size-[34px] shrink-0 self-center" />
              <PuckCanvasControlsDivider />
            </>
          )}
          {button}
          {button}
          {button}
          <PuckCanvasControlsDivider />
          {button}
          {button}
          <div className="min-[638px]:flex min-[638px]:justify-center">
            <PuckCanvasControlsDivider />
            {/* The zoom menu: 96px wide, its text Puck's 12px at the user's text size. */}
            <span className="relative inline-block w-[96px] text-[calc(1rem*12/16)]">
              <span className="invisible">100%</span>
              <Skeleton shape="block" className="absolute inset-0 h-auto" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * One of Puck's plugin tabs, as Puck 0.23 draws it: a 2em icon over a line of 0.75rem label in 8px padding between 4px
 * borders, 64px wide on a phone. On a phone it sets the height of the rail's row, as the loaded tabs do.
 */
function PuckNavItemSkeleton({ label, className }: { label: string; className?: string }) {
  return (
    <div
      className={cn(
        'flex w-[64px] flex-col items-center gap-[8px] border-y-4 border-transparent px-[4px] py-[8px] text-[0.75rem] min-[638px]:w-auto',
        className,
      )}
    >
      <Skeleton shape="block" className="size-[2em]" />
      <TextGhost>{label}</TextGhost>
    </div>
  );
}

/**
 * Puck's header with the controls `PageEditorHeaderActions` will put in it. Puck's own header cannot render outside
 * `<Puck>`, so this draws its anatomy: the title centred between two `1fr` columns, and its tools, folded behind a
 * menu button below 638px, else undo and redo then the page's actions.
 */
// shortcut: copies Puck 0.23's header CSS in px; re-measure on any Puck upgrade (the Puck loading stories compare it control by control).
function PuckHeaderSkeleton({ existingLocales = [] }: MdxHeaderHint) {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const live = useDocChannel() !== null;
  const showSave = !live && getUIConfig().hideEditorSave !== true;
  const locale = searchParams.get('locale') ?? 'en';
  return (
    <div
      aria-hidden="true"
      inert
      data-testid="editor-skeleton-header"
      className={cn(PUCK_SKELETON_PANE_CLASS.header, 'border-b border-line bg-overlay min-[638px]:pl-[67px]')}
    >
      {/* Puck's spacing is in px, so unlike the actions it does not grow with the text. */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-[16px] p-[16px] min-[638px]:border-l min-[638px]:border-line">
        {/* The sidebar toggles: hidden on a phone, and floated below the header from 638px (main.css). */}
        <div />
        <div className="self-center font-bold">
          <TextGhost>Untitled Page</TextGhost>
        </div>
        <div className="flex justify-end gap-[16px]">
          {/* Puck's 24px chevron in main.css's 0.375rem padding. */}
          <Skeleton shape="block" className="size-[calc(0.75rem+24px)] min-[638px]:hidden" />
          <div className="hidden items-center gap-[16px] min-[638px]:flex">
            <div className="flex">
              {/* Undo and redo: Puck's 21px icons in its 4px padding. */}
              <Skeleton shape="block" className="size-[29px]" />
              <Skeleton shape="block" className="size-[29px]" />
            </div>
            <div className="flex items-center gap-2">
              {showSave && <SaveStatusSlot saveState="idle" />}
              {/* Puck's picker lists the page's own locales, not the site's; none are known before its versions are. */}
              {existingLocales.length > 1 && (
                <Ghost>
                  <LocaleSelector currentLocale={locale} availableLocales={[...existingLocales]} onChange={noop} />
                </Ghost>
              )}
              <Ghost>
                <IconButton icon={Sun01Icon} label="Canvas theme" onClick={noop} />
              </Ghost>
              <Ghost>
                <Button variant="secondary">
                  <EyeIcon />
                  Preview
                </Button>
              </Ghost>
              {showSave && (
                <Ghost>
                  <Button variant="secondary">Save</Button>
                </Ghost>
              )}
              <Ghost>
                <IconButton icon={Settings01Icon} label="Page settings" onClick={noop} />
              </Ghost>
              {draftToolsPage(id, locale) && (
                <Ghost>
                  <IconButton icon={DotsHorizontalIcon} label="Page draft" size="sm" />
                </Ghost>
              )}
              <Ghost>
                <IconButton icon={X01Icon} label="Exit editor" onClick={noop} />
              </Ghost>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The text editor's formatting row, which an embedded editor always shows at the top of its pane, laid out as the
 * library lays out its toolbar: the formatting controls in one unbroken group, then the rich-text/source switch pushed
 * to the far end, wrapping below them when the pane cannot hold both; a pane 40em wide or less scrolls the row
 * instead. Sized in the toolbar's own units, so it holds at any text size: its icons are fixed pixels, its spacing and
 * the block-type and alignment selects follow the text.
 */
// shortcut: copies @mdxeditor/editor 4.2.5's toolbar as measured on 2026-12-14 in the story runner's Chromium, the loaded embedded MDX editor at 1280px wide and text 100 % and at 1728px and text 150 % (the widest row that still wraps rather than scrolls): 0.375rem padding, a 0.25rem column gap and the 4px row gap of editor-styles.css; the group 2rem tall (its separators' 1rem plus 0.5rem margins) and, less the 28px Insert button, 354px + 27.75rem wide (24px and 16px icons, rem padding, separators and the two selects); the switch three 24px icons in 0.25rem padding plus 0.5rem. Re-measure on a library upgrade or a toolbar change: of the embedded MDX loading stories, the 1260px/100 % story checks it from below (the row must wrap, 6px to spare); the 1280px/100 % and 1728px/150 % stories from above (it must not, 14px and 56px to spare); on a phone and at text 200 % the row scrolls.
function TextToolsRowSkeleton() {
  return (
    <div data-testid="editor-skeleton-tools" className="@container shrink-0">
      <div className="flex flex-wrap items-center gap-x-[0.25rem] gap-y-[4px] p-[0.375rem] [@container(max-width:40em)]:flex-nowrap [@container(max-width:40em)]:overflow-hidden">
        <div className="flex shrink-0 items-center">
          <Skeleton shape="block" className="h-[2rem] w-[calc(354px+27.75rem)]" />
          <Ghost>
            <IconButton icon={Plus01Icon} label="Insert" size="sm" />
          </Ghost>
        </div>
        <Skeleton shape="block" className="ms-auto h-[calc(24px+0.5rem)] w-[calc(72px+2rem)] shrink-0" />
      </div>
    </div>
  );
}

/** The shared MDX/fragment editor row, including the same responsive properties-panel class as the loaded editor. */
function TextEditorBodySkeleton({ preview = false, tools = false }: { preview?: boolean; tools?: boolean }) {
  return (
    <div
      className={cn(
        'flex-1 overflow-hidden flex flex-row max-md:flex-col min-h-0',
        preview && TEXT_EDITOR_ROW_WITH_PREVIEW_CLASS,
      )}
    >
      <div
        data-testid="editor-skeleton-editor"
        className="flex flex-1 flex-col min-w-0 overflow-hidden conloca-mdx-editor-surround"
      >
        {tools && <TextToolsRowSkeleton />}
        <div className="min-h-0 flex-1 p-4">
          <Skeleton shape="block" className="h-full" />
        </div>
      </div>
      <aside
        data-testid="editor-skeleton-properties"
        className="conloca-jsx-props-panel conloca-jsx-props-panel--empty"
      >
        <Skeleton shape="block" className="h-full" />
      </aside>
      {preview && (
        <div data-testid="editor-skeleton-preview" className={cn(TEXT_EDITOR_PREVIEW_PANE_CLASS, 'overflow-hidden')}>
          <Skeleton shape="block" className="h-full" />
        </div>
      )}
    </div>
  );
}

/**
 * An editor's layout while its document loads: the header row over the canvas. `header` is the header the editor is
 * about to show, or `none` when it is unknown or the shell's toolbar carries it (`embeddedChrome` Puck pages). With
 * `embeddedChrome` an MDX page's or a fragment's header is the shell's too: no header row, the formatting row on top of
 * the pane.
 */
export function EditorBodySkeleton({
  label,
  header,
  page,
  preview = false,
}: {
  label: string;
  header: EditorSkeletonHeader;
  page?: MdxHeaderHint;
  preview?: boolean;
}) {
  const tools = (header === 'mdx' || header === 'fragment') && getUIConfig().embeddedChrome === true;
  return (
    <SkeletonGroup label={label} className="flex h-full flex-col bg-page">
      {header === 'mdx' && !tools && <MdxHeaderSkeleton {...page} />}
      {header === 'fragment' && !tools && <FragmentHeaderSkeleton />}
      {header !== 'unknown' &&
        (header === 'puck' || header === 'none' ? (
          <PuckBodySkeleton header={header} page={page} />
        ) : (
          <TextEditorBodySkeleton preview={header === 'fragment' && preview} tools={tools} />
        ))}
    </SkeletonGroup>
  );
}

/** The editors holding the page route's skeleton: a count read after their layout effects, and a re-render trigger. */
interface PageSkeletonHoldCount {
  current: number;
  changed: () => void;
}

/** Set by the page route, which shows one skeleton for its own read and its editor's. */
export const PageSkeletonHolds = createContext<PageSkeletonHoldCount | null>(null);

export function usePageSkeletonHolds(): PageSkeletonHoldCount {
  const [, changed] = useReducer((renders: number) => renders + 1, 0);
  return useState(() => ({ current: 0, changed }))[0];
}

/**
 * The page route's one skeleton, up while the route reads (`ready` false) or an editor holds it. It stays mounted
 * across the handover, so it neither remounts nor announces twice, and goes once a commit leaves nothing holding it.
 */
export function PageRouteSkeleton({
  ready,
  holds,
  header,
  page,
}: {
  ready: boolean;
  holds: PageSkeletonHoldCount;
  header: EditorSkeletonHeader;
  page?: MdxHeaderHint;
}) {
  const waiting = !ready || holds.current > 0;
  const [gone, setGone] = useState(false);
  // Runs after the editor's layout effects (it is the later sibling), so a hold the editor just took counts.
  useLayoutEffect(() => setGone(ready && holds.current === 0));
  if (gone && !waiting) return null;
  return (
    <div className={cn('absolute inset-0', !waiting && 'hidden')}>
      <EditorBodySkeleton label="Loading page" header={header} page={page} />
    </div>
  );
}

/**
 * An editor still loading its page: under the page route it keeps the route's skeleton up and renders nothing; on
 * its own it shows its own skeleton.
 */
export function HoldPageSkeleton({ header, page }: { header: EditorSkeletonHeader; page?: MdxHeaderHint }) {
  const holds = useContext(PageSkeletonHolds);
  useLayoutEffect(() => {
    if (!holds) return undefined;
    holds.current += 1;
    holds.changed();
    return () => {
      holds.current -= 1;
      holds.changed();
    };
  }, [holds]);
  return holds ? null : <EditorBodySkeleton label="Loading page" header={header} page={page} />;
}
