import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ContentIndex } from '../src/content-index.js';
import { FileSystemContentAPI } from '../src/filesystem-content-api.js';
import type { SitesConfig } from '../src/types.js';
import { testTempDir } from './test-temp-dir.js';

function configuration(defaultLocale = 'en'): SitesConfig {
  return {
    sites: { default: { locales: ['en', 'fr'], defaultLocale } },
    globalLocales: ['en', 'fr'],
  };
}

async function writeConfiguration(root: string, defaultLocale = 'en'): Promise<void> {
  await writeFile(join(root, 'sites.json'), JSON.stringify(configuration(defaultLocale)));
}

async function writePage(root: string): Promise<void> {
  const pages = join(root, 'default', 'pages');
  await mkdir(pages, { recursive: true });
  await writeFile(
    join(pages, 'hello.en.mdx'),
    '---\nid: vx-provider-page\ncreated: 2026-01-01T00:00:00.000Z\nmodified: 2026-01-01T00:00:00.000Z\ntitle: Hello\n---\n\n# Hello\n',
  );
}

describe('filesystem instance provider', () => {
  let root: string;

  beforeEach(async () => {
    root = testTempDir('filesystem-instance-provider');
    await mkdir(root, { recursive: true });
    await writeConfiguration(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    FileSystemContentAPI.clearCaches();
  });

  test('reuses a populated owner instance while general create remains isolated', async () => {
    await writePage(root);
    const options = { contentRoot: root };
    const get = FileSystemContentAPI.createProvider(options);
    const [first, second] = await Promise.all([get(), get()]);
    expect(first).toBe(second);
    expect(await get()).toBe(first);
    const separate = await FileSystemContentAPI.create(options);
    expect(separate).not.toBe(first);
    expect(await FileSystemContentAPI.create(options)).not.toBe(separate);
    expect(await first.getContent('vx-provider-page')).not.toBeNull();
  });

  test('observes both public and direct index cache resets', async () => {
    await writePage(root);
    const get = FileSystemContentAPI.createProvider({ contentRoot: root });
    const first = await get();
    FileSystemContentAPI.clearCaches();
    const afterPublicReset = await get();
    expect(afterPublicReset).not.toBe(first);
    expect(await get()).toBe(afterPublicReset);
    ContentIndex.clearCache();
    const afterIndexReset = await get();
    expect(afterIndexReset).not.toBe(afterPublicReset);
    expect(await afterIndexReset.getContent('vx-provider-page')).not.toBeNull();
    expect(await get()).toBe(afterIndexReset);
  });

  test('reads changed site configuration before reusing the owner instance', async () => {
    await writePage(root);
    const get = FileSystemContentAPI.createProvider({ contentRoot: root });
    const first = await get();
    await writeConfiguration(root, 'fr');
    const changed = await get();
    expect(changed).not.toBe(first);
    expect(changed.sitesConfig).toEqual(configuration('fr'));
    expect(await get()).toBe(changed);
  });

  test('preserves missing and malformed configuration fallback and later recovery', async () => {
    await writePage(root);
    const get = FileSystemContentAPI.createProvider({ contentRoot: root });
    const first = await get();
    await rm(join(root, 'sites.json'));
    const missing = await get();
    expect(missing).not.toBe(first);
    expect(missing.sitesConfig).toEqual({ sites: {}, globalLocales: ['en'] });
    await writeFile(join(root, 'sites.json'), '{ invalid JSON');
    expect((await get()).sitesConfig).toEqual({ sites: {}, globalLocales: ['en'] });
    await writeConfiguration(root, 'fr');
    const recovered = await get();
    expect(recovered).not.toBe(missing);
    expect(recovered.sitesConfig).toEqual(configuration('fr'));
  });

  test('rehydrates an initially empty index when content appears', async () => {
    const get = FileSystemContentAPI.createProvider({ contentRoot: root });
    const empty = await get();
    expect([...empty.listAllContent()]).toHaveLength(0);
    await writePage(root);
    const hydrated = await get();
    expect(hydrated).not.toBe(empty);
    expect(await hydrated.getContent('vx-provider-page')).not.toBeNull();
    expect(await get()).toBe(hydrated);
  });

  test('keeps each owner and its declared locale options independent', async () => {
    await writePage(root);
    const options = { contentRoot: root, availableLocales: ['en', 'fr'], defaultLocale: 'en' };
    const english = FileSystemContentAPI.createProvider(options);
    const french = FileSystemContentAPI.createProvider({ ...options, defaultLocale: 'fr' });
    options.defaultLocale = 'fr';
    options.availableLocales.push('de');
    const en = await english();
    const fr = await french();
    expect(en).not.toBe(fr);
    expect(en.sitesConfig.sites.default?.defaultLocale).toBe('en');
    expect(en.sitesConfig.sites.default?.locales).toEqual(['en', 'fr']);
    expect(fr.sitesConfig.sites.default?.defaultLocale).toBe('fr');
    expect(await english()).toBe(en);
    expect(await french()).toBe(fr);
  });
});
