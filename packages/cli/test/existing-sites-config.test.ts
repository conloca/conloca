import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { chmod, lstat, mkdir, readdir, readFile, readlink, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { $ } from 'bun';
import { makeRepo } from './fixture-repo.js';
import { type LocalRegistry, startRegistry } from './local-registry.js';

const CLI = join(import.meta.dir, '..', 'dist', 'conloca.js');

let registry: LocalRegistry;
beforeAll(() => {
  registry = startRegistry(() => Response.json({ version: '0.0.1' }));
});
afterAll(() => registry.stop());

let root = '';
afterEach(async () => {
  if (root !== '') await rm(root, { recursive: true, force: true });
  root = '';
});

/** A Git checkout holding `files`, which this test removes afterwards. */
async function project(files: Record<string, string>, installAt?: string[]): Promise<string> {
  root = await makeRepo(files, installAt);
  return root;
}

async function conloca(cwd: string, args: string[]) {
  const result = await $`${CLI} ${args}`.cwd(cwd).quiet().nothrow();
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

/**
 * Everything under `dir`, Git's own files and empty folders included: kind, mode, time of the last write and content.
 * The time tells a file that was put back from one that was never written. Links are not followed.
 */
async function snapshot(dir: string): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  const walk = async (path: string): Promise<void> => {
    const info = await lstat(path);
    let content = '';
    if (info.isSymbolicLink()) content = await readlink(path);
    else if (info.isDirectory()) await Promise.all((await readdir(path)).map((name) => walk(join(path, name))));
    else content = await readFile(path, 'base64').catch((error: NodeJS.ErrnoException) => `${error.code} ${info.size}`);
    entries.set(path, `${info.mode} ${info.mtimeMs} ${content}`);
  };
  await walk(dir);
  return entries;
}

/** The paths under `dir` that were added, removed or changed since `before`. */
async function changedPaths(dir: string, before: Map<string, string>): Promise<string[]> {
  const after = await snapshot(dir);
  return [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path));
}

const MANIFEST = '{ "name": "bakery", "type": "module", "dependencies": { "astro": "^7.3.1" } }\n';
const STATIC_CONFIG = `import { defineConfig } from 'astro/config';

export default defineConfig({});
`;
const CMS_CONFIG = `import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { defineConfig } from 'astro/config';

export default defineConfig({
  integrations: [react(), conlocaCMS({ contentRoot: './cms' })],
});
`;
const CONTENT_CONFIG = `import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';

export const collections = { pages: conlocaPages(), ...conlocaFragments() };
`;
const SITE = { 'package.json': MANIFEST, 'astro.config.mjs': STATIC_CONFIG, 'src/pages/index.astro': '<h1>Hi</h1>\n' };
const CONNECT = ['connect', '--yes', '--no-install', '--no-build', '--site-url', 'https://bakery.example'];

interface Caller {
  args: string[];
  files: Record<string, string>;
  /** The sites.json this command reads. */
  sites: string;
  /** The folder the command runs in. */
  cwd?: string;
  installAt?: string[];
  says?: string;
}

const CALLERS: [string, Caller][] = [
  ['init .', { args: ['init', '.', 'data'], files: SITE, sites: 'content/sites.json' }],
  ['init ./content', { args: ['init', './content', 'shop'], files: SITE, sites: 'content/sites.json' }],
  [
    'init of a project folder named content',
    { args: ['init', 'content', 'shop'], files: {}, sites: 'content/content/sites.json' },
  ],
  ['astro setup', { args: ['astro', 'setup'], files: SITE, sites: 'content/sites.json' }],
  ['connect, which would write the starter', { args: CONNECT, files: SITE, sites: 'content/sites.json' }],
  ['connect --dry-run', { args: [...CONNECT, '--dry-run'], files: SITE, sites: 'content/sites.json' }],
  [
    'connect of a nested project with its own content root',
    {
      args: [...CONNECT, '--project', 'sites/a'],
      files: {
        'package.json': '{ "private": true, "workspaces": ["sites/*"] }\n',
        'sites/a/package.json': MANIFEST,
        'sites/a/astro.config.mjs': CMS_CONFIG,
        'sites/a/src/content.config.ts': CONTENT_CONFIG,
      },
      sites: 'sites/a/cms/sites.json',
      installAt: ['sites/a'],
    },
  ],
  [
    'create',
    {
      args: ['create', '.', '--no-install', '--no-git'],
      files: SITE,
      sites: 'content/sites.json',
      says: "is not empty — for an existing Astro site run 'conloca connect' instead",
    },
  ],
];

const OWN = `{
  "sites": {
    "bakery": { "locales": ["ka", "en"], "defaultLocale": "ka", "domains": { "ka": "bakery.example" } },
  }
}
`;

const INVALID: [string, string, string][] = [
  ['a trailing comma', OWN, 'line 4 column 3'],
  ['zero bytes', '', 'line 1 column 1'],
  ['an array', '[{ "bakery": {} }]\n', 'an array'],
  ['null', 'null\n', 'null'],
  ['a sites map that is a list', '{ "sites": ["bakery"], "globalLocales": ["ka"] }\n', '"sites"'],
  ['a sites map that is null', '{ "sites": null, "globalLocales": ["ka"] }\n', '"sites"'],
  ['a site that is no object', '{ "sites": { "default": null }, "globalLocales": ["ka"] }\n', '"default"'],
];

