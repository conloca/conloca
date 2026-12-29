import type { DataBindingConfig, PageReference } from '@conloca/content-api';
import type { Data } from '@puckeditor/core';

/**
 * Hydration strategy for Puck components in production.
 *
 * Determines when a component's React code loads and hydrates on the client.
 * Only components with explicit hydration strategy will ship JavaScript.
 *
 * @example In puck.config.tsx
 * ```typescript
 * const FilteredGrid: ComponentConfig<Props> & { hydration?: HydrationStrategy } = {
 *   hydration: 'visible',  // Hydrate when scrolled into view
 *   fields: { ... },
 *   render: (props) => <FilteredGridComponent {...props} />,
 * }
 * ```
 *
 * Strategies:
 * - 'none': No hydration, pure static HTML (default, current behavior)
 * - 'load': Hydrate immediately on page load (client:load)
 * - 'visible': Hydrate when component enters viewport (client:visible)
 * - 'idle': Hydrate when browser is idle (client:idle)
 */
export type HydrationStrategy = 'none' | 'load' | 'visible' | 'idle';

export type { ContentFragmentSectionProps } from '@conloca/cms-spa';

/**
 * Configuration for Conloca's content page routing system.
 *
 * The routing system allows sites to declare which URL patterns
 * map to which content collections, eliminating the need for
 * manual [...slug].astro files.
 *
 * @example Minimal configuration (uses all defaults)
 * ```typescript
 * conlocaCMS({
 *   contentRoot: '../content',
 *   puckConfigPath: './src/puck.config.tsx',
 *   routing: true, // Enable with all defaults
 * });
 * ```
 *
 * @example Full configuration
 * ```typescript
 * conlocaCMS({
 *   contentRoot: '../content',
 *   puckConfigPath: './src/puck.config.tsx',
 *   routing: {
 *     enabled: true,
 *     routes: {
 *       pages: {
 *         pattern: '/[...slug]',
 *         collection: 'pages',
 *         layout: './src/layouts/Layout.astro',
 *         prerender: true,
 *       },
 *       blog: {
 *         pattern: '/blog/[slug]',
 *         collection: 'posts',
 *         layout: './src/layouts/BlogLayout.astro',
 *       },
 *     },
 *     fallback: '404',
 *   },
 * });
 * ```
 */
export interface RoutingConfig {
  /**
   * Whether routing is enabled.
   *
   * When false, no content routes are injected and sites must
   * handle routing manually (backward-compatible mode).
   *
   * @default true (when routing config object is provided)
   */
  enabled?: boolean;

  /**
   * Route definitions mapping URL patterns to content collections.
   *
   * Each key is a route identifier (for debugging/logging).
   * The value defines how that route behaves.
   *
   * If not provided, a default 'pages' route is created:
   * - pattern: '/[...slug]'
   * - collection: 'pages' (auto-discovered from content)
   * - layout: undefined (uses default Astro layout behavior)
   * - prerender: true
   *
   * @default { pages: { pattern: '/[...slug]', collection: 'pages', prerender: true } }
   */
  routes?: Record<string, RouteConfig>;

  /**
   * Behavior when a route pattern matches but no content exists.
   *
   * - '404': Return a bare 404 response (standard behavior)
   * - 'passthrough': Hand the miss back to Astro's own error handling, which
   *   renders the site's /404 route (prerendered included) with a real 404
   *   status — never a redirect or a soft-404
   *
   * 'passthrough' is useful when the site has its own designed /404 page
   * that should answer for paths the CMS doesn't know.
   *
   * @default '404'
   */
  fallback?: '404' | 'passthrough';

  /**
   * What to do when an injected route conflicts with an existing file-based route.
   *
   * - 'warn': Log a warning but proceed (injected route takes precedence)
   * - 'error': Fail the build with an error
   * - 'silent': No message (injected route takes precedence)
   *
   * Conflicts are detected during the 'astro:routes:resolved' hook.
   *
   * @default 'warn'
   */
  onConflict?: 'warn' | 'error' | 'silent';

