import {
  type ContentManifest,
  isRetryableReadFailure,
  localesOf,
  type MDXHeading,
  metaString,
  pageReferenceOf,
  StaleWriteError,
  useContent,
  useDataContext,
  useFragments,
  useLocalizedContent,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import type { FragmentOutlineComponent } from '@conloca/mdx/render';
import type { ComponentConfig, Config, Data, PuckComponent } from '@puckeditor/core';
import { resolveAllData } from '@puckeditor/core';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useDocChannel } from '../../live/doc-channel.js';
import { readPuckData } from '../../live/puck-binding.js';
import { useLiveDoc } from '../../live/use-live.js';
import { mergeDefaultProps } from '../../merge-default-props.js';
import type { PageMetadata } from '../../types.js';
import { getUIConfig } from '../../ui-config.js';
import { buildMetadataUpdate, extractPageMetadata, pageSettingsSaveError } from '../../utils/pageMetadata.js';
import { PageMetadataDialog } from '../dialogs/PageMetadataDialog.js';
import { type ContentFragmentOption, ContentFragmentSelectorField } from '../fields/ContentFragmentSelectorField.js';
import { useFragmentRender } from '../puck/use-fragment-render.js';
import { FragmentContentWrapper, FragmentFieldWrapper } from './FragmentWrappers.js';
import { preventLinkNavigation } from './InlinePreviewFrame.js';
import { MdxPageEditor } from './MdxPageEditor.js';
import { PageEditor } from './PageEditor.js';
import { useLivePageSettings } from './use-live-page-settings.js';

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
}

/**
 * The selected fragment's headings and outlined components, for a host block
 * that shows a contents list: the outlines of the same inline render the
 * preview shows, so this costs no second render. Empty while that render is pending.
 */
