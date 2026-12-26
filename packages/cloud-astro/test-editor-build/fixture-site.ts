import { type SpawnSyncReturns, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This package's folder; its `node_modules` holds Astro. */
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Where fixture sites are built: the repository's own git-ignored `tmp/`. Never a folder in the package: packing copies
 * the package while the build lanes run, and fails on a folder that is deleted under it.
 */
export const SITES_ROOT: string = fileURLToPath(new URL('../../../tmp/astro-build-tests', import.meta.url));

/** A test that runs a real Astro build. */
export const BUILD_TIMEOUT = 180_000;

/** A real Astro build takes seconds to minutes; a hung one fails the test instead of the whole lane. */
const SPAWN_TIMEOUT_MS = BUILD_TIMEOUT - 10_000;

/** A valid 1×1 PNG. */
export const PNG_1X1: Uint8Array = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
);

export type FixtureAdapter = 'vercel' | 'netlify' | 'node' | 'cloudflare';

export interface FixtureSiteOptions {
  /** The adapter; it builds with `output: 'server'` unless `output` says otherwise. */
  adapter?: FixtureAdapter;
  /** The adapter call's argument, e.g. `{ isr: true }`. */
  adapterOptions?: string;
  /** Astro's `output` beside an adapter. */
  output?: 'static' | 'server';
  /** Leaves `site` out of the config. */
  withoutSite?: boolean;
  /** Lines added to the `defineConfig` object, e.g. `i18n: {...},`. */
  extraConfig?: string[];
  /** Extra `conlocaCMS({...})` properties, e.g. `routing: {...}`. */
  cmsOptions?: string;
  /** Leaves conlocaCloud() out of the config. */
  withoutIntegration?: boolean;
  /** Astro's `base`, as written in the config. */
  base?: string;
  /** Astro's `trailingSlash`. */
  trailingSlash?: 'never';
  /** Files added to, or replacing, the base fixture's, by path relative to the site. */
  extraFiles?: Record<string, string | Uint8Array>;
  /** The argument written into `conlocaCloud(...)`, e.g. `{ previewBuild: {} }`; none by default. */
  integrationOptions?: string;
  /** Integration expressions written ahead of conlocaCloud() in `integrations`. */
  extraIntegrations?: string[];
  /** Astro's `redirects`. */
  redirects?: Record<string, string>;
  /** Astro's `image.service`: `passthrough` copies images as they are, so the build needs no sharp. */
  imageService?: 'passthrough';
}

/** Each adapter's import and the argument its call takes by default. */
const ADAPTERS = {
  vercel: { module: '@astrojs/vercel', options: '' },
  netlify: { module: '@astrojs/netlify', options: '' },
  node: { module: '@astrojs/node', options: "{ mode: 'standalone' }" },
  // The Cloudflare prerenderer's inspector takes port 9229 otherwise, so two builds at once (any lanes) fail.
  cloudflare: { module: '@astrojs/cloudflare', options: '{ inspectorPort: false }' },
} satisfies Record<FixtureAdapter, { module: string; options: string }>;

/** A font file's bytes: larger than Vite's 4 KiB inline limit, so it stays a file, as a real font does. */
function fontBytes(label: string): string {
  return `wOF2${`${label} `.repeat(1024)}`;
}

/** The base site: one component with a font in its CSS, site styles naming a font and a public image, one page. */
function baseFiles() {
  return {
    'content/sites.json': '{"sites":{"default":{"locales":["en"],"defaultLocale":"en"}},"globalLocales":["en"]}\n',
    // conlocaCMS() refuses to start without its collections.
    'src/content.config.ts': [
      "import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';",
      '',
      'export const collections = { pages: conlocaPages(), ...conlocaFragments() };',
      '',
    ].join('\n'),
    'src/puck.config.tsx': "import { Hero } from './components/Hero';\n\nexport default { components: { Hero } };\n",
    'src/components/Hero.tsx': [
      "import styles from './hero.module.css';",
      '',
      'export const Hero = {',
      '  fields: {},',
      // `text` lets a preview test's draft change what the page shows; published fixtures set none.
      "  render: ({ text }: { text?: string }) => <section className={styles.hero}>{text ?? 'Hero'}</section>,",
      '};',
      '',
    ].join('\n'),
    'src/components/hero.module.css': [
      '.hero { font-family: Display, sans-serif; }',
      '@font-face { font-family: Display; src: url(./fonts/display.woff2) format("woff2"); }',
      '',
    ].join('\n'),
    'src/components/fonts/display.woff2': fontBytes('display'),
    'src/styles/fonts/body.woff2': fontBytes('body'),
    'src/styles/site.css': [
      '@font-face { font-family: Body; src: url(./fonts/body.woff2); }',
      '.band { background: url(/images/band.svg); }',
      '',
    ].join('\n'),
    'public/images/band.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>\n',
    // The content wrapper heuristic looks inside <main>.
    'src/pages/about.astro': [
      '---',
      "import '../styles/page.css';",
      '---',
      '<html lang="en">',
      '  <head><meta charset="utf-8" /><title>About</title></head>',
      '  <body><main><div class="mdx-content"><p>About</p></div></main></body>',
      '</html>',
      '',
    ].join('\n'),
    'src/styles/page.css': '.mdx-content { background: url(/images/band.svg); }\n',
  };
}

