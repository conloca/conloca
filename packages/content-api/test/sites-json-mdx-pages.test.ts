import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FileSystemContentAPI } from '../src/filesystem-content-api.js';
import { serializeMdxWithFrontmatter } from '../src/mdx-frontmatter.js';
import type { CreateContentInput } from '../src/types.js';
import { assertDefined, getCreatedId } from './test-helpers.js';

/**
 * Two behaviors covered:
 *
 * 1. `mdxPages` declared per-site in sites.json is the canonical home for
 *    mdx-type page configuration — the content-api reads it on
 *    `FileSystemContentAPI.create()` without the caller having to pass
 *    `mdxPagesRoot` as an option.
 *
 * 2. When NO site in sites.json declares `mdxPages` (and no caller-provided
 *    `mdxPagesRoot` either), `.mdx` files live alongside `.vxjson` Puck
 *    pages under `{contentRoot}/{site}/{collection}/`. The parser detects
 *    `type:'mdx'` from the file extension, and the round-trip path
 *    computation puts new files at `{basePath}.{locale}.mdx`.
 */

async function writeSitesJson(contentRoot: string, json: unknown): Promise<void> {
  await writeFile(join(contentRoot, 'sites.json'), JSON.stringify(json, null, 2));
}

async function writeMdxPageFile(absoluteDir: string, filename: string, frontmatterId: string): Promise<string> {
  await mkdir(absoluteDir, { recursive: true });
  const filePath = join(absoluteDir, filename);
  await writeFile(
    filePath,
    `---
id: ${frontmatterId}
created: 2026-01-01T00:00:00.000Z
modified: 2026-01-01T00:00:00.000Z
title: ${filename}
---

# Hello from ${filename}
`,
  );
  return filePath;
}