  /**
   * Site name for content resolution.
   *
   * Used by PageAPI to call contentApi.getSite(siteName).
   * Allows multi-site content directories with a single configuration.
   *
   * @example Multi-site setup with different content directories
   * ```typescript
   * conlocaCMS({
   *   contentRoot: '../content',
   *   routing: {
   *     enabled: true,
   *     siteName: 'marketing', // Load content from 'marketing' site
   *   },
   * });
   * ```
   *
   * @default 'default'
   */
  siteName?: string;

  /**
   * Default locale for content resolution.
   *
   * Used by PageAPI for listPages(locale) and getByPathname(pathname, locale).
   * Can be extended later for multi-locale routing.
   *
   * @example Non-English content site
   * ```typescript
   * conlocaCMS({
   *   contentRoot: '../content',
   *   routing: {
   *     enabled: true,
   *     locale: 'de', // German content
   *   },
   * });
   * ```
   *
   * @default 'en'
   */
  locale?: string;
}

/**
 * Shorthand for enabling routing with all defaults.
 *
 * When `routing: true` is passed, it's equivalent to:
 * ```typescript
 * routing: {
 *   enabled: true,
 *   routes: { pages: { pattern: '/[...slug]', collection: 'pages', prerender: true } },
 *   fallback: '404',
 *   onConflict: 'warn',
 * }
 * ```
 */
export type RoutingConfigInput = boolean | RoutingConfig;

/**
 * Configuration for a single route mapping.
 *
 * Defines how a URL pattern maps to content from a collection,
 * which layout to use, and rendering behavior.
 *
 * @example Catch-all pages route
 * ```typescript
 * {
 *   pattern: '/[...slug]',
 *   collection: 'pages',
 *   layout: './src/layouts/Layout.astro',
 *   prerender: true,
 * }
 * ```
 *
 * @example Blog route with specific prefix
 * ```typescript
 * {
 *   pattern: '/blog/[slug]',
 *   collection: 'posts',
 *   layout: './src/layouts/BlogLayout.astro',
 *   prerender: true,
 * }
 * ```
 *
 * @example SSR route (no static generation)
 * ```typescript
 * {
 *   pattern: '/preview/[...slug]',
 *   collection: 'pages',
 *   prerender: false,
 * }
 * ```
 */
export interface RouteConfig {
  /**
   * Astro route pattern for URL matching.
   *
   * Must be a valid Astro route pattern:
   * - '/about' - Exact match
   * - '/blog/[slug]' - Single dynamic segment
   * - '/[...slug]' - Catch-all (rest parameter)
   * - '/docs/[...path]' - Catch-all with prefix
   *
   * The pattern is passed directly to Astro's injectRoute() API.
   *
   * IMPORTANT: Pattern must start with '/'
   * IMPORTANT: Catch-all patterns ([...param]) capture everything after the prefix
   * IMPORTANT: The parameter name must be unique among the site's routes — Astro's
   * runtime resolves a page's stylesheets by route name, so a Conloca route named
   * like another integration's (Starlight's docs route is '/[...slug]') breaks
   * the styling of one or the other in server output or when rendered on demand.
   * Conloca fails such a build; pick another name, e.g. '/[...page]'.
   */
  pattern: string;

  /**
   * Content collection to use for this route.
   *
   * Must match a collection in the content directory.
   * Typically 'pages' for general content or a specific
   * collection like 'posts' for blog content.
   *
   * If not specified, defaults to 'pages'.
   *
   * The collection is used to:
   * 1. Discover available paths for getStaticPaths()
   * 2. Load page data for the matched route
   *
   * @default 'pages'
   */
  collection?: string;

  /**
   * Module whose default export renders `({ pathname, children })` with the markup the route's layout puts around
   * page content. It may be the route's `.tsx` layout, if that layout has this signature.
   *
   * The canvas and fragment preview use the frame. Declaring it wraps the route's published page content in
   * `<div data-conloca-page-root="">`, so direct-child selectors from the layout may need adjusting.
   * With several fragment looks that element also has `data-conloca-page-route`, the route's name.
   *
   * Resolved against the working directory, like `fragmentComponentsPath`; run Astro from the project root.
   *
   * @example './src/cms/blog-frame.tsx'
   */
  editorFrame?: string;

