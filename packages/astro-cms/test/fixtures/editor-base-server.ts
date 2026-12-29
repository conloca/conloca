/**
 * Runs `astro dev` on the project in the current folder once per address setting on the command line, uses the editor
 * there with the requests the editor makes, and prints what came back. A process of its own, because the test process
 * has browser globals installed.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { type AstroUserConfig, dev } from 'astro';

export type Addresses = Pick<AstroUserConfig, 'base' | 'trailingSlash'> & { route?: string };

export interface EditorAnswers {
  /** The editor's address as the terminal names it. */
  printed: string | undefined;
  /** What the editor loads that is not answered with 200: its page, files and endpoints, the styles of site pages. */
  refused: string[];
  /** The text in the fragment's file after a save. */
  saved: string | undefined;
  /** The uploaded picture's link in the site. */
  picture: string;
}

const FRAGMENT = 'content/fragments/general/about.en.mdx';
const original = readFileSync(FRAGMENT, 'utf8');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

let terminal = '';
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (text) => {
  terminal += String(text);
  return true;
};

async function answersOf({ route, ...urls }: Addresses): Promise<EditorAnswers> {
  writeFileSync(FRAGMENT, original);
  rmSync('public/media/dot.png', { force: true });
  terminal = '';
  const server = await dev({
    root: process.cwd(),
    configFile: false,
    ...urls,
    devToolbar: { enabled: false },
    server: { host: '127.0.0.1', port: 0 },
    integrations: [
      conlocaCMS({
        contentRoot: './content',
        puckConfigPath: './src/puck.config.tsx',
        assetsPath: './public/media',
        ...(route ? { route } : {}),
      }),
    ],
  });
  try {
    const printed = /CMS available at (\S+)/.exec(terminal)?.[1];
    const refused: string[] = [];
    const origin = `http://127.0.0.1:${server.address.port}`;
    const get = async (path: string, init: RequestInit = {}) => {
      const response = await fetch(`${origin}${path}`, { redirect: 'manual', ...init });
      if (!response.ok) refused.push(`${response.status} ${path}`);
      return response;
    };
    const asPage = { headers: { accept: 'text/html', 'sec-fetch-dest': 'document' } };
    const html = await (await get(printed ?? '/', asPage)).text();
    const config: Record<'basename' | 'apiBaseUrl' | 'assetsBasePath' | 'sandboxFramePath' | 'assetRefBase', string> =
      JSON.parse(/__UI_CONFIG__ = (.*);/.exec(html)?.[1] ?? '{}');
    if (config.basename !== printed) return { printed, refused, saved: undefined, picture: config.basename };

    const files = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(([, path = '']) => path);
    await Promise.all(files.map((path) => get(path)));
    // A reload deep in the editor.
    await get(`${config.basename}/fragments/about`, asPage);
    await get(`${config.apiBaseUrl}/registry`);
    await get(`${config.apiBaseUrl}/static-routes`);
    await get(config.sandboxFramePath, { headers: { accept: 'text/html', 'sec-fetch-dest': 'iframe' } });
    const looks = ['/', '/guide'].map(async (page) => {
      const url = `${config.apiBaseUrl}/styles?url=${encodeURIComponent(page)}`;
      if (!(await (await get(url)).text()).includes('rebeccapurple')) refused.push(`no styles ${url}`);
    });
    await Promise.all(looks);

    const read = await get(`${config.apiBaseUrl}/content/about/en`);
    const etag = encodeURIComponent(read.headers.get('etag') ?? '');
    await get(`${config.apiBaseUrl}/content/about?locale=en&etag=${etag}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: { mdx: 'Written in the editor\n' } }),
    });

    const form = new FormData();
    form.append('file', new File([PNG], 'dot.png', { type: 'image/png' }));
    const upload = await get(`${config.apiBaseUrl}/assets/upload`, { method: 'POST', body: form });
    const { filename }: { filename: string } = await upload.json();
    const picture = `${config.assetRefBase}/${filename}`;
    await get(`${config.assetsBasePath}/${filename}`);
    // Vite serves a new public file once its watcher has seen it.
    const limit = Date.now() + 30_000;
    // oxlint-disable-next-line eslint/no-await-in-loop -- polls one address.
    while (Date.now() < limit && !(await fetch(`${origin}${picture}`)).ok) await Bun.sleep(50);
    await get(picture);
    return { printed, refused, saved: readFileSync(FRAGMENT, 'utf8').split('---\n')[2]?.trim(), picture };
  } finally {
    await server.stop();
  }
}

const cases: Record<string, Addresses> = JSON.parse(process.argv[2] ?? '{}');
const results: [string, EditorAnswers][] = [];
for (const [name, addresses] of Object.entries(cases)) {
  // oxlint-disable-next-line eslint/no-await-in-loop -- the servers share one project folder.
  results.push([name, await answersOf(addresses)]);
}
write(`\nRESULTS ${JSON.stringify(Object.fromEntries(results))}\n`);
process.exit(0);
