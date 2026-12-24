import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { FileSystemContentAPI } from '@conloca/content-api/node';
import { EDITOR_DESCRIPTORS_ENV_VAR } from '../src/editor-descriptors.js';
import { conlocaCMS } from '../src/plugin-spa.js';
import type { TabAfterSave } from './fixtures/preview-refresh-server.js';

const packageRoot = resolve(import.meta.dir, '..');
const FRAGMENT = 'content/fragments/general/about.en.mdx';
const envNames = [EDITOR_DESCRIPTORS_ENV_VAR, 'CONLOCA_CONTENT_ROOT'];
let root: string;
let env: (string | undefined)[];
let loaderRuns: number | undefined;

beforeEach(() => {
  env = envNames.map((name) => process.env[name]);
  loaderRuns = globalThis.conlocaLoaderRuns;
  // Outside the package: with the link below, a site inside it would make the package contain itself, an endless loop
  // for any other test that walks it. Real path: Vite resolves symlinks (macOS's /var).
  root = realpathSync(mkdtempSync(join(tmpdir(), 'preview-refresh-')));
  const files = {
    // Named, because an Nx run that reads the workspace meanwhile fails on a package without a name.
    'package.json': JSON.stringify({
      name: basename(root),
      type: 'module',
      dependencies: { '@conloca/astro-cms': '*' },
    }),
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
for (const [name, { loader }] of Object.entries(collections)) {
  const { load } = loader;
  loader.load = async (context) => {
    await globalThis.loaderStart?.(name);
    await load(context);
    globalThis.loaderDone?.(name);
  };
}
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
  symlinkSync(join(packageRoot, 'node_modules/astro'), join(root, 'node_modules/astro'));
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

type Refresh = (options: { context: { conlocaLoaderRan: boolean } }) => Promise<void>;

/** The dev integration with a stubbed Astro: `refreshContent` stands in for what Astro does with each call. */
async function devSite(refreshContent: Refresh) {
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
  let onRefresh: (() => void) | undefined;
  const refresh: Refresh = (options) => {
    onRefresh?.();
    return refreshContent(options);
  };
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
  await hooks['astro:server:setup']?.({ logger, refreshContent: refresh } as never);
  const save = async () => saves.get('change')?.(resolve(FRAGMENT));
  return {
    warnings,
    save,
    /** Starts a save and waits for the refresh it asks for, however long its file reads take. */
    async startSave() {
      const asked = Promise.withResolvers<void>();
      onRefresh = asked.resolve;
      const ended = save();
      // A save that ends without asking must fail the test, not hang it.
      await Promise.race([asked.promise, ended]);
      return { ended };
    },
    close: () =>
      // SAFETY: the done hook reads none of its arguments.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
      hooks['astro:server:done']?.({ logger } as never),
  };
}

/** Lets `seconds` pass for a refresh that has been asked for: from then on it waits for timers only, not for files. */
async function pass(seconds: number) {
  for (let step = 0; step < seconds * 10; step++) {
    jest.advanceTimersByTime(100);
    // oxlint-disable-next-line eslint/no-await-in-loop -- each step may schedule the next timer.
    await nextTurn();
  }
}

it('shows the last save in an open tab, whatever the dev server is doing when it arrives', async () => {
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
  const results: Record<string, TabAfterSave | string> = JSON.parse(line);
  expect(results).toEqual({
    start: 'Start',
    normal: { tab: 'Normal', loads: 1, reloads: 1 },
    duringConfigLoad: { tab: 'During', loads: 1, reloads: 1 },
    severalDuringConfigLoad: { tab: 'Three', loads: 1, reloads: 1 },
    duringRender: { tab: 'Rendering', loads: 1, reloads: 1 },
    duringStoreRead: { tab: 'Second', loads: 2, reloads: 2 },
    duringHandOver: { tab: 'Fourth', loads: 2, reloads: 2 },
    // Astro may store the first half of the load this order holds up, which is one more reload.
    behindAnotherLoad: { tab: 'Behind', loads: 2, reloads: expect.any(Number) },
  });
});

describe('when no loader answers a refresh', () => {
  it('waits out a config load of any length, with one warning and ever fewer tries', async () => {
    globalThis.conlocaLoaderRuns = 1;
    let calls = 0;
    let loaded = false;
    const site = await devSite(async ({ context }) => {
      calls++;
      context.conlocaLoaderRan = loaded;
    });
    jest.useFakeTimers();
    const saves = [await site.startSave(), await site.startSave(), await site.startSave()];
    await pass(15);
    expect(site.warnings).toHaveLength(1);
    const early = calls;
    await pass(105);
    expect(calls - early).toBeLessThan(early);
    loaded = true;
    await pass(30);
    await Promise.all(saves.map(({ ended }) => ended));
    expect(site.warnings).toHaveLength(1);
    const settled = calls;
    await pass(60);
    expect(calls).toBe(settled);
  });

  it('asks again at once for a save that arrives late in a long config load', async () => {
    globalThis.conlocaLoaderRuns = 1;
    let calls = 0;
    let loaded = false;
    const site = await devSite(async ({ context }) => {
      calls++;
      context.conlocaLoaderRan = loaded;
    });
    jest.useFakeTimers();
    const first = await site.startSave();
    await pass(100);
    loaded = true;
    const before = calls;
    await Promise.all([first.ended, site.save()]);
    expect(calls).toBe(before + 1);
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
    const site = await devSite(async ({ context }) => {
      calls++;
      context.conlocaLoaderRan = true;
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
    const save = await site.startSave();
    await pass(1);
    const beforeClose = calls;
    expect(beforeClose).toBeGreaterThan(1);
    await site.close();
    await pass(15);
    // Before the save's end, which never comes if the integration goes on asking.
    expect(calls).toBe(beforeClose);
    await save.ended;
    expect(site.warnings).toEqual([]);
  });
});
