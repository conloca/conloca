import {
  APIClientError,
  type ContentListResult,
  type ContentManifest,
  type DataContext,
  getContentAPIClient,
  isRetryableReadFailure,
  localesOf,
  type MDXHeading,
  metaString,
  type PageSnapshot,
  pageReferenceOf,
  StaleWriteError,
  useContentManifest,
  useDataContext,
  useFragments,
  useLocalizedContent,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import type { FragmentOutlineComponent, FragmentOutlineEntry } from '@conloca/mdx/render';
import { Button, EmptyState } from '@conloca/ui';
import type { ComponentConfig, Config, Data, PuckComponent } from '@puckeditor/core';
import { resolveAllData } from '@puckeditor/core';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { reportNoPage } from '../../editor-chrome.js';
import { usePagesAutosave } from '../../hooks/usePagesAutosave.js';
import { useDocChannel } from '../../live/doc-channel.js';
import { readPuckData } from '../../live/puck-binding.js';
import { useLiveDoc } from '../../live/use-live.js';
import { mergeDefaultProps } from '../../merge-default-props.js';
import { getUIConfig } from '../../ui-config.js';
import { useOnceSaved } from '../../unsaved-work.js';
import { extractPageMetadata } from '../../utils/pageMetadata.js';
import { PageMetadataDialog } from '../dialogs/PageMetadataDialog.js';
import { type ContentFragmentOption, ContentFragmentSelectorField } from '../fields/ContentFragmentSelectorField.js';
import { FrameNoticeOutlet, FrameNoticeScope, FrameNotices } from '../notices/FrameNoticeRow.js';
import type { FrameNotice } from '../notices/frame-notices.js';
import { useFragmentRender } from '../puck/use-fragment-render.js';
import { useClosedDraft, useHoldsUnsavedEdits } from './closed-draft.js';
import {
  HoldPageSkeleton,
  PageRouteSkeleton,
  PageSkeletonHolds,
  readPageOpenHint,
  usePageSkeletonHolds,
} from './EditorBodySkeleton.js';
import { editorModules, useEditorModule } from './editor-modules.js';
import { FragmentContentWrapper, FragmentFieldWrapper } from './FragmentWrappers.js';
import { preventLinkNavigation } from './InlinePreviewFrame.js';
import { loadFailureMessage } from './load-failure-message.js';
import { MdxPageEditor } from './MdxPageEditor.js';
import { PageBodyRetryNotice } from './PageBodyRetryNotice.js';
import { useEntryDeadline } from './use-entry-deadline.js';
import { useLivePageSettings } from './use-live-page-settings.js';
import { PageBodyVersions, useOpenEditorDirty, usePageBody } from './use-page-body.js';
import type { usePutWriter as UsePutWriter } from './use-put-writer.js';

interface PageEditorWrapperProps {
  puckConfig: Config;
}

/**
 * Props a host's `ContentFragmentSection` block receives. The platform resolves
 * the block's `fragmentId` and hands the evaluated fragment back as `fragment`,
 * so the site owns every element around it; `fragment` is undefined when the id
 * resolves to nothing. `@conloca/astro-cms` re-exports this for host sites.
 */
export interface ContentFragmentSectionProps {
  fragmentId: string;
  fragment?: ReactNode;
  /**
   * The fragment's headings, in document order, carrying the ids its markup
   * puts on them. Supplied by the platform on both surfaces so a site can show
   * a contents list without reading the rendered page back.
   */
  fragmentOutline?: readonly MDXHeading[];
  /**
   * The components the site's fragment vocabulary declares contents entries
   * (`defineFragmentComponents`' `outline`), in document order, with the id and
   * text their props carry. Supplied on both surfaces like `fragmentOutline`.
   */
  fragmentComponentOutline?: readonly FragmentOutlineComponent[];
  /** Headings and declared components in source order, with their enclosing tags. */
  fragmentOrderedOutline?: readonly FragmentOutlineEntry[];
}

/**
 * The selected fragment's headings and outlined components, for a host block
 * that shows a contents list: the outlines of the same inline render the
 * preview shows, so this costs no second render. Empty while that render is pending.
 */
function useFragmentOutlines(fragmentId: string, locale: string) {
  const { data: entry } = useLocalizedContent(fragmentId, locale);
  const rendered = useFragmentRender(entry?.localized?.content?.mdx ?? '');
  return rendered.status === 'done'
    ? {
        fragmentOutline: rendered.outline,
        fragmentComponentOutline: rendered.componentOutline ?? [],
        fragmentOrderedOutline: rendered.orderedOutline ?? [],
      }
    : { fragmentOutline: [], fragmentComponentOutline: [], fragmentOrderedOutline: [] };
}

/**
 * Wrap a host block's own render so the editor canvas previews the selected
 * fragment inside the site's markup instead of the package's.
 *
 * `fragment` stays undefined for an id that matches no fragment in the page's
 * locale, as the published renderer does, so the site's placeholder shows.
 */
function withFragmentPreview(
  hostRender: PuckComponent<ContentFragmentSectionProps>,
  locale: string,
): PuckComponent<ContentFragmentSectionProps> {
  // Rendered, never called: a site may ship its block as memo(...) or
  // forwardRef(...), and those are objects React renders but nothing invokes.
  const HostBlock = hostRender;

  return (props) => {
    const outlines = useFragmentOutlines(props.fragmentId, locale);
    const { data: list } = useFragments();
    const resolvable = list?.items.some(({ id, locales }) => id === props.fragmentId && locales[locale]);

    return (
      <HostBlock
        {...props}
        {...outlines}
        fragment={
          resolvable ? (
            <div
              className="mdx-content conloca-prose"
              data-conloca-content-root=""
              onClickCapture={preventLinkNavigation}
              onAuxClickCapture={preventLinkNavigation}
              onSubmitCapture={preventLinkNavigation}
            >
              <FragmentContentWrapper contentId={props.fragmentId} locale={locale} />
            </div>
          ) : undefined
        }
      />
    );
  };
}

function fragmentTitle({ id, locales }: ContentManifest): string {
  const first = Object.values(locales)[0];
  return first?.meta?.title || first?.name || id;
}

function fragmentOption(fragment: ContentManifest): ContentFragmentOption {
  const meta = Object.values(fragment.locales)[0]?.meta;
  return {
    value: fragment.id,
    label: fragmentTitle(fragment),
    description: meta?.description,
    category: metaString(meta?.category),
  };
}

/** Reads the list itself: for an open field Puck keeps the first render it was given, and with it that list. */
function FragmentPicker(field: { value: string; onChange: (value: string) => void; locale: string }) {
  const { data: list } = useFragments();
  const options = useMemo(() => list?.items.map(fragmentOption) ?? [], [list]);
  return <ContentFragmentSelectorField {...field} options={options} />;
}

/**
 * The site's Puck config with its `ContentFragmentSection` given the fragment picker as its `fragmentId` field, and the
 * selected fragment for its own render. Both read the fragments as they render: a block made anew for each new list
 * would mount afresh on the canvas and drop the caret in its text.
 */
export function withFragmentSection(puckConfig: Config, locale: string): Config {
  const section = puckConfig.components.ContentFragmentSection;
  if (!section) return puckConfig;
  return {
    ...puckConfig,
    components: {
      ...puckConfig.components,
      ContentFragmentSection: {
        ...section,
        fields: {
          ...section.fields,
          fragmentId: {
            type: 'custom',
            label: 'Content Fragment',
            render: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
              <FragmentPicker value={value} onChange={onChange} locale={locale} />
            ),
          },
        },
        render: withFragmentPreview(section.render, locale),
      },
    },
  };
}

