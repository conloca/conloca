import { existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UIConfig } from '@conloca/cms-spa';
import { readSitesConfig } from '@conloca/content-api/node';
import { SANDBOX_FRAME_PATH } from '@conloca/mdx/sandbox-frame';
import viteReact from '@vitejs/plugin-react';
import type { AstroConfig, AstroIntegration } from 'astro';
import {
  type Connect,
  type HotPayload,
  type InferCustomEventPayload,
  type NormalizedHotChannel,
  searchForWorkspaceRoot,
  type WebSocketClient,
} from 'vite';
import { deriveAssetRefBase } from './asset-ref-base.js';
import type { MdxRegistryScanOptions } from './discovery/discover.js';
import { createRegistryEndpoint } from './discovery/registry-endpoint.js';
import { EDITOR_DESCRIPTORS_ENV_VAR, type EditorDescriptorChannel } from './editor-descriptors.js';
import { contentConfigName, contentConfigSnippet, findContentConfigProblem } from './lib/content-config-guard.js';
import { keepContentFresh } from './lib/fresh-content.js';
import {
  deriveComponentPaths,
  discoverFragmentIslands,
  type HydrationDiscovery,
  scanForHydratableComponents,
} from './lib/hydration-scanner.js';
import { resolveLocale } from './lib/resolve-locale.js';
import { resolveSiteName } from './lib/resolve-site-name.js';
import { normalizeRoutingConfig, resolveRouteConfig, toEditorDataBindings } from './lib/routing-config.js';
import { importsIn, siteRenderPlugin, VIRTUAL_SITE_RENDER } from './lib/site-render-plugin.js';
import { nonDefaultLocalesOf, type StaticPageRoutesInput } from './lib/static-page-routes.js';
import { createStaticRoutesEndpoint } from './lib/static-routes-endpoint.js';
import type { ConlocaLocales } from './locales-helpers.js';
import { isPathWithinBase } from './path-validation.js';
import { createComponentsEndpoint, endpointReaderOptions } from './puck-manifest/components-endpoint.js';
import { createContentWrapperEndpoint } from './site-styles/content-wrapper-endpoint.js';
import { createRenderEndpoint } from './site-styles/render-endpoint.js';
import { createStylesEndpoint } from './site-styles/styles-endpoint.js';

// FRAGILE: viteReact.preambleCode is an undocumented internal API of @vitejs/plugin-react.
// It provides the React Fast Refresh preamble script needed for HMR in virtual modules.
// If @vitejs/plugin-react removes or renames this property, the assertion below will
// fail immediately at dev startup. Test after any @vitejs/plugin-react update.
if (typeof viteReact.preambleCode !== 'string') {
  throw new Error(
    '@vitejs/plugin-react internal API changed: viteReact.preambleCode is no longer a string. ' +
      'This is an undocumented API used by @conloca/astro-cms for React Fast Refresh in virtual modules. ' +
      'Check @vitejs/plugin-react release notes and update the preamble injection logic.',
  );
}

const reactRefreshPreamble = viteReact.preambleCode.replace('__BASE__', '/');

// The preamble is served as a module of its own rather than pasted into each
// dev virtual module below. A module's static imports all evaluate before its
// own body runs, so inlined preamble statements always lose to the cms-spa
// import underneath them — and cms-spa's built entries are plain `.js`, which
// Vite's React plugin rewrites with Fast Refresh, throwing on evaluation while
// `window.$RefreshReg$` is still unset. Imported first, the preamble wins.
const VIRTUAL_REFRESH_PREAMBLE = 'virtual:conloca-react-refresh-preamble';
const RESOLVED_REFRESH_PREAMBLE = `\0${VIRTUAL_REFRESH_PREAMBLE}`;

// Get the directory of this module to resolve the copied handler assets.
// Compiled, this file sits in dist/ts/src/, the copied Astro handler in
// dist/internal/, and the emitted handler modules right next to this file.
const __dirname = dirname(fileURLToPath(import.meta.url));
const PAGE_HANDLER_PATH = join(__dirname, '..', '..', 'internal', 'page-handler.astro');
const CMS_HANDLER_PATH = join(__dirname, 'cms-handler.js');
const SANDBOX_FRAME_HANDLER_PATH = join(__dirname, 'sandbox-frame-handler.js');
const ACORN_DEFAULT_SHIM_PATH = join(__dirname, '..', '..', 'internal', 'acorn-default.mjs');
const TIPTAP_HTML_SHIM_PATH = join(__dirname, 'tiptap-html-static.js');

import {
  FRAGMENT_COMPONENTS_FAILED,
  generateContentSchemasModule,
  generateFragmentComponentsModule,
  generateHydrationEntryModule,
  generateHydrationRegistryModule,
  generateLayoutModule,
  generatePuckConfigModule,
  generateRoutingConfigModule,
} from './lib/virtual-module-generators.js';
import type { EditorDataBindings, ResolvedRoutingConfig, RoutingConfigInput, TemplateConfig } from './types.js';

// Virtual module for passing config from plugin to route handler
const VIRTUAL_CONFIG_MODULE = 'virtual:conloca-config';
const RESOLVED_VIRTUAL_CONFIG = `\0${VIRTUAL_CONFIG_MODULE}`;

// Virtual module IDs for routing system
const VIRTUAL_ROUTING_CONFIG = 'virtual:conloca-routing-config';
const VIRTUAL_LAYOUT = 'virtual:conloca-layout';
const VIRTUAL_PUCK_CONFIG = 'virtual:conloca-puck-config';
const VIRTUAL_CONTENT_SCHEMAS = 'virtual:conloca-content-schemas';
const VIRTUAL_FRAGMENT_COMPONENTS = 'virtual:conloca-fragment-components';

// Resolved IDs (with \0 prefix to prevent file resolution)
const RESOLVED_ROUTING_CONFIG = `\0${VIRTUAL_ROUTING_CONFIG}`;
const RESOLVED_LAYOUT = `\0${VIRTUAL_LAYOUT}`;
const RESOLVED_PUCK_CONFIG = `\0${VIRTUAL_PUCK_CONFIG}`;
const RESOLVED_CONTENT_SCHEMAS = `\0${VIRTUAL_CONTENT_SCHEMAS}`;
const RESOLVED_FRAGMENT_COMPONENTS = `\0${VIRTUAL_FRAGMENT_COMPONENTS}`;

// Virtual modules for hydration system
const VIRTUAL_HYDRATION_REGISTRY = 'virtual:conloca-hydration-registry';
const VIRTUAL_HYDRATION_ENTRY = 'virtual:conloca-hydration-entry';
const RESOLVED_HYDRATION_REGISTRY = `\0${VIRTUAL_HYDRATION_REGISTRY}`;
const RESOLVED_HYDRATION_ENTRY = `\0${VIRTUAL_HYDRATION_ENTRY}`;

/** What an open editor is told instead of a reload for a save made in the editor. */
const OWN_SAVE_EVENT = 'conloca:own-save';
/**
 * What an open editor is told instead of a reload for content another program changed. It passes that on as a window
 * event of this name, which an open visual page and a text the author typed in answer: see `usePutWriter` and
 * `useChangedElsewhere` in cms-spa.
 */
const CHANGED_ELSEWHERE_EVENT = 'conloca:changed-elsewhere';
/**
 * The window event an open editor gets before it loads again. It loads once the promises put in the event's `detail`
 * resolve: see `ReloadHold` in cms-spa.
 */
const BEFORE_RELOAD_EVENT = 'conloca:before-reload';
/** How an open editor tells the dev server apart from site pages which connection is its own. */
const EDITOR_PAGE_EVENT = 'conloca:editor-page';

/** How long after a file change the reloads for it still arrive: Astro sends the last once its data store is written. */
export const RELOAD_WINDOW_MS = 10_000;

/** The files the dev server watches, as the gate tells them apart. */
export interface WatchedFiles {
  /** A page, fragment or data entry. */
  isContent: (file: string) => boolean;
  /** Whether a content file is as this process last wrote it, or gone because this process deleted it. */
  isOwnWrite: (file: string) => boolean;
  /** A file the editor or Astro writes beside the content, for which no page reloads. */
  isByproduct: (file: string) => boolean;
  /** Names the dependencies as Vite has bundled them for the browser: with new ones an open page cannot go on. */
  bundledDeps: () => string | undefined;
}

/** Tells the reloads an open editor may do without from those it needs, while the site's pages reload for all. */
export interface EditorReloadGate {
  noteChange: (file: string) => void;
  /**
   * Whose change `payload` is a reload for, when only content changed lately: `own-save` when every changed file is as
   * this process wrote it, else `elsewhere`. Undefined for other messages, for a reload after any other change (to
   * `sites.json`, to source code), and when no change explains it.
   */
  contentReload: (payload: HotPayload) => 'own-save' | 'elsewhere' | undefined;
}

export function createEditorReloadGate(files: WatchedFiles, now: () => number = Date.now): EditorReloadGate {
  const content = new Set<string>();
  let contentAt = Number.NEGATIVE_INFINITY;
  let otherAt = Number.NEGATIVE_INFINITY;
  let deps: string | undefined;
  const isRecent = (at: number) => now() - at <= RELOAD_WINDOW_MS;
  return {
    noteChange(file) {
      if (files.isContent(file)) {
        if (!isRecent(contentAt)) content.clear();
        content.add(file);
        contentAt = now();
        deps = files.bundledDeps();
      } else if (!files.isByproduct(file)) otherAt = now();
    },
    contentReload(payload) {
      if (payload.type !== 'full-reload') return undefined;
      // Astro sends several reloads for one save, so the files stay noted. Whose they are is asked at each: another
      // program may have written one since.
      const onlyContent = isRecent(contentAt) && !isRecent(otherAt) && files.bundledDeps() === deps;
      if (onlyContent && content.size > 0 && [...content].every(files.isOwnWrite)) return 'own-save';
      // The next save in the editor is again only a save. Until then, further reloads are for the same change.
      content.clear();
      if (onlyContent) return 'elsewhere';
      contentAt = Number.NEGATIVE_INFINITY;
      otherAt = Number.NEGATIVE_INFINITY;
      return undefined;
    },
  };
}

// Virtual module for CMS SPA source loading (dev only)
const VIRTUAL_CMS_SPA_ENTRY = 'virtual:conloca-cms-spa-entry';
const RESOLVED_CMS_SPA_ENTRY = `\0${VIRTUAL_CMS_SPA_ENTRY}`;

/** How long a saved change waits for Astro to load the content config before the site's developer hears of it. */
const CONFIG_LOAD_WARNING_MS = 10_000;

async function loadContentApiNode() {
  return import('@conloca/content-api/node');
}

export interface ConlocaCMSOptions extends Omit<UIConfig, 'basename' | 'siteTrailingSlash'> {
  /**
   * Path to the content root directory. The single source of truth: the
   * integration publishes it (via process.env.CONLOCA_CONTENT_ROOT) to
   * createConlocaCollections(), so the content config needs no copy.
   */
  contentRoot: string;
  canvasDir?: string;
  route?: string; // Default: /__cms, below the site's `base`
  puckConfigPath: string; // Path to the puck config module (should be .tsx file with React components)
  schemasPath?: string; // Path to the schemas module (exports { dataSchemas, pageSchemas, mdxComponents })

