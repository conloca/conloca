import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import spaConfig from 'virtual:conloca-config';
import {
  type CFAccessResult,
  createContentAPIRouter,
  FileSystemContentAPI,
  validateCFAccessRequest,
} from '@conloca/content-api/node';
import { checkDocumentMdx, type FragmentVocabulary, isFragmentVocabulary } from '@conloca/mdx/render';
import type { APIRoute } from 'astro';
import type { FragmentCheckRules } from './build/fragment-manifest.js';
import { readEditorDescriptors } from './editor-descriptors.js';
import { SPA_MIME_TYPES } from './mime-types.js';
import { isPathWithinBase } from './path-validation.js';
import { safeJsonStringify } from './safe-json-stringify.js';

export { SPA_MIME_TYPES } from './mime-types.js';

/**
 * Read the top-level locales options from build-time env vars.
 * `CONLOCA_LOCALES` is inlined as a JS array (or `null`) by Vite's
 * `define`; `CONLOCA_DEFAULT_LOCALE` is a string (or `''`). When neither
 * is set, returns an empty object so the spread is a no-op and the
 * content-api falls back to sites.json (the existing behavior).
 */
function localesFromEnv(): { availableLocales?: string[]; defaultLocale?: string } {
  const list = import.meta.env.CONLOCA_LOCALES as readonly string[] | null | undefined;
  const defaultLocale = import.meta.env.CONLOCA_DEFAULT_LOCALE as string | undefined;
  return {
    ...(Array.isArray(list) && list.length > 0 ? { availableLocales: list as string[] } : {}),
    ...(typeof defaultLocale === 'string' && defaultLocale ? { defaultLocale } : {}),
  };
}

// Get the path to the cms-spa package by resolving its package.json
const require = createRequire(import.meta.url);
const cmsSpaPath = dirname(require.resolve('@conloca/cms-spa/package.json'));

/**
 * Unified CMS handler - single entry point for all CMS routes.
 *
 * This handler:
 * 1. Validates CF Access authentication ONCE at the top
 * 2. Routes to appropriate sub-handler based on path:
 *    - /api/* -> handleContentApi()
 *    - /* -> handleSpa()
 *
 * Benefits:
 * - Single authentication check prevents security gaps
 * - New routes automatically inherit auth protection
 * - Easier to audit security
 */
export const ALL: APIRoute = async ({ params, request }) => {
  // Step 1: Validate CF Access ONCE
  const cfResult = await validateCFAccessRequest(request);
  if (!cfResult.valid && cfResult.required) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Step 2: Route based on path
  const pathArray = params.path;
  const path = Array.isArray(pathArray) ? pathArray.join('/') : pathArray || '';

  // Route to appropriate handler
  if (path.startsWith('api/')) {
    return handleContentApi(request, cfResult);
  }

  return handleSpa(params);
};

// ============================================================================
// SPA Handler (from spa-handler.ts)
// ============================================================================

/**
 * Generate HTML for dev mode that loads cms-spa source through Vite.
 * This ensures React is resolved from Vite's pre-bundled deps, not from the cms-spa bundle.
 */
export function generateDevHtml(config: typeof spaConfig): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Conloca CMS</title>
  <link rel="stylesheet" href="${config.basename}/main.css" />
  <script type="module" src="${config.basename}/site-styles.js"></script>
  <script type="module" src="${config.basename}/editor-styles.js"></script>
  <script>
    // Configure UI with plugin options
    window.__UI_CONFIG__ = ${safeJsonStringify(config)};
  </script>
  <script type="module" src="${config.basename}/schemas-entry.js"></script>
  <script type="module" src="${config.basename}/site-render-entry.js"></script>
  <script type="module" src="${config.basename}/puck-entry.js"></script>
  <script type="module" src="${config.basename}/content-listener.js"></script>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="${config.basename}/cms-spa-entry.js"></script>
