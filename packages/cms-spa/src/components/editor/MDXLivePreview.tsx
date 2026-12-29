import { InlineCode, Skeleton, SkeletonGroup } from '@conloca/ui';
import React, { useEffect, useMemo, useState } from 'react';
import { useTheme } from '../../hooks/useTheme.js';
import { type PageShell, useProbedHostStyles } from '../../host-style-probe.js';
import { useSiteRender } from '../../site-render.js';
import { fragmentPreviewPathname, getUIConfig } from '../../ui-config.js';
import { useFragmentRender } from '../puck/use-fragment-render.js';
import { CanvasPageContext, EditorFrameBoundary, FramedContent } from './EditorFrame.js';
import { InlinePreviewFrame } from './InlinePreviewFrame.js';

/** The page a fragment was opened from, whose look it is shown in. */
export interface FragmentPage {
  pathname: string;
  collection: string;
}

interface MDXLivePreviewProps {
  /** The raw MDX source the editor is currently holding. */
  markdown: string;
  /** Preview as `fragmentId` is on this page; `'loading'` while the page is looked up. Else in the site's usual look. */
  page?: FragmentPage | 'loading' | null;
  fragmentId?: string | undefined;
  /** A look chosen by name, not necessarily a page that shows the fragment. */
  namedPath?: string | undefined;
  /**
   * Debounce window in ms before re-compiling the editor content into a
   * preview component. ~300ms is the sweet spot — fast enough that the
   * preview feels live, slow enough that compile traffic doesn't pile up
   * mid-keystroke.
   */
  debounceMs?: number;
}

/**
 * Render an MDX string side-by-side with the editor.
 *
 * Renders with the same site renderer and vocabulary as `MDXContent.tsx`
 * (which renders saved fragments inside the Puck canvas). Differences:
 *
 * 1. Source is the editor's live `markdown` value rather than a saved
 *    `LocalizedEntry`, so we debounce updates while the user is typing.
 * 2. It renders inside `InlinePreviewFrame`, which carries the page's own CSS,
 *    or the site styles and the prose floor, without leaking them into the
 *    editor's own UI.
 * 3. Parse/eval errors render inline as a small banner (instead of the
 *    full-block error card MDXContent.tsx uses) so the preview pane stays
 *    readable while the author fixes their syntax.
 */
class PreviewErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error?: Error }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error('[MDXLivePreview] render error:', error, errorInfo);
  }

  override componentDidUpdate(prevProps: { children: React.ReactNode }) {
    // Reset the boundary whenever the source changes — the next render is
    // a fresh compile result, so a previously-thrown error shouldn't stick.
    if (prevProps.children !== this.props.children && this.state.hasError) {
      this.setState({ hasError: false, error: undefined });
    }
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="m-4 p-3 rounded-md border border-red-08 bg-red-11 dark:bg-red-02 dark:border-red-03 text-sm text-red-04 dark:text-red-08">
          <p className="font-semibold mb-1">Preview failed to render</p>
          <p className="text-xs">{this.state.error?.message ?? 'Unknown error'}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}

/**
 * Detect ESM `import` / `export` statements at the top level. The renderer
 * rejects them outright: `remarkRestrictExpressions` throws on `mdxjsEsm`
 * nodes. Rather than surfacing that as a render error, we short-circuit with
 * a friendly message — the editor itself still works fine.
 *
 * Page-level content (which may `import` JSX components scoped by the host
 * site's MDX provider) no longer reaches this component — the page editor
 * renders without a preview pane. The guard remains for fragments, where a
 * user might paste in a stray import while drafting; the message below is
 * fragment-appropriate.
 */
function hasTopLevelImportsOrExports(source: string): boolean {
  return /^[ \t]*(?:import|export)\s/m.test(source);
}

/**
 * The page's elements around the fragment, so the site's CSS finds the text where the page has it. Only the fragment's
 * own has a box: the paddings and grids of the others are made for the page's width, not the pane's.
 */
function PageElements({ around, children }: { around: PageShell['around']; children: React.ReactNode }) {
  return around.reduceRight<React.ReactNode>((inner, { tagName, attributes }, index) => {
    const own = index === around.length - 1;
    const ref = (element: HTMLElement | null) => {
      if (!element) return;
      for (const [name, value] of attributes) element.setAttribute(name, value);
      if (own) return;
      element.style.setProperty('display', 'contents', 'important');
      // A closed one hides its content whatever its display.
      if (tagName === 'details') element.setAttribute('open', '');
    };
    return React.createElement(tagName, { ref, id: own ? '__sandbox_root' : undefined }, inner);
  }, children);
}

const mismatch = (
  <p className="px-6 pt-3 text-sm" role="status">
    Preview may not match the selected page.
  </p>
);