/**
 * The site's manifest lists the packages its config imports, none installed
 * here: Astro compiles the integrations a site depends on instead of loading
 * them as they are, and `@astrojs/react`'s renderer only works compiled.
 */
function packageJson(options: FixtureSiteOptions): string {
  const imported = [
    '@astrojs/react',
    '@astrojs/sitemap',
    '@conloca/astro-cms',
    'astro',
    ...(options.adapter === undefined ? [] : [ADAPTERS[options.adapter].module]),
  ];
  const dependencies = Object.fromEntries(imported.map((name) => [name, '*']));
  return `${JSON.stringify({ name: 'editor-build-fixture', private: true, type: 'module', dependencies })}\n`;
}

function astroConfig(options: FixtureSiteOptions): string {
  const adapter = options.adapter === undefined ? undefined : ADAPTERS[options.adapter];
  const cms = [
    "contentRoot: './content'",
    "puckConfigPath: './src/puck.config.tsx'",
    "siteStyles: './src/styles/site.css'",
    ...(options.cmsOptions === undefined ? [] : [options.cmsOptions]),
  ].join(', ');
  return [
    "import react from '@astrojs/react';",
    "import sitemap from '@astrojs/sitemap';",
    "import { conlocaCMS } from '@conloca/astro-cms/node';",
    `import { defineConfig${options.imageService === undefined ? '' : ', passthroughImageService'} } from 'astro/config';`,
    ...(options.withoutIntegration ? [] : ["import { conlocaCloud } from '@conloca/cloud-astro';"]),
    ...(options.adapter === undefined ? [] : [`import ${options.adapter} from '${ADAPTERS[options.adapter].module}';`]),
    '',
    'export default defineConfig({',
    ...(options.withoutSite ? [] : ["  site: 'https://fixture.example',"]),
    ...(options.base === undefined ? [] : [`  base: ${JSON.stringify(options.base)},`]),
    ...(options.trailingSlash === undefined ? [] : [`  trailingSlash: ${JSON.stringify(options.trailingSlash)},`]),
    ...(options.redirects === undefined ? [] : [`  redirects: ${JSON.stringify(options.redirects)},`]),
    ...(options.imageService === undefined ? [] : ['  image: { service: passthroughImageService() },']),
    ...(adapter
      ? [
          `  output: '${options.output ?? 'server'}',`,
          `  adapter: ${options.adapter}(${options.adapterOptions ?? adapter.options}),`,
        ]
      : []),
    ...(options.extraConfig ?? []).map((line) => `  ${line}`),
    '  integrations: [',
    '    react(),',
    '    sitemap(),',
    `    conlocaCMS({ ${cms} }),`,
    ...(options.extraIntegrations ?? []).map((integration) => `    ${integration},`),
    ...(options.withoutIntegration ? [] : [`    conlocaCloud(${options.integrationOptions ?? ''}),`]),
    '  ],',
    '});',
    '',
  ].join('\n');
}

/** The sites this test process created, so a finished test file can remove them. */
const sites = new Set<string>();

/**
 * Links every package this one has installed, and this package itself, into the `node_modules` beside the sites. One
 * link per package: the Vercel and Netlify bundlers resolve a relative link by the path they reached it on, so through
 * a link to the whole folder they look for the workspace packages in the wrong place.
 */
async function linkPackages(): Promise<void> {
  const installed = join(PACKAGE_ROOT, 'node_modules');
  // `.bin` holds the `astro` a site's preview build starts; any other dot entry is a cache.
  const entries = (await readdir(installed)).filter((entry) => !entry.startsWith('.') || entry === '.bin');
  const names = await Promise.all(
    entries.map(async (entry) =>
      entry.startsWith('@') ? (await readdir(join(installed, entry))).map((name) => `${entry}/${name}`) : [entry],
    ),
  );
  const targets = new Map(names.flat().map((name) => [name, join(installed, name)]));
  targets.set('@conloca/cloud-astro', PACKAGE_ROOT);
  await Promise.all(
    [...targets].map(async ([name, target]) => {
      const path = join(SITES_ROOT, 'node_modules', name);
      await mkdir(dirname(path), { recursive: true });
      // The build lanes run in parallel processes: whichever links a package first, the others find it there.
      await symlink(target, path).catch((error: unknown) => {
        if (!existsSync(path)) throw error;
      });
    }),
  );
}

