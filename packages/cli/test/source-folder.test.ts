import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceFilesOf, sourceFolderOf } from '../src/lib/source-folder.js';

let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'conloca-source-folder-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const readFolder = async (config: string) => {
  await Bun.write(join(dir, 'astro.config.mjs'), config);
  return sourceFolderOf(dir);
};

describe('sourceFolderOf', () => {
  test('is src without an astro.config', async () => {
    expect(await sourceFolderOf(dir)).toBe('src');
  });

  test.each([
    ["srcDir: './app'", 'app'],
    ["srcDir: 'app/'", 'app'],
    ["srcDir: '.'", ''],
    ["srcDir: './site/source/'", 'site/source'],
    ['srcDir: `./app`', 'app'],
    ["...shared, srcDir: './app'", 'app'],
    ["site: 'https://www.example.com'", 'src'],
    ["// srcDir: './app'\n", 'src'],
    ["integrations: [offline({ srcDir: './offline' })]", 'src'],
  ])('reads %p as %p', async (option, folder) => {
    expect(await readFolder(`export default defineConfig({ ${option} });\n`)).toBe(folder);
  });

  test.each([
    'export default defineConfig({ srcDir: folder });',
    'export default defineConfig({ srcDir });',
    'export default defineConfig({ srcDir: process.env.SRC_DIR });',
    "export default defineConfig({ srcDir: join('.', 'app') });",
    "const config = { srcDir: './app' };\nexport default defineConfig(config);",
  ])('is unknown for %p, even beside a src folder', async (config) => {
    await Bun.write(join(dir, 'src', 'pages', 'index.astro'), '');
    expect(await readFolder(config)).toBeNull();
  });

  test.each(['export default defineConfig(siteConfig());', 'export default defineConfig({ ...shared });'])(
    'takes %p for the default only on a site that has a src folder',
    async (config) => {
      expect(await readFolder(config)).toBeNull();
      await Bun.write(join(dir, 'src', 'pages', 'index.astro'), '');
      expect(await readFolder(config)).toBe('src');
    },
  );
});

test('sourceFilesOf leaves out installed, built and public files beside the sources', async () => {
  const files = ['pages/index.astro', 'site.css', 'node_modules/a/a.css', 'dist/b.css', '.astro/c.css', 'public/d.css'];
  await Promise.all(files.map((file) => Bun.write(join(dir, file), '')));
  const found = await sourceFilesOf(dir, '');
  found.sort();
  expect(found).toEqual(['pages/index.astro', 'site.css']);
});
