/**
 * Runs `astro dev` on the project in the current folder with a browser tab open on its page, saves the page's fragment
 * at awkward moments, and prints what the tab ended up showing. A process of its own, because the test process has
 * browser globals installed.
 */
import { appendFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { type AstroIntegration, dev } from 'astro';
import type { ViteDevServer } from 'vite';

export interface TabAfterSave {
  /** The text of the page the tab loaded last. */
  tab: string;
  /** Loader starts per collection of the site. */
  loads: number;
  /** Times the tab was told about newly stored content. */
  reloads: number;
}

declare global {
  // Called by the project's content config: each time it is evaluated, and around each run of a collection's loader.
  var configLoad: (() => Promise<void>) | undefined;
  var loaderStart: ((collection: string) => Promise<void> | undefined) | undefined;
  var loaderDone: ((collection: string) => void) | undefined;
}

const COLLECTIONS = 2;
const FRAGMENT = 'content/fragments/general/about.en.mdx';
const CONFIG = 'src/content.config.ts';
const STORE = '.astro/data-store.json';

/** A point to stop the server at: whatever calls `pass` waits there until `open`. */
function hold() {
  const reached = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  const pass = () => {
    reached.resolve();
    return opened.promise;
  };
  return { reached: reached.promise, open: opened.resolve, pass };
}

let vite: ViteDevServer | undefined;
// Called while the server renders a page: as it collects the page's styles, as it has read the stored content, and as it
// hands that content to the page.
let stylesLoad: (() => Promise<void>) | undefined;
let storeRead: (() => Promise<void>) | undefined;
let storeHandOver: (() => Promise<void>) | undefined;
const probe: AstroIntegration = {
  name: 'probe',
  hooks: {
    'astro:config:setup': ({ updateConfig }) => {
      updateConfig({
        vite: {
          plugins: [
            {
              name: 'probe',
              enforce: 'pre',
              configureServer({ environments: { ssr } }) {
                const fetchModule = ssr.fetchModule.bind(ssr);
                ssr.fetchModule = async (id, importer, options) => {
                  const module = await fetchModule(id, importer, options);
                  // Only the page's own requests carry options, Astro's for the styles do not.
                  if (options && id.includes('astro:data-layer-content')) await storeHandOver?.();
                  return module;
                };
              },
              async load(id) {
                if (this.environment.name === 'ssr' && id.includes('astro:dev-css:src/pages/index'))
                  await stylesLoad?.();
              },
              async transform(_code, id) {
                if (this.environment.name === 'ssr' && id === '\0astro:data-layer-content') await storeRead?.();
              },
            },
          ],
        },
      });
    },
    'astro:server:setup': ({ server }) => {
      vite = server;
    },
  },
};
const server = await dev({
  root: process.cwd(),
  configFile: false,
  logLevel: 'error',
  devToolbar: { enabled: false },
  server: { host: '127.0.0.1', port: 0 },
  integrations: [conlocaCMS({ contentRoot: './content', puckConfigPath: './src/puck.config.tsx' }), probe],
});
const address = `127.0.0.1:${server.address.port}`;
const page = async () => /<p>(.*?)<\/p>/.exec(await (await fetch(`http://${address}/`)).text())?.[1] ?? 'missing';

let updates = 0;
let reloads = 0;
let stored = 0;
let tab = page();
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
// What the tab waits for before it asks for the page again.
let slowTab: Promise<unknown> | undefined;

// The connection a browser tab keeps open to the dev server.
const socket = new WebSocket(`ws://${address}/?token=${vite?.config.webSocketToken}`, 'vite-hmr');
socket.addEventListener('message', ({ data }) => {
  const message: { type: string; path?: string; event?: string } = JSON.parse(String(data));
  if (message.event === 'conloca:content-update') updates++;
  if (message.type !== 'full-reload') return;
  // Astro sends this path for changed content. It may send it twice for one write, once from its file watcher and once
  // from the write itself, and which comes first is up to the machine; so what counts is the content being new.
  if (message.path === '*') {
    const { mtimeMs } = statSync(STORE);
    if (mtimeMs !== stored) reloads++;
    stored = mtimeMs;
  }
  // Vite's browser client reloads this long after the last message.
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    tab = Promise.resolve(slowTab).then(page);
  }, 20);
});
await new Promise((open) => socket.addEventListener('open', open, { once: true }));

async function until(done: () => boolean | Promise<boolean>) {
  const limit = Date.now() + 40_000;
  // oxlint-disable-next-line eslint/no-await-in-loop -- polls one condition.
  while (!(await done()) && Date.now() < limit) await Bun.sleep(50);
}

