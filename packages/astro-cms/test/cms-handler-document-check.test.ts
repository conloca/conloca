import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystemContentAPI } from '@conloca/content-api/node';
import { defineFragmentComponents } from '@conloca/mdx/render';
import { EDITOR_DESCRIPTORS_ENV_VAR } from '../src/editor-descriptors.js';

// The handler reads the routed site and its render module from Astro's virtual modules, which only resolve inside an
// Astro dev server.
mock.module('virtual:conloca-config', () => ({ default: { contentSite: 'main' } }));
mock.module('virtual:conloca-fragment-components', () => ({
  loadFragmentComponents: async () => ({
    fragmentComponents: defineFragmentComponents({ components: { Callout: () => null } }),
  }),
}));

const { ALL } = await import('../src/cms-handler.js');

const HANDLER_ENV = ['CONLOCA_CONTENT_ROOT', 'CONLOCA_CANVAS_DIR', EDITOR_DESCRIPTORS_ENV_VAR] as const;

/** The schemas module's descriptor: a `tone` of `info` only, and no Callout directly inside another. */
const callout = {
  name: 'Callout',
  kind: 'flow',
  hasChildren: true,
  disallow: ['Callout'],
  props: [{ name: 'tone', type: 'string', options: [{ value: 'info', label: 'Info' }] }],
};

/** Creates a live document page through the local API. */
async function create(pathname: string, mdx: string): Promise<Response> {
  const request = new Request('http://localhost:4321/__cms/api/content', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      site: 'main',
      kind: 'page',
      type: 'mdx',
      collection: 'pages',
      mdxPageSource: 'native',
      locales: { en: { pathname, meta: { title: 'Guide' }, content: { mdx } } },
    }),
  });
  // SAFETY: the catch-all route reads only the params and request of the context Astro hands it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  return ALL({ params: { path: 'api/content' }, request } as never);
}

describe('a local write of a document page', () => {
  let root: string;
  const savedEnv: Partial<Record<(typeof HANDLER_ENV)[number], string>> = {};

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'conloca-document-check-'));
    const contentRoot = join(root, 'content');
    await mkdir(contentRoot, { recursive: true });
    await writeFile(
      join(contentRoot, 'sites.json'),
      JSON.stringify({ sites: { main: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
    );
    await writeFile(join(root, 'schemas.mjs'), `export const mdxComponents = [${JSON.stringify(callout)}];\n`);
    for (const key of HANDLER_ENV) savedEnv[key] = process.env[key];
    process.env.CONLOCA_CONTENT_ROOT = contentRoot;
    process.env.CONLOCA_CANVAS_DIR = join(root, 'canvas');
    process.env[EDITOR_DESCRIPTORS_ENV_VAR] = JSON.stringify({
      schemasPath: join(root, 'schemas.mjs'),
      registry: { contentRoot, componentFolders: [], projectRoot: root },
    });
  });

  afterEach(async () => {
    for (const key of HANDLER_ENV) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    FileSystemContentAPI.clearCaches();
    await rm(root, { recursive: true, force: true });
  });

  test("is refused for the prop types and nesting the editor's save check refuses", async () => {
    expect(await (await create('/tone', '<Callout tone="loud" />\n')).json()).toMatchObject({
      error: { message: 'Callout prop "tone" must be one of info (line 1).' },
    });
    expect(await (await create('/nested', '<Callout>\n\n<Callout />\n\n</Callout>\n')).json()).toMatchObject({
      error: { message: "Callout can't go directly inside Callout (line 3)." },
    });
    expect(await (await create('/unknown', '<Other />\n')).json()).toMatchObject({
      error: { message: expect.stringContaining('<Other>') },
    });
  });

  test('is accepted with declared components used as the schemas module describes them', async () => {
    const response = await create('/guide', '# Guide\n\n<Callout tone="info">\n\nHello\n\n</Callout>\n');
    expect(response.status).toBe(201);
  });
});