describe('sites.json mdxPages configuration', () => {
  let tempDir: string;
  let contentRoot: string;
  let mdxPages: string;
  let canvasDir: string;

  beforeEach(async () => {
    tempDir = join(tmpdir(), `conloca-mdxpages-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    contentRoot = join(tempDir, 'content');
    mdxPages = join(tempDir, 'docs');
    canvasDir = join(tempDir, 'canvas');
    await mkdir(contentRoot, { recursive: true });
    await mkdir(canvasDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
    FileSystemContentAPI.clearCaches();
  });

  test('reads mdxPages from the site entry in sites.json', async () => {
    await writeSitesJson(contentRoot, {
      sites: {
        default: { locales: ['en'], defaultLocale: 'en', mdxPages },
      },
      globalLocales: ['en'],
    });
    const filePath = await writeMdxPageFile(mdxPages, 'getting-started.mdx', 'vx-gs-mdxroot');

    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    const parsed = api.parseFilePath(filePath);

    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe('page');
    expect(parsed?.site).toBe('default');
    expect(parsed?.collection).toBe('pages');
    expect(parsed?.pathname).toBe('/getting-started');
    expect(parsed?.locale).toBe('en');
  });

  test('keeps each document in its own root across translations, conflicts and renames', async () => {
    const secondRoot = join(contentRoot, 'second/pages/external');
    const config = { locales: ['en', 'de'], defaultLocale: 'en' };
    await writeSitesJson(contentRoot, {
      sites: { first: { ...config, mdxPages }, second: { ...config, mdxPages: secondRoot }, third: config },
      globalLocales: ['en', 'de'],
    });
    const api = await FileSystemContentAPI.create({
      contentRoot,
      canvasDir,
      validateDocumentMdx: async (body) => (body.startsWith('# ') ? undefined : 'Expected a heading'),
    });
    const page: CreateContentInput = {
      kind: 'page',
      type: 'mdx',
      site: 'second',
      collection: 'pages',
      locales: { en: { pathname: '/guide', meta: { title: 'Guide' }, content: { mdx: '# Guide' } } },
    };
    const native = getCreatedId(await api.createContent({ ...page, mdxPageSource: 'native' }));
    expect(await api.createContent({ ...page, mdxPageSource: 'external' })).toMatchObject({ reason: 'pathname_taken' });
    expect(await api.createContent({ ...page, type: 'puck' })).toMatchObject({ reason: 'pathname_taken' });
    expect(await api.createContent({ ...page, site: 'third', mdxPageSource: 'external' })).toMatchObject({
      success: false,
      reason: 'invalid_mdx_page_source',
    });
    const third = getCreatedId(await api.createContent({ ...page, site: 'third' }));
    expect((await api.getLocalized(third, 'en'))?.localized.mdxPageSource).toBe('native');

    const translation = await api.addLocale({
      id: native,
      locale: 'de',
      meta: { title: 'Deutsch' },
      content: { mdx: '# Deutsch' },
    });
    expect(translation.success).toBe(true);
    expect(await readFile(join(contentRoot, 'second/pages/guide.de.mdx'), 'utf8')).toContain('# Deutsch');

    const current = await api.getLocalized(native, 'en');
    assertDefined(current);
    expect(current.localized.mdxPageSource).toBe('native');
    expect(
      await api.updateLocalized({
        id: native,
        locale: 'en',
        etag: current.localized.etag,
        data: { pathname: '/de/native' },
      }),
    ).toMatchObject({ success: true });
    expect(await api.createContent(page)).toMatchObject({ reason: 'pathname_in_redirects' });
    const moved = await api.getLocalized(native, 'en');
    assertDefined(moved);
    expect(
      await api.updateLocalized({
        id: native,
        locale: 'en',
        etag: moved.localized.etag,
        data: { pathname: '/external/guide' },
      }),
    ).toMatchObject({ success: false, reason: 'invalid_pathname' });
    const legacy = getCreatedId(
      await api.createContent({
        ...page,
        locales: { en: { ...page.locales.en, pathname: '/reference' } },
      }),
    );
    expect((await api.getLocalized(legacy, 'en'))?.localized.mdxPageSource).toBe('external');
    expect(await readFile(join(secondRoot, 'reference.mdx'), 'utf8')).toContain(legacy);
    expect(await readFile(join(contentRoot, 'second/pages/de/native.en.mdx'), 'utf8')).toContain(native);
    expect(await Bun.file(join(contentRoot, 'second/pages/guide.en.mdx')).exists()).toBe(false);
    expect(await Bun.file(join(mdxPages, 'guide.mdx')).exists()).toBe(false);
    FileSystemContentAPI.clearCaches();
    const reopened = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    expect((await reopened.getLocalized(native, 'en'))?.localized.mdxPageSource).toBe('native');
    expect((await reopened.getLocalized(legacy, 'en'))?.localized.mdxPageSource).toBe('external');
    expect(await reopened.createContent({ ...page, mdxPageSource: 'external' })).toMatchObject({
      reason: 'pathname_in_redirects',
    });
  });

  test('refuses invalid scheduled document pages before writing any language and checks the body when publishing a draft', async () => {
    await writeSitesJson(contentRoot, {
      sites: { docs: { locales: ['en', 'de'], defaultLocale: 'en', mdxPages } },
      globalLocales: ['en', 'de'],
    });
    const api = await FileSystemContentAPI.create({
      contentRoot,
      canvasDir,
      validateDocumentMdx: async (body, site) =>
        site === 'docs' && body.includes('<Missing') ? 'Unknown component Missing' : undefined,
    });
    const invalid = { pathname: '/a', meta: { title: 'A' }, content: { mdx: '<Missing />' } };
    const page: CreateContentInput = {
      site: 'docs',
      kind: 'page',
      type: 'mdx',
      collection: 'pages',
      mdxPageSource: 'native',
      locales: { en: { ...invalid, content: { mdx: '# A' } }, de: { ...invalid, publishAt: '2099-01-01' } },
    };
    const rejected = await api.createContent(page);
    expect(rejected.error?.message).toContain('Missing');
    expect(await Bun.file(join(contentRoot, 'docs/pages/a.en.mdx')).exists()).toBe(false);

    const draft = getCreatedId(
      await api.createContent({
        ...page,
        locales: { en: { ...invalid, unpublishAt: '2000-01-01' } },
      }),
    );
    const en = await api.getLocalized(draft, 'en');
    assertDefined(en);
    const refused = await api.updateLocalized({
      id: draft,
      locale: 'en',
      etag: en.localized.etag,
      data: { unpublishAt: null },
    });
    expect(refused.error?.message).toContain('Missing');
    expect((await api.getLocalized(draft, 'en'))?.localized.unpublishAt).toBe('2000-01-01');
    const injected = await api.updateLocalized({
      id: draft,
      locale: 'en',
      etag: en.localized.etag,
      data: { meta: { unpublishAt: '2099-01-01' } },
    });
    expect(injected.success).toBe(false);
    const withoutValidator = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    expect(
      (
        await withoutValidator.updateLocalized({
          id: draft,
          locale: 'en',
          etag: en.localized.etag,
          data: { unpublishAt: null },
        })
      ).error?.message,
    ).toContain('validator');
    expect((await api.addLocale({ id: draft, locale: 'de', ...invalid })).error?.message).toContain('Missing');
    expect(
      (
        await api.createContent({
          ...page,
          mdxPageSource: 'external',
          locales: { en: { ...invalid, pathname: '/external' } },
        })
      ).success,
    ).toBe(true);
  });

  test('reads and edits nested index documents using their actual source file, not a reconstructed path', async () => {
    await writeSitesJson(contentRoot, {
      sites: { default: { locales: ['en'], defaultLocale: 'en', mdxPages } },
      globalLocales: ['en'],
    });
    const nativeFile = await writeMdxPageFile(join(contentRoot, 'default/pages/guide'), 'index.en.mdx', 'native-guide');
    const externalFile = await writeMdxPageFile(join(mdxPages, 'docs'), 'index.mdx', 'external-docs');
    const nativeBody = '---\n\nNew section';
    const api = await FileSystemContentAPI.create({
      contentRoot,
      canvasDir,
      validateDocumentMdx: async (body) => (body.trim() === nativeBody ? undefined : 'Unexpected body'),
    });
    const pages = [
      ['native-guide', nativeFile, 'native'],
      ['external-docs', externalFile, 'external'],
    ] as const;
    await Promise.all(
      pages.map(async ([id, file, source]) => {
        const entry = await api.getLocalized(id, 'en');
        assertDefined(entry);
        expect(entry.localized.mdxPageSource).toBe(source);
        const body = source === 'native' ? nativeBody : 'Edited';
        expect(
          await api.updateLocalized({ id, locale: 'en', etag: entry.localized.etag, data: { content: { mdx: body } } }),
        ).toMatchObject({ success: true });
        expect(await readFile(file, 'utf8')).toContain(body);
      }),
    );
  });

  test('keeps a docs folder that later sites also declare, nest or enclose with the first site and warns about the rest', async () => {
    const config = { locales: ['en'], defaultLocale: 'en' };
    await writeSitesJson(contentRoot, {
      sites: {
        com: { ...config, mdxPages },
        de: { ...config, mdxPages },
        guides: { ...config, mdxPages: join(mdxPages, 'guides') },
        outer: { ...config, mdxPages: dirname(mdxPages) },
      },
      globalLocales: ['en'],
    });
    await writeMdxPageFile(join(mdxPages, 'guides'), 'setup.mdx', 'shared-setup');
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });

      const warnings = warn.mock.calls.map(([message]) => String(message));
      expect(warnings).toContainEqual(expect.stringContaining("com keeps it and de's mdxPages is ignored"));
      expect(warnings).toContainEqual(expect.stringContaining("com keeps it and guides's mdxPages is ignored"));
      expect(warnings).toContainEqual(expect.stringContaining("com keeps it and outer's mdxPages is ignored"));
      expect(await api.getLocalized('shared-setup', 'en')).toMatchObject({
        site: 'com',
        localized: { pathname: '/guides/setup', mdxPageSource: 'external' },
      });
      const page: CreateContentInput = {
        kind: 'page',
        type: 'mdx',
        site: 'de',
        collection: 'pages',
        locales: { en: { pathname: '/start', meta: { title: 'Start' }, content: { mdx: '# Start' } } },
      };
      expect(await api.createContent({ ...page, mdxPageSource: 'external' })).toMatchObject({
        reason: 'invalid_mdx_page_source',
      });
    } finally {
      warn.mockRestore();
    }
  });

  test('refuses to create or move a visual page into a docs folder inside the content root, where it would not be read back', async () => {
    const docs = join(contentRoot, 'second/pages/external');
    await writeSitesJson(contentRoot, {
      sites: { second: { locales: ['en'], defaultLocale: 'en', mdxPages: docs } },
      globalLocales: ['en'],
    });
    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    const page: CreateContentInput = {
      kind: 'page',
      type: 'puck',
      site: 'second',
      collection: 'pages',
      locales: { en: { pathname: '/external/guide', meta: { title: 'Guide' }, content: { puckData: {} } } },
    };

    const created = await api.createContent(page);
    expect(created).toMatchObject({ success: false, reason: 'invalid_pathname' });
    expect(created.error?.message).toContain('another content root');
    const id = getCreatedId(
      await api.createContent({ ...page, locales: { en: { ...page.locales.en, pathname: '/guide' } } }),
    );
    const current = await api.getLocalized(id, 'en');
    assertDefined(current);
    expect(
      await api.updateLocalized({
        id,
        locale: 'en',
        etag: current.localized.etag,
        data: { pathname: '/external/guide' },
      }),
    ).toMatchObject({ success: false, reason: 'invalid_pathname' });
    expect(await Bun.file(join(docs, 'guide.en.vxjson')).exists()).toBe(false);
    expect((await api.getLocalized(id, 'en'))?.localized.pathname).toBe('/guide');
  });

  test('files a contested id to the content root first, then to docs folders in sites.json order, on every start', async () => {
    const second = join(tempDir, 'second-docs');
    const config = { locales: ['en'], defaultLocale: 'en' };
    await writeSitesJson(contentRoot, {
      sites: { first: { ...config, mdxPages }, second: { ...config, mdxPages: second } },
      globalLocales: ['en'],
    });
    const nativeFile = await writeMdxPageFile(join(contentRoot, 'first/pages'), 'twin.en.mdx', 'twin');
    await writeMdxPageFile(mdxPages, 'twin.mdx', 'twin');
    const firstDocsFile = await writeMdxPageFile(mdxPages, 'shared.mdx', 'shared');
    await writeMdxPageFile(second, 'shared.mdx', 'shared');

    // oxlint-disable no-await-in-loop -- one start after another: each clears the shared caches and indexes anew.
    for (let start = 0; start < 5; start++) {
      FileSystemContentAPI.clearCaches();
      const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
      expect((await api.getLocalized('twin', 'en'))?.localized.sourcePath).toBe(nativeFile);
      expect((await api.getLocalized('shared', 'en'))?.localized.sourcePath).toBe(firstDocsFile);
      expect(api.getIndexProblems().map(({ path, reason }) => [path, reason])).toEqual([
        [join(mdxPages, 'twin.mdx'), 'duplicate-id'],
        [join(second, 'shared.mdx'), 'duplicate-id'],
      ]);
    }
    // oxlint-enable no-await-in-loop
  });

  test('keeps a content root that sits inside the docs folder apart from the docs pages around it', async () => {
    const docs = join(tempDir, 'site');
    const innerRoot = join(docs, 'content');
    await mkdir(innerRoot, { recursive: true });
    await writeSitesJson(innerRoot, {
      sites: { default: { locales: ['en'], defaultLocale: 'en', mdxPages: docs } },
      globalLocales: ['en'],
    });
    await writeMdxPageFile(docs, 'guide.mdx', 'outer-guide');
    await writeMdxPageFile(join(innerRoot, 'default/pages'), 'about.en.mdx', 'inner-about');
    const api = await FileSystemContentAPI.create({ contentRoot: innerRoot, canvasDir });

    expect(await api.getLocalized('outer-guide', 'en')).toMatchObject({
      localized: { pathname: '/guide', mdxPageSource: 'external' },
    });
    expect(await api.getLocalized('inner-about', 'en')).toMatchObject({
      localized: { pathname: '/about', mdxPageSource: 'native' },
    });
    expect(api.getIndexProblems()).toEqual([]);
    const page: CreateContentInput = {
      kind: 'page',
      type: 'mdx',
      site: 'default',
      collection: 'pages',
      mdxPageSource: 'external',
      locales: { en: { pathname: '/content/x', meta: { title: 'X' }, content: { mdx: '# X' } } },
    };
    expect(await api.createContent(page)).toMatchObject({ success: false, reason: 'invalid_pathname' });
  });

  test('a deleted file removes only the page that lives in it, not another page at the same address', async () => {
    await writeSitesJson(contentRoot, {
      sites: { default: { locales: ['en'], defaultLocale: 'en' } },
      globalLocales: ['en'],
    });
    const pages = join(contentRoot, 'default/pages');
    const indexFile = await writeMdxPageFile(join(pages, 'guide'), 'index.en.mdx', 'guide-index');
    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });

    // guide.en.mdx maps to the same /guide address, but the page lives in guide/index.en.mdx.
    const stray = await api.reindex([join(pages, 'guide.en.mdx')], { handleDeletions: true });
    expect(stray.deleted).toBeUndefined();
    expect(await api.getLocalized('guide-index', 'en')).not.toBeNull();

    await rm(indexFile);
    const removed = await api.reindex([indexFile], { handleDeletions: true });
    expect(removed.deleted).toEqual([{ id: 'guide-index', locale: 'en', kind: 'page' }]);
    expect(await api.getLocalized('guide-index', 'en')).toBeNull();
  });

  test('indexes a native page whose redirect history runs its front matter past the first 4 KB', async () => {
    await writeSitesJson(contentRoot, {
      sites: { default: { locales: ['en'], defaultLocale: 'en' } },
      globalLocales: ['en'],
    });
    const history = Object.fromEntries(
      Array.from({ length: 120 }, (_, i) => [
        `/archive/a-longer-page-path-${i}`,
        `2026-01-01T00:${String(i % 60).padStart(2, '0')}:00.000Z`,
      ]),
    );
    const pages = join(contentRoot, 'default/pages');
    await mkdir(pages, { recursive: true });
    const frontMatter = {
      id: 'long-history',
      created: '2026-01-01T00:00:00.000Z',
      modified: '2026-01-02T00:00:00.000Z',
      title: 'Moved often',
      previousPathnames: history,
    };
    const text = serializeMdxWithFrontmatter(frontMatter, '# Moved often\n');
    expect(text.indexOf('\n---\n', 4)).toBeGreaterThan(4096);
    await writeFile(join(pages, 'current.en.mdx'), text);

    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    expect(api.getIndexProblems()).toEqual([]);
    const page = await api.getLocalized('long-history', 'en');
    assertDefined(page);
    expect(page.localized.previousPathnames).toEqual(history);
    expect(page.localized.meta).toEqual({ title: 'Moved often' });
    expect(api.getSite('default')?.getByPreviousPathname('/archive/a-longer-page-path-119', 'en')?.id).toBe(
      'long-history',
    );
  });

  test('caller-provided mdxPagesRoot wins over sites.json', async () => {
    const overrideRoot = join(tempDir, 'override');
    await mkdir(overrideRoot, { recursive: true });
    await writeSitesJson(contentRoot, {
      sites: {
        default: { locales: ['en'], defaultLocale: 'en', mdxPages },
      },
      globalLocales: ['en'],
    });
    const filePath = await writeMdxPageFile(overrideRoot, 'override-doc.mdx', 'vx-override-mdxroot');

    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir, mdxPagesRoot: overrideRoot });
    const parsed = api.parseFilePath(filePath);

    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe('page');
    expect(parsed?.pathname).toBe('/override-doc');
  });

  test('falls back to pages-next-to-puck when no site declares mdxPages', async () => {
    await writeSitesJson(contentRoot, {
      sites: {
        default: { locales: ['en'], defaultLocale: 'en' },
      },
      globalLocales: ['en'],
    });

    // Drop an mdx page next to where Puck .vxjson pages would live.
    const pagesDir = join(contentRoot, 'default', 'pages');
    const filePath = await writeMdxPageFile(pagesDir, 'about.en.mdx', 'vx-about-fallback');

    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    const parsed = api.parseFilePath(filePath);

    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe('page');
    expect(parsed?.site).toBe('default');
    expect(parsed?.collection).toBe('pages');
    expect(parsed?.pathname).toBe('/about');
    expect(parsed?.locale).toBe('en');
  });

  test('fallback path picks up mdx pages in scan + getContent', async () => {
    await writeSitesJson(contentRoot, {
      sites: {
        default: { locales: ['en'], defaultLocale: 'en' },
      },
      globalLocales: ['en'],
    });

    const pagesDir = join(contentRoot, 'default', 'pages');
    await writeMdxPageFile(pagesDir, 'guide.en.mdx', 'vx-guide-fallback');

    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    const content = await api.getContent('vx-guide-fallback');

    expect(content).not.toBeNull();
    expect(content?.kind).toBe('page');
    expect(content?.type).toBe('mdx');
    expect(content?.site).toBe('default');
    expect(content?.collection).toBe('pages');
    expect(content?.locales.en?.pathname).toBe('/guide');
  });

  test('mdx-pages support stays dormant when no mdxPages AND no .mdx pages exist', async () => {
    await writeSitesJson(contentRoot, {
      sites: {
        default: { locales: ['en'], defaultLocale: 'en' },
      },
      globalLocales: ['en'],
    });

    // Only a Puck-format page in the tree.
    const pagesDir = join(contentRoot, 'default', 'pages');
    await mkdir(pagesDir, { recursive: true });
    await writeFile(
      join(pagesDir, 'home.en.vxjson'),
      JSON.stringify(
        {
          id: 'vx-home-puck',
          type: 'puck',
          created: '2026-01-01T00:00:00.000Z',
          modified: '2026-01-01T00:00:00.000Z',
          meta: { title: 'Home' },
          content: { puckData: { content: [], root: { props: {} }, zones: {} } },
        },
        null,
        2,
      ),
    );

    const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
    const content = await api.getContent('vx-home-puck');

    expect(content).not.toBeNull();
    expect(content?.type).toBe('puck');
  });
});
