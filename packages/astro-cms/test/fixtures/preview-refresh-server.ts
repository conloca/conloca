/**
 * Runs `astro dev` on the project in the current folder, saves its fragment before, during and after a content config
 * load, and prints what the page showed. A process of its own, because the test process has browser globals installed.
 */
import { utimesSync, writeFileSync } from 'node:fs';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { type AstroIntegration, dev } from 'astro';
import type { ViteDevServer } from 'vite';

export interface PageAfterSave {
  page: string;
  /** Loader starts per collection of the site. */
  loads: number;
  reloads: number;
}

declare global {
  // Called by the project's content config each time it is evaluated.
  var configLoad: (() => Promise<void> | undefined) | undefined;
}

const COLLECTIONS = 2;
const file = 'content/fragments/general/about.en.mdx';
let vite: ViteDevServer | undefined;
const probe: AstroIntegration = {
  name: 'probe',
  hooks: {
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

let updates = 0;
let reloads = 0;
// The connection a browser tab keeps open to the dev server.
const tab = new WebSocket(`ws://${address}/?token=${vite?.config.webSocketToken}`, 'vite-hmr');
tab.addEventListener('message', ({ data }) => {
  const message: { type: string; path?: string; event?: string } = JSON.parse(String(data));
  // Astro's reload for changed content; Vite sends reloads without this path for the files Astro writes.
  if (message.type === 'full-reload' && message.path === '*') reloads++;
  if (message.event === 'conloca:content-update') updates++;
});
await new Promise((open) => tab.addEventListener('open', open, { once: true }));

const page = async () => /<p>(.*?)<\/p>/.exec(await (await fetch(`http://${address}/`)).text())?.[1] ?? 'missing';

async function until(done: () => boolean | Promise<boolean>) {
  const limit = Date.now() + 15_000;
  // oxlint-disable-next-line eslint/no-await-in-loop -- polls one condition.
  while (!(await done()) && Date.now() < limit) await Bun.sleep(50);
}

async function save(title: string) {
  const seen = updates;
  writeFileSync(
    file,
    `---\nid: about\ntitle: ${title}\ncreated: '2025-01-01T00:00:00.000Z'\nmodified: '2025-01-01T00:00:00.000Z'\n---\n\n${title}\n`,
  );
  await until(() => updates > seen);
  // The refresh follows the update the tab was just told about.
  await Bun.sleep(100);
}

/** Saves each title in turn, with the content config loading throughout when `loading`. */
async function run(titles: string[], loading: boolean): Promise<PageAfterSave> {
  const release = Promise.withResolvers<void>();
  if (loading) {
    const started = Promise.withResolvers<void>();
    globalThis.configLoad = () => {
      started.resolve();
      return release.promise;
    };
    utimesSync('src/content.config.ts', new Date(), new Date());
    await started.promise;
  }
  const loads = globalThis.conlocaLoaderRuns ?? 0;
  reloads = 0;
  for (const title of titles) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- the saves follow one another.
    await save(title);
  }
  release.resolve();
  await until(async () => (await page()) === titles[titles.length - 1]);
  // Long enough for a repeated load or a second reload to show.
  await Bun.sleep(1500);
  return { page: await page(), loads: ((globalThis.conlocaLoaderRuns ?? 0) - loads) / COLLECTIONS, reloads };
}

const results = {
  start: await page(),
  normal: await run(['Normal'], false),
  during: await run(['During'], true),
  several: await run(['One', 'Two', 'Three'], true),
};
tab.close();
await server.stop();
process.stdout.write(`\nRESULTS ${JSON.stringify(results)}\n`);
process.exit(0);
