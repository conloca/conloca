import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import {
  createFixtureSite,
  type FixtureAdapter,
  type FixtureSiteOptions,
  PNG_1X1,
} from '../test-editor-build/fixture-site.js';
import { MEDIA_HERO } from './fake-conloca.js';

export type Adapter = FixtureAdapter;

/** Every adapter's shapes, then the single-adapter fixtures the brief names `<adapter>-<shape>`. */
export const SHAPES = ['static', 'static-base', 'server', 'server-i18n', 'hybrid'] as const;
export type Shape =
  | (typeof SHAPES)[number]
  | 'static-404'
  | 'isr'
  | 'isr-excluded'
  | 'edge'
  | 'static-cache'
  | 'static-routed'
  | 'nosite';

/** Whether a shape renders the site's own pages on demand (it has an SSR function without preview). */
export const isServerShape = (shape: Shape): boolean =>
  shape === 'server' || shape === 'server-i18n' || shape === 'isr' || shape === 'isr-excluded' || shape === 'edge';

/** A CMS page's `.vxjson`, id `vx-<title in lower case>`, holding one Hero. */
export const cmsPage = (title: string) =>
  `${JSON.stringify({
    created: '2026-04-20T00:00:00.000Z',
    id: `vx-${title.toLowerCase()}`,
    meta: { title },
    modified: '2026-04-20T00:00:00.000Z',
    type: 'puck',
    content: { puckData: { content: [{ type: 'Hero', props: { id: `Hero-${title}` } }], root: {}, zones: {} } },
  })}\n`;

const IMAGE_PAGE = (prerender: boolean) =>
  [
    '---',
    "import { Image } from 'astro:assets';",
    "import dot from '../assets/dot.png';",
    `export const prerender = ${prerender};`,
    '---',
    '<html><body><Image src={dot} alt="" /></body></html>',
    '',
  ].join('\n');

const STATIC_PATHS_PAGE = [
  '---',
  'export const prerender = true;',
  "export function getStaticPaths() { return [{ params: { slug: 'hello' }, props: { title: 'Hello' } }]; }",
  'const { title } = Astro.props;',
  '---',
  '<html><body><h1>{title}</h1></body></html>',
  '',
].join('\n');

/**
 * The CMS pages' layout: a local `<Image>` (rendered on demand only in a draft) and what the render saw, in `data-*`
 * attributes no link rewrite touches. Under i18n it adds the language switcher a site derives from `Astro.url`.
 */
export const LAYOUT = (i18n: boolean) =>
  [
    '---',
    "import { Image } from 'astro:assets';",
    ...(i18n ? ["import { getRelativeLocaleUrl } from 'astro:i18n';"] : []),
    "import dot from '../assets/dot.png';",
    ...(i18n
      ? [
          "const page = Astro.url.pathname.replace(/^\\/(?:en|fr|bg)(?=\\/)/u, '');",
          "const switcher = getRelativeLocaleUrl(Astro.currentLocale ?? 'en', page);",
        ]
      : ['const switcher = undefined;']),
    '---',
    '<html data-pathname={Astro.url.pathname} data-locale={Astro.currentLocale} data-switcher={switcher} data-origin={Astro.originPathname}>',
    '<head><title>{Astro.props.title}</title></head>',
    '<body><Image src={dot} alt="" /><slot /></body>',
    '</html>',
    '',
  ].join('\n');

const ON_DEMAND_CATCH_ALL = [
  '---',
  'export const prerender = false;',
  '---',
  '<html><body><h1>{Astro.params.slug}</h1></body></html>',
  '',
].join('\n');

/** Cloudflare routing a d8 static site needs (the D3 shape without `/_image`, which moved under the prefix). */
const ROUTED_WRANGLER = `${JSON.stringify(
  {
    name: 'fixture',
    send_metrics: false,
    compatibility_date: '2026-03-15',
    compatibility_flags: ['nodejs_compat'],
    assets: {
      not_found_handling: '404-page',
      run_worker_first: ['/_conloca/preview', '/_conloca/preview/*', '/_server-islands/*'],
    },
  },
  null,
  2,
)}\n`;

/** What a fragment using the site's `Callout` renders: the component's own markup. */
export const CALLOUT_MARKUP = '<aside class="callout">Read this first</aside>';
/** The fragment's `## Why` through the site's `h2` override. */
export const WHY_MARKUP = '<h2 id="why" class="fragment-heading">Why</h2>';
/** The site's stateful `Badge`, rendered with its initial state from JSON-literal props. */
export const BADGE_MARKUP = '<span class="badge">5 new</span>';

