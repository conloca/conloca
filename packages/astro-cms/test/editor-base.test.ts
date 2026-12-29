import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { Addresses, EditorAnswers } from './fixtures/editor-base-server.js';

const packageRoot = resolve(import.meta.dir, '..');
let root: string;

beforeAll(() => {
  // Real path: Vite resolves symlinks (macOS's /var).
  root = realpathSync(mkdtempSync(join(tmpdir(), 'editor-base-')));
  const page =
    '<html><head><style is:global>p { color: rebeccapurple }</style></head><body><p>Page</p></body></html>\n';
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
    'content/fragments/general/about.en.mdx':
      "---\nid: about\ntitle: About\ncreated: '2025-01-01T00:00:00.000Z'\nmodified: '2025-01-01T00:00:00.000Z'\n---\n\nStart\n",
    'public/media/.gitkeep': '',
    'src/puck.config.tsx': 'export default { components: {} };\n',
    'src/content.config.ts':
      "import { conlocaFragments } from '@conloca/astro-cms/node/content';\nexport const collections = conlocaFragments('general');\n",
    'src/pages/index.astro': page,
    'src/pages/guide.astro': page,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(root, 'node_modules/@conloca'), { recursive: true });
  symlinkSync(packageRoot, join(root, 'node_modules/@conloca/astro-cms'));
  symlinkSync(join(packageRoot, 'node_modules/astro'), join(root, 'node_modules/astro'));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The answers of an editor where everything works. */
const opened = (printed: string, media: string) => ({
  printed,
  refused: [],
  saved: 'Written in the editor',
  picture: `${media}/dot.png`,
});

it("opens at the address the terminal prints, with all it loads and saves below the site's base", async () => {
  const cases = {
    root: {},
    bare: { base: 'docs' },
    // `/api/` is also in the editor's own addresses.
    nested: { base: '/api/docs/', route: '/admin' },
    never: { base: '/docs/', trailingSlash: 'never' },
    always: { base: '/docs', trailingSlash: 'always' },
    rootAlways: { trailingSlash: 'always' },
    routeAlways: { route: '/admin', trailingSlash: 'always' },
  } satisfies Record<string, Addresses>;
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'fixtures/editor-base-server.ts'), JSON.stringify(cases)],
    {
      cwd: root,
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', NODE_ENV: 'development', NO_COLOR: '1', FORCE_COLOR: '0' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const line = /^RESULTS (.*)$/m.exec(stdout)?.[1];
  if (!line) throw new Error(`The dev server run failed:\n${stdout}\n${stderr}`);
  const results: Record<string, EditorAnswers> = JSON.parse(line);
  expect(results).toEqual({
    root: opened('/__cms', '/media'),
    bare: opened('/docs/__cms', '/docs/media'),
    nested: opened('/api/docs/admin', '/api/docs/media'),
    never: opened('/docs/__cms', '/docs/media'),
    always: opened('/docs/__cms', '/docs/media'),
    rootAlways: opened('/__cms', '/media'),
    routeAlways: opened('/admin', '/media'),
  });
});