function MDXLivePreviewInner({
  markdown,
  debounceMs,
  page,
  fragmentId,
  namedPath,
}: Pick<MDXLivePreviewProps, 'markdown' | 'page' | 'fragmentId' | 'namedPath'> & { debounceMs: number }) {
  const debouncedMarkdown = useDebouncedValue(markdown, debounceMs);
  const mdxContent = debouncedMarkdown.length > 0 ? debouncedMarkdown : null;
  const hasImports = mdxContent ? hasTopLevelImportsOrExports(mdxContent) : false;
  // Imports are rejected anyway; the friendly message below says why.
  const rendered = useFragmentRender(hasImports || !mdxContent ? '' : mdxContent);
  const { frames } = useSiteRender();
  const { resolvedTheme } = useTheme();
  // The editor's own reading of the page: with the same arguments the page is loaded once for both.
  const pathname = page && page !== 'loading' ? page.pathname : namedPath;
  const { styles, column, shell, noLook } = useProbedHostStyles(pathname, null, {
    theme: resolvedTheme,
    discover: true,
    fragmentId,
    namedLook: namedPath !== undefined,
  });
  const look = useMemo(() => shell && { styles, column, shell }, [styles, column, shell]);

  if (!mdxContent) {
    return (
      <div className="p-6 text-sm text-grey-05 dark:text-grey-07">
        <p>Start writing to see a live preview.</p>
      </div>
    );
  }

  if (hasImports) {
    return (
      <div className="m-4 p-3 rounded-md border border-yellow-08 bg-yellow-11 dark:bg-yellow-02 dark:border-yellow-03 text-sm text-yellow-02 dark:text-yellow-09">
        <p className="font-semibold mb-1">Preview unavailable</p>
        <p className="text-xs">
          The preview can&apos;t compile <InlineCode>import</InlineCode> / <InlineCode>export</InlineCode> statements.
          Remove them so this fragment stays previewable.
        </p>
      </div>
    );
  }

  if (rendered.status === 'done' && (rendered.error || !rendered.Component)) {
    return (
      <div className="m-4 p-3 rounded-md border border-red-08 bg-red-11 dark:bg-red-02 dark:border-red-03 text-sm text-red-04 dark:text-red-08">
        <p className="font-semibold mb-1">MDX error</p>
        <p className="text-xs whitespace-pre-wrap">{rendered.error?.message}</p>
      </div>
    );
  }

  if (
    rendered.status === 'pending' ||
    !rendered.Component ||
    page === 'loading' ||
    (!look && (page || (namedPath && !noLook)))
  ) {
    return (
      <SkeletonGroup label="Loading content" className="p-6">
        <Skeleton shape="block" />
      </SkeletonGroup>
    );
  }

  const { Component } = rendered;
  const bindings = getUIConfig().dataBindings;
  if (look && (page || namedPath)) {
    // Another page or theme starts from new elements, without the attributes the last one had.
    const elements = (
      <PageElements key={JSON.stringify(look.shell.around)} around={look.shell.around}>
        <Component />
      </PageElements>
    );
    const route = look.shell.frame;
    const Frame = route && bindings?.entries?.some((entry) => entry.frame === route) ? frames[route] : undefined;
    return (
      <>
        {namedPath &&
          (look.shell.incompleteStyles || (route !== undefined && !Frame) || (!Frame && !look.shell.around.length)) &&
          mismatch}
        <InlinePreviewFrame key="page" title="Fragment preview" look={look}>
          {page ? (
            <CanvasPageContext.Provider value={page}>
              <EditorFrameBoundary>{elements}</EditorFrameBoundary>
            </CanvasPageContext.Provider>
          ) : namedPath && route && Frame ? (
            <FramedContent route={route} Frame={Frame} pathname={namedPath}>
              {elements}
            </FramedContent>
          ) : (
            elements
          )}
        </InlinePreviewFrame>
      </>
    );
  }
  const content = (
    // The prose floor is scoped to this id; editor utility classes do not reach into the frame.
    <div id="__sandbox_root" className="mdx-content conloca-prose">
      <Component />
    </div>
  );
  // A fragment has no route of its own: it previews inside the first entry that declares a frame.
  const route = namedPath ? undefined : bindings?.entries?.find((e) => e.frame !== undefined)?.frame;
  const Frame = route === undefined ? undefined : frames[route];
  return (
    <>
      {namedPath && noLook && mismatch}
      <InlinePreviewFrame title="Fragment preview">
        {route === undefined || Frame === undefined ? (
          content
        ) : (
          <FramedContent route={route} Frame={Frame} pathname={fragmentPreviewPathname()}>
            {content}
          </FramedContent>
        )}
      </InlinePreviewFrame>
    </>
  );
}

export function MDXLivePreview({ debounceMs = 300, page = null, ...props }: MDXLivePreviewProps) {
  return (
    <PreviewErrorBoundary>
      <MDXLivePreviewInner {...props} debounceMs={debounceMs} page={page} />
    </PreviewErrorBoundary>
  );
}