/**
 * Writes a fresh site under {@link SITES_ROOT}, with no `node_modules` of its own: Astro and the integrations resolve
 * from the folder above, as in a workspace whose dependencies are hoisted. So does this package, which the site config,
 * the routes the preview build injects and the dispatcher import by name. A test file that creates sites removes them
 * with {@link removeFixtureSites} when done.
 */
export async function createFixtureSite(name: string, options: FixtureSiteOptions = {}): Promise<string> {
  const site = join(SITES_ROOT, name);
  sites.add(site);
  await rm(site, { recursive: true, force: true });
  const files = {
    ...baseFiles(),
    'package.json': packageJson(options),
    'astro.config.mjs': astroConfig(options),
    ...options.extraFiles,
  };
  await Promise.all(
    Object.entries(files).map(async ([path, content]) => {
      const target = join(site, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }),
  );
  await linkPackages();
  return site;
}

/**
 * Removes every site this test process created, so finished runs do not pile up built sites there. Bun tells an
 * `afterAll` hook nothing about failed tests, so the site of a failed test goes too.
 */
export async function removeFixtureSites(): Promise<void> {
  await Promise.all([...sites].map((site) => rm(site, { recursive: true, force: true })));
  sites.clear();
}

/** An environment holding no key and no deploy setting: only what a process needs, and the branch. */
function bareEnv(env: Record<string, string>) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    GITHUB_REF_NAME: 'main',
    ...env,
  };
}

function runNode(cwd: string, args: readonly string[], env: Record<string, string>): SpawnSyncReturns<string> {
  return spawnSync('node', [...args], {
    cwd,
    env: bareEnv(env),
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Runs the site's own `astro build` into its `dist/`. */
export function runAstroBuild(cwd: string, env: Record<string, string> = {}): SpawnSyncReturns<string> {
  const astroPackage = createRequire(join(cwd, 'package.json')).resolve('astro/package.json');
  const astroManifest: { bin: { astro: string } } = JSON.parse(readFileSync(astroPackage, 'utf8'));
  const { bin } = astroManifest;
  return runNode(cwd, [join(dirname(astroPackage), bin.astro), 'build'], env);
}

/** Runs the wrangler this package develops with, in the site; the fixture's config sets `send_metrics: false`. */
export function runWrangler(
  cwd: string,
  args: readonly string[],
  env: Record<string, string> = {},
): SpawnSyncReturns<string> {
  const manifest = createRequire(join(cwd, 'package.json')).resolve('wrangler/package.json');
  const { bin }: { bin: { wrangler: string } } = JSON.parse(readFileSync(manifest, 'utf8'));
  return runNode(cwd, [join(dirname(manifest), bin.wrangler), ...args], env);
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A server chunk that carries Astro's serialized build manifest. */
const MANIFEST_CHUNK = /(?:^|\/)chunks\/entrypoints_[^/]*\.mjs$/;

/**
 * The bytes a snapshot hashes. Astro lists the manifest's `assets` in the order its build steps finish, which varies
 * between identical builds; sorting that one list keeps the chunk comparable, and an asset added or removed still
 * changes the hash.
 */
function comparableBytes(path: string, bytes: Buffer): Uint8Array | string {
  if (!MANIFEST_CHUNK.test(path)) return bytes;
  return bytes.toString('utf8').replace(/"assets":(\[[^\]]*\])/, (_, list: string) => {
    const assets: string[] = JSON.parse(list);
    // oxlint-disable-next-line unicorn/no-array-sort -- the target lib predates toSorted; `assets` is a fresh array.
    return `"assets":${JSON.stringify(assets.sort())}`;
  });
}

/**
 * Every file and folder under `dir` by relative path: a file with the sha-256
 * of its bytes (see `comparableBytes`), a folder as `folder`, anything else as `other`. A path for
 * which `skip` returns true is left out with everything below it.
 */
export async function snapshotTree(dir: string, skip: (path: string) => boolean): Promise<Map<string, string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const kept = entries
    .map((entry) => ({ entry, path: relative(dir, join(entry.parentPath, entry.name)) }))
    .filter(({ path }) => !path.split('/').some((_, index, parts) => skip(parts.slice(0, index + 1).join('/'))));
  const states = await Promise.all(
    kept.map(async ({ entry, path }) => {
      if (entry.isFile()) return sha256(comparableBytes(path, await readFile(join(dir, path))));
      return entry.isDirectory() ? 'folder' : 'other';
    }),
  );
  return new Map(kept.map(({ path }, index) => [path, states[index]]));
}