</body>
</html>`;
}

/**
 * Load the HTML at runtime (production only)
 */
async function loadIndexHtml(): Promise<string> {
  const spaDir = join(cmsSpaPath, 'dist/spa');
  const { readdir } = await import('node:fs/promises');
  const files = await readdir(spaDir);
  const htmlFile = files.find((f) => f.startsWith('index.') && f.endsWith('.html'));

  if (!htmlFile) {
    throw new Error('No index.html found in @conloca/cms-spa dist/spa');
  }

  const htmlPath = join(spaDir, htmlFile);
  const html = await readFile(htmlPath, 'utf-8');

  return html;
}

/**
 * Handle SPA requests - serve CMS admin interface
 */
async function handleSpa(params: { path?: string | string[] }): Promise<Response> {
  // The path parameter is an array for [...path] routes
  const pathArray = params.path;
  const path = Array.isArray(pathArray) ? pathArray.join('/') : pathArray || '';

  // For the root path or any path without an extension, serve the HTML
  if (!path?.includes('.')) {
    try {
      let html: string;

      // In dev mode, generate HTML that loads source through Vite
      // In production, load the pre-built HTML from cms-spa dist
      if (import.meta.env.DEV) {
        html = generateDevHtml(spaConfig);
      } else {
        html = await loadIndexHtml();
        // Inject CMS configuration and load virtual modules
        const configScript = `
        <script>
          // Configure UI with plugin options
          window.__UI_CONFIG__ = ${safeJsonStringify(spaConfig)};
        </script>
        <script type="module" src="${spaConfig.basename}/site-styles.js"></script>
        <script type="module" src="${spaConfig.basename}/editor-styles.js"></script>
        <script type="module" src="${spaConfig.basename}/schemas-entry.js"></script>
        <script type="module" src="${spaConfig.basename}/site-render-entry.js"></script>
        <script type="module" src="${spaConfig.basename}/puck-entry.js"></script>
        <script type="module" src="${spaConfig.basename}/content-listener.js"></script>
      `;
        // Inject the script at the top to ensure config is available first
        html = html.replace('<head>', `<head>${configScript}`);
      }

      return new Response(html, {
        headers: {
          'Content-Type': 'text/html',
          'Cache-Control': 'no-store, must-revalidate',
          'X-HMR': 'spa-page',
        },
      });
    } catch (error) {
      console.error('Error loading CMS HTML:', error);
      return new Response('CMS build not found. Run nx build @conloca/astro-cms', {
        status: 500,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
  }

  // For asset requests, serve them from the cms-spa dist/spa directory
  try {
    const spaBase = join(cmsSpaPath, 'dist/spa');
    const assetPath = join(spaBase, path);

    if (!isPathWithinBase(spaBase, assetPath)) {
      console.warn('[security] Path traversal attempt blocked:', path);
      return new Response('Forbidden', { status: 403 });
    }

    const content = await readFile(assetPath);

    // Determine content type from extension map with octet-stream fallback
    const ext = path.substring(path.lastIndexOf('.'));
    const contentType = SPA_MIME_TYPES[ext] ?? 'application/octet-stream';

    return new Response(content as BodyInit, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': import.meta.env.DEV ? 'no-store, must-revalidate' : 'public, max-age=31536000',
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

// ============================================================================
// Content API Handler (from content-api-handler.ts)
// ============================================================================

/** The routed site's check rules, from the descriptors its dev editor reads: the schemas module's and discovery's. */
async function editorCheckRules(vocabulary: FragmentVocabulary): Promise<FragmentCheckRules> {
  // Loaded here: they pull in the page renderer and the component scanner, which other CMS requests never need.
  const [{ fragmentCheckRules }, { discoverMdxComponents }] = await Promise.all([
    import('./build/fragment-manifest.js'),
    import('./discovery/discover.js'),
  ]);
  // conlocaCMS publishes them in this process when the dev server starts.
  const channel = readEditorDescriptors();
  let mdxComponents: unknown;
  let discovered: readonly unknown[] = [];
  try {
    if (channel?.schemasPath) {
      const schemas: unknown = await import(/* @vite-ignore */ channel.schemasPath);
      if (typeof schemas === 'object' && schemas !== null && 'mdxComponents' in schemas) {
        mdxComponents = schemas.mdxComponents;
      }
    }
    // shortcut: scans on every check of a document that uses components; reuse the registry endpoint's scan if
    // saves get slow.
    if (channel) discovered = await discoverMdxComponents(channel.registry);
  } catch (error) {
    console.warn('[Conloca] Checking the document without some component prop types and nesting rules:', error);
  }
  return fragmentCheckRules({ vocabulary, mdxComponents, discovered });
}

/**
 * Local writes are published immediately. Only the routed site's render module can authorize a component, checked with
 * the prop types and nesting rules the editor's save check uses.
 */
async function validateDocumentMdx(mdx: string, site: string): Promise<string | undefined> {
  // Plain Markdown needs no component lookup.
  const plain = checkDocumentMdx(mdx, undefined);
  if (!plain || site !== spaConfig.contentSite) return plain?.message;
  let rules: Partial<FragmentCheckRules> = {};
  try {
    // Only a running Astro site supplies this virtual module, not standalone API consumers.
    const { loadFragmentComponents } = await import('virtual:conloca-fragment-components');
    const { fragmentComponents } = await loadFragmentComponents();
    if (fragmentComponents === undefined) rules = { names: new Set() };
    else if (isFragmentVocabulary(fragmentComponents)) rules = await editorCheckRules(fragmentComponents);
  } catch (error) {
    console.warn('[Conloca] Cannot load the document component list:', error);
  }
  return checkDocumentMdx(mdx, rules.names, rules.specs, rules.disallow)?.message;
}

let contentApiProvider:
  | { configurationKey: string; get: ReturnType<typeof FileSystemContentAPI.createProvider> }
  | undefined;

/**
 * Handle Content API requests - delegates to Hono router
 */
async function handleContentApi(request: Request, cfResult: CFAccessResult): Promise<Response> {
  // Vite fixes these options for a dev server; direct handlers still capture one request's configuration.
  const contentOptions = {
    contentRoot: import.meta.env.CONLOCA_CONTENT_ROOT || './content',
    canvasDir: import.meta.env.CONLOCA_CANVAS_DIR || './canvas',
    ...localesFromEnv(),
    mdxPagesSite: spaConfig.contentSite,
    validateDocumentMdx,
  };
  const configurationKey = JSON.stringify(contentOptions);
  if (!contentApiProvider || contentApiProvider.configurationKey !== configurationKey) {
    contentApiProvider = { configurationKey, get: FileSystemContentAPI.createProvider(contentOptions) };
  }
  const contentApi = await contentApiProvider.get();

  // Create the Hono router with assets and content root for git operations
  const assetsPath = import.meta.env.CONLOCA_ASSETS_PATH || '';
  const app = createContentAPIRouter(contentApi, {
    // The editor stores image links under assetRefBase, so the usage lookup must search for that.
    ...(assetsPath && { assetsPath, assetRefBase: spaConfig.assetRefBase }),
    contentRoot: contentOptions.contentRoot,
  });

  // Extract the path after the API base
  const url = new URL(request.url);
  // Find where /api/ appears in the pathname, past a site base that may hold one of its own
  const apiIndex = url.pathname.indexOf('/api/', spaConfig.basename?.length);
  if (apiIndex === -1) {
    return new Response('Invalid API path', { status: 400 });
  }
  const basePath = url.pathname.substring(0, apiIndex + 4); // Include '/api'
  // No API path ends in the slash that a site with `trailingSlash: 'always'` needs.
  const path = url.pathname.substring(basePath.length).replace(/\/$/, '') || '/';

  // Pass user to Hono via headers for downstream use (needed for git commit attribution)
  const headers = new Headers(request.headers);
  if (cfResult.user) {
    if (cfResult.user.email) {
      headers.set('X-CF-User-Email', cfResult.user.email);
    }
    if (cfResult.user.sub) {
      headers.set('X-CF-User-Sub', cfResult.user.sub);
    }
  }

  // Create a new request with the correct path for Hono
  // Note: duplex option is required for Node.js fetch when sending a body
  // but not in the TypeScript RequestInit type
  const honoRequest = new Request(new URL(path + url.search, 'http://localhost').href, {
    method: request.method,
    headers,
    body: request.body,
    ...(request.body && { duplex: 'half' }),
  });

  // Let Hono handle the request
  const response = await app.fetch(honoRequest);

  // Return the Hono response
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