function fragmentBlock(id: string, label: string, locale: string): ComponentConfig<{ contentId: string }> {
  return {
    label,
    fields: {
      contentId: {
        type: 'custom',
        label: 'Content Fragment',
        render: ({ value }: { value: string }) => <FragmentFieldWrapper contentId={value} locale={locale} />,
      },
    },
    defaultProps: { contentId: id },
    render: ({ contentId }: { contentId: string }) => (
      <div
        className="mdx-content conloca-prose"
        data-conloca-content-root=""
        onClickCapture={preventLinkNavigation}
        onAuxClickCapture={preventLinkNavigation}
        onSubmitCapture={preventLinkNavigation}
      >
        <FragmentContentWrapper contentId={contentId} locale={locale} />
      </div>
    ),
  };
}

/**
 * Build the editor's Puck config for the page's locale: register every
 * fragment as its own block, beside the site's.
 *
 * Either block sits the fragment in the same content-root element the
 * published page uses, so a fragment looks the same whichever one holds it.
 * Unlike the published page, the editor also previews fragments that are not
 * published yet: only a missing locale version counts as missing here.
 *
 * `blocks` holds them for as long as the page is open. A fragment keeps its block while its title stays, so the canvas
 * keeps it mounted. One that is gone is no longer offered but keeps its block too: Puck fails on a drag that ends with a
 * block it no longer knows.
 */
export function enhancePuckConfigWithFragments(
  puckConfig: Config,
  fragments: ContentManifest[],
  locale: string,
  blocks: Config['components'] = {},
): Config {
  const offered = new Set<string>();
  for (const fragment of fragments) {
    const name = `Fragment_${fragment.id}`;
    const label = fragmentTitle(fragment);
    if (blocks[name]?.label !== label) blocks[name] = fragmentBlock(fragment.id, label, locale);
    offered.add(name);
  }
  return {
    ...puckConfig,
    categories: {
      ...puckConfig.categories,
      fragments: { title: 'Fragments', components: [...offered] },
      // In no category, Puck would list them under "Other".
      removedFragments: { visible: false, components: Object.keys(blocks).filter((name) => !offered.has(name)) },
    },
    components: { ...puckConfig.components, ...blocks },
  };
}

/**
 * Wrapper component for PageEditor that loads and pre-resolves data.
 *
 * Key insight: Puck's internal resolveData only runs on mount and doesn't
 * react to metadata prop changes. To ensure data-bound components (like
 * BlogPostGrid) receive their data, we must pre-resolve using resolveAllData
 * BEFORE passing data to Puck. This matches the production renderer behavior
 * in page-handler.astro.
 */
/**
 * Top-level page editor entry. Loads the page manifest just enough to dispatch
 * to the right inner editor based on `type`:
 *  - 'mdx'  → MdxPageEditor (page-route MDX editor, mirrors FragmentEditor)
 *  - 'puck' → PuckPageEditorInner (the existing Puck flow, unchanged below)
 *
 * Splitting like this keeps the heavier Puck-only hooks (useFragments,
 * useDataContext, resolveAllData) out of the mdx-page render path so
 * Rules of Hooks aren't violated by an early return.
 */
/**
 * Terminal load-failure screen for the page editors. Mirrors
 * FragmentEditor's failure state: say what happened and offer a way back —
 * a dead end here strands the user on a full-screen editor route with
 * no navigation chrome.
 */