  /**
   * Module exporting the `pageSchemas` and/or `dataSchemas` the content config
   * hands conlocaPages() and conlocaData(). A draft preview builds the same
   * entry parsers from them and parses each draft as the build parses an
   * entry, so it gets the stored values and fails where the build would. It
   * loads in the preview server, so it may import schema code only (Typia
   * host schemas, definePageSchema) — the module the content config imports
   * them from, not the editor's `schemasPath` barrel.
   *
   * @example './src/page-schemas.ts'
   */
  contentSchemasPath?: string;

  /**
   * Path to a module exporting `fragmentComponents = defineFragmentComponents(...)`
   * from `@conloca/astro-cms/fragment-components`: the components and element overrides content
   * fragments may use on published pages and draft previews. It must load in a
   * server runtime and import no editor code. In dev, a render module that is
   * also in the client module graph may keep a cached load failure until the
   * dev server restarts.
   *
   * @example './src/fragment-components.tsx'
   */
  fragmentComponentsPath?: string;

  /**
   * Default layout for content pages.
   * When provided without routing config, enables routing with catch-all pattern.
   * For multi-route setups, use routing.routes.{name}.layout instead.
   *
   * @example './src/layouts/Layout.astro'
   */
  layout?: string;

  routing?: RoutingConfigInput; // Content page routing configuration
  templates?: Record<string, TemplateConfig>; // Page creation templates

  /**
   * Paths to scan for hydratable components.
   * Components using withHydration() in these directories are auto-discovered.
   *
   * @example ['src/components/puck']
   */
  componentPaths?: string[];

  /**
   * Folders to scan for locally-authored MDX components. Their
   * `interface Props { ... }` is parsed into the editor's prop
   * panel automatically — no hand-written descriptors needed.
   *
   * Combined with the MDX usage scan (which picks up imports from
   * npm packages like `@astrojs/starlight/components`), this powers
   * the auto-discover registry served at `/__cms/api/registry`.
   *
   * Paths are project-relative. Defaults to `['src/components/mdx']`.
   *
   * @example ['src/components/mdx', 'src/components/prose']
   */
  mdxComponentFolders?: string[];

  /**
   * Path to the assets directory for image uploads.
   * When provided, enables the Media Library and asset upload API routes.
   * The editor stores links under the public URL derived from this folder.
   * The site must serve the folder from its publicDir, directly or through a link, or dev and build fail.

   *
   * @example './public/assets'
   */
  assetsPath?: string;

  /**
   * CSS files to load in the CMS editor for component preview styling.
   *
   * Each file is processed by Vite (Tailwind, PostCSS, etc.) and injected
   * directly into Puck's preview iframe `<head>`. Site CSS never enters the
   * CMS admin's parent document, so host-site styles cannot bleed into the
   * CMS chrome (drawer, sidebar, etc.).
   *
   * @example './src/styles/global.css'
   * @example ['./src/styles/global.css', './src/styles/theme.css']
   */
  siteStyles?: string | string[];

  /**
   * Narrow CSS path injected into the MDX editor's admin document while the
   * editor is mounted. Use this to ship host-component styling
   * (`.conloca-aside`, `.conloca-card`, etc.) so the editor preview matches
   * the published surface, WITHOUT pulling in host Tailwind utilities or
   * `:root` token overrides that would collide with admin chrome.
   *
   * What belongs here: stylesheets that target only host-component class
   * selectors. Examples: `./src/styles/asides.css`,
   * `./src/styles/starlight-components.css`, `./src/styles/code-blocks.css`.
   *
   * What does NOT belong: the host's `global.css` (Tailwind base, theme,
   * utilities) or any
   * stylesheet with `body`, `:root`, or `*` rules that would override
   * admin chrome. Those go in `siteStyles` instead — that path is only
   * injected into the Puck iframe, never the admin shell.
   *
   * @example ['./src/styles/asides.css', './src/styles/starlight-components.css']
   */
  editorStyles?: string | string[];

  /**
   * Page path whose look a fragment gets in the fragment editor when no
   * page gives it one. A fragment opened from a page is shown in the look
   * it has on that page: its fonts, sizes, colours and text width. This
   * route is used for a fragment opened from the Fragments list or by a
   * plain link, and when the page it was opened from cannot be read. The
   * editor fetches this route's CSS (via `/api/styles?url=…`) and its
   * content-root wrapper (via `/api/content-wrapper?url=…`) the same
   * way it does for pages, then renders the fragment inside that frame.
   *
   * Give one path (default `/`) or name pages in display order. The first
   * is the default. With routing and two or more names, use **Preview as**
   * after the title in the top bar (on phones, under **More actions**).
   * Switching looks changes only the view, never the fragment.
   *
   * Pick a page that shows a fragment: its column also sets the width of
   * the editor's text. The first fragment or marked element
   * (`[data-conloca-content-root]`) on the page counts. Columns of 1080px
   * and wider keep the editor's own width, as does leaving this unset.
   * The column is used only when `routing` is enabled; without it, the
   * editor keeps its own width.
   *
   * @example { Blog: '/blog/welcome/', Docs: '/getting-started/' }
   */
  fragmentPreviewRoute?: string | Record<string, string>;

  /**
   * Inline CSS to inject into the editor's `conloca-host-preview`
   * layer, applied AFTER auto-discovered host stylesheets. The
   * editor's content surround, prose card, and individual MDX
   * components all surface here; anything you write at this layer
   * wins on cascade order against the auto-discovery output (same
   * specificity, later layer position).
   *
   * Use for one-off overrides when:
   *   - Your host body bg doesn't read well behind the editor chrome
   *     and you want a specific color regardless.
   *   - You want a different prose surface only inside the editor
   *     (eg lighter for accessibility while authoring).
   *   - A component renders correctly on the published page but
   *     needs a small visual tweak in the editor — toolbar gutter,
   *     focus ring, etc.
   *
   * Pure raw CSS. Conloca does no scoping or transformation, so any
   * selector you write needs to be specific enough not to leak into
   * the admin chrome (the chrome's selectors live in the `cms-admin`
   * layer, which sits LOWER in the cascade — so without explicitly
   * naming admin selectors, your CSS only reaches host components
   * and the content surround).
   *
   * @example `
   *   /* Force a darker editor body even though the live page is light. *\/
   *   body { background-color: #0a0a0f; }
   *   /* Custom focus ring for the prose surface. *\/
   *   .conloca-prose--editor:focus-within { outline: 2px solid hotpink; }
   * `
   */
  editorCSS?: string;

  /**
   * The site's supported locales and default locale.
   *
   * When set, Conloca uses this list as the single source of truth for
   * locale detection — folders or filename suffixes that don't match
   * one of these locales are left in the slug rather than silently
   * classified as a language. When omitted, falls back to the
   * `globalLocales` field in `<contentRoot>/sites.json` (the existing
   * behavior; preserved for backwards compatibility).
   *
   * Use one of the framework-bridge helpers exported from
   * `@conloca/astro-cms/node` to keep the declaration in a single spot:
   *
   * @example Pass Astro's i18n config directly:
   * ```ts
   * import { conlocaCMS, localesFromAstroI18n } from '@conloca/astro-cms/node';
   * const i18n = { defaultLocale: 'en', locales: ['en', 'de'] };
   * defineConfig({
   *   i18n,
   *   integrations: [conlocaCMS({ locales: localesFromAstroI18n(i18n) })],
   * });
   * ```
   *
   * @example Pass a literal list:
   * ```ts
   * conlocaCMS({ locales: { list: ['en', 'de'], defaultLocale: 'en' } });
   * ```
   */
  locales?: ConlocaLocales;
}

// Template for content change listener virtual module
export const contentChangeListener = () => {
  return `
// Content change listener that uses Vite HMR
if (import.meta.hot) {
  import.meta.hot.on('conloca:content-update', (data) => {
    console.log('[Conloca CMS] Content updated, invalidating cache:', data);
    
    // Get the query client from the global scope and invalidate
    if (window.__QUERY_CLIENT__) {
      window.__QUERY_CLIENT__.invalidateQueries();
    }
  });

  import.meta.hot.send('${EDITOR_PAGE_EVENT}');
  // Resolves once the editor holds no text that is not saved. Until then the editor says so, and offers the reload.
  const mayReload = () => {
    const waitingFor = [];
    window.dispatchEvent(new CustomEvent('${BEFORE_RELOAD_EVENT}', { detail: waitingFor }));
    // An error over the editor would go with the reload, and must not cover the text until then.
    if (waitingFor.length > 0) for (const error of document.querySelectorAll('vite-error-overlay')) error.close();
    return Promise.all(waitingFor);
  };
  // Vite waits for its listeners before it loads the page again: for a full reload, and once the server is back after a
  // restart. The editor is asked only when it is back, because text may be typed until then.
  const isServerBack = () => fetch(import.meta.url, { cache: 'no-store' }).then(({ status }) => status < 500, () => false);
  import.meta.hot.on('vite:beforeFullReload', mayReload);
  // With an error over the editor, Vite loads the page again for the first update, too, and asks nobody.
  let updated = false;
  import.meta.hot.on('vite:beforeUpdate', () => {
    if (updated) return;
    updated = true;
    if (document.querySelector('vite-error-overlay')) return mayReload();
  });
  let askedToLeave = false;
  window.addEventListener('beforeunload', (event) => {
    // Once every listener has seen the event: one that prevents it has the browser ask.
    setTimeout(() => { askedToLeave ||= event.defaultPrevented; });
  });
  import.meta.hot.on('vite:ws:disconnect', async () => {
    while (!(await isServerBack())) await new Promise((resolve) => setTimeout(resolve, 1000));
    await mayReload();
    // Vite takes a page the browser once asked about for gone, and never loads it again. Its author stayed.
    if (askedToLeave) window.location.reload();
  });
  // Read the open content again. One change sends several events.
  let reading;
  const readAgain = () => {
    clearTimeout(reading);
    reading = setTimeout(() => window.__QUERY_CLIENT__?.invalidateQueries({ queryKey: ['content'] }), 300);
  };
  // A save by an editor of this server, maybe in another tab.
  import.meta.hot.on('${OWN_SAVE_EVENT}', readAgain);
  // Another program's change: an open visual page, and a text page or fragment the author typed in, takes it in and
  // says so by canceling the event. Any other screen loads again.
  import.meta.hot.on('${CHANGED_ELSEWHERE_EVENT}', () => {
    if (window.dispatchEvent(new Event('${CHANGED_ELSEWHERE_EVENT}', { cancelable: true }))) {
      void mayReload().then(() => window.location.reload());
    } else readAgain();
  });
}

export default {};
`;
};