  /**
   * Path to the Astro layout component.
   *
   * The layout wraps the Puck-rendered content. It receives
   * LayoutProps with page metadata and children.
   *
   * Path resolution:
   * - Relative paths (./src/...) resolve from project root
   * - Can be an Astro component (.astro) or React component (.tsx)
   *
   * If not specified, the page handler renders content without
   * a layout wrapper (Puck content only).
   *
   * @example './src/layouts/Layout.astro'
   * @example './src/layouts/BlogLayout.tsx'
   */
  layout?: string;

  /**
   * Whether to statically generate pages at build time.
   *
   * - true: Generate static HTML at build time (SSG)
   * - false: Render on each request (SSR)
   *
   * SSG (true) is recommended for most content sites:
   * - Faster page loads
   * - Lower hosting costs
   * - Works with static hosting
   *
   * SSR (false) is useful for:
   * - Preview routes
   * - Personalized content
   * - Frequently updated content
   *
   * @default true
   */
  prerender?: boolean;

  /**
   * Additional route metadata passed to the page handler.
   *
   * This allows route-specific customization that the
   * layout or page handler can access.
   *
   * @example { showSidebar: true, theme: 'dark' }
   */
  meta?: Record<string, unknown>;

  /**
   * Data binding configuration for this route.
   *
   * Specifies which data collections should be fetched and
   * injected into Puck component resolvers via metadata.
   *
   * @example Inject team and testimonials data
   * ```typescript
   * {
   *   pattern: '/[...slug]',
   *   dataBindings: {
   *     collections: ['team', 'testimonials'],
   *   },
   * }
   * ```
   */
  dataBindings?: DataBindingConfig;
}

/**
 * Complete page data for rendering.
 *
 * This is what the page-handler.astro receives after
 * loading content from the matched route.
 *
 * Contains:
 * - Puck editor data for rendering
 * - Page metadata for SEO/layouts
 * - Route information for context
 */
export interface PageData {
  /**
   * Unique page identifier from the content collection.
   *
   * Typically matches the URL path (e.g., 'about', 'blog/post-1').
   */
  id: string;

  /**
   * Page title from content metadata.
   *
   * Used for:
   * - <title> tag
   * - Layout heading
   * - Navigation/breadcrumbs
   *
   * May be undefined if page has no title set.
   */
  title?: string;

  /**
   * Page description for SEO.
   *
   * Used for:
   * - <meta name="description">
   * - Social sharing previews
   */
  description?: string;

  /**
   * URL pathname for this page.
   *
   * Always starts with '/' and matches the route pattern.
   *
   * @example '/about'
   * @example '/blog/my-first-post'
   */
  pathname: string;

  /**
   * Puck editor data for rendering.
   *
   * This is the Data object from @puckeditor/core containing:
   * - root: Root component props
   * - content: Array of component instances
   * - zones: Named drop zones with nested content
   *
   * Passed directly to <Render config={} data={puckData} />
   */
  puckData?: Data;

  /** The Markdown and registered component source for a document page, including an empty body. */
  mdx?: string;

  /**
   * Content collection this page belongs to.
   *
   * @example 'pages', 'posts', 'docs'
   */
  collection: string;

  /**
   * Route configuration that matched this page.
   *
   * Includes the pattern, layout path, and any meta.
   * Useful for conditional rendering based on route.
   */
  route: {
    /**
     * Route identifier from the config.
     * @example 'pages', 'blog'
     */
    name: string;

    /**
     * Original pattern from RouteConfig.
     */
    pattern: string;

    /**
     * Route-specific metadata if configured.
     */
    meta?: Record<string, unknown>;
  };

  /**
   * Additional page metadata from content.
   *
   * Custom fields stored in the page's frontmatter/metadata.
   * Schema depends on the site's content configuration.
   */
  meta?: Record<string, unknown>;

  /** The page's dates, as on PageReference. */
  timestamps?: PageReference['timestamps'];
}