describe.each(CALLERS)('%s', (_, caller) => {
  const { args, files, sites, installAt, says = '' } = caller;

  /** Runs the command, which must refuse, name sites.json and leave every path as it was. */
  async function expectRefusal(dir: string, reason: string) {
    const before = await snapshot(dir);
    const { exitCode, stderr } = await conloca(dir, args);
    expect(await changedPaths(dir, before)).toEqual([]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain(join(dir, sites));
    expect(stderr).toContain(reason);
    expect(stderr).toContain(says);
    // A message for the site owner, not a stack.
    expect(stderr).not.toMatch(/^\s+at /m);
  }

  test.each(INVALID)('refuses %s before it writes anything', async (_label, text, reason) => {
    await expectRefusal(await project({ ...files, [sites]: text }, installAt), reason);
  });

  test('refuses a file it may not read before it writes anything', async () => {
    const dir = await project({ ...files, [sites]: OWN }, installAt);
    await chmod(join(dir, sites), 0);
    expect(await readFile(join(dir, sites)).catch((error: NodeJS.ErrnoException) => error.code)).toBe('EACCES');
    await expectRefusal(dir, 'EACCES');
    await chmod(join(dir, sites), 0o644);
    expect(await readFile(join(dir, sites), 'utf8')).toBe(OWN);
  });
});

test('a link to a missing file is no missing sites.json', async () => {
  const dir = await project(SITE);
  await mkdir(join(dir, 'content'));
  await symlink('elsewhere.json', join(dir, 'content/sites.json'));
  const before = await snapshot(dir);
  const { exitCode, stderr } = await conloca(dir, ['init', '.', 'shop']);
  expect(await changedPaths(dir, before)).toEqual([]);
  expect(exitCode).toBe(1);
  expect(stderr).toContain(`${join(dir, 'content/sites.json')} is a link to a file that does not exist`);
});

const BAKERY = {
  locales: ['ka', 'en'],
  defaultLocale: 'ka',
  domains: { ka: 'bakery.example', en: 'en.bakery.example' },
  base: '/shop/',
  mdxPages: './src/content/docs',
};
const NEW_SITE = { locales: ['en'], defaultLocale: 'en' };
const MODERN = { siteId: 'main', sites: { bakery: BAKERY, cafe: {} }, globalLocales: ['ka', 'en'], note: { own: 1 } };

describe('a valid sites.json', () => {
  test.each([
    ['init', ['init', '.', 'constructor'], 'constructor'],
    ['astro setup', ['astro', 'setup'], 'default'],
  ])('%s adds its site and keeps every other site and setting', async (_label, args, name) => {
    const dir = await project({ ...SITE, 'content/sites.json': JSON.stringify(MODERN) });
    expect((await conloca(dir, args)).exitCode).toBe(0);
    expect(await readFile(join(dir, 'content/sites.json'), 'utf8')).toBe(
      `${JSON.stringify({ ...MODERN, sites: { ...MODERN.sites, [name]: NEW_SITE } }, null, 2)}\n`,
    );
  });

  test.each([
    ['init', ['init', '.', 'default']],
    ['astro setup', ['astro', 'setup']],
  ])('%s leaves a file that lists its site alone, in either format', async (_label, args) => {
    for (const text of [
      '{"globalLocales":["ka"],  "sites":{"default":{"locales":["ka"]}}}',
      '{"default":  {"defaultLocale":"ka"}}',
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one project after the other.
      const dir = await project({ ...SITE, 'content/sites.json': text });
      // oxlint-disable-next-line no-await-in-loop -- one project after the other.
      expect((await conloca(dir, args)).exitCode).toBe(0);
      // oxlint-disable-next-line no-await-in-loop -- one project after the other.
      expect(await readFile(join(dir, 'content/sites.json'), 'utf8')).toBe(text);
      // oxlint-disable-next-line no-await-in-loop -- one project after the other.
      await rm(dir, { recursive: true });
    }
  });

  test('init turns the older format into a sites map and keeps its settings out of it', async () => {
    const older = { bakery: BAKERY, globalLocales: ['ka', 'en'], siteId: 'main' };
    const dir = await project({ ...SITE, 'content/sites.json': JSON.stringify(older) });
    expect((await conloca(dir, ['init', '.', 'shop'])).exitCode).toBe(0);
    expect(JSON.parse(await readFile(join(dir, 'content/sites.json'), 'utf8'))).toEqual({
      sites: { bakery: BAKERY, shop: NEW_SITE },
      globalLocales: ['ka', 'en'],
      siteId: 'main',
    });
  });

  test.each([
    ['the sites map', MODERN],
    ['the older format', { bakery: BAKERY, globalLocales: ['ka'] }],
  ])('connect writes only the address into %s', async (_label, config) => {
    const { base: _base, domains: _domains, ...bare } = BAKERY;
    const existing = 'sites' in config ? { ...config, sites: { bakery: bare } } : { ...config, bakery: bare };
    const dir = await project({
      ...SITE,
      'astro.config.mjs': CMS_CONFIG,
      'src/content.config.ts': CONTENT_CONFIG,
      'cms/sites.json': JSON.stringify(existing),
    });
    const { stdout } = await conloca(dir, CONNECT);
    expect(stdout).toMatch(/^changed +address: /m);
    const { sites: _sites, bakery: _bakery, ...settings } = { sites: 0, bakery: 0, ...config };
    expect(JSON.parse(await readFile(join(dir, 'cms/sites.json'), 'utf8'))).toEqual({
      ...settings,
      sites: { bakery: { ...bare, domains: { ka: 'bakery.example' } } },
    });
  });

  test('connect writes nothing when a site has no locales to give the address to', async () => {
    const dir = await project({ ...SITE, 'content/sites.json': '{ "sites": { "default": {} } }\n' });
    const before = await snapshot(dir);
    const { exitCode, stderr } = await conloca(dir, CONNECT);
    expect(await changedPaths(dir, before)).toEqual([]);
    expect(exitCode).toBe(1);
    expect(stderr).toContain(join(dir, 'content/sites.json'));
  });
});