// Template for the puck config loader virtual module
const puckConfigLoader = (absolutePuckPath: string, cmsSpaDistDir?: string) => {
  // We need to ensure the preamble executes before ANY module evaluation
  // So we'll use a dynamic import after the preamble is set up
  const puckConfigImport = cmsSpaDistDir ? `${cmsSpaDistDir}/ts/puck-config.js` : '@conloca/cms-spa/puck-config';
  return `
// React refresh preamble first — it must be the first import, see its module
import '${VIRTUAL_REFRESH_PREAMBLE}';

// Import the setPuckConfig function from cms-spa
import { setPuckConfig } from '${puckConfigImport}';

// Now dynamically import the config after preamble is ready
const puckConfigPromise = import('${absolutePuckPath}');

// Handle the initial load
puckConfigPromise.then(module => {
  const puckConfig = module.default;
  setPuckConfig(puckConfig);

  // Hook into React Fast Refresh to detect component updates
  if (window.__registerBeforePerformReactRefresh) {
    window.__registerBeforePerformReactRefresh(async () => {
      // Re-import the config module to get updated components
      const newModule = await import('${absolutePuckPath}');
      setPuckConfig(newModule.default);
    });
  }
});

// Accept HMR for this module itself
if (import.meta.hot) {
  import.meta.hot.accept();
}

// Export the promise so the module has a default export
export default puckConfigPromise.then(m => m.default);
`;
};

// Template for the schemas loader virtual module
const schemasLoader = (absoluteSchemasPath: string, cmsSpaDistDir?: string) => {
  const pageSchemasImport = cmsSpaDistDir ? `${cmsSpaDistDir}/ts/page-schemas.js` : '@conloca/cms-spa/page-schemas';
  const mdxComponentsImport = cmsSpaDistDir
    ? `${cmsSpaDistDir}/ts/mdx-components.js`
    : '@conloca/cms-spa/mdx-components';
  const dataSchemasImport = cmsSpaDistDir ? `${cmsSpaDistDir}/ts/data-schemas.js` : '@conloca/cms-spa/data-schemas';
  // The host's schemas file may transitively import React components (the
  // `Editor` field on an MdxComponentDescriptor can be a JSX/TSX
  // component), and so does cms-spa's own mdx-components entry. Vite's React
  // plugin requires the Fast Refresh preamble to run before any such module
  // is evaluated, so we import it first and then dynamically import the
  // schemas file — matching the pattern used by the Puck config loader above.
  return `
import '${VIRTUAL_REFRESH_PREAMBLE}';

import { setPageSchemas } from '${pageSchemasImport}';
import { installHostAuthoredMdxComponents } from '${mdxComponentsImport}';
import { setDataSchemas } from '${dataSchemasImport}';

const schemasPromise = import('${absoluteSchemasPath}');

schemasPromise.then((schemas) => {
  if (schemas.pageSchemas) {
    setPageSchemas(schemas.pageSchemas);
  }
  if (schemas.mdxComponents) {
    // Slotted installer, not setMdxComponents: this module and the SPA's
    // /api/registry fetch settle in either order, and a bare set from the
    // late one would overwrite the other's components.
    installHostAuthoredMdxComponents(schemas.mdxComponents);
  }
  if (schemas.dataSchemas) {
    setDataSchemas(schemas.dataSchemas);
  }
});

if (import.meta.hot) {
  import.meta.hot.accept('${absoluteSchemasPath}', async (newModule) => {
    if (newModule?.pageSchemas) {
      setPageSchemas(newModule.pageSchemas);
    }
    if (newModule?.mdxComponents) {
      installHostAuthoredMdxComponents(newModule.mdxComponents);
    }
    if (newModule?.dataSchemas) {
      setDataSchemas(newModule.dataSchemas);
    }
  });
}

export default schemasPromise;
`;
};

// Template for the site styles loader virtual module.
//
// Each CSS file is imported with Vite's `?inline` query so the full CSS
// pipeline (Tailwind, PostCSS, etc.) runs and returns the processed stylesheet
// as a string — no `<style>` tag is injected into the CMS admin's parent
// `<head>`. The strings are handed to `@conloca/cms-spa`'s site-styles
// registry; the editor's iframe bridge then injects them directly into
// Puck's preview iframe `<head>`. This keeps host-site CSS out of the CMS
// chrome and confines it to the intended consumer (the preview).
const siteStylesLoader = (cssPaths: string[], cmsSpaDistDir?: string) => {
  const imports = cssPaths
    .map((p, i) => {
      const absolutePath = p.startsWith('./') ? `/${p.slice(2)}` : p;
      return `import css${i} from '${absolutePath}?inline';`;
    })
    .join('\n');
  const vars = cssPaths.map((_, i) => `css${i}`).join(', ');
  const siteStylesImport = cmsSpaDistDir ? `${cmsSpaDistDir}/ts/site-styles.js` : '@conloca/cms-spa/site-styles';

  return `
import '${VIRTUAL_REFRESH_PREAMBLE}';
${imports}
import { setSiteStyles } from '${siteStylesImport}';

setSiteStyles([${vars}]);

if (import.meta.hot) {
  import.meta.hot.accept();
}

export default {};
`;
};

// Template for the editor styles loader virtual module — same shape as
// siteStylesLoader but feeds a different registry (`setEditorStyles`),
// consumed by the MDX editor's `useInjectHostStyles` call. Kept separate
// from `siteStyles` because the two surfaces have opposite cascade needs;
// see `packages/cms-spa/src/site-styles.ts` for the rationale.
const editorStylesLoader = (cssPaths: string[], cmsSpaDistDir?: string) => {
  const imports = cssPaths
    .map((p, i) => {
      const absolutePath = p.startsWith('./') ? `/${p.slice(2)}` : p;
      return `import css${i} from '${absolutePath}?inline';`;
    })
    .join('\n');
  const vars = cssPaths.map((_, i) => `css${i}`).join(', ');
  const siteStylesImport = cmsSpaDistDir ? `${cmsSpaDistDir}/ts/site-styles.js` : '@conloca/cms-spa/site-styles';

  return `
import '${VIRTUAL_REFRESH_PREAMBLE}';
${imports}
import { setEditorStyles } from '${siteStylesImport}';

setEditorStyles([${vars}]);

if (import.meta.hot) {
  import.meta.hot.accept();
}

export default {};
`;
};

// Template for the site render loader virtual module: hands the site's
// fragment vocabulary and editor frames to cms-spa's site-render registry, or
// why they did not load. The preamble comes first because frames and fragment
// components are React modules. The editor renders with its own copy of the
// fragment renderer: Vite would serve one imported here unbundled, and its
// CommonJS dependencies do not load in a browser that way.
const siteRenderLoader = (cmsSpaDistDir?: string) => {
  const siteRenderImport = cmsSpaDistDir ? `${cmsSpaDistDir}/ts/site-render.js` : '@conloca/cms-spa/site-render';
  return `
import '${VIRTUAL_REFRESH_PREAMBLE}';
import { setSiteRender } from '${siteRenderImport}';

const install = (site) => setSiteRender({ vocabulary: site.fragmentComponents, frames: site.editorFrames });

// A static import would fail this module too, and say nothing to the author.
import('${VIRTUAL_SITE_RENDER}').then(install, (error) => {
  console.error('[conloca] The fragment components or editor frames of this site did not load:', error);
  setSiteRender({ loadError: String(error?.message ?? error) });
});

if (import.meta.hot) {
  import.meta.hot.accept('${VIRTUAL_SITE_RENDER}', (next) => {
    if (next) install(next);
  });
}

export default {};
`;
};

/**
 * Whether a resolved package directory came from the registry rather than from
 * a workspace. @conloca/cms-spa ships its sources so source maps resolve, so
 * the files on disk no longer tell the two apart — the location does. Node
 * resolves symlinks, so a registry install always sits under a node_modules
 * directory (hoisted `<consumer>/node_modules/@conloca/cms-spa`, or isolated
 * `…/node_modules/.bun/…/node_modules/@conloca/cms-spa`), while a workspace
 * package or a cross-repo `bun link` resolves to its own checkout.
 */
export function isRegistryInstall(packageDir: string): boolean {
  return packageDir.split(/[\\/]/).includes('node_modules');
}

/**
 * One order for the packages of every Vite bundling. Vite's own first one follows how fast their files load. A later one
 * by name would then rename the files packages share, and Vite reloads the page for that, with what was typed in it.
 */
