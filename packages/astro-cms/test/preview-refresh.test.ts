import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { FileSystemContentAPI } from '@conloca/content-api/node';
import { EDITOR_DESCRIPTORS_ENV_VAR } from '../src/editor-descriptors.js';
import { conlocaCMS } from '../src/plugin-spa.js';
import type { PageAfterSave } from './fixtures/preview-refresh-server.js';

const packageRoot = resolve(import.meta.dir, '..');
const FRAGMENT = 'content/fragments/general/about.en.mdx';
const envNames = [EDITOR_DESCRIPTORS_ENV_VAR, 'CONLOCA_CONTENT_ROOT'];
let root: string;
let env: (string | undefined)[];
let loaderRuns: number | undefined;

beforeEach(() => {
  env = envNames.map((name) => process.env[name]);
  loaderRuns = globalThis.conlocaLoaderRuns;
  // Inside the package, so the project's modules resolve its dependencies.
  root = mkdtempSync(join(packageRoot, 'tmp-preview-refresh-'));
  const files = {
    'package.json': JSON.stringify({ type: 'module', dependencies: { '@conloca/astro-cms': '*' } }),
    'content/sites.json': JSON.stringify({
      sites: { main: { locales: ['en'], defaultLocale: 'en' } },
      globalLocales: ['en'],
    }),
    [FRAGMENT]:
      "---\nid: about\ntitle: Start\ncreated: '2025-01-01T00:00:00.000Z'\nmodified: '2025-01-01T00:00:00.000Z'\n---\n\nStart\n",
    'src/puck.config.tsx': 'export default { components: {} };\n',
    'src/content.config.ts': `import { conlocaFragments } from '@conloca/astro-cms/node/content';
await globalThis.configLoad?.();
export const collections = conlocaFragments('general');
`,
    'src/pages/index.astro': `---
import { getCollection } from 'astro:content';
const [about] = await getCollection('general');
---
<p>{about.data.title}</p>
`,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(root, 'node_modules/@conloca'), { recursive: true });
  symlinkSync(packageRoot, join(root, 'node_modules/@conloca/astro-cms'));
  process.chdir(root);
});

afterEach(() => {
  jest.useRealTimers();
  process.chdir(packageRoot);
  FileSystemContentAPI.clearCaches();
  globalThis.conlocaLoaderRuns = loaderRuns;
  envNames.forEach((name, index) => {
    const value = env[index];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
  rmSync(root, { recursive: true, force: true });
});

/** The dev integration with a stubbed Astro: `refreshContent` stands in for what Astro does with each call. */
async function devSite(refreshContent: () => Promise<void>) {
  type Save = (file: string) => Promise<void>;
  const saves = new Map<string, Save>();
  const server = {
    watcher: { add() {}, on: (event: string, save: Save) => saves.set(event, save) },
    ws: { send() {} },
    environments: {},
  };
  const plugins: { name: string; configureServer?: (vite: typeof server) => Promise<void> }[] = [];
  const warnings: string[] = [];
  const logger = { info() {}, debug() {}, error() {}, warn: (message: string) => warnings.push(message) };
  const { hooks } = conlocaCMS({ contentRoot: './content', puckConfigPath: './src/puck.config.tsx' });
  const url = Bun.pathToFileURL(`${root}/`);
  // SAFETY: the setup hook reads only the members stubbed here.
  // oxlint-disable typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  await hooks['astro:config:setup']?.({
    config: {
      root: url,
      srcDir: new URL('src/', url),
      publicDir: new URL('public/', url),
      base: '/',
      output: 'server',
    },
    command: 'dev',
    logger,
    injectRoute() {},
    updateConfig: (update: { vite?: { plugins?: typeof plugins } }) => plugins.push(...(update.vite?.plugins ?? [])),
  } as never);
  // oxlint-enable typescript/no-unsafe-type-assertion
  await plugins.find((plugin) => plugin.name === 'conloca-content-watcher')?.configureServer?.(server);
  // SAFETY: the server hook reads only the logger and refreshContent.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  await hooks['astro:server:setup']?.({ logger, refreshContent } as never);
  return {
    warnings,
    save: async () => saves.get('change')?.(resolve(FRAGMENT)),
    close: () =>
      // SAFETY: the done hook reads none of its arguments.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
      hooks['astro:server:done']?.({ logger } as never),
  };
}

/** Lets `seconds` pass for the integration, with the file reads in between finishing. */
async function pass(seconds: number) {
  for (let step = 0; step < seconds * 10; step++) {
    jest.advanceTimersByTime(100);
    // oxlint-disable-next-line eslint/no-await-in-loop -- each step may schedule the next timer.
    await readFile(FRAGMENT);
  }
}

it('shows the last save on the page, also when it arrives while the content config is loading', async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures/preview-refresh-server.ts')], {
    cwd: root,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', NODE_ENV: 'development' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const line = /^RESULTS (.*)$/m.exec(stdout)?.[1];
  if (!line) throw new Error(`The dev server run failed:\n${stdout}\n${stderr}`);
  const results: { start: string; normal: PageAfterSave; during: PageAfterSave; several: PageAfterSave } =
    JSON.parse(line);
  expect(results).toEqual({
    start: 'Start',
    normal: { page: 'Normal', loads: 1, reloads: 1 },
    during: { page: 'During', loads: 1, reloads: 1 },
    several: { page: 'Three', loads: 1, reloads: 1 },
  });
});

describe('when no loader answers a refresh', () => {
  it('stops after the limit with one warning for a config that fails to load or dropped our collections', async () => {
    globalThis.conlocaLoaderRuns = 1;
    let calls = 0;
    const site = await devSite(async () => void calls++);
    jest.useFakeTimers();
    const saves = [site.save(), site.save(), site.save()];
    await pass(15);
    await Promise.all(saves);
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThan(20);
    expect(site.warnings).toHaveLength(1);
    const settled = calls;
    await pass(60);
    expect(calls).toBe(settled);
  });

  it('asks once on a site without our loader', async () => {
    globalThis.conlocaLoaderRuns = undefined;
    let calls = 0;
    const site = await devSite(async () => void calls++);
    await site.save();
    expect(calls).toBe(1);
    expect(site.warnings).toEqual([]);
  });

  it('asks once when our loader fails', async () => {
    globalThis.conlocaLoaderRuns = 1;
    let calls = 0;
    const site = await devSite(async () => {
      calls++;
      globalThis.conlocaLoaderRuns = 2;
      throw new Error('invalid entry');
    });
    await site.save();
    expect(calls).toBe(1);
    expect(site.warnings).toEqual([]);
  });

  it('stops without a warning when the server closes', async () => {
    globalThis.conlocaLoaderRuns = 1;
    let calls = 0;
    const site = await devSite(async () => void calls++);
    jest.useFakeTimers();
    const save = site.save();
    await pass(1);
    const beforeClose = calls;
    expect(beforeClose).toBeGreaterThan(1);
    await site.close();
    await pass(15);
    await save;
    expect(calls).toBe(beforeClose);
    expect(site.warnings).toEqual([]);
  });
});