/**
 * A site whose fragment uses its own `Callout`: the render module `fragmentComponentsPath` names, the fragment, and the
 * CMS page `/fragment/` that places it.
 */
export const FRAGMENT_SITE = {
  cmsOptions: "fragmentComponentsPath: './src/fragment-components.tsx'",
  files: {
    'src/content.config.ts': [
      "import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';",
      '',
      "export const collections = { pages: conlocaPages(), ...conlocaFragments('general') };",
      '',
    ].join('\n'),
    'src/islands/Counter.tsx': [
      "import { withHydration } from '@conloca/astro-cms/hydration';",
      "import { useState } from 'react';",
      '',
      'const CounterView = ({ start, children }: { start: number; children?: unknown }) => {',
      '  const [count, setCount] = useState(start);',
      '  return (',
      '    <div className="counter">',
      '      {children as never}',
      '      <button type="button" aria-label="counter-chunk" onClick={() => setCount(count + 1)}>{count}</button>',
      '    </div>',
      '  );',
      '};',
      '',
      "export const Counter = withHydration(CounterView, 'load');",
      '',
    ].join('\n'),
    'src/islands/Ticker.tsx': [
      "import { withHydration } from '@conloca/astro-cms/hydration';",
      '',
      'export const Ticker = withHydration(() => <output aria-label="ticker-chunk">0</output>, \'idle\');',
      '',
    ].join('\n'),
    'src/fragment-components.tsx': [
      "import { defineFragmentComponents } from '@conloca/mdx/render';",
      "import { useState } from 'react';",
      "import { Counter } from './islands/Counter';",
      "import { Ticker } from './islands/Ticker';",
      '',
      'const Badge = ({ start, labels }: { start: number; labels: string[] }) => {',
      '  const [count] = useState(start);',
      '  return <span className="badge">{count} {labels[0]}</span>;',
      '};',
      '',
      'export const fragmentComponents = defineFragmentComponents({',
      '  components: { Callout: ({ children }: { children?: unknown }) => <aside className="callout">{children as never}</aside>, Badge, Counter, Ticker },',
      '  elements: { h2: (props: object) => <h2 {...props} className="fragment-heading" /> },',
      '});',
      '',
    ].join('\n'),
    'content/fragments/general/callout.en.mdx': [
      '---',
      'title: Callout',
      'id: vx-c4llout1',
      "created: '2026-04-20T00:00:00.000Z'",
      "modified: '2026-04-20T00:00:00.000Z'",
      '---',
      '',
      '<Callout>Read this first</Callout>',
      '',
      '## Why',
      '',
      '<Badge start={5} labels={["new"]} />',
      '',
    ].join('\n'),
    'content/default/pages/fragment.en.vxjson': `${JSON.stringify({
      created: '2026-04-20T00:00:00.000Z',
      id: 'vx-fragment',
      meta: { title: 'Fragment' },
      modified: '2026-04-20T00:00:00.000Z',
      type: 'puck',
      content: {
        puckData: {
          content: [{ type: 'Fragment_vx-c4llout1', props: { id: 'Fragment-callout', contentId: 'vx-c4llout1' } }],
          root: {},
          zones: {},
        },
      },
    })}\n`,
    'content/fragments/general/island.en.mdx': [
      '---',
      'title: Island',
      'id: vx-1sland01',
      "created: '2026-04-20T00:00:00.000Z'",
      "modified: '2026-04-20T00:00:00.000Z'",
      '---',
      '',
      '<Counter start={2}>\n\nCount **this**\n\n</Counter>',
      '',
    ].join('\n'),
    'content/default/pages/island.en.vxjson': `${JSON.stringify({
      created: '2026-04-20T00:00:00.000Z',
      id: 'vx-island',
      meta: { title: 'Island' },
      modified: '2026-04-20T00:00:00.000Z',
      type: 'puck',
      content: {
        puckData: {
          content: [{ type: 'Fragment_vx-1sland01', props: { id: 'Fragment-island', contentId: 'vx-1sland01' } }],
          root: {},
          zones: {},
        },
      },
    })}\n`,
  },
};

/** What the build says of a hydrated fragment component it cannot map to a module. */
export const UNMAPPED_ISLAND_ERROR =
  'Fragment component <Inline> is wrapped in withHydration(), but the build found no module for it.';

/**
 * A site whose render module defines its hydrated `Inline` itself, and whose CMS pages render on demand: the build finds
 * no module to give `Inline` a chunk, and no prerendered page reveals that, so only the build's own check refuses it.
 */