export function inNameOrder(packages: Record<string, string>): Record<string, string> {
  // oxlint-disable-next-line unicorn/no-array-sort -- the target lib predates toSorted; this sorts a fresh local array.
  return Object.fromEntries(Object.entries(packages).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The editor's config, served to the SPA through a virtual module. */
interface SpaConfig {
  basename: string;
  apiBaseUrl: string;
  siteBaseUrl?: string;
  siteTrailingSlash?: UIConfig['siteTrailingSlash'];
  sandboxFramePath: string;
  enableDevtools: boolean;
  queryClientOptions: unknown;
  schemasPath?: string;
  projectRoot: string;
  templates?: unknown;
  contentSite?: string;
  locales?: { list: string[]; defaultLocale: string };
  assetsBasePath: string;
  assetRefBase?: string;
  dataBindings?: EditorDataBindings;
  pageConversion?: UIConfig['pageConversion'];
}

function fragmentPreview(
  option: ConlocaCMSOptions['fragmentPreviewRoute'],
): Pick<EditorDataBindings, 'fragmentPreviewRoute' | 'fragmentLooks'> {
  if (option === undefined) return {};
  const message =
    'Set fragmentPreviewRoute to a path or a nonempty map of nonblank names to paths, all starting with /.';
  if (typeof option === 'string') {
    if (!option.startsWith('/')) throw new Error(message);
    return { fragmentPreviewRoute: option };
  }
  if (!option || Array.isArray(option)) throw new Error(message);
  const fragmentLooks = Object.entries(option).map(([name, path]) => {
    if (!name.trim() || typeof path !== 'string' || !path.startsWith('/')) throw new Error(message);
    return { name, path };
  });
  const first = fragmentLooks[0];
  if (!first) throw new Error(message);
  return { fragmentPreviewRoute: first.path, ...(fragmentLooks.length > 1 ? { fragmentLooks } : {}) };
}

export function conlocaCMS(options: ConlocaCMSOptions): AstroIntegration {
  const preview = fragmentPreview(options.fragmentPreviewRoute);
  const cmsRoute = options.route || '/__cms';

  // Resolve @conloca/cms-spa package directory for absolute imports in virtual
  // module templates. Bare specifiers like '@conloca/cms-spa/puck-config'
  // resolve from the Vite project root, which works when deps are hoisted
  // (npm consumers) but fails with isolated linkers (e.g. bun). Using the
  // resolved absolute path bypasses the project-root lookup entirely.
  let cmsSpaDir: string | undefined;
  try {
    const pkgUrl = import.meta.resolve('@conloca/cms-spa/package.json');
    cmsSpaDir = dirname(pkgUrl.startsWith('file://') ? fileURLToPath(pkgUrl) : pkgUrl);
  } catch {
    // Package not resolvable — virtual modules will fall back to bare specifiers
  }
  const cmsSpaDistDir = cmsSpaDir ? join(cmsSpaDir, 'dist') : undefined;

  // Normalize routing config and resolve defaults
  // Pass top-level layout to enable routing when layout provided without explicit routing config
  const routingConfig = normalizeRoutingConfig(options.routing, options.layout);

  // Always derive component paths - auto-discover from puckConfigPath + extend with explicit paths
  // Scanner handles missing directories gracefully (fast-glob returns empty array)
  const componentPaths = deriveComponentPaths(options.puckConfigPath, options.componentPaths);

  // Scan for hydratable components - this promise is awaited in the virtual module loader
  const hydrationDiscoveriesPromise: Promise<HydrationDiscovery[]> = scanForHydratableComponents(
    componentPaths,
    process.cwd(),
  ).then((discoveries) => {
    if (discoveries.length > 0) {
      console.log(`[Conloca] Found ${discoveries.length} hydratable component(s)`);
    }
    return discoveries;
  });

  // Build resolved routing config with all defaults applied
  let resolvedRoutingConfig: ResolvedRoutingConfig | undefined;
  // The site's final output mode, read at config:done because integrations
  // that run after this one may still switch it. The duplicate-route-name check
  // below keys on it.
  let outputMode: 'static' | 'server' | undefined;
  // The site's Vite config, kept for the build:done fragment check.
  let siteConfig: Pick<AstroConfig, 'vite'> | undefined;
  if (routingConfig?.enabled !== false && routingConfig) {
    const resolvedRoutes: ResolvedRoutingConfig['routes'] = {};
    for (const [name, config] of Object.entries(routingConfig.routes || {})) {
      resolvedRoutes[name] = resolveRouteConfig(config);
    }
    resolvedRoutingConfig = {
      enabled: routingConfig.enabled ?? true,
      routes: resolvedRoutes,
      ...(preview.fragmentLooks && { namedFragmentLooks: true }),
      fallback: routingConfig.fallback ?? '404',
      onConflict: routingConfig.onConflict ?? 'warn',
      // Both provisional. sites.json cannot be read here — integration
      // construction is synchronous — so `astro:config:setup` below
      // re-resolves them against the declared sites before any consumer
      // loads. See `resolveSiteName` and `resolveLocale`.
      siteName: routingConfig.siteName ?? 'default',
      locale: routingConfig.locale ?? 'en',
    };
  }

  /** Where the editor's requests go on a site below `prefix`, which only `astro:config:setup` learns. */
  const editorAddresses = (prefix: string) => ({
    basename: `${prefix}${cmsRoute}`,
    apiBaseUrl: `${prefix}${cmsRoute}/api`,
    // The media surfaces' thumbnails, served by the content API under the
    // same route; the editor's own default only covers a CMS at /__cms.
    assetsBasePath: `${prefix}${cmsRoute}/api/assets/serve`,
    sandboxFramePath: `${prefix}${SANDBOX_FRAME_PATH}`,
  });

  // SPA config passed to route handler via virtual module
  // This is only served in dev mode (CMS admin is dev-only), so enableDevtools defaults to true
  const spaConfig: SpaConfig = {
    ...editorAddresses(''),
    siteBaseUrl: options.siteBaseUrl,
    enableDevtools: options.enableDevtools ?? true,
    queryClientOptions: options.queryClientOptions,
    schemasPath: options.schemasPath,
    projectRoot: process.cwd(),
    templates: options.templates,
    // Forward the locale list so the SPA stops hardcoding en/nl/fr in
    // the create-page dialog. The integration receives this from the
    // top-level `locales` option, which can in turn be produced by
    // `localesFromAstroI18n` / `localesFromStarlight`; without it the
    // `astro:config:setup` hook fills it from sites.json.
    locales: options.locales ? { list: options.locales.list, defaultLocale: options.locales.defaultLocale } : undefined,
  };

  // Resolved mdxPages path, populated from sites.json in the
  // config:setup hook. Used by the registry endpoint. `null` means the
  // routed site has no external documentation root.
  let resolvedMdxPages: string | null = null;
  let contentPaths: string[] = [];

  // One root for every path this plugin resolves against, so a scan and an
  // endpoint can never disagree about where the project is.
  const projectRoot = process.cwd();

  // Registry scan inputs, resolved ONCE: the dev endpoint below and anything
  // that reads them off the descriptor channel must never disagree about which
  // folders and content root were scanned.
  // `contentRoot` is re-pointed at sites.json's `mdxPages` in config:setup,
  // once that file has been read.
  let registryScan: MdxRegistryScanOptions = {
    contentRoot: options.contentRoot,
    componentFolders: options.mdxComponentFolders ?? ['src/components/mdx'],
    projectRoot,
  };

  // The site's pages, for `/api/static-routes`; re-pointed at Astro's own
  // config in config:setup and read per request.
  let staticRoutesInput = (): StaticPageRoutesInput => ({
    pagesDir: join(projectRoot, 'src', 'pages'),
    serverOutput: false,
    nonDefaultLocales: [],
  });

  let refreshConlocaContent: (() => Promise<void>) | undefined;
  let serverClosed = false;
  // Ends the wait of a refresh that is about to ask Astro again.
  let endRefreshWait: (() => void) | undefined;
  // The content watcher's API, which the reload gate asks whether a changed file is the editor's own write.
  let watchedContentApi: { isOwnWriteFile(filePath: string): boolean } | undefined;

  return {
    name: '@conloca/astro-cms',
    hooks: {
      'astro:config:setup': async ({ config, updateConfig, injectRoute, command, logger }) => {
        // Publish the content root for createConlocaCollections(): the
        // content config loads later in this same process, so the contentRoot
        // configured here is the single source of truth. Raw on purpose —
        // FileSystemContentAPI keys its process-wide index cache on the
        // string as-passed, and the dev content watcher uses the raw option;
        // resolving here would split one cache into two and dev refreshes
        // would read stale content.
        process.env.CONLOCA_CONTENT_ROOT = options.contentRoot;
        // Read sites.json — the canonical home for per-site config
        // including the optional `mdxPages` field. Reading it here (once,
        // at integration setup) gives us a single source of truth for
        // the rest of the hook. `readSitesConfig` returns a safe default
        // when the file is missing or malformed.
        const sitesConfig = await readSitesConfig(options.contentRoot);
        // Now that sites.json is known, replace the provisional site name and
        // locale built at construction time. Resolving from the raw options
        // (not the already-defaulted resolved config) is what makes the
        // sites.json fallbacks reachable. Every consumer — the routing
        // virtual module, the editor's data bindings below, and
        // `astro:routes:resolved` — reads them after this, so they all
        // observe the resolved values.
        const siteName = resolveSiteName(routingConfig?.siteName, sitesConfig.sites);
        const locale = resolveLocale(routingConfig?.locale, options.locales?.defaultLocale, siteName, sitesConfig);
        if (resolvedRoutingConfig) {
          resolvedRoutingConfig.siteName = siteName;
          resolvedRoutingConfig.locale = locale;
        }
        // Without the `locales` option the editor offers the site's own
        // languages from sites.json — the list the server checks a new page
        // against — starting from the locale the site renders. Left unset, the
        // editor guessed English: a site in any other language could not
        // create a page, and its new fragments were never rendered.
        if (!options.locales) {
          spaConfig.locales = {
            list: sitesConfig.sites[siteName]?.locales ?? sitesConfig.globalLocales,
            defaultLocale: locale,
          };
        }
        resolvedMdxPages = sitesConfig.sites[siteName]?.mdxPages ?? null;
        // Every site's docs folder, as the content API indexes them: one the same as or nested with a folder an
        // earlier site declares is ignored.
        const docsRoots = new Map<string, string>();
        for (const [site, { mdxPages }] of Object.entries(sitesConfig.sites)) {
          if (!mdxPages) continue;
          const root = resolve(mdxPages);
          const kept = [...docsRoots].find(([other]) => isPathWithinBase(other, root) || isPathWithinBase(root, other));
          if (kept) {
            logger.warn(
              `Ignoring mdxPages of site "${site}": ${root} overlaps ${kept[0]}, declared first by "${kept[1]}".`,
            );
          } else docsRoots.set(root, site);
        }
        spaConfig.contentSite = siteName;
        const sitePrefix = config.base.replace(/\/+$/, '');
        Object.assign(spaConfig, editorAddresses(sitePrefix));
        // The editor opens and measures the site's pages there too, unless the site names another address for them.
        if (sitePrefix) spaConfig.siteBaseUrl ||= sitePrefix;
        if (config.trailingSlash !== 'ignore') spaConfig.siteTrailingSlash = config.trailingSlash;
        // The editor builds each page's data context in the browser from
        // these, the same bindings the published page resolves with.
        spaConfig.dataBindings = resolvedRoutingConfig?.enabled
          ? {
              ...toEditorDataBindings(resolvedRoutingConfig),
              ...preview,
            }
          : undefined;
        // The editor's prompt for making existing Astro pages editable runs the
        // newest CLI against this site; the routes come from the dev server.
        spaConfig.pageConversion = { cliVersion: 'latest', site: siteName };
        staticRoutesInput = () => ({
          pagesDir: fileURLToPath(new URL('pages/', config.srcDir)),
          serverOutput: config.output === 'server',
          nonDefaultLocales: nonDefaultLocalesOf(sitesConfig, siteName, config.i18n),
        });

        registryScan = { ...registryScan, contentRoot: resolvedMdxPages ?? options.contentRoot };
        // Publish the resolved editor descriptors for other integrations in
        // this build (see EDITOR_DESCRIPTORS_ENV_VAR): they read the same
        // descriptors dev loads from `schemasPath`, `/api/registry` and
        // `virtual:conloca-config` instead of taking these options again.
        // schemasPath is absolutized because a reader may use it as an import
        // specifier. Readers inherit the puck config, the site and editor
        // stylesheets, the editor CSS and the fragment preview route from here
        // too, so the site writes each of them once. The stylesheets resolve
        // against the Astro root, where the dev editor's Vite imports find
        // them, so a build started from another folder (`astro build --root
        // site`) still hands on the same files.
        const configuredStyles = options.siteStyles;
        const siteStyles = configuredStyles
          ? (Array.isArray(configuredStyles) ? configuredStyles : [configuredStyles]).map((path) =>
              resolve(fileURLToPath(config.root), path),
            )
          : undefined;
        const configuredEditorStyles = options.editorStyles;
        const editorStyles = configuredEditorStyles
          ? (Array.isArray(configuredEditorStyles) ? configuredEditorStyles : [configuredEditorStyles]).map((path) =>
              resolve(fileURLToPath(config.root), path),
            )
          : undefined;
        // Uploaded images go to the configured media folder, else `<publicDir>/assets`; the workspace editor reads
        // both from here. Derived once, so a configured folder the site cannot serve fails the build here.
        const mediaFolder = options.assetsPath
          ? resolve(options.assetsPath)
          : join(fileURLToPath(config.publicDir), 'assets');
        const assetRefBase = deriveAssetRefBase(mediaFolder, config.publicDir, config.base);
        // Route name → absolute frame module, for each route that declares an editor frame.
        const frameEntries = Object.entries(resolvedRoutingConfig?.routes ?? {}).flatMap(([name, route]) =>
          route.editorFrame === undefined ? [] : [[name, resolve(route.editorFrame)] as const],
        );
        const editorFrames = frameEntries.length > 0 ? Object.fromEntries(frameEntries) : undefined;
        // Every folder the content API writes to, resolved as it resolves them (the build's working directory).
        contentPaths = [resolve(options.contentRoot), ...docsRoots.keys(), mediaFolder];
        const editorDescriptors: EditorDescriptorChannel = {
          ...(options.schemasPath ? { schemasPath: resolve(options.schemasPath) } : {}),
          ...(options.fragmentComponentsPath
            ? { fragmentComponentsPath: resolve(options.fragmentComponentsPath) }
            : {}),
          ...(editorFrames === undefined ? {} : { editorFrames }),
          puckConfigPath: resolve(options.puckConfigPath),
          ...(siteStyles === undefined ? {} : { siteStyles }),
          ...(editorStyles === undefined ? {} : { editorStyles }),
          ...(options.editorCSS ? { editorCSS: options.editorCSS } : {}),
          registry: registryScan,
          ...(options.templates ? { templates: options.templates } : {}),
          ...(spaConfig.dataBindings ? { dataBindings: spaConfig.dataBindings } : {}),
          contentPaths,
          assetsPath: mediaFolder,
          assetRefBase,
        };
        process.env[EDITOR_DESCRIPTORS_ENV_VAR] = JSON.stringify(editorDescriptors);

        // Auto-inject fs.allow for external contentRoot (dev mode only)
        const astroRoot = process.cwd();
        const contentAbsolute = resolve(options.contentRoot);

        // A missing content root used to produce an empty site that 404'd
        // every page with no hint. Fail the build loudly; in dev (and sync)
        // only warn — a brand-new project boots with an empty site and the
        // CMS creates the directory on first save.
        if (!existsSync(contentAbsolute)) {
          const hint =
            `Content root not found: ${contentAbsolute}. Create the directory ` +
            '(git cannot track empty folders — add a .gitkeep) or fix contentRoot in conlocaCMS().';
          if (command === 'build') {
            throw new Error(`[Conloca] ${hint}`);
          }
          logger.warn(`${hint} Starting with an empty site.`);
        }

        // A content config that never declares Conloca collections yields
        // an empty Astro collection, so the injected route resolves nothing
        // and every page 404s with no other symptom. Astro exposes no hook
        // that reveals resolved collections, so check the file itself.
        const srcDir = fileURLToPath(config.srcDir);
        const contentConfigProblem = findContentConfigProblem(srcDir);
        if (contentConfigProblem) {
          const cause =
            contentConfigProblem === 'missing'
              ? 'No content config found.'
              : 'Your content config does not declare Conloca collections.';
          const file = contentConfigName(fileURLToPath(config.root), srcDir);
          const hint = `${cause} Conloca pages will 404 until it does. Add this:\n\n${contentConfigSnippet(file)}\n`;
          if (command === 'build') {
            throw new Error(`[Conloca] ${hint}`);
          }
          logger.warn(hint);
        }

        // Every image the local editor picks is stored under this base and served as-is by the published site.
        if (options.assetsPath) spaConfig.assetRefBase = assetRefBase;

        if (command === 'dev' && !contentAbsolute.startsWith(astroRoot)) {
          logger.info(`Auto-allowing contentRoot in Vite fs.allow: ${options.contentRoot}`);

          updateConfig({
            vite: {
              server: {
                fs: {
                  allow: [
                    searchForWorkspaceRoot(process.cwd()), // Preserve Vite default
                    contentAbsolute,
                  ],
                },
              },
            },
          });
        }

        // @puckeditor/core (and its zustand dependency) must always go through Vite's
        // SSR resolver, in dev AND build. SSR-external modules are require()'d directly
        // by Node, bypassing Vite's resolver — and `resolve.dedupe` below — entirely,
        // which risks pulling in a stray React copy from outside the workspace.
        const alwaysSsrNoExternal = ['@puckeditor/core'];
        // In dev, linked workspace packages also need to be bundled so React resolves
        // through Vite and HMR works from source (build mode uses their compiled dist output).
        const devOnlySsrNoExternal = [/^@conloca\//];
        const serverOnlyExternal = [
          '@conloca/content-api',
          '@conloca/content-api/node',
          '@conloca/content-api/reader',
          '@conloca/content-api/schemas',
          '@conloca/mdx',
          '@conloca/mdx/node',
        ];
        updateConfig({
          vite: {
            ssr: {
              noExternal: command === 'dev' ? [...devOnlySsrNoExternal, ...alwaysSsrNoExternal] : alwaysSsrNoExternal,
              // Keep Node-only content packages (content-api, mdx) external so SSR
              // builds do not try to bundle their server-only surfaces.
              external: serverOnlyExternal,
            },
            resolve: {
              // Dedupe React to avoid multiple instances when CMS SPA source is
              // loaded from a workspace sibling package. Only list packages the
              // consumer project declares directly — with bun's isolated linker,
              // transitive deps (e.g. @tanstack/react-query) live in the owning
              // package's node_modules and must NOT be forced to resolve from the
              // consumer root (which would fail).
              dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
              alias: [
                // Puck's richtext field render imports @tiptap/html. Its browser
                // build throws off-browser ("generateHTML can only be used in a
                // browser environment"), and its /server build fakes a browser
                // with happy-dom — whose Window constructor reaches for
                // node:vm's Script.runInContext, a stub on workerd, so every
                // richtext section died there with "The 'contextifiedObject'
                // argument must be an vm.Context". Both specifiers resolve to a
                // shim that writes the markup as a string, with no DOM and no
                // vm, so the same output comes out on every engine. The alias
                // reaches the editor in the browser too, and the field stores
                // HTML, so the shim also reads it back: with the browser's own
                // parser there, with linkedom on the server.
                { find: /^@tiptap\/html(\/server)?$/, replacement: TIPTAP_HTML_SHIM_PATH },
              ],
            },
            // react-dom@19 ships ./server as CJS under the workerd exports
            // condition; without pre-bundling, the Cloudflare adapter's type-gen
            // phase evaluates it raw in workerd ("require is not defined").
            // Inert for Node builds.
            optimizeDeps: { include: ['react-dom/server'] },
            // Virtual modules for routing - needed in both dev and build
            plugins: [
              // Public page rendering should use Puck's server entry, not the full editor.
              // The full editor pulls client-only store code into Astro prerendering.
              {
                name: 'conloca-puck-ssr-render-alias',
                enforce: 'pre' as const,
                async resolveId(id, importer, options) {
                  if (id === '@puckeditor/core' && options?.ssr) {
                    return this.resolve('@puckeditor/core/rsc', importer, { ...options, skipSelf: true });
                  }
                  return null;
                },
              },
              // Alias acorn to a default+named shim only during SSR (page
              // builds). Must NOT apply to the browser bundle, and must NOT
              // apply to the shim's own `import ... from 'acorn'` — that
              // static import has to reach the real package, not recurse.
              {
                name: 'conloca-acorn-ssr-alias',
                enforce: 'pre' as const,
                resolveId(id, importer, options) {
                  if (id === 'acorn' && options?.ssr && !importer?.endsWith('acorn-default.mjs')) {
                    return ACORN_DEFAULT_SHIM_PATH;
                  }
                  return null;
                },
              },
              {
                name: 'conloca-routing-virtual-modules',
                resolveId(id) {
                  // Routing virtual modules (work in both dev and build)
                  if (id === VIRTUAL_ROUTING_CONFIG) {
                    return RESOLVED_ROUTING_CONFIG;
                  }
                  if (id === VIRTUAL_LAYOUT) {
                    return RESOLVED_LAYOUT;
                  }
                  if (id === VIRTUAL_PUCK_CONFIG) {
                    return RESOLVED_PUCK_CONFIG;
                  }
                  if (id === VIRTUAL_CONTENT_SCHEMAS) {
                    return RESOLVED_CONTENT_SCHEMAS;
                  }
                  if (id === VIRTUAL_FRAGMENT_COMPONENTS) {
                    return RESOLVED_FRAGMENT_COMPONENTS;
                  }
                  // Hydration virtual modules
                  if (id === VIRTUAL_HYDRATION_REGISTRY) {
                    return RESOLVED_HYDRATION_REGISTRY;
                  }
                  if (id === VIRTUAL_HYDRATION_ENTRY) {
                    return RESOLVED_HYDRATION_ENTRY;
                  }
                  return null;
                },
                async load(id) {
                  // The render module's hydrated imports; watched so a new import regenerates the loaders.
                  const fragmentIslands = async () => {
                    if (!options.fragmentComponentsPath) return [];
                    const renderModulePath = resolve(options.fragmentComponentsPath);
                    this.addWatchFile(renderModulePath);
                    return discoverFragmentIslands(renderModulePath, (s, i) => this.resolve(s, i));
                  };
                  // Routing virtual modules
                  if (id === RESOLVED_ROUTING_CONFIG) {
                    if (resolvedRoutingConfig) {
                      return generateRoutingConfigModule(resolvedRoutingConfig);
                    }
                    // Return disabled config if routing not configured
                    return 'export default { enabled: false, routes: {}, fallback: "404", onConflict: "warn" };';
                  }
                  if (id === RESOLVED_LAYOUT) {
                    return generateLayoutModule(routingConfig);
                  }
                  if (id === RESOLVED_PUCK_CONFIG) {
                    return generatePuckConfigModule(options.puckConfigPath);
                  }
                  if (id === RESOLVED_CONTENT_SCHEMAS) {
                    return generateContentSchemasModule(
                      options.contentSchemasPath ? resolve(options.contentSchemasPath) : undefined,
                    );
                  }
                  if (id === RESOLVED_FRAGMENT_COMPONENTS) {
                    return generateFragmentComponentsModule(
                      options.fragmentComponentsPath ? resolve(options.fragmentComponentsPath) : undefined,
                      await fragmentIslands(),
                    );
                  }
                  // Hydration virtual modules
                  if (id === RESOLVED_HYDRATION_REGISTRY) {
                    // Always scan - paths are auto-derived from puckConfigPath
                    return generateHydrationRegistryModule(
                      await hydrationDiscoveriesPromise,
                      process.cwd(),
                      await fragmentIslands(),
                    );
                  }
                  if (id === RESOLVED_HYDRATION_ENTRY) {
                    return generateHydrationEntryModule(command === 'dev');
                  }
                  return null;
                },
              },
            ],
          },
        });

        // Content page routes - works in both dev and build
        if (resolvedRoutingConfig?.enabled) {
          for (const [routeName, routeConfig] of Object.entries(resolvedRoutingConfig.routes)) {
            logger.info(`Injecting content route: ${routeConfig.pattern} (${routeName})`);
            injectRoute({
              pattern: routeConfig.pattern,
              entrypoint: PAGE_HANDLER_PATH,
              prerender: routeConfig.prerender,
            });
          }
        }

        // The sandbox frame document ContentSandbox loads for MDX previews in
        // the dev editor. On-demand by necessity — the response carries the
        // sandbox CSP, which a prerendered file cannot. A built site never
        // gets it: its editor page ships the frame as a static file.
        if (command === 'dev') {
          injectRoute({
            pattern: SANDBOX_FRAME_PATH,
            entrypoint: SANDBOX_FRAME_HANDLER_PATH,
            prerender: false,
          });
        }

        // Only inject CMS admin routes and dev-specific config in dev mode
        if (command !== 'dev') return;

        // The module the dev editor's virtual entry imports: a workspace
        // checkout's source (for HMR), or else the registry install's built
        // entry, which is also the fallback when the package cannot be resolved.
        const editorFromSource = cmsSpaDir !== undefined && !isRegistryInstall(cmsSpaDir);
        let cmsSpaEntry = '@conloca/cms-spa/main';
        if (cmsSpaDir && editorFromSource) {
          // Prefer the consumer-side symlink path when @conloca/cms-spa is
          // linked in from another workspace (e.g. cross-repo `bun link`).
          // Importing via the symlink path keeps `react`/`react-dom`
          // resolving through the consumer's node_modules walk, which
          // prevents duplicate React instances inside the CMS SPA.
          // Same-workspace installs either don't expose this path or
          // point at the same underlying file, so behavior and HMR
          // are preserved.
          const linkedSrcMainPath = join(astroRoot, 'node_modules', '@conloca', 'cms-spa', 'src', 'main.tsx');
          cmsSpaEntry = existsSync(linkedSrcMainPath) ? linkedSrcMainPath : join(cmsSpaDir, 'src', 'main.tsx');
        }

        /** Where the dev server answers a site route. It refuses an address that does not end as `trailingSlash` says. */
        const addressOf = (route: string) => {
          if (config.trailingSlash === 'never' && route === '/' && sitePrefix) return sitePrefix;
          const missesSlash = config.trailingSlash === 'always' && !/\/$|[?#]/.test(route);
          return `${sitePrefix}${route}${missesSlash ? '/' : ''}`;
        };

        // Pass options via Vite define for API routes
        updateConfig({
          vite: {
            define: {
              'import.meta.env.CONLOCA_CONTENT_ROOT': JSON.stringify(options.contentRoot),
              'import.meta.env.CONLOCA_CANVAS_DIR': JSON.stringify(options.canvasDir || './canvas'),
              'import.meta.env.CONLOCA_PUCK_CONFIG_PATH': JSON.stringify(options.puckConfigPath),
              'import.meta.env.CONLOCA_ASSETS_PATH': JSON.stringify(options.assetsPath || ''),
              // mdxPages / mdxPagesSite / mdxPagesDefaultLocale are no
              // longer surfaced as env vars — the content-api reads them
              // directly from sites.json under `contentRoot` at request
              // time. See `readSitesConfig()` and `SitesConfig.sites[name].mdxPages`.
              // Default route URL the fragment editor uses for style /
              // wrapper discovery. See `fragmentPreviewRoute` option doc
              // above. `/` is a sane fallback for most layouts.
              'import.meta.env.CONLOCA_FRAGMENT_PREVIEW_ROUTE': JSON.stringify(preview.fragmentPreviewRoute ?? '/'),
              // Raw CSS the host wants injected into the editor's
              // `conloca-host-preview` layer for visual overrides.
              // See `editorCSS` option doc above for use cases.
              'import.meta.env.CONLOCA_EDITOR_CSS': JSON.stringify(options.editorCSS || ''),
              // Top-level locales. Vite `define` does literal text
              // substitution, so this inlines as either a JS array or `null`.
              // The runtime handler reads it as-is — no JSON.parse needed.
              'import.meta.env.CONLOCA_LOCALES': JSON.stringify(options.locales?.list ?? null),
              'import.meta.env.CONLOCA_DEFAULT_LOCALE': JSON.stringify(options.locales?.defaultLocale || ''),
            },
            optimizeDeps: {
              // Exclude the puck config from optimization to avoid the outdated dep error
              exclude: [options.puckConfigPath],
              // The editor and the site's own modules load through virtual modules the dep scanner cannot see, so on
              // a first start Vite would find their dependencies on the first editor request and bundle a second time,
              // under file names the open editor does not know. Hand the scanner the site's modules and the editor's
              // source, whose imports resolve from cms-spa's own node_modules, or pre-bundle the registry install's
              // built entry together with everything it imports. The site's paths stay as written: they are globs,
              // where an absolute path would break on Windows and in a folder with brackets.
              entries: [
                ...(editorFromSource ? [cmsSpaEntry] : []),
                ...[options.schemasPath, options.fragmentComponentsPath].filter((path) => path !== undefined),
              ],
              rolldownOptions: {
                plugins: [
                  {
                    // One file of the site that does not parse ends Vite's whole scan, and every dependency is then
                    // found late. The scan sees only its imports; whoever loads the file hears what is wrong with it.
                    name: 'conloca-scan-past-errors',
                    transform: {
                      filter: { id: /\.[cm]?[jt]sx?$/ },
                      handler(code, id) {
                        if (!isPathWithinBase(astroRoot, id) || id.includes('node_modules')) return null;
                        try {
                          this.parse(code, { lang: /\.[cm]?ts$/.test(id) ? 'ts' : 'tsx' });
                          return null;
                        } catch {
                          return importsIn(code)
                            .map((source) => `import ${JSON.stringify(source)};`)
                            .join('\n');
                        }
                      },
                    },
                  },
                  {
                    name: 'conloca-dependency-order',
                    options: ({ input, ...rest }) =>
                      typeof input === 'object' && !Array.isArray(input)
                        ? { ...rest, input: inNameOrder(input) }
                        : null,
                  },
                  {
                    // Vite loads the page again after a later bundling (a library added to the site's code) only when a
                    // package's static imports changed. A renamed file that a package loads lazily, as the editor does
                    // its screens, went unnoticed and answered 504 from then on, so it counts as an import here.
                    // Remove once the lowest Vite the package supports compares lazy files itself.
                    name: 'conloca-track-lazy-files',
                    generateBundle(_options, bundle) {
                      for (const chunk of Object.values(bundle)) {
                        if (chunk.type === 'chunk' && chunk.isEntry && chunk.dynamicImports.length > 0) {
                          chunk.imports = [...chunk.imports, ...chunk.dynamicImports];
                        }
                      }
                    },
                  },
                ],
              },
              include: [
                // React core - must be pre-bundled together
                'react',
                'react-dom',
                'react-dom/client',
                'react/jsx-runtime',
                'react/jsx-dev-runtime',
                '@puckeditor/core',
                // Named through this package: pnpm lets a site's root reach only what the site itself lists.
                ...(editorFromSource ? [] : [`@conloca/astro-cms > ${cmsSpaEntry}`]),
              ],
            },
            plugins: [
              // Normalize @conloca/* imports from symlinked source files (bun link).
              // When main.tsx is loaded via /@fs/<real-path>, its @conloca/* imports
              // resolve relative to the real filesystem location, creating duplicate
              // module instances. This plugin re-resolves them from the consumer
              // project root so all @conloca packages use the same module identity.
              {
                name: 'conloca-resolve-normalizer',
                enforce: 'pre' as const,
                async resolveId(source, importer) {
                  // Only normalize @conloca/* bare specifiers
                  if (!source.startsWith('@conloca/')) return null;
                  // Only when imported from outside the project (symlinked source files)
                  if (!importer || importer.startsWith(astroRoot)) return null;
                  // Skip virtual modules (prefixed with \0)
                  if (importer.startsWith('\0')) return null;
                  // Re-resolve from project root to ensure consumer's node_modules is used
                  const resolved = await this.resolve(source, join(astroRoot, '_resolveAnchor.js'), { skipSelf: true });
                  return resolved;
                },
              },
              siteRenderPlugin(
                options.fragmentComponentsPath ? resolve(options.fragmentComponentsPath) : undefined,
                Object.fromEntries(frameEntries),
              ),
              {
                name: 'conloca-dev-virtual-modules',
                resolveId(id, importer) {
                  // Vite looks up a virtual module's imports from the site's root, which may not reach the editor.
                  if (importer === RESOLVED_CMS_SPA_ENTRY && id === cmsSpaEntry && !editorFromSource) {
                    return this.resolve(id, fileURLToPath(import.meta.url), { skipSelf: true });
                  }
                  // Dev-only config module for cms-handler.ts
                  if (id === VIRTUAL_CONFIG_MODULE) {
                    return RESOLVED_VIRTUAL_CONFIG;
                  }
                  if (id === VIRTUAL_REFRESH_PREAMBLE) {
                    return RESOLVED_REFRESH_PREAMBLE;
                  }
                  if (id === `${cmsRoute}/puck-entry.js`) {
                    return id;
                  }
                  if (id === `${cmsRoute}/content-listener.js`) {
                    return id;
                  }
                  if (id === `${cmsRoute}/schemas-entry.js`) {
                    return id;
                  }
                  if (id === `${cmsRoute}/site-styles.js`) {
                    return id;
                  }
                  if (id === `${cmsRoute}/editor-styles.js`) {
                    return id;
                  }
                  if (id === `${cmsRoute}/site-render-entry.js`) {
                    return id;
                  }
                  if (id === VIRTUAL_CMS_SPA_ENTRY) {
                    return RESOLVED_CMS_SPA_ENTRY;
                  }
                  if (id === `${cmsRoute}/cms-spa-entry.js`) {
                    return RESOLVED_CMS_SPA_ENTRY;
                  }
                  return null;
                },
                load(id) {
                  // Dev-only config module for cms-handler.ts
                  if (id === RESOLVED_VIRTUAL_CONFIG) {
                    return `export default ${JSON.stringify(spaConfig)};`;
                  }
                  if (id === RESOLVED_REFRESH_PREAMBLE) {
                    return reactRefreshPreamble;
                  }
                  if (id === `${cmsRoute}/puck-entry.js`) {
                    const absolutePuckPath = options.puckConfigPath.startsWith('.')
                      ? `/${options.puckConfigPath.slice(2)}`
                      : options.puckConfigPath;

                    return puckConfigLoader(absolutePuckPath, cmsSpaDistDir);
                  }
                  if (id === `${cmsRoute}/content-listener.js`) {
                    return contentChangeListener();
                  }
                  if (id === `${cmsRoute}/schemas-entry.js`) {
                    if (options.schemasPath) {
                      const absoluteSchemasPath = options.schemasPath.startsWith('.')
                        ? `/${options.schemasPath.slice(2)}`
                        : options.schemasPath;
                      return schemasLoader(absoluteSchemasPath, cmsSpaDistDir);
                    }
                    return 'export default {};';
                  }
                  if (id === `${cmsRoute}/site-styles.js`) {
                    if (options.siteStyles) {
                      const paths = Array.isArray(options.siteStyles) ? options.siteStyles : [options.siteStyles];
                      return siteStylesLoader(paths, cmsSpaDistDir);
                    }
                    return 'export default {};';
                  }
                  if (id === `${cmsRoute}/editor-styles.js`) {
                    if (options.editorStyles) {
                      const paths = Array.isArray(options.editorStyles) ? options.editorStyles : [options.editorStyles];
                      return editorStylesLoader(paths, cmsSpaDistDir);
                    }
                    return 'export default {};';
                  }
                  if (id === `${cmsRoute}/site-render-entry.js`) {
                    return siteRenderLoader(cmsSpaDistDir);
                  }
                  if (id === RESOLVED_CMS_SPA_ENTRY) {
                    const cmsSpaImport = `import '${cmsSpaEntry}';`;

                    return `
// React refresh preamble first — it must be the first import, see its module
import '${VIRTUAL_REFRESH_PREAMBLE}';

// Import cms-spa through Vite
// Vite will resolve React from its pre-bundled deps (same instance as puck.config.tsx)
${cmsSpaImport}

// Accept HMR
if (import.meta.hot) {
  import.meta.hot.accept();
}
`;
                  }
                  return null;
                },
              },
              {
                // With `trailingSlash: 'always'` Astro refuses every address without the slash, so the editor's own
                // requests and deep links get one on their way in. Vite knows its modules by their plain names.
                name: 'conloca-editor-trailing-slash',
                apply: 'serve' as const,
                // After Astro's own server plugin, whose check of the slash has to come second.
                enforce: 'post' as const,
                configureServer(server) {
                  if (config.trailingSlash !== 'always') return undefined;
                  const { basename, sandboxFramePath } = spaConfig;
                  return () => {
                    server.middlewares.stack.unshift({
                      route: '',
                      handle(req: Connect.IncomingMessage, _res: ServerResponse, next: Connect.NextFunction) {
                        const url = req.url ?? '';
                        const path = url.split('?', 1)[0];
                        const inEditor = path === basename || path.startsWith(`${basename}/`);
                        const isModule = inEditor && /^\/[\w-]+\.js$/.test(path.slice(basename.length));
                        if ((inEditor || path === sandboxFramePath) && !isModule && !path.endsWith('/')) {
                          req.url = `${path}/${url.slice(path.length)}`;
                        }
                        next();
                      },
                    });
                  };
                },
              },
              {
                // Per-page styles endpoint. Fetches the live HTML for the
                // route and returns every `<style>` block and `<link
                // rel="stylesheet">` it lists — the same set of stylesheets
                // the browser paints with.
                name: 'conloca-styles-endpoint',
                apply: 'serve' as const,
                configureServer(server) {
                  server.middlewares.use(`${cmsRoute}/api/styles`, createStylesEndpoint(addressOf));
                },
              },
              {
                // Per-route content-wrapper endpoint. Fetches the live page
                // HTML and returns the host's content-root element shape
                // (`{ tagName, className }`) so the editor can render its
                // contenteditable inside a clone of that wrapper — letting
                // the host's CSS (eg `article.card { background: … }`) paint
                // the editor's content surface naturally, with no per-color
                // bridging.
                name: 'conloca-content-wrapper-endpoint',
                apply: 'serve' as const,
                configureServer(server) {
                  server.middlewares.use(`${cmsRoute}/api/content-wrapper`, createContentWrapperEndpoint(addressOf));
                },
              },
              {
                // Registry + render endpoints are paired: the registry
                // builds the list of legal component sources, and the
                // render endpoint validates every incoming `source`
                // against that list before passing it to ssrLoadModule.
                // Constructing both in one configureServer hook means
                // they share the same memoized scan — no cross-plugin
                // state, no startup-order race.
                //
                //  - Registry: scans MDX content for imports + usages and
                //    the configured local component folders for
                //    `interface Props { ... }`, merges into a single
                //    descriptor list, returns it as JSON. The SPA fetches
                //    this on mount and seeds `setMdxComponents`,
                //    replacing the hand-written `mdx-components.tsx` flow.
                //  - Render: renders a single MDX component (Aside,
                //    Card, …) via Astro's Container API so the CMS editor
                //    can display the real framework markup, paired with
                //    the per-page CSS from the styles endpoint above.
                name: 'conloca-registry-and-render-endpoints',
                apply: 'serve' as const,
                configureServer(server) {
                  const registry = createRegistryEndpoint(registryScan);
                  server.middlewares.use(`${cmsRoute}/api/registry`, registry.handler);
                  // The editor offers these pages for conversion; scanned per request.
                  server.middlewares.use(
                    `${cmsRoute}/api/static-routes`,
                    createStaticRoutesEndpoint(() => staticRoutesInput()),
                  );
                  server.middlewares.use(
                    `${cmsRoute}/api/render`,
                    createRenderEndpoint(server, registry.getAllowedSources),
                  );

                  // Invalidate the cached scan whenever an .mdx file or
                  // any component file changes. Coarse for now — every
                  // change re-scans everything; cheap enough for typical
                  // project sizes. `.cms.json` sidecars also trigger
                  // invalidation so host overrides apply live without a
                  // dev-server restart.
                  const onFsChange = (filepath: string) => {
                    if (/\.(mdx|astro|tsx|d\.ts|cms\.json)$/.test(filepath)) registry.invalidate();
                  };
                  server.watcher.on('add', onFsChange);
                  server.watcher.on('change', onFsChange);
                  server.watcher.on('unlink', onFsChange);
                },
              },
              {
                // The Puck component vocabulary: every component the config
                // declares, with its fields, read from source and never
                // executed — so an agent editing a page can find out what it
                // may compose with. A build that publishes the vocabulary
                // reads the same config through the same entry
                // (`./puck-manifest`), never describing components a second
                // way.
                name: 'conloca-components-endpoint',
                apply: 'serve' as const,
                configureServer(server) {
                  server.middlewares.use(
                    `${cmsRoute}/api/components`,
                    createComponentsEndpoint(
                      endpointReaderOptions({ puckConfigPath: options.puckConfigPath, projectRoot }),
                    ),
                  );
                },
              },
              {
                name: 'conloca-content-watcher',
                async configureServer(server) {
                  const { createContentAPI, createContentWatchHandlers } = await loadContentApiNode();

                  // The API reads every docs folder from sites.json. Astro's locale overrides belong to this site only.
                  const contentApi = await createContentAPI({
                    contentRoot: options.contentRoot,
                    canvasDir: options.canvasDir || './canvas',
                    ...(options.locales && {
                      mdxPagesSite: siteName,
                      availableLocales: options.locales.list,
                      defaultLocale: options.locales.defaultLocale,
                    }),
                  });
                  watchedContentApi = contentApi;

                  // Only add explicit watchers if content is outside the Astro project
                  const { resolve } = await import('node:path');
                  const astroRoot = process.cwd();
                  const contentAbsolute = resolve(options.contentRoot);
                  const canvasAbsolute = resolve(options.canvasDir || './canvas');

                  const foldersToWatch = [];

                  if (!contentAbsolute.startsWith(astroRoot)) {
                    console.log(
                      `[Astro Integration] Content outside project, adding to watcher: ${options.contentRoot}`,
                    );
                    foldersToWatch.push(options.contentRoot);
                  } else {
                    console.log(
                      `[Astro Integration] Content inside project, Vite will watch automatically: ${options.contentRoot}`,
                    );
                  }

                  if (!canvasAbsolute.startsWith(astroRoot)) {
                    console.log(
                      `[Astro Integration] Canvas outside project, adding to watcher: ${options.canvasDir || './canvas'}`,
                    );
                    foldersToWatch.push(options.canvasDir || './canvas');
                  } else {
                    console.log(
                      `[Astro Integration] Canvas inside project, Vite will watch automatically: ${options.canvasDir || './canvas'}`,
                    );
                  }

                  if (foldersToWatch.length > 0) {
                    server.watcher.add(foldersToWatch);
                  }

                  // Set up HMR for content changes using extracted handlers.
                  // The watcher uses `mdxPagesRoot` to flag events under
                  // the mdx tree (so docs-loader can refresh). It takes one
                  // root, so each site's docs folder gets its own handlers.
                  const handlersFor = (mdxPagesRoot?: string) =>
                    createContentWatchHandlers(
                      contentApi,
                      {
                        contentRoot: options.contentRoot,
                        canvasDir: options.canvasDir || './canvas',
                        ...(mdxPagesRoot && { mdxPagesRoot }),
                      },
                      server.ws,
                      async (event) => {
                        await refreshConlocaContent?.();

                        // Astro 6's content-virtual-mod plugin registers an explicit
                        // file watcher on `.astro/data-store.json` only (see
                        // dist/content/vite-plugin-content-virtual-mod.js: `devServer.watcher.add(dataStoreFile)`).
                        // It does NOT watch the sibling `content-modules.mjs` (file
                        // path → render function map). When Starlight's docsLoader
                        // adds a new MDX entry at runtime, that file IS rewritten on
                        // disk, but Vite's SSR moduleGraph keeps the stale module
                        // and `renderEntry` throws UnknownContentCollectionError.
                        // Force-reload the file ourselves; `reloadModule` is the
                        // Vite API that re-runs the load hook on next SSR import.
                        if (event.inMdxRoot) {
                          const dotAstroModulesFile = resolve(astroRoot, '.astro', 'content-modules.mjs');
                          const dotAstroAssetsFile = resolve(astroRoot, '.astro', 'content-assets.mjs');
                          for (const env of Object.values(server.environments ?? {})) {
                            if (!env?.moduleGraph) continue;
                            for (const filePath of [dotAstroModulesFile, dotAstroAssetsFile]) {
                              const mod = env.moduleGraph.getModuleById(filePath);
                              if (mod) void env.reloadModule(mod).catch(() => undefined);
                            }
                            env.hot?.send('astro:content-changed', {});
                          }
                        }
                      },
                    );
                  const plainHandlers = handlersFor();
                  const docsHandlers = [...docsRoots.keys()].map((root) => [root, handlersFor(root)] as const);
                  const handlersOf = (file: string) =>
                    docsHandlers.find(([root]) => isPathWithinBase(root, file))?.[1] ?? plainHandlers;

                  server.watcher.on('change', (file) => handlersOf(file).onChange(file));
                  server.watcher.on('add', (file) => handlersOf(file).onAdd(file));
                  server.watcher.on('unlink', (file) => handlersOf(file).onUnlink(file));
                },
              },
              {
                name: 'conloca-editor-reload-gate',
                apply: 'serve' as const,
                async configureServer(server) {
                  const { isWatchedContentFile } = await loadContentApiNode();
                  const editorFolders = [...contentPaths, resolve(options.canvasDir || './canvas')];
                  const gate = createEditorReloadGate({
                    isContent: (file) => isWatchedContentFile(file, { contentRoot: options.contentRoot }),
                    isOwnWrite: (file) => watchedContentApi?.isOwnWriteFile(file) ?? false,
                    // What Astro generates, and uploads and temporary files in the editor's folders: anything there
                    // but the sites' configuration and source code.
                    isByproduct: (file) =>
                      file.split(/[\\/]/).includes('.astro') ||
                      (!/[\\/]sites\.json$|\.(?:[cm]?[jt]sx?|astro)$/.test(file) &&
                        editorFolders.some((folder) => isPathWithinBase(folder, file))),
                    bundledDeps: () => server.environments?.client?.depsOptimizer?.metadata.browserHash,
                  });
                  /** Whether the last error was a site page's whose fragment components do not load. */
                  let componentsFailed = false;
                  /** The file whose change the watcher is reporting at this moment. */
                  let reporting: string | undefined;
                  const noteReport = (file: string) => {
                    reporting = file;
                    queueMicrotask(() => {
                      reporting = undefined;
                    });
                  };
                  server.watcher.prependListener('change', noteReport);
                  server.watcher.prependListener('add', noteReport);
                  server.watcher.prependListener('unlink', noteReport);
                  server.watcher.on('change', gate.noteChange);
                  server.watcher.on('add', gate.noteChange);
                  server.watcher.on('unlink', gate.noteChange);
                  const editorPages = new WeakSet<WebSocketClient>();
                  server.ws.on(EDITOR_PAGE_EVENT, (_data, client) => void editorPages.add(client));

                  const contentChanged = Object.values(server.environments ?? {})
                    .filter((environment) => environment.config.consumer === 'server')
                    .map(keepContentFresh);

                  // A changed content file makes Astro send `full-reload`, outside the handleHotUpdate pipeline: from
                  // dist/vite-plugin-hmr-reload at once, and from invalidateDataStore in
                  // dist/content/vite-plugin-content-virtual-mod.js once the data store is written. A visual page
                  // saves about a second after each pause in typing, and each of these would close the editor's open
                  // block and drop its undo steps, so wrapping hot.send is the only intercept. The content watcher
                  // sends no `conloca:content-update` for an own save.
                  const patchedChannels = new WeakSet();
                  const patchSend = (target: NormalizedHotChannel | undefined) => {
                    if (!target || patchedChannels.has(target)) return;
                    const origSend = target.send.bind(target);

                    function send(payload: HotPayload): void;
                    function send<T extends string>(event: T, payload?: InferCustomEventPayload<T>): void;
                    function send(
                      payloadOrEvent: HotPayload | string,
                      payload?: InferCustomEventPayload<string>,
                    ): void {
                      if (typeof payloadOrEvent === 'string') {
                        origSend(payloadOrEvent, payload);
                        return;
                      }
                      // Astro's reload for changed content, sent as soon as the content is stored.
                      if (payloadOrEvent.type === 'full-reload' && payloadOrEvent.path === '*') {
                        for (const change of contentChanged) change();
                      }
                      // A site page that fails because its fragment components do: Astro covers every open page with the
                      // error, and from then on loads them all again the moment any file changes. Not the editor, which
                      // works without the components and says itself why they are missing. A change of Astro's own data
                      // store is another matter: that reload is for changed content.
                      if (payloadOrEvent.type === 'error') {
                        componentsFailed = payloadOrEvent.err.message.startsWith(FRAGMENT_COMPONENTS_FAILED);
                      }
                      const forSiteOnly =
                        componentsFailed &&
                        (payloadOrEvent.type === 'error' ||
                          (payloadOrEvent.type === 'full-reload' &&
                            reporting !== undefined &&
                            !reporting.split(/[\\/]/).includes('.astro')));
                      const changed = forSiteOnly ? undefined : gate.contentReload(payloadOrEvent);
                      if (!changed && !forSiteOnly) {
                        origSend(payloadOrEvent);
                        return;
                      }
                      const editorEvent = changed === 'own-save' ? OWN_SAVE_EVENT : CHANGED_ELSEWHERE_EVENT;
                      for (const client of server.ws.clients) {
                        if (!editorPages.has(client)) client.send(payloadOrEvent);
                        else if (changed) client.send(editorEvent);
                      }
                    }

                    target.send = send;
                    patchedChannels.add(target);
                  };

                  // Astro's content plugin sends `full-reload` via environments.client.hot;
                  // server.ws is the legacy API. Patch both; idempotent per target.
                  patchSend(server.environments?.client?.hot);
                  patchSend(server.ws);
                },
              },
            ],
          },
        });

        // Inject unified CMS handler for all CMS routes
        // Single handler validates auth once, then routes to appropriate sub-handler
        injectRoute({
          pattern: `${cmsRoute}/[...path]`,
          entrypoint: CMS_HANDLER_PATH,
          prerender: false,
        });

        // Also handle the root CMS route
        injectRoute({
          pattern: cmsRoute,
          entrypoint: CMS_HANDLER_PATH,
          prerender: false,
        });
      },

      'astro:config:done': ({ config }) => {
        outputMode = config.output;
        siteConfig = config;
      },

      'astro:build:done': async ({ logger }) => {
        if (!siteConfig) return;
        // Loaded here: the checker pulls in the page renderer (Puck, React), which a config load must not pay for.
        const { checkFragmentComponents } = await import('./build/check-fragment-components.js');
        const problems = await checkFragmentComponents({
          contentRoot: options.contentRoot,
          site: spaConfig.contentSite,
          // projectRoot, not config.root: the plugin resolves contentRoot and fragmentComponentsPath against it.
          root: projectRoot,
          vite: siteConfig.vite,
          fragmentComponentsPath: options.fragmentComponentsPath,
          onDemand: Object.values(resolvedRoutingConfig?.routes ?? {}).some((route) => !route.prerender),
          ...(options.schemasPath ? { schemasPath: options.schemasPath } : {}),
          registry: registryScan,
          logger,
        });
        if (problems.length > 0) {
          throw new Error(`Content the site would fail to render:\n${problems.map((p) => `  ${p}`).join('\n')}`);
        }
      },

      'astro:server:setup': ({ logger, refreshContent }) => {
        logger.info(`Conloca CMS available at ${spaConfig.basename}`);

        let refreshChain = Promise.resolve();
        let savedAt = 0;
        serverClosed = false;

        // While Astro loads the content config, refreshContent() resolves without running a loader, and no event tells
        // an integration when that load ends. So ask again until our loader has run for this very call: a load Astro
        // started by itself may have read the content before the save. A config that takes long, or never loads, is asked
        // about less and less often.
        const refreshUntilLoaderRuns = async () => {
          if (!refreshContent) return;
          savedAt = Date.now();
          let warned = false;
          for (;;) {
            const context = { conlocaLoaderRan: false };
            // oxlint-disable-next-line eslint/no-await-in-loop -- each try depends on what the one before it did.
            await refreshContent({ loaders: ['conloca-loader'], context });
            // No run at all in this process: the site does not use our loader.
            if (context.conlocaLoaderRan || globalThis.conlocaLoaderRuns === undefined) return;
            const waited = Date.now() - savedAt;
            if (!warned && waited >= CONFIG_LOAD_WARNING_MS) {
              warned = true;
              logger.warn(
                'The site still shows the content from before the last save: the content config has not loaded, or it no longer uses the Conloca loader. The site updates once it does.',
              );
            }
            // oxlint-disable-next-line eslint/no-await-in-loop -- the wait between two tries.
            await new Promise<void>((done) => {
              endRefreshWait = done;
              setTimeout(done, Math.max(50, waited / 4)).unref();
            });
            endRefreshWait = undefined;
            if (serverClosed) return;
          }
        };

        refreshConlocaContent = () => {
          if (endRefreshWait) {
            // The try a waiting refresh makes next also reads this change.
            savedAt = Date.now();
            endRefreshWait();
          } else refreshChain = refreshChain.catch(() => undefined).then(refreshUntilLoaderRuns);
          return refreshChain;
        };

        // Register dev-time content refresh after the Vite server exists.
        // This keeps Astro collections in sync with Conloca's own file watcher.
        logger.debug('Registering Conloca content refresh handler');
      },

      'astro:server:done': () => {
        serverClosed = true;
        endRefreshWait?.();
      },

      'astro:routes:resolved': ({ routes, logger }) => {
        // Check for route conflicts when routing is enabled
        if (!resolvedRoutingConfig?.enabled) return;

        const injectedPatterns = new Set(Object.values(resolvedRoutingConfig.routes).map((r) => r.pattern));

        // Another integration's route with the SAME NAME as a Conloca route is
        // fatal, whatever `onConflict` says: routing copes (Astro falls through
        // a prerendered match to the on-demand twin), but Astro's runtime app
        // resolves a page's stylesheets by route name and takes the first
        // match, so the twins swap or lose their styles — silently, and only
        // in the built site. That app renders every page of a server-output
        // build (prerendering included) and the on-demand pages of a static
        // one; fully static generation resolves by route and component, where
        // twins are harmless, so such a site is left alone. Starlight's docs
        // route is the usual twin: it is named /[...slug] too. The fix is a
        // different parameter name.
        const isConlocaHandler = (route: { entrypoint?: string }) =>
          route.entrypoint?.endsWith('/internal/page-handler.astro') ?? false;
        const ownRoutes = routes.filter(isConlocaHandler);
        for (const route of routes) {
          if (route.origin !== 'external' || !injectedPatterns.has(route.pattern) || isConlocaHandler(route)) continue;
          const own = ownRoutes.find((candidate) => candidate.pattern === route.pattern);
          const stylesResolvedByName = outputMode === 'server' || !route.isPrerendered || own?.isPrerendered === false;
          if (!stylesResolvedByName) continue;
          throw new Error(
            `[Conloca] Route '${route.pattern}' is registered by Conloca routing and by ${route.entrypoint}. ` +
              'Astro resolves stylesheets by route name, so two routes with the same name lose their styles. ' +
              "Give the Conloca route a parameter name of its own, e.g. '/[...page]'.",
          );
        }

        // Find file-based project routes that conflict with injected routes.
        const conflicts: { injected: string; fileBased: string }[] = [];

        for (const route of routes) {
          if (route.origin !== 'project') continue;

          const pattern = route.pattern;
          if (injectedPatterns.has(pattern)) {
            conflicts.push({
              injected: pattern,
              fileBased: route.entrypoint || pattern,
            });
          }
        }

        if (conflicts.length === 0) return;

        // Handle conflicts based on onConflict setting
        const onConflict = resolvedRoutingConfig.onConflict;

        for (const conflict of conflicts) {
          const message = `Route conflict: '${conflict.injected}' is defined both in ${conflict.fileBased} and injected by Conloca routing. Conloca route will take precedence.`;

          if (onConflict === 'error') {
            throw new Error(`[Conloca] ${message}`);
          }
          if (onConflict === 'warn') {
            logger.warn(message);
          }
          // 'silent' - do nothing
        }
      },
    },
  };
}
