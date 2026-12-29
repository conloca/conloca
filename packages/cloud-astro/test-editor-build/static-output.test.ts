import { afterAll, describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { ConlocaCMSOptions } from '@conloca/astro-cms/node';
import { isEditorPageInfo } from '@conloca/content-api/editor-host';
import { DomUtils, parseDocument } from 'htmlparser2';
import { CALLOUT_MARKUP, framedSite } from '../test-preview-hosts/fixtures.js';
import {
  BUILD_TIMEOUT,
  createFixtureSite,
  type FixtureSiteOptions,
  removeFixtureSites,
  runAstroBuild,
  SITES_ROOT,
  snapshotTree,
} from './fixture-site.js';

/** `prerendered`: the pages the build prerenders; an adapter builds with `output: 'server'`, so none. */
const CASES: readonly {
  name: string;
  client: string;
  base: string;
  prerendered: number;
  options?: FixtureSiteOptions;
}[] = [
  { name: 'static', client: 'dist', base: '/', prerendered: 1 },
  {
    name: 'static-base',
    client: 'dist',
    base: '/docs/',
    prerendered: 1,
    options: { base: '/docs', trailingSlash: 'never' },
  },
  { name: 'cloudflare', client: 'dist/client', base: '/', prerendered: 0, options: { adapter: 'cloudflare' } },
];

const UI_PREFIX = 'https://app.conloca.com/host/v1/';

/**
 * Astro draws a fresh server-islands key for every server build and writes it into
 * `dist/server/chunks/entrypoints_*.mjs`; a fixed `ASTRO_KEY` keeps that file comparable instead of excluded.
 */
const ASTRO_KEY = Buffer.alloc(32, 1).toString('base64');

/** Every path added, removed or changed between two snapshots, as `<path>: <before> -> <after>`. */
function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const paths = [...new Set([...before.keys(), ...after.keys()])];
  paths.sort();
  return paths
    .filter((path) => before.get(path) !== after.get(path))
    .map((path) => `${path}: ${before.get(path) ?? 'none'} -> ${after.get(path) ?? 'none'}`);
}

/** Builds a fresh site and snapshots its folder, `node_modules` left out. */
async function buildAndSnapshot(name: string, options: FixtureSiteOptions): Promise<Map<string, string>> {
  const site = await createFixtureSite(name, options);
  const result = runAstroBuild(site, { ASTRO_KEY });
  expect(result.status, result.stderr).toBe(0);
  return snapshotTree(site, (path) => path === 'node_modules');
}

afterAll(removeFixtureSites, BUILD_TIMEOUT);

describe('published fragment looks', () => {
  const route = 'Journal "A" & <guides>';
  const looks = { Blog: '/fragment/', Docs: '/articles/a/' };
  const marker = 'data-conloca-page-root';
  const routeName = 'data-conloca-page-route';

  async function publish(name: string, preview: ConlocaCMSOptions['fragmentPreviewRoute'], layout: boolean) {
    const site = framedSite(true);
    const shell = layout ? { layout: './src/layouts/Layout.astro' } : {};
    const routing = {
      routes: {
        articles: { pattern: '/articles/[...slug]', collection: 'blog', ...shell },
        [route]: { pattern: '/[...slug]', collection: 'pages', editorFrame: './src/cms/blog-frame.tsx', ...shell },
      },
    };
    const dir = await createFixtureSite(`looks-${name}`, {
      cmsOptions: `${site.cmsOptions}, routing: ${JSON.stringify(routing)}, fragmentPreviewRoute: ${JSON.stringify(preview)}`,
      extraFiles: { ...site.files, 'src/layouts/Layout.astro': '<html><body><main><slot /></main></body></html>' },
    });
    const result = runAstroBuild(dir);
    expect(result.status, result.stderr).toBe(0);
    return {
      framed: await readFile(join(dir, 'dist/fragment/index.html'), 'utf8'),
      plain: await readFile(join(dir, 'dist/articles/a/index.html'), 'utf8'),
    };
  }

  it(
    'injects neither pages nor markers when routing is disabled',
    async () => {
      const site = framedSite(true);
      const dir = await createFixtureSite('looks-disabled', {
        cmsOptions: `${site.cmsOptions}, routing: false, fragmentPreviewRoute: ${JSON.stringify(looks)}`,
        extraFiles: site.files,
      });
      const result = runAstroBuild(dir);
      expect(result.status, result.stderr).toBe(0);
      expect(await readFile(join(dir, 'dist/about/index.html'), 'utf8')).not.toContain(marker);
      expect(await Bun.file(join(dir, 'dist/fragment/index.html')).exists()).toBe(false);
    },
    BUILD_TIMEOUT,
  );

  for (const layout of [true, false]) {
    it(
      `names only the matching frame ${layout ? 'with' : 'without'} a layout`,
      async () => {
        const original = await publish('original', undefined, layout);
        expect(original.framed).toContain('<div data-conloca-page-root="">');
        expect(original.plain).not.toContain(marker);
        const named = await publish('named', looks, layout);
        expect(named.plain).toBe(original.plain);
        const doc = parseDocument(named.framed);
        const roots = DomUtils.findAll((node) => marker in node.attribs, doc.children);
        // The site's own code may match the documented empty value.
        expect(roots.map((node) => node.attribs)).toEqual([{ [marker]: '', [routeName]: route }]);
        const root = roots[0];
        if (!root) throw new Error('Missing page root');
        expect(DomUtils.getInnerHTML(root)).toContain(CALLOUT_MARKUP);
        expect(DomUtils.getParent(root)).toMatchObject({ name: layout ? 'main' : 'body' });
        // Nothing else, including extra elements from the name, may appear on the published page.
        delete root.attribs[routeName];
        expect(DomUtils.getOuterHTML(doc)).toBe(DomUtils.getOuterHTML(parseDocument(original.framed)));
        if (layout) {
          expect(await publish('single', { Blog: looks.Blog }, layout)).toEqual(original);
          expect(await publish('path', looks.Blog, layout)).toEqual(original);
        }
      },
      BUILD_TIMEOUT * 4,
    );
  }
});