export const UNMAPPED_ISLAND_SITE = {
  cmsOptions: FRAGMENT_SITE.cmsOptions,
  routing:
    "{ routes: { pages: { pattern: '/[...slug]', collection: 'pages', layout: './src/layouts/Layout.astro', prerender: false } } }",
  files: {
    'src/content.config.ts': FRAGMENT_SITE.files['src/content.config.ts'],
    'src/fragment-components.tsx': [
      "import { withHydration } from '@conloca/astro-cms/hydration';",
      "import { defineFragmentComponents } from '@conloca/mdx/render';",
      '',
      "const Inline = withHydration(() => <output>inline</output>, 'load');",
      '',
      'export const fragmentComponents = defineFragmentComponents({ components: { Inline } });',
      '',
    ].join('\n'),
    'content/fragments/general/inline.en.mdx': [
      '---',
      'title: Inline',
      'id: vx-1nline01',
      "created: '2026-04-20T00:00:00.000Z'",
      "modified: '2026-04-20T00:00:00.000Z'",
      '---',
      '',
      '<Inline />',
      '',
    ].join('\n'),
  },
};

/**
 * A site with a framed route `blog` (`/articles/...`) and the frameless route `pages`; with `framed` false no route
 * declares a frame. `/articles/a` places the `Callout` fragment, `/articles/empty` has no blocks.
 */
export const framedSite = (framed: boolean) => ({
  cmsOptions: FRAGMENT_SITE.cmsOptions,
  routing: [
    '{ routes: {',
    `  blog: { pattern: '/articles/[...slug]', collection: 'blog', layout: './src/layouts/Layout.astro'${
      framed ? ", editorFrame: './src/cms/blog-frame.tsx'" : ''
    } },`,
    "  pages: { pattern: '/[...slug]', collection: 'pages', layout: './src/layouts/Layout.astro' },",
    '} }',
  ].join(' '),
  files: {
    ...FRAGMENT_SITE.files,
    'src/content.config.ts': [
      "import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';",
      '',
      'export const collections = {',
      "  pages: conlocaPages(), blog: conlocaPages({ collection: 'blog' }), ...conlocaFragments('general'),",
      '};',
      '',
    ].join('\n'),
    'src/cms/blog-frame.tsx':
      'export default ({ children }: { children?: unknown }) => <div className="page-shell">{children as never}</div>;\n',
    'content/default/blog/articles/a.en.vxjson': FRAGMENT_SITE.files[
      'content/default/pages/fragment.en.vxjson'
    ].replace('vx-fragment', 'vx-article'),
    'content/default/blog/articles/empty.en.vxjson': `${JSON.stringify({
      created: '2026-04-20T00:00:00.000Z',
      id: 'vx-empty',
      meta: { title: 'Empty' },
      modified: '2026-04-20T00:00:00.000Z',
      type: 'puck',
      content: { puckData: {} },
    })}\n`,
  },
});

/** The adapter call's argument a shape names; the adapter's default otherwise. */
const ADAPTER_OPTIONS = new Map<Shape, string>([
  ['isr', '{ isr: true }'],
  ['isr-excluded', '{ isr: { exclude: [/^\\/_conloca\\/preview(\\/.*)?$/] } }'],
  ['edge', "{ middlewareMode: 'edge' }"],
  ['static-cache', '{ cacheOnDemandPages: true }'],
]);

const SHAPE_ROUTING =
  "{ routes: { pages: { pattern: '/[...slug]', collection: 'pages', layout: './src/layouts/Layout.astro' } } }";