/**
 * Props passed to layout components wrapping page content.
 *
 * Layouts receive common props (title, description) that work with
 * most existing layouts. No special Conloca-specific layout needed.
 * A layout that needs more of the page's settings (an Open Graph image,
 * structured data) reads them from `page` instead of looking the page up
 * again, because a second lookup would have to repeat the handler's language,
 * publication and preview rules.
 *
 * @example Astro layout usage
 * ```astro
 * ---
 * interface Props {
 *   title: string;
 *   description?: string;
 * }
 *
 * const { title, description } = Astro.props;
 * ---
 *
 * <html>
 *   <head>
 *     <title>{title}</title>
 *     {description && <meta name="description" content={description} />}
 *   </head>
 *   <body>
 *     <slot />
 *   </body>
 * </html>
 * ```
 *
 * @example React layout usage
 * ```tsx
 * interface LayoutProps {
 *   title: string;
 *   description?: string;
 *   children: React.ReactNode;
 * }
 *
 * export default function Layout({ title, children }: LayoutProps) {
 *   return (
 *     <div className="layout">
 *       <header>
 *         <h1>{title}</h1>
 *       </header>
 *       <main>{children}</main>
 *     </div>
 *   );
 * }
 * ```
 */
export interface LayoutProps {
  /**
   * Page title for the document head.
   */
  title: string;

  /**
   * Page description for SEO meta tag.
   */
  description?: string;

  /**
   * The page being rendered, with its settings in `meta`: the version in the
   * route's language that the handler matched, published or the draft a
   * preview renders.
   */
  page: PageReference;

  /**
   * The rendered Puck content.
   *
   * In Astro layouts, use <slot /> instead of {children}.
   * In React layouts, render {children} in the content area.
   */
  children?: unknown; // astro.JSX.Element | React.ReactNode
}

/**
 * Layout component type for Astro.
 *
 * Layouts must accept LayoutProps and render a page shell
 * with the provided content.
 */
export type LayoutComponent = (props: LayoutProps) => unknown;

/**
 * Resolved routing configuration with all fields required.
 *
 * This is what the page handler receives via the virtual module,
 * with all defaults applied.
 */
export interface ResolvedRoutingConfig {
  enabled: boolean;
  /** Name the route beside the page root, so a named fragment preview finds its frame without another lookup. */
  namedFragmentLooks?: boolean;
  routes: Record<string, Required<Omit<RouteConfig, 'editorFrame'>> & Pick<RouteConfig, 'editorFrame'>>;
  fallback: '404' | 'passthrough';
  onConflict: 'warn' | 'error' | 'silent';
  /** Site name for content resolution. */
  siteName: string;
  /** Default locale for content resolution. */
  locale: string;
}

// Data context and binding types re-exported from content-api (canonical source)
export type {
  DataBindingConfig,
  DataCollectionEntry,
  DataContext,
  EditorDataBindings,
  EditorRouteEntry,
  PageReference,
} from '@conloca/content-api';

/**
 * Configuration for a page creation template.
 *
 * Templates allow sites to define pre-built page structures
 * that users can select when creating new pages in the CMS.
 *
 * @example Blog template configuration
 * ```typescript
 * conlocaCMS({
 *   templates: {
 *     blog: {
 *       label: 'Blog Post',
 *       component: 'BlogPostTemplate',
 *       pathPrefix: '/blog/',
 *     },
 *   },
 * });
 * ```
 */
export interface TemplateConfig {
  /**
   * Display label shown in the template dropdown.
   * @example 'Blog Post', 'Landing Page', 'Documentation'
   */
  label: string;

  /**
   * Puck component name to pre-drop into the page.
   * Must match a component registered in the site's puck.config.
   * @example 'BlogPostTemplate', 'LandingPageTemplate'
   */
  component: string;

  /**
   * Optional path prefix to auto-apply when this template is selected.
   * If the user's path doesn't start with this prefix, it's added.
   * @example '/blog/' will turn '/my-post' into '/blog/my-post'
   */
  pathPrefix?: string;

  /**
   * Optional description shown in the dropdown.
   */
  description?: string;
}