describe('conlocaCloud() with no options and no key', () => {
  for (const { name, client, base, prerendered, options = {} } of CASES) {
    it(
      `keeps every byte outside _conloca/editor/ unchanged: ${name}`,
      async () => {
        const first = await buildAndSnapshot(name, { ...options, withoutIntegration: true });
        const second = await buildAndSnapshot(name, { ...options, withoutIntegration: true });
        expect(changes(first, second)).toEqual([]);

        const withPage = await buildAndSnapshot(name, options);
        const editor = `${client}/_conloca/editor`;
        const outside = new Map(
          [...withPage].filter(
            // The `_conloca` folder only holds the editor folder; a file the integration put beside it still shows.
            ([path]) => path !== editor && !path.startsWith(`${editor}/`) && path !== `${client}/_conloca`,
          ),
        );
        first.delete('astro.config.mjs');
        outside.delete('astro.config.mjs');
        expect(changes(first, outside)).toEqual([]);

        const files = [...withPage]
          .filter(([path, state]) => path.startsWith(`${editor}/`) && state !== 'folder')
          .map(([path]) => path.slice(editor.length + 1).replace(/\.[0-9a-f]{16}\./, '.<h>.'));
        const assets = files.filter((file) => file.startsWith('assets/'));
        const named = files.filter((file) => !file.startsWith('assets/'));
        named.sort();
        expect(named).toEqual([
          'component-manifest.<h>.json',
          'conloca.json',
          'index.html',
          'sandbox-frame.html',
          'site.<h>.css',
          'site.<h>.js',
        ]);
        expect(assets.filter((file) => file.endsWith('.woff2'))).toHaveLength(2);

        const site = join(SITES_ROOT, name);
        const html = await readFile(join(site, editor, 'index.html'), 'utf8');
        expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
        const importMap = /<script type="importmap">(.*?)<\/script>/.exec(html)?.[1] ?? '{}';
        const block = /<script type="application\/json" id="conloca-editor-host">(.*?)<\/script>/.exec(html)?.[1];
        const data = JSON.parse(block ?? '{}');
        const urls = [
          ...[...html.matchAll(/\ssrc="([^"]+)"/g)].map((match) => match[1]),
          ...Object.values(JSON.parse(importMap).imports ?? {}).map(String),
          data.site,
          ...data.css,
          ...(data.editorCss === null ? [] : [data.editorCss]),
          data.sandboxFrame,
          data.info,
        ];
        expect(urls.length).toBeGreaterThan(5);
        expect(urls.filter((url) => !url.startsWith(`${base}_conloca/editor/`) && !url.startsWith(UI_PREFIX))).toEqual(
          [],
        );
        const conlocaJson = JSON.parse(await readFile(join(site, editor, 'conloca.json'), 'utf8'));
        expect(isEditorPageInfo(conlocaJson)).toBe(true);
        expect(conlocaJson.prerenderedCount).toBe(prerendered);

        const sitemaps = [...withPage.keys()].filter(
          (path) => path.startsWith(`${client}/`) && /^sitemap.*\.xml$/.test(basename(path)),
        );
        expect(sitemaps.length).toBeGreaterThan(0);
        const listed = await Promise.all(sitemaps.map((path) => readFile(join(site, path), 'utf8')));
        expect(listed.filter((xml) => xml.includes('_conloca'))).toEqual([]);
      },
      BUILD_TIMEOUT * 3,
    );
  }
});
