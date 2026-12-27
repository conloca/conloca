import { expect, test } from 'bun:test';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { $ } from 'bun';
import { makeRepo } from './fixture-repo.js';

const CLI = join(import.meta.dir, '..', 'dist', 'conloca.js');
/** Our own names for the preview kinds: a person reading doctor's output finds them explained nowhere. */
const OWN_NAMES = /\bd[2348]\b/i;

const SITE = {
  'package.json': JSON.stringify({ name: 'site', dependencies: { '@conloca/cloud-astro': '*' } }),
  'content/sites.json': JSON.stringify({
    sites: { default: { locales: ['en'], defaultLocale: 'en', domains: { en: 'www.example.com' } } },
    globalLocales: ['en'],
  }),
};
const config = (options: string, settings = '') =>
  [
    "import node from '@astrojs/node';",
    "import { conlocaCMS } from '@conloca/astro-cms/node';",
    "import { conlocaCloud } from '@conloca/cloud-astro';",
    `export default { ${settings} integrations: [conlocaCMS({}), conlocaCloud(${options})] };`,
  ].join('\n');
const ADAPTER = "adapter: node({ mode: 'standalone' }),";
/** The wrangler.jsonc of a site that previewed next to itself, whose dispatcher a separate deploy has to give up. */
const DISPATCHER = JSON.stringify({ name: 'site', main: '.conloca/dispatcher/index.mjs' });

/** Each preview kind, with a line only that kind's report has. */
const KINDS: [name: string, files: Record<string, string>, says: string][] = [
  ['no preview', { 'astro.config.mjs': config('{}') }, 'previewBuild is not set'],
  [
    "the site's own build",
    { 'astro.config.mjs': config('{ previewBuild: {} }', ADAPTER) },
    "drafts render in the site's own build, through its adapter",
  ],
  [
    'next to a static site',
    { 'astro.config.mjs': config('{ previewBuild: {} }'), 'wrangler.jsonc': '{ "name": "site" }' },
    'the preview server runs next to the static site on Cloudflare Workers',
  ],
  [
    'a separate deploy',
    { 'astro.config.mjs': config('{ previewBuild: { separate: true } }'), 'wrangler.jsonc': DISPATCHER },
    'a separate preview deploy',
  ],
  [
    'a removed preview server',
    { 'astro.config.mjs': config('{ previewBuild: { adapter: node() } }', ADAPTER) },
    'remove previewBuild.adapter',
  ],
  ['options doctor cannot read', { 'astro.config.mjs': config('{ previewBuild }') }, 'doctor cannot read previewBuild'],
  ['an unreadable config', {}, 'astro config could not be read'],
];

for (const [name, files, says] of KINDS) {
  test(`doctor describes previews in words: ${name}`, async () => {
    const dir = await makeRepo({ ...SITE, ...files });
    try {
      // A folder in the config's place exists but cannot be read, whoever runs the test.
      if (!('astro.config.mjs' in files)) await mkdir(join(dir, 'astro.config.mjs'));
      const text = await $`${CLI} doctor ${dir}`.quiet().nothrow();
      const json = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(text.stdout.toString()).toContain(says);
      expect(text.stdout.toString()).not.toMatch(OWN_NAMES);
      expect(json.stdout.toString()).toContain('"problems":');
      expect(json.stdout.toString()).not.toMatch(OWN_NAMES);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