function shapeOptions(adapter: Adapter, shape: Shape): FixtureSiteOptions {
  const server = isServerShape(shape);
  const files: NonNullable<FixtureSiteOptions['extraFiles']> = {
    'content/default/pages/index.en.vxjson': cmsPage('Home'),
    'content/default/pages/about.en.vxjson': cmsPage('About'),
    'src/layouts/Layout.astro': LAYOUT(shape === 'server-i18n'),
    'src/components/Hero.tsx': MEDIA_HERO,
    'src/assets/dot.png': PNG_1X1,
    'src/pages/contact.astro': IMAGE_PAGE(true),
    'src/pages/blog/[slug].astro': STATIC_PATHS_PAGE,
  };
  if (server) {
    files['src/pages/api/hello.ts'] =
      "export const prerender = false;\nexport const GET = () => new Response('hello');\n";
    // Under a folder: at the root it would collide with the CMS route's own `/[...slug]`.
    files['src/pages/items/[...slug].astro'] = ON_DEMAND_CATCH_ALL;
  }
  if (shape === 'hybrid') files['src/pages/live.astro'] = IMAGE_PAGE(false);
  if (shape === 'static-404') files['src/pages/404.astro'] = '<h1>Not found</h1>\n';
  if (shape === 'static-routed') files['wrangler.jsonc'] = ROUTED_WRANGLER;
  // The one remote host the image endpoint may answer: the fake Conloca serves an image there.
  const extraConfig: string[] = ["image: { domains: ['127.0.0.1'] },"];
  // As `conloca connect` writes it: the Node server takes its address from the request only for a listed domain.
  if (adapter === 'node') extraConfig.push("security: { allowedDomains: [{ hostname: '127.0.0.1' }] },");
  if (shape === 'server-i18n') {
    files['content/sites.json'] =
      '{"sites":{"default":{"locales":["en","fr","bg"],"defaultLocale":"en"}},"globalLocales":["en","fr","bg"]}\n';
    // A page under a locale's folder: the branch `n` has the slug `bg`, which is also a locale.
    files['content/default/pages/fr/about.en.vxjson'] = cmsPage('Apropos');
    extraConfig.push("i18n: { locales: ['en', 'fr', 'bg'], defaultLocale: 'en' },");
  }
  const adapterOptions = ADAPTER_OPTIONS.get(shape);
  return {
    adapter,
    output: server ? 'server' : 'static',
    ...(adapterOptions === undefined ? {} : { adapterOptions }),
    ...(shape === 'static-base' ? { base: '/docs' } : {}),
    ...(shape === 'nosite' ? { withoutSite: true } : {}),
    extraConfig,
    cmsOptions: `routing: ${SHAPE_ROUTING}`,
    extraFiles: files,
  };
}

export interface BuiltFixture {
  dir: string;
  ms: number;
  /** The build's stdout and stderr, for its warnings. */
  log: string;
}

/** Runs the site's own `astro build` without blocking, so builds can overlap; `env` adds deploy settings. */
function astroBuild(cwd: string, env: Record<string, string>): Promise<{ status: number | null; log: string }> {
  const astroPackage = createRequire(join(cwd, 'package.json')).resolve('astro/package.json');
  const { bin }: { bin: { astro: string } } = JSON.parse(readFileSync(astroPackage, 'utf8'));
  return new Promise((resolve, reject) => {
    const child = spawn('node', [join(dirname(astroPackage), bin.astro), 'build'], {
      cwd,
      // No key and no deploy setting unless named: only what a process needs, and the branch.
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
        GITHUB_REF_NAME: 'main',
        ...env,
      },
    });
    let log = '';
    child.stdout.on('data', (chunk) => (log += chunk));
    child.stderr.on('data', (chunk) => (log += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, log }));
  });
}

/**
 * Writes and builds the site `d8-<adapter>-<shape>-<preview|plain><copy>`, with preview (d8) on or off; `copy` names a
 * second build of the same fixture, `env` the deploy settings it builds with (e.g. `VERCEL_ENV`), `endpoint` the
 * Conloca it calls, `files` extra site files and `beforeBuild` what runs in the written site before its build. Throws
 * when the build fails.
 */
export async function buildFixture(
  adapter: Adapter,
  shape: Shape,
  {
    preview,
    copy = '',
    env = {},
    endpoint,
    files = {},
    cmsOptions,
    routing,
    beforeBuild,
  }: {
    preview: boolean;
    copy?: string;
    env?: Record<string, string>;
    endpoint?: string;
    files?: Record<string, string | Uint8Array>;
    /** `conlocaCMS({...})` properties added to the shape's. */
    cmsOptions?: string;
    /** The `routing` value written in place of the shape's. */
    routing?: string;
    beforeBuild?: (dir: string) => Promise<void>;
  },
): Promise<BuiltFixture> {
  const name = `d8-${adapter}-${shape}-${preview ? 'preview' : 'plain'}${copy}`;
  const options = shapeOptions(adapter, shape);
  const shapeCmsOptions = routing === undefined ? options.cmsOptions : `routing: ${routing}`;
  const dir = await createFixtureSite(name, {
    ...options,
    extraFiles: { ...options.extraFiles, ...files },
    cmsOptions: cmsOptions === undefined ? shapeCmsOptions : `${shapeCmsOptions}, ${cmsOptions}`,
    integrationOptions: `{ repoUri: 'acme/fixture'${preview ? ', previewBuild: {}' : ''}${
      endpoint === undefined ? '' : `, endpoint: ${JSON.stringify(endpoint)}`
    } }`,
  });
  // The base fixture's own about page: here `/about` is a CMS page.
  await rm(join(dir, 'src/pages/about.astro'));
  await beforeBuild?.(dir);
  const start = performance.now();
  const { status, log } = await astroBuild(dir, env);
  const ms = Math.round(performance.now() - start);
  if (status !== 0) throw new Error(`${name}: astro build exited ${status}\n${log}`);
  return { dir, ms, log };
}