function useFragmentOutlines(
  fragmentId: string,
  locale: string,
): Required<Pick<ContentFragmentSectionProps, 'fragmentOutline' | 'fragmentComponentOutline'>> {
  const { data: entry } = useLocalizedContent(fragmentId, locale);
  const rendered = useFragmentRender(entry?.localized?.content?.mdx ?? '');
  return rendered.status === 'done'
    ? { fragmentOutline: rendered.outline, fragmentComponentOutline: rendered.componentOutline ?? [] }
    : { fragmentOutline: [], fragmentComponentOutline: [] };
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
  resolvable: ReadonlySet<string>,
  locale: string,
): PuckComponent<ContentFragmentSectionProps> {
  // Rendered, never called: a site may ship its block as memo(...) or
  // forwardRef(...), and those are objects React renders but nothing invokes.
  const HostBlock = hostRender;

  return (props) => {
    const outlines = useFragmentOutlines(props.fragmentId, locale);

    return (
      <HostBlock
        {...props}
        {...outlines}
        fragment={
          resolvable.has(props.fragmentId) ? (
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

/**
 * Build the editor's Puck config for the page's locale: register every
 * fragment as its own block, swap the host `ContentFragmentSection`'s
 * `fragmentId` field for the fragment picker, and hand the selected fragment
 * to the host's own render.
 *
 * Either block sits the fragment in the same content-root element the
 * published page uses, so a fragment looks the same whichever one holds it.
 * Unlike the published page, the editor also previews fragments that are not
 * published yet: only a missing locale version counts as missing here.
 */
export function enhancePuckConfigWithFragments(
  puckConfig: Config,
  fragments: ContentManifest[],
  locale: string,
): Config {
  const fragmentOptions: ContentFragmentOption[] = fragments.map((fragment) => {
    const locales = Object.keys(fragment.locales);
    const firstLocale = locales.length > 0 ? fragment.locales[locales[0]] : null;
    const label = firstLocale?.meta?.title || firstLocale?.name || fragment.id;

    return {
      value: fragment.id,
      label,
      description: firstLocale?.meta?.description,
      category: metaString(firstLocale?.meta?.category),
    };
  });

  const fragmentComponents: Record<string, ComponentConfig<{ contentId: string }>> = {};
  const fragmentCategoryList: string[] = [];

  fragments.forEach((fragment) => {
    const componentKey = `Fragment_${fragment.id}`;
    const locales = Object.keys(fragment.locales);
    const firstLocale = locales.length > 0 ? fragment.locales[locales[0]] : null;
    const fragmentTitle = firstLocale?.meta?.title || firstLocale?.name || fragment.id;

    fragmentComponents[componentKey] = {
      label: fragmentTitle,
      fields: {
        contentId: {
          type: 'custom',
          label: 'Content Fragment',
          render: ({ value }: { value: string }) => <FragmentFieldWrapper contentId={value} />,
        },
      },
      defaultProps: { contentId: fragment.id },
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
    fragmentCategoryList.push(componentKey);
  });

  const existingCategories = puckConfig.categories || {};
  const existingComponents = puckConfig.components || {};
  const contentFragmentSection = existingComponents.ContentFragmentSection;
  const resolvable = new Set(fragments.filter((fragment) => fragment.locales[locale]).map((fragment) => fragment.id));

  const enhancedContentFragmentSection = contentFragmentSection
    ? {
        ...contentFragmentSection,
        fields: {
          ...contentFragmentSection.fields,
          fragmentId: {
            type: 'custom',
            label: 'Content Fragment',
            render: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
              <ContentFragmentSelectorField value={value} onChange={onChange} options={fragmentOptions} />
            ),
          },
        },
        render: withFragmentPreview(contentFragmentSection.render, resolvable, locale),
      }
    : undefined;

  const components: Config['components'] = {
    ...existingComponents,
    ...(enhancedContentFragmentSection && { ContentFragmentSection: enhancedContentFragmentSection }),
    ...fragmentComponents,
  };
  return {
    ...puckConfig,
    categories: {
      ...existingCategories,
      fragments: {
        title: 'Fragments',
        components: fragmentCategoryList,
      },
    },
    components,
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
  return (
    <div className="flex flex-col items-center justify-center h-full gap-4">
      <div className="text-red-04 dark:text-red-08">Failed to load page: {message || 'Not found'}</div>
      {onRetry && (
        <button type="button" onClick={onRetry} disabled={retrying} className="underline disabled:opacity-50">
          {retrying ? 'Trying again...' : 'Try again'}
        </button>
      )}
      <button
        type="button"
        onClick={() => navigate('/pages')}
        className="px-4 py-2 bg-azure-04 text-white rounded-md hover:bg-azure-03 transition-colors"
      >
        Back to Pages
      </button>
    </div>
  );
}

/** A page read that never answers must not leave the editor entry on "Loading..." with no way out. */
const PAGE_ENTRY_DEADLINE_MS = 30_000;

/**
 * Whether this route's current read has passed the deadline. It runs only while a read is in flight
 * (not while offline or on a failure screen), and every new read, or `restart`, gets a fresh one.
 */
function useEntryDeadline(editorKey: string, routeReady: boolean, isFetching: boolean) {
  const reading = !routeReady && isFetching;
  const [attempt, setAttempt] = useState(0);
  const wait = `${editorKey}#${attempt}`;
  const [expiredWait, setExpiredWait] = useState<string | null>(null);
  useEffect(() => {
    if (!reading) return undefined;
    const timer = setTimeout(() => setExpiredWait(wait), PAGE_ENTRY_DEADLINE_MS);
    return () => {
      clearTimeout(timer);
      setExpiredWait(null);
    };
  }, [reading, wait]);
  return { expired: reading && expiredWait === wait, restart: () => setAttempt((count) => count + 1) };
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
  // Use the kind-level hook so dispatch works regardless of which locales
  // exist for the page (a previous `useLocalizedContent(id, 'en')` would
  // stall on the loading branch for any page that exists only in non-en
  // locales — the headline use case for `mdxPagesDefaultLocale`).
  const {
    data: content,
    isLoading,
    isFetching,
    isFetchedAfterMount,
    isPaused: refreshPaused,
    error,
    refetch,
  } = useContent(id || '');
  const requestedLocale = searchParams.get('locale');
  const editorKey = `${id}:${requestedLocale ?? ''}`;
  const [readyRoute, setReadyRoute] = useState<{ key: string; locale: string } | null>(null);
  const readyRouteKey = readyRoute?.key;
  const routeReady = readyRouteKey === editorKey;
  const entryDeadline = useEntryDeadline(editorKey, routeReady, isFetching);
  const localeRefresh = useRef<{ key: string; request: ReturnType<typeof refetch> } | null>(null);
  const [settledLocaleRefresh, setSettledLocaleRefresh] = useState<ReturnType<typeof refetch> | null>(null);
  const retryableFailure = isRetryableReadFailure(error);
  const fatalRefreshError = !!error && !retryableFailure;
  // A previous visit's recoverable error is not the result of this entry's refresh.
  const currentRefreshFailed = retryableFailure && isFetchedAfterMount;
  const refreshUnavailable = currentRefreshFailed || refreshPaused;
  const requestedLocaleMissing = !!requestedLocale && !!content && !hasPageLocale(content.locales, requestedLocale);

  useEffect(() => {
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
    const needsRefresh = !isFetchedAfterMount || requestedLocaleMissing;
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
    editorKey,
    fatalRefreshError,
    isFetchedAfterMount,
    isFetching,
    isLoading,
    navigate,
    readyRouteKey,
    refetch,
    refreshUnavailable,
    requestedLocale,
    requestedLocaleMissing,
    searchParams,
    settledLocaleRefresh,
  ]);

  const retryManifest = () => {
    void refetch({ cancelRefetch: false });
  };
  const retryEntry = () => {
    entryDeadline.restart();
    // Drop the read that never answered: without cached data a plain refetch would wait on it again.
    void queryClient.cancelQueries({ queryKey: ['content', id], exact: true }).then(() => refetch());
  };
  // A failed refresh cannot decide that an uncached locale is absent. An already mounted
  // editor keeps its draft; a known cached locale can open with an explicit stale-versions notice.
  if (
    shouldShowPageEntryFailure({
      fatalRefreshError,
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

  if (isLoading || !content || readyRoute?.key !== editorKey) {
    return <div className="flex items-center justify-center h-full">Loading...</div>;
  }

  const pageLocales = Array.from(localesOf(content), (version) => version.locale);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <CachedPageVersionsNotice
        visible={refreshUnavailable}
        paused={refreshPaused}
        retrying={isFetching}
        onRetry={retryManifest}
      />
      <div className="min-h-0 flex-1">
        {content.type === 'mdx' ? (
          <MdxPageEditor key={editorKey} initialLocale={readyRoute.locale} existingLocales={pageLocales} />
        ) : (
          <PuckPageEditorInner
            key={editorKey}
            puckConfig={puckConfig}
            locale={readyRoute.locale}
            availableLocales={pageLocales}
          />
        )}
      </div>
    </div>
  );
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
  if (!visible) return null;
  return (
    <div role="status" className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2 text-sm">
      <span>
        Showing cached page versions.{' '}
        {paused ? 'Reconnect to check for changes.' : 'The latest versions could not be loaded.'}
      </span>
      {!paused && (
        <button type="button" onClick={onRetry} disabled={retrying} className="shrink-0 underline disabled:opacity-50">
          {retrying ? 'Trying again...' : 'Try again'}
        </button>
      )}
    </div>
  );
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
  }: ReturnType<typeof useLocalizedContent>,
  { error: dataContextError, isLoading: isLoadingDataContext }: ReturnType<typeof useDataContext>,
  isResolving: boolean,
) {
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
  if (dataContextError) {
    return <PageLoadFailure message={dataContextError.message} />;
  }

  // Show loading while fetching or resolving.
  if (isLoadingContent || isLoadingDataContext || isResolving) {
    return <div className="flex items-center justify-center h-full">Loading...</div>;
  }
  return null;
}

function PuckPageEditorInner({
  puckConfig,
  locale: currentLocale,
  availableLocales,
}: PageEditorWrapperProps & { locale: string; availableLocales: string[] }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const updateContent = useUpdateLocalized();

  // Load page content for the active locale.
  const contentQuery = useLocalizedContent(id || '', currentLocale);
  const { data: content } = contentQuery;
  const liveSettings = useLivePageSettings(id || '', currentLocale);

  // Load user-created fragments for config enhancement
  const { data: fragmentsData } = useFragments();

  // The page being edited, as its blocks read it from the data context. Built
  // from every load of the page, so a Page settings save reaches the canvas.
  const page = useMemo(() => (content?.localized ? pageReferenceOf(content, content.localized) : undefined), [content]);

  // Build the data context blocks resolve and render against (the page, and
  // what its route binds, e.g. BlogPostGrid's feed) from the site's routing
  // bindings, as the published page does.
  const dataContextQuery = useDataContext(page, getUIConfig().dataBindings);
  const { data: dataContext } = dataContextQuery;

  // Store current ETag for optimistic locking
  const [currentEtag, setCurrentEtag] = useState<string>('');

  // Metadata dialog state, and the field it opens at when a block's part on the canvas opened it
  const [metadataDialogOpen, setMetadataDialogOpen] = useState(false);
  const [metadataFocusField, setMetadataFocusField] = useState<string>();

  // Pre-resolved Puck data (resolved BEFORE passing to Puck)
  const [resolvedPuckData, setResolvedPuckData] = useState<Data | null>(null);
  const [isResolving, setIsResolving] = useState(false);

  useEffect(() => {
    if (content?.localized?.etag) {
      setCurrentEtag(content.localized.etag);
    }
  }, [content]);

  // Enhance Puck config with user-created fragments, read in the page's locale
  const enhancedConfig = useMemo(() => {
    if (!puckConfig || !fragmentsData?.items) return puckConfig;
    return enhancePuckConfigWithFragments(puckConfig, fragmentsData.items, currentLocale);
  }, [puckConfig, fragmentsData, currentLocale]);
  // Live: the blocks come from the page's replica, read once per replica; Puck is then kept in step by the binding.
  const channel = useDocChannel();
  const liveDoc = useLiveDoc(channel && id ? { kind: 'puck', id, locale: currentLocale } : null);
  const live = liveDoc.state === 'ready' ? liveDoc.live : undefined;
  const livePuckData = useMemo(() => (live ? readPuckData(live.doc) : undefined), [live]);
  const puckData = channel ? livePuckData : content?.localized?.content?.puckData;

  // Resolving again replaces the editor, unsaved block edits included, so it
  // runs when the blocks change other than by the editor's own save, or the
  // data their route binds changes, and reads the page when it runs: a Page
  // settings save changes only the page, which the canvas takes from
  // `metadata` without remounting.
  //
  // The editor's own save puts the page it read back into the cache, but the
  // editor already holds that page, and anything typed while the save was
  // out, which a new editor would drop. So a change to the blocks counts only
  // when it is not that page: another etag, or another locale than the one the
  // editor holds.
  const ownSaveRef = useRef<{ locale: string; etag: string } | null>(null);
  const blocksRef = useRef({ puckData, locale: currentLocale, changes: 0 });
  if (puckData !== blocksRef.current.puckData) {
    const own = ownSaveRef.current;
    const ownSave =
      own !== null &&
      own.locale === currentLocale &&
      blocksRef.current.locale === currentLocale &&
      own.etag === content?.localized?.etag;
    blocksRef.current = { puckData, locale: currentLocale, changes: blocksRef.current.changes + (ownSave ? 0 : 1) };
  }
  const blockChanges = blocksRef.current.changes;
  const dataContextRef = useRef(dataContext);
  dataContextRef.current = dataContext;
  const routeCollections = dataContext?.collections;
  const routePages = dataContext?.pages;

  // Pre-resolve component data using resolveAllData.
  // This runs each component's resolveData with the data context as its
  // metadata, ensuring data-bound components have their data BEFORE Puck mounts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the blocks' changes and the route's bound data are the events; the page and its data context are read when it runs.
  useEffect(() => {
    let cancelled = false;

    if (!puckData || !enhancedConfig) {
      setResolvedPuckData(null);
      return;
    }

    const mergedData = mergeDefaultProps(puckData, enhancedConfig);

    // Always resolve — pass the data context when available, matching the production pattern in page-handler.astro
    setIsResolving(true);
    resolveAllData(mergedData, enhancedConfig, dataContextRef.current ?? undefined)
      .then((resolved) => {
        if (!cancelled) {
          setResolvedPuckData(resolved);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('[PageEditorWrapper] resolveAllData failed:', err);
          setResolvedPuckData(mergedData);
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
  }, [blockChanges, enhancedConfig, routeCollections, routePages]);

  const pageMetadata = useMemo(() => (content?.localized ? extractPageMetadata(content) : null), [content]);

  const loadScreen = getPuckPageLoadScreen(contentQuery, dataContextQuery, isResolving);
  if (loadScreen) return loadScreen;
  if (liveDoc.state === 'failed') {
    return <PageLoadFailure message={liveDoc.message} />;
  }
  if (!resolvedPuckData) {
    return <div className="flex items-center justify-center h-full">Loading...</div>;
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
        puckData: resolvedPuckData,
      },
    },
  };

  return (
    <>
      <PageEditor
        // A handover to a new replica remounts Puck on its content.
        key={live?.docKey}
        live={live}
        entry={entryWithResolvedData}
        config={enhancedConfig}
        // The data context for Puck's internal resolveData (field changes, etc.)
        // and for every block's render, as `puck.metadata`
        metadata={dataContext ?? undefined}
        availableLocales={availableLocales}
        onLocaleChange={(locale) => {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.set('locale', locale);
          // The route guard protects unsaved changes; replacing preserves the editor's previous Back behavior.
          void navigate({ search: nextParams.toString() }, { replace: true });
        }}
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
            // on a later task, and `mutateAsync` settles first. Only a read-back of exactly this write is the
            // editor's own; one someone else saved since must open, or the next save would write over it.
            if (
              'updatedContent' in result &&
              result.updatedContent &&
              result.updatedContent.localized.etag === result.etag
            ) {
              ownSaveRef.current = { locale: currentLocale, etag: result.updatedContent.localized.etag };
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

      <PageMetadataDialog
        open={metadataDialogOpen}
        onOpenChange={setMetadataDialogOpen}
        focusField={metadataFocusField}
        page={pageMetadata!}
        etag={content.localized?.etag}
        live={live !== undefined}
        onSave={async (metadata: PageMetadata, formEtag: string | undefined) => {
          if (live) {
            // Live, the write merges from the version the form's values came from, not one a refetch moved to.
            const etag = await liveSettings.save(metadata, formEtag ?? currentEtag);
            if (etag) setCurrentEtag(etag);
            return;
          }
          const result = await updateContent.mutateAsync({
            id: content.id,
            locale: currentLocale,
            data: buildMetadataUpdate(metadata),
            etag: currentEtag,
          });

          if (result.success && result.etag) {
            setCurrentEtag(result.etag);
          }
          if (!result.success) {
            // A failure must throw so the dialog stays open and shows what
            // happened; some storage clients resolve failed writes as
            // { success: false } instead of throwing, so a resolved failure
            // takes the same exit. A same-field clash throws ApplyClashError,
            // whose fields the dialog reloads.
            throw pageSettingsSaveError(result);
          }
        }}
      />
    </>
  );
}