function PageLoadFailure({
  message,
  onRetry,
  retrying,
}: {
  message?: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const navigate = useNavigate();
  // No page editor follows, so an embedding shell's toolbar holds no places for its actions.
  useEffect(reportNoPage, []);
  return (
    <div className="flex h-full items-center justify-center p-6">
      <EmptyState
        eyebrow="ERROR"
        tone="danger"
        title="This page didn't load"
        description={message ? loadFailureMessage(message) : 'Not found'}
        actions={
          <>
            {onRetry && (
              <Button onClick={onRetry} disabled={retrying}>
                {retrying ? 'Trying again...' : 'Try again'}
              </Button>
            )}
            <Button variant={onRetry ? 'secondary' : 'primary'} onClick={() => navigate('/pages')}>
              Back to pages
            </Button>
          </>
        }
      />
    </div>
  );
}

export function PageEditorWrapper({ puckConfig }: PageEditorWrapperProps) {
  const { id } = useParams();
  // An interrupted page navigation must not reuse the previous page's completed initialization.
  return <PageEditorRoute key={id} puckConfig={puckConfig} />;
}

function PageEditorRoute({ puckConfig }: PageEditorWrapperProps) {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const openHint = readPageOpenHint(useLocation().state);
  const skeletonHolds = usePageSkeletonHolds();
  // The host remounts the query client on branch switches. Never borrow a different site's or a filtered list.
  const [listManifest] = useState(() => {
    if (queryClient.getQueryData(['content', id]) !== undefined) return undefined;
    const site = openHint?.site ?? 'default';
    return queryClient
      .getQueryData<ContentListResult>(['sites', site, 'pages', undefined])
      ?.items.find((item) => item.id === id && item.kind === 'page' && item.site === site);
  });
  const requestedLocale = searchParams.get('locale');
  const api = getContentAPIClient();
  const opening = useMemo(() => {
    const known = listManifest ?? queryClient.getQueryData<ContentManifest | null>(['content', id]);
    if (!id || !known || !api.getPageSnapshot) return undefined;
    const locale = requestedLocale ?? initialPageLocale(known.locales, null);
    if (!hasPageLocale(known.locales, locale)) return undefined;
    const read = api.getPageSnapshot.bind(api);
    let pending: Promise<PageSnapshot | null> | undefined;
    let opened = false;
    return {
      locale,
      async queryFn() {
        // Only the entry read needs a body. Later manifest invalidations must not read or replay one.
        if (opened) {
          pending = undefined;
          return api.getContentManifest(id);
        }
        const request = read(id, locale);
        pending = request;
        const snapshot = await request;
        opened = true;
        return snapshot?.manifest ?? null;
      },
      takeBody: (bodyId: string, language: string) => {
        if (bodyId !== id || language !== locale) return undefined;
        // A body retry can beat the manifest's retry. It must not downgrade a failed snapshot to an older read.
        const request = pending ?? (!opened ? read(id, locale) : undefined);
        pending = undefined;
        return request?.then((snapshot) => snapshot?.entry ?? null);
      },
    };
  }, [api, id, listManifest, queryClient, requestedLocale]);
  // Use the kind-level hook so dispatch works regardless of which locales
  // exist for the page (a previous `useLocalizedContent(id, 'en')` would
  // stall on the loading branch for any page that exists only in non-en
  // locales — the headline use case for `mdxPagesDefaultLocale`).
  const {
    data: manifest,
    isLoading: loadingManifest,
    isFetching,
    isFetchedAfterMount,
    isPaused: refreshPaused,
    error,
    refetch,
  } = useContentManifest(id || '', opening);
  const editorKey = `${id}:${requestedLocale ?? ''}`;
  // Counts the page's fresh openings: Try again on a failed open, which opens the page's doc again, and the drop of
  // unsaved edits another account must not see.
  const [openAttempt, setOpenAttempt] = useState(0);
  const openAfresh = useCallback(() => setOpenAttempt((count) => count + 1), []);
  // One per editor opened, with whether it was worked in (see `touched` in PuckPageEditorProps).
  const editor = useMemo(
    () => ({ key: `${editorKey}#${openAttempt}`, touched: { current: false } }),
    [editorKey, openAttempt],
  );
  // A page deleted elsewhere stays open here while its editor holds edits or was worked in: the body's own read decides
  // whether to close it, and offers the edits then.
  const unsaved = useOpenEditorDirty();
  const lastManifest = useRef(manifest);
  if (manifest) lastManifest.current = manifest;
  const known = manifest === null && (unsaved || editor.touched.current) ? lastManifest.current : manifest;
  // A list hint may open the editor while the full locale set loads, but never becomes confirmed cache data.
  const content = known === undefined ? listManifest : known;
  const isLoading = loadingManifest && !listManifest;
  const [readyRoute, setReadyRoute] = useState<{ key: string; locale: string } | null>(null);
  const readyRouteKey = readyRoute?.key;
  const routeReady = readyRouteKey === editorKey;
  const entryDeadline = useEntryDeadline(editorKey, !routeReady && isFetching);
  const localeRefresh = useRef<{ key: string; request: ReturnType<typeof refetch> } | null>(null);
  const [settledLocaleRefresh, setSettledLocaleRefresh] = useState<ReturnType<typeof refetch> | null>(null);
  const retryableFailure = isRetryableReadFailure(error);
  const fatalRefreshError = !!error && !retryableFailure;
  // The open editor closes the page itself then, and keeps the edits.
  const holdsUnsavedEdits = useHoldsUnsavedEdits();
  const closesOverEdits = fatalRefreshError && routeReady && holdsUnsavedEdits;
  // A previous visit's recoverable error is not the result of this entry's refresh.
  const currentRefreshFailed = retryableFailure && isFetchedAfterMount;
  const refreshUnavailable = currentRefreshFailed || refreshPaused;
  const requestedLocaleMissing = !!requestedLocale && !!content && !hasPageLocale(content.locales, requestedLocale);

  useEffect(() => {
    if (
      readyRouteKey === editorKey &&
      readyRoute &&
      listManifest &&
      manifest &&
      !error &&
      // As on a page deleted elsewhere, the body's own read decides about an editor that was worked in.
      !editor.touched.current &&
      !hasPageLocale(manifest.locales, readyRoute.locale) &&
      Object.keys(manifest.locales).length
    ) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('locale', initialPageLocale(manifest.locales, requestedLocale));
      void navigate({ search: nextParams.toString() }, { replace: true });
      return undefined;
    }
    if (
      readyRouteKey === editorKey ||
      isLoading ||
      !content ||
      fatalRefreshError ||
      (refreshUnavailable && requestedLocaleMissing)
    )
      return undefined;
    const refresh = localeRefresh.current;
    const refreshSettled = refresh?.key === editorKey && settledLocaleRefresh === refresh.request;
    const needsRefresh =
      (!isFetchedAfterMount && content !== listManifest) ||
      (requestedLocaleMissing && !(opening && isFetchedAfterMount));
    if (!needsRefresh || (refreshSettled && !isFetching) || refreshUnavailable) {
      localeRefresh.current = null;
      const locale = initialPageLocale(content.locales, requestedLocale);
      if (requestedLocale && requestedLocale !== locale) {
        // Normalize before mounting the editor, so its route guard compares the language actually on screen.
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('locale', locale);
        void navigate({ search: nextParams.toString() }, { replace: true });
        return undefined;
      }
      setReadyRoute({ key: editorKey, locale });
      return undefined;
    }

    // Recheck cached locale choices on entry: the page list can know a newer translation than this cache.
    if (localeRefresh.current?.key !== editorKey) {
      localeRefresh.current = { key: editorKey, request: refetch({ cancelRefetch: false }) };
    }
    const request = localeRefresh.current.request;
    let active = true;
    // A canceled request can settle while its replacement still fetches, or after the observer changes page.
    // Use settlement only as a signal; the current query supplies the locale once fetching has finished.
    void request.then(() => {
      if (active) setSettledLocaleRefresh(request);
    });
    return () => {
      active = false;
    };
  }, [
    content,
    editor,
    editorKey,
    fatalRefreshError,
    isFetchedAfterMount,
    isFetching,
    isLoading,
    listManifest,
    manifest,
    opening,
    error,
    readyRoute,
    navigate,
    readyRouteKey,
    refetch,
    refreshUnavailable,
    requestedLocale,
    requestedLocaleMissing,
    searchParams,
    settledLocaleRefresh,
  ]);

  const bodyVersions = useMemo(
    () => ({
      confirmed: isFetchedAfterMount && !error ? (manifest ?? undefined) : undefined,
      cached: manifest ?? undefined,
      readHint: listManifest,
      takeBody: opening?.takeBody,
      checkingList: !!listManifest && !manifest && isFetching,
      ...(closesOverEdits && error ? { refusal: { error, retry: () => void refetch(), isRetrying: isFetching } } : {}),
      dropDraft: openAfresh,
    }),
    [isFetchedAfterMount, error, manifest, listManifest, isFetching, opening, closesOverEdits, refetch, openAfresh],
  );

  const retryManifest = () => {
    void refetch({ cancelRefetch: false });
    // A mounted translation that shared this failed open must also observe its replacement request.
    if (opening && routeReady && readyRoute?.locale === opening.locale) {
      const key = ['content', id, opening.locale];
      if (isRetryableReadFailure(error) && queryClient.getQueryState(key)?.error === error)
        void queryClient.refetchQueries({ queryKey: key, exact: true, type: 'active' }, { cancelRefetch: false });
    }
  };
  const retryEntry = () => {
    entryDeadline.restart();
    // Drop the read that never answered: without cached data a plain refetch would wait on it again.
    void queryClient.cancelQueries({ queryKey: ['content', id], exact: true }).then(() => refetch());
  };
  // The page's kind, from the page once read, else from the link that opened it.
  const pageType = content?.type ?? openHint?.type;
  // A failed refresh cannot decide that an uncached locale is absent. An already mounted
  // editor keeps its draft; a known cached locale can open with an explicit stale-versions notice.
  if (
    shouldShowPageEntryFailure({
      fatalRefreshError: fatalRefreshError && !closesOverEdits,
      routeReady,
      refreshUnavailable,
      hasContent: !!content,
      requestedLocaleMissing,
      isLoading,
      isFetching,
    })
  ) {
    return (
      <PageLoadFailure
        message={refreshPaused ? 'Reconnect to load the latest page versions.' : error?.message}
        onRetry={refreshPaused ? undefined : retryManifest}
        retrying={isFetching}
      />
    );
  }

  if (entryDeadline.expired) {
    return <PageLoadFailure message="The page took too long to load." onRetry={retryEntry} />;
  }

  const ready = !isLoading && content && readyRoute?.key === editorKey ? { content, readyRoute } : null;
  const versions = ready ? Array.from(localesOf(ready.content)) : [];
  const pageLocales = versions.map((version) => version.locale);
  const pathname = ready
    ? versions.find((version) => version.locale === ready.readyRoute.locale)?.pathname
    : openHint?.pathname;
  return (
    <PageSkeletonHolds.Provider value={skeletonHolds}>
      <FrameNoticeScope>
        <div className="flex h-full min-h-0 flex-col">
          <FrameNoticeOutlet />
          <CachedPageVersionsNotice
            visible={refreshUnavailable}
            paused={refreshPaused}
            retrying={isFetching}
            onRetry={retryManifest}
          />
          <div className="relative min-h-0 flex-1">
            <PageBodyVersions.Provider value={bodyVersions}>
              {ready &&
                (ready.content.type === 'mdx' ? (
                  <MdxPageEditor
                    key={editor.key}
                    initialLocale={ready.readyRoute.locale}
                    existingLocales={pageLocales}
                  />
                ) : (
                  <PuckPageEditor
                    key={editor.key}
                    touched={editor.touched}
                    manifest={ready.content}
                    onRetry={openAfresh}
                    puckConfig={puckConfig}
                    locale={ready.readyRoute.locale}
                    availableLocales={pageLocales}
                  />
                ))}
            </PageBodyVersions.Provider>
            <PageRouteSkeleton
              ready={ready !== null}
              holds={skeletonHolds}
              header={pageType === 'puck' ? puckHeader() : pageType === 'mdx' ? 'mdx' : 'unknown'}
              page={{ pathname, existingLocales: pageLocales }}
            />
          </div>
        </div>
      </FrameNoticeScope>
    </PageSkeletonHolds.Provider>
  );
}