/** Saves the fragment and waits until the editor was told; the refresh of the site follows that. */
async function save(title: string) {
  const seen = updates;
  writeFileSync(
    FRAGMENT,
    `---\nid: about\ntitle: ${title}\ncreated: '2025-01-01T00:00:00.000Z'\nmodified: '2025-01-01T00:00:00.000Z'\n---\n\n${title}\n`,
  );
  await until(() => updates > seen);
  await Bun.sleep(100);
}

/** Touches the file until the server reacts: on a busy machine it may answer one change with the module it already has. */
async function touch(file: string, reaction: Promise<void>) {
  await until(() => {
    utimesSync(file, new Date(), new Date());
    return Promise.race([reaction.then(() => true), Bun.sleep(2000).then(() => false)]);
  });
}

/** Starts a load of the unchanged content config that lasts until `open`. */
async function loadConfig() {
  const config = hold();
  globalThis.configLoad = config.pass;
  await touch(CONFIG, config.reached);
  return config;
}

/** Runs the saves, then reports what the tab shows once nothing changes any more. */
async function after(title: string, saves: () => Promise<void>): Promise<TabAfterSave> {
  const loads = globalThis.conlocaLoaderRuns ?? 0;
  stored = statSync(STORE).mtimeMs;
  reloads = 0;
  await saves();
  await until(async () => (await tab) === title);
  // Long enough for a repeated load or a second reload to show.
  await Bun.sleep(1500);
  return { tab: await tab, loads: ((globalThis.conlocaLoaderRuns ?? 0) - loads) / COLLECTIONS, reloads };
}

const orders = {
  normal: () => after('Normal', () => save('Normal')),

  duringConfigLoad: () =>
    after('During', async () => {
      const config = await loadConfig();
      await save('During');
      config.open();
    }),

  severalDuringConfigLoad: () =>
    after('Three', async () => {
      const config = await loadConfig();
      await save('One');
      await save('Two');
      await save('Three');
      config.open();
    }),

  // The page is still rendering when the new content is stored, and Astro goes on to collect its styles.
  duringRender: () =>
    after('Rendering', async () => {
      const styles = hold();
      stylesLoad = styles.pass;
      // Astro writes this file around each store write, and the tab reloads for it.
      await touch('.astro/content-assets.mjs', styles.reached);
      slowTab = tab;
      await save('Rendering');
      await until(() => reloads === 1);
      styles.open();
      await slowTab;
      stylesLoad = undefined;
      slowTab = undefined;
    }),

  // The first save has been read for the page when the second one is stored.
  duringStoreRead: () =>
    after('Second', async () => {
      const read = hold();
      storeRead = read.pass;
      await save('First');
      await read.reached;
      storeRead = undefined;
      await save('Second');
      await until(() => reloads === 2);
      // The tab's reload for the second save gets to the read that is still under way.
      await Bun.sleep(500);
      read.open();
    }),

  // The first save is on its way to the page when the second one is stored.
  duringHandOver: () =>
    after('Fourth', async () => {
      const handOver = hold();
      storeHandOver = handOver.pass;
      await save('Third');
      await handOver.reached;
      storeHandOver = undefined;
      await save('Fourth');
      await until(() => reloads === 2);
      await Bun.sleep(500);
      handOver.open();
    }),

  // An edited config makes Astro load everything by itself. The save falls between two loaders of that load, and its own
  // refresh, next in line, meets another config load that outlasts the 5 seconds Astro waits for one.
  behindAnotherLoad: () =>
    after('Behind', async () => {
      const late = hold();
      const early = Promise.withResolvers<void>();
      globalThis.configLoad = undefined;
      globalThis.loaderStart = (collection) => (collection === 'general' ? undefined : late.pass());
      globalThis.loaderDone = () => early.resolve();
      appendFileSync(CONFIG, '// edited\n');
      await Promise.all([late.reached, early.promise]);
      globalThis.loaderStart = undefined;
      await save('Behind');
      const config = await loadConfig();
      await Bun.sleep(200);
      late.open();
      await Bun.sleep(7000);
      config.open();
    }),
} satisfies Record<string, () => Promise<TabAfterSave>>;

const start = await tab;
const results: [string, TabAfterSave][] = [];
for (const [name, order] of Object.entries(orders)) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- one server and one tab, one order at a time.
  results.push([name, await order()]);
}
socket.close();
await server.stop();
process.stdout.write(`\nRESULTS ${JSON.stringify({ start, ...Object.fromEntries(results) })}\n`);
process.exit(0);