/** The header a Puck page shows: Puck's own, or none when the shell's toolbar carries it. */
function puckHeader(): 'puck' | 'none' {
  return getUIConfig().embeddedChrome ? 'none' : 'puck';
}

function shouldShowPageEntryFailure({
  fatalRefreshError,
  routeReady,
  refreshUnavailable,
  hasContent,
  requestedLocaleMissing,
  isLoading,
  isFetching,
}: {
  fatalRefreshError: boolean;
  routeReady: boolean;
  refreshUnavailable: boolean;
  hasContent: boolean;
  requestedLocaleMissing: boolean;
  isLoading: boolean;
  isFetching: boolean;
}): boolean {
  return (
    fatalRefreshError ||
    (!routeReady && refreshUnavailable && (!hasContent || requestedLocaleMissing)) ||
    (!isLoading && !isFetching && !hasContent)
  );
}

function CachedPageVersionsNotice({
  visible,
  paused,
  retrying,
  onRetry,
}: {
  visible: boolean;
  paused: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const notices: FrameNotice[] = visible
    ? [
        {
          id: 'cached-page-versions',
          kind: 'cached',
          tone: 'neutral',
          text: `Showing cached page versions. ${paused ? 'Reconnect to check for changes.' : 'The latest versions could not be loaded.'}`,
          ...(paused
            ? {}
            : { action: { label: retrying ? 'Trying again...' : 'Try again', run: onRetry, disabled: retrying } }),
        },
      ]
    : [];
  return <FrameNotices notices={notices} />;
}

function hasPageLocale(locales: ContentManifest['locales'], locale: string): boolean {
  // biome-ignore lint/suspicious/noPrototypeBuiltins: cms-spa's production library targets ES2020, before Object.hasOwn.
  return Object.prototype.hasOwnProperty.call(locales, locale) && !!locales[locale];
}

/**
 * Open the requested locale when the page has it, otherwise English or its first
 * available locale. Explicit links refresh a missing locale before falling back.
 */
function initialPageLocale(locales: ContentManifest['locales'], requestedLocale: string | null): string {
  if (requestedLocale && hasPageLocale(locales, requestedLocale)) return requestedLocale;
  if (locales.en) return 'en';
  return Object.keys(locales).find((locale) => locales[locale]) ?? 'en';
}

function getPuckPageLoadScreen(
  {
    data: content,
    error: localizedError,
    isLoading: isLoadingContent,
    isPaused,
    timedOut,
    retry,
  }: ReturnType<typeof usePageBody>,
  { failure, isLoading: isLoadingDataContext }: { failure: string | undefined; isLoading: boolean },
  isResolving: boolean,
) {
  if (timedOut) return <PageLoadFailure message="The page took too long to load." onRetry={retry} />;
  // A manifest can name a real translation whose localized content has not been cached on this device.
  if (!localizedError && isPaused && !content?.localized) {
    return <PageLoadFailure message="Reconnect to load this page version." />;
  }

  // Failure first: a failed localized fetch (including a translation removed since the manifest load) never produces
  // content, so the loading guard below would otherwise win forever.
  // Guarded on !isLoadingContent so the normal first render (content
  // still undefined) keeps showing the splash, not a flash of error.
  if (localizedError || (!isLoadingContent && !content?.localized)) {
    return <PageLoadFailure message={localizedError?.message} />;
  }

  // Blocks resolved without the data their route binds would show a page
  // that differs from the published one without saying so.
  if (failure !== undefined) return <PageLoadFailure message={failure} />;

  // Show loading while fetching or resolving.
  if (isLoadingContent || isLoadingDataContext || isResolving) {
    return <HoldPageSkeleton header={puckHeader()} />;
  }
  return null;
}

interface PuckPageEditorProps extends PageEditorWrapperProps {
  manifest: ContentManifest;
  locale: string;
  availableLocales: string[];
  onRetry: () => void;
  /**
   * Puck reads its data only as it mounts, so a body changed elsewhere opens a new editor. That ends for good with the
   * first input, press or change in the editor or a dialog over it: a field may hold text that nothing else knows of.
   */
  touched: { current: boolean };
}

const useNoPutWriter: typeof UsePutWriter = () => ({ writer: null, answerLate: false });

/**
 * Where pages save by themselves, the page opens once the code that does so is there: no change is made unwatched. It
 * comes with the page editor, as a file of its own would split the start of an app that embeds this into more files.
 */
function PuckPageEditor(props: PuckPageEditorProps) {
  const autosaves = usePagesAutosave();
  const pageEditor = useEditorModule(editorModules.pageEditor());
  const usePutWriter = autosaves ? pageEditor?.usePutWriter : useNoPutWriter;
  if (!usePutWriter) return <HoldPageSkeleton header={puckHeader()} />;
  return <PuckPageEditorInner {...props} usePutWriter={usePutWriter} />;
}

function PuckPageEditorInner({
  puckConfig: latestPuckConfig,
  locale: currentLocale,
  manifest,
  availableLocales,
  onRetry,
  touched,
  usePutWriter,
}: PuckPageEditorProps & { usePutWriter: typeof UsePutWriter }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const updateContent = useUpdateLocalized();

  // A config changed in the site's code opens the editor afresh, its dialogs and fields included.
  const puckConfig = useOnceSaved(latestPuckConfig);
  const pageEditor = useEditorModule(editorModules.pageEditor());
  // Load page content for the active locale.
  const autosaves = usePagesAutosave();
  const contentQuery = usePageBody(id || '', currentLocale, autosaves, touched.current);
  const { data: content, settings } = contentQuery;
  const liveSettings = useLivePageSettings(id || '', currentLocale);

  // Load user-created fragments for config enhancement
  const { data: fragmentsData } = useFragments();

  // The page being edited, as its blocks read it from the data context. Built
  // from every load of the page, so a Page settings save reaches the canvas.
  const page = useMemo(() => {
    if (settings) return pageReferenceOf(settings, settings.localized);
    const version = manifest.locales[currentLocale];
    return version ? pageReferenceOf(manifest, version) : undefined;
  }, [settings, manifest, currentLocale]);

  // Build the data context blocks resolve and render against (the page, and
  // what its route binds, e.g. BlogPostGrid's feed) from the site's routing
  // bindings, as the published page does.
  const bindings = getUIConfig().dataBindings;
  const route = page && bindings?.routes[page.collection];
  const dataContextQuery = useDataContext(page, bindings);
  const { data: dataContext, error: dataContextError, isLoading: dataContextLoading } = dataContextQuery;
  // Once read, the bound data outlasts a later read that fails, and so does the open editor. Only a refusal ends both.
  const dataContextRefused =
    dataContextError instanceof APIClientError && [401, 403].includes(dataContextError.details?.status);
  const closed = useClosedDraft(
    contentQuery.error ?? (dataContextRefused ? dataContextError : null),
    contentQuery.error ? contentQuery.retry : () => void dataContextQuery.refetch(),
    contentQuery.isRetrying || dataContextQuery.isFetching,
  );
  const dataContextFailure = dataContext && (!dataContextRefused || closed) ? undefined : dataContextError?.message;
  // A paused first read is not loading, but the cached page alone cannot supply its feed.
  const missingLinks =
    dataContextQuery.isPending && dataContextQuery.isPaused && (route?.collections?.length || route?.pages?.prefix);
  const failure = missingLinks ? 'Reconnect to load the pages and data this page shows.' : dataContextFailure;

  // Store current ETag for optimistic locking
  const [currentEtag, setCurrentEtag] = useState<string>('');

  // Metadata dialog state, and the field it opens at when a block's part on the canvas opened it
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  const [metadataFocusField, setMetadataFocusField] = useState<string>();

  // Pre-resolved Puck data (resolved BEFORE passing to Puck)
  const [resolved, setResolved] = useState<{ puckData: Data; context?: DataContext; changes: number } | null>(null);
  const [isResolving, setIsResolving] = useState(false);

  const touch = useCallback(() => {
    touched.current = true;
  }, [touched]);

  // The latest version of the page that the open editor stays on for: the page read back after its own last save, or one
  // changed elsewhere once the editor was touched. `hidesChange`: that version holds a teammate's change the editor does
  // not show, so its blocks go on from the version they have until a new editor opens; from the page's own version the
  // next save would take the change out.
  const keptOverRef = useRef<{ locale: string; etag: string; hidesChange: boolean } | null>(null);

  useEffect(() => {
    if (content?.localized?.etag && !keptOverRef.current?.hidesChange) {
      setCurrentEtag(content.localized.etag);
    }
  }, [content]);

  // The loading screen is up in place of the editor, and the next one opens on the page as it is now. Not where the
  // resolving starts: one that ends before React renders again leaves the editor and its blocks in place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the loading screen is the event; the page is read when it shows.
  useEffect(() => {
    if (isResolving && content && keptOverRef.current?.hidesChange) {
      keptOverRef.current = null;
      setCurrentEtag(content.localized.etag);
    }
  }, [isResolving]);

  // Enhance Puck config with user-created fragments, read in the page's locale
  const siteConfig = useMemo(() => withFragmentSection(puckConfig, currentLocale), [puckConfig, currentLocale]);
  const fragmentBlocks = useRef<Config['components']>({});
  const enhancedConfig = useMemo(() => {
    if (!fragmentsData?.items) return siteConfig;
    return enhancePuckConfigWithFragments(siteConfig, fragmentsData.items, currentLocale, fragmentBlocks.current);
  }, [siteConfig, fragmentsData, currentLocale]);
  // On local files the page saves by itself, and a version saved elsewhere goes to its writer, which merges it.
  const { writer, answerLate } = usePutWriter(autosaves && content ? content : null, enhancedConfig, closed !== null);
  const storedEtag = settings?.localized.etag;
  useEffect(() => {
    if (storedEtag !== undefined) writer?.observe(storedEtag);
  }, [writer, storedEtag]);
  // Live: the blocks come from the page's replica, read as they are resolved; Puck is then kept in step by the binding.
  // A read that ends the open editor ends its blocks too, so the next one resolves them as the replica holds them then.
  const channel = useDocChannel();
  const liveDoc = useLiveDoc(channel && id ? { kind: 'puck', id, locale: currentLocale } : null);
  const live = liveDoc.state === 'ready' ? liveDoc.live : undefined;
  const savedPuckData = content?.localized?.content?.puckData;
  const blocks = channel ? (contentQuery.error ? undefined : live) : savedPuckData;

  // Resolving again replaces the editor, unsaved block edits included, so it
  // runs when the blocks change other than by the editor's own save. When the
  // data their route binds changes, the open editor resolves its own blocks
  // (PuckBoundDataBridge). A Page settings save changes only the page, which
  // the canvas takes from `metadata` without remounting.
  //
  // The editor's own save puts the page it read back into the cache, but the
  // editor already holds that page, and anything typed while the save was
  // out, which a new editor would drop. So a change to the blocks counts only
  // when it is not that page: another etag, or another locale than the one the
  // editor holds. Once that editor is gone, the page counts as any other. Of
  // a page that saves by itself the writer takes in every version, so only its
  // first blocks count. A new list of fragments changes no block: the open
  // editor takes it as it is.
  //
  // Nor does a change count while a touched editor is open. The render that
  // asks is the one that takes an untouched editor down (`replaced`): were it
  // to stay until its blocks resolve, a press in between would go with it.
  const blocksRef = useRef({ blocks, locale: currentLocale, changes: 0 });
  if (blocks !== blocksRef.current.blocks) {
    const etag = content?.localized?.etag;
    const sameLocale = blocksRef.current.locale === currentLocale;
    const own = keptOverRef.current;
    const ownSave = own !== null && own.locale === currentLocale && sameLocale && own.etag === etag;
    const open = resolved !== null && !isResolving;
    const stays =
      touched.current && open && !ownSave && !channel && !writer && sameLocale && !!blocks && etag !== undefined;
    if (stays) keptOverRef.current = { locale: currentLocale, etag, hidesChange: etag !== currentEtag };
    const taken = ownSave || stays || (writer !== null && blocksRef.current.blocks !== undefined);
    if (!taken) keptOverRef.current = null;
    blocksRef.current = { blocks, locale: currentLocale, changes: blocksRef.current.changes + (taken ? 0 : 1) };
  }
  const blockChanges = blocksRef.current.changes;
  // Live, a handover to a new replica mounts the editor by its key.
  const replaced = !channel && resolved !== null && resolved.changes !== blockChanges;
  const dataContextRef = useRef(dataContext);
  dataContextRef.current = dataContext;
  // Blocks resolved before their route's data lands would resolve again once it does, mounting the editor twice.
  const dataContextReady = !dataContextLoading && failure === undefined;

  // Pre-resolve component data using resolveAllData.
  // This runs each component's resolveData with the data context as its
  // metadata, ensuring data-bound components have their data BEFORE Puck mounts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the blocks' changes, and the site's config and bound data to resolve them with, are the events; the page, its fragments and its data context are read when it runs.
  useEffect(() => {
    let cancelled = false;
    // From here on the editor is gone, and the next one opens on what this run resolves. Only an open one that hides a
    // change may still stay, until the loading screen above.
    const hidesChange = keptOverRef.current?.hidesChange;
    if (!hidesChange || !resolved || !blocks || !enhancedConfig || !dataContextReady) {
      keptOverRef.current = null;
      if (hidesChange && content) setCurrentEtag(content.localized.etag);
    }

    if (!blocks || !enhancedConfig || !dataContextReady) {
      setResolved(null);
      return;
    }

    const from = writer?.data() ?? (live ? readPuckData(live.doc) : savedPuckData);
    const mergedData = mergeDefaultProps(from, enhancedConfig);
    const context = dataContextRef.current ?? undefined;
    const open = (data: Data) => {
      // Edited, or changed elsewhere, meanwhile: Puck loads what those blocks need itself.
      const opened = writer && writer.data() !== from ? mergeDefaultProps(writer.data(), enhancedConfig) : data;
      writer?.change(opened, false);
      setResolved({ puckData: opened, context, changes: blockChanges });
    };

    // Always resolve — pass the data context when available, matching the production pattern in page-handler.astro
    setIsResolving(true);
    resolveAllData(mergedData, enhancedConfig, context)
      .then((resolvedData) => {
        if (!cancelled) {
          open(resolvedData);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('[PageEditorWrapper] resolveAllData failed:', err);
          open(mergedData);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsResolving(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [blockChanges, puckConfig, dataContextReady]);

  const pageMetadata = useMemo(() => (settings ? extractPageMetadata(settings) : null), [settings]);

  const loadScreen = getPuckPageLoadScreen(
    contentQuery,
    { failure, isLoading: dataContextLoading },
    isResolving || replaced,
  );
  if (loadScreen && !closed) return loadScreen;
  if (liveDoc.state === 'failed') {
    return <PageLoadFailure message={liveDoc.message} onRetry={onRetry} />;
  }
  if (!resolved || !pageEditor) {
    return <HoldPageSkeleton header={puckHeader()} />;
  }

  if (!content?.localized) {
    return <PageLoadFailure />;
  }

  // Build entry with resolved puckData
  const entryWithResolvedData = {
    ...content,
    localized: {
      ...content.localized,
      content: {
        ...content.localized.content,
        puckData: resolved.puckData,
      },
    },
  };

  return (
    // React hands on what happens in the dialogs, Puck's windows and the canvas frame from where they are rendered.
    <div
      className="contents"
      onPointerDownCapture={touch}
      onClickCapture={touch}
      onKeyDownCapture={touch}
      onInputCapture={touch}
      onChangeCapture={touch}
    >
      {contentQuery.retryableError ? (
        <PageBodyRetryNotice retry={contentQuery.retry} isRetrying={contentQuery.isRetrying} />
      ) : (
        dataContextError &&
        !closed && (
          <PageBodyRetryNotice
            unchecked="the pages and data this page shows"
            retry={() => void dataContextQuery.refetch()}
            isRetrying={dataContextQuery.isFetching}
          />
        )
      )}
      <pageEditor.PageEditor
        // A handover to a new replica remounts Puck on its content.
        key={live?.docKey}
        live={live}
        {...(writer ? { autosave: writer, answerLate } : {})}
        entry={entryWithResolvedData}
        config={enhancedConfig}
        siteConfig={siteConfig}
        // The data context for Puck's internal resolveData (field changes, etc.)
        // and for every block's render, as `puck.metadata`
        metadata={dataContext ?? undefined}
        resolvedWith={resolved.context}
        availableLocales={availableLocales}
        onLocaleChange={(locale) => {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.set('locale', locale);
          // The route guard protects unsaved changes; replacing preserves the editor's previous Back behavior.
          void navigate({ search: nextParams.toString() }, { replace: true });
        }}
        onEdit={touch}
        onSave={async (newData, forceEtag) => {
          try {
            const result = await updateContent.mutateAsync({
              id: content.id,
              locale: currentLocale,
              data: {
                content: { puckData: newData },
              },
              etag: forceEtag || currentEtag,
            });

            if (result.success && result.etag) {
              setCurrentEtag(result.etag);
            }
            // Recorded before this component renders the page the save read back: the cache tells its readers
            // on a later task, and `mutateAsync` settles first. Only a read-back of exactly this write, or of what
            // it was merged into, is the editor's own; one someone else saved since is a change made elsewhere. Opening
            // a merged one would drop text the editor and Page settings have not saved.
            const readBack = 'updatedContent' in result ? result.updatedContent : undefined;
            if (readBack && (result.merged || readBack.localized.etag === result.etag)) {
              const { etag } = readBack.localized;
              keptOverRef.current = { locale: currentLocale, etag, hidesChange: etag !== result.etag };
            }

            return result;
          } catch (error) {
            // astro-cms's content router answers a stale PUT with 412 and
            // the client throws it; a storage client may resolve with
            // reason 'stale_write' instead. Flattening the thrown form to
            // write_error would hide the conflict dialog — and the
            // forced-save path behind it — from every astro-cms editor.
            if (error instanceof StaleWriteError) {
              return {
                success: false,
                reason: 'stale_write' as const,
                currentEtag: error.currentEtag,
                error,
              };
            }
            console.error('Failed to save page:', error);
            return {
              success: false,
              reason: 'write_error' as const,
              error: error as Error,
            };
          }
        }}
        onBack={() => navigate('/pages')}
        closed={closed}
        onOpenMetadata={(field) => {
          const open = () => {
            setMetadataFocusField(field);
            setMetadataDialogOpen(true);
          };
          // Live, a teammate's settings change reaches no open editor, so the dialog reads the page first. Not with
          // the flag off: there the etag also guards the block Save, which a newer one would let overwrite unseen work.
          if (live) liveSettings.openLatest(open);
          else open();
        }}
        onReload={() => {
          window.location.reload();
        }}
      />

      {/* A page deleted elsewhere has no settings left, and is closed over the edits its editor holds. */}
      {pageMetadata && (
        <PageMetadataDialog
          open={metadataDialogOpen && !closed}
          onOpenChange={setMetadataDialogOpen}
          focusField={metadataFocusField}
          page={pageMetadata}
          etag={settings?.localized.etag}
          live={live !== undefined}
          onSave={async (metadata, formEtag, descriptor) => {
            if (live) {
              // Live, the write merges from the version the form's values came from, not one a refetch moved to.
              const { etag } = await liveSettings.save(metadata, formEtag ?? currentEtag, descriptor);
              if (etag) setCurrentEtag(etag);
              return undefined;
            }
            if (formEtag === undefined) throw new Error('Reload page settings before saving.');
            const result = await liveSettings.save(metadata, formEtag, descriptor);
            if (result.etag !== undefined)
              return contentQuery.acknowledgeSettings(
                currentEtag,
                formEtag,
                result.etag,
                'updatedContent' in result ? result.updatedContent : undefined,
                setCurrentEtag,
                descriptor,
              );
            return undefined;
          }}
        />
      )}
    </div>
  );
}
