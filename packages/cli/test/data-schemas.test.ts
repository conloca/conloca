import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { type DataSchemasWiring, wireDataSchemas } from '../src/lib/connect/data-schemas.js';
import { writeEdits } from '../src/lib/connect/step.js';
import { readCliManifest, renderPackageJson } from '../src/lib/project-template.js';
import {
  CONTENT_CONFIG_TEMPLATE,
  DATA_SCHEMAS_TEMPLATE,
  renderAstroConfig,
  TYPIA_TSCONFIG_TEMPLATE,
  TYPIA_VITE_TEMPLATE,
} from '../src/templates/project-files.js';

/** astro.config.mjs as `conloca connect` leaves a site it set up. */
function connectedConfig(cmsOptions: string, extra = ''): string {
  return `import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { conlocaCloud } from '@conloca/cloud-astro';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://www.example.com',${extra}
  integrations: [
    react(),
    conlocaCMS(${cmsOptions}),
    conlocaCloud(),
  ],
});
`;
}

const STARTER_OPTIONS =
  "{ contentRoot: './content', puckConfigPath: './src/puck.config.tsx', layout: './src/layouts/Layout.astro' }";

/** The content config connect writes for a starter site. */
const CONNECT_CONTENT_CONFIG = `import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';

export const collections = {
  pages: conlocaPages(),
  ...conlocaFragments(),
};
`;

const PACKAGE_JSON = `${JSON.stringify({ name: 'site', dependencies: { astro: '^7.3.1' } }, null, 2)}\n`;

const CONNECTED = {
  'package.json': PACKAGE_JSON,
  'astro.config.mjs': connectedConfig(STARTER_OPTIONS),
  'src/content.config.ts': CONNECT_CONTENT_CONFIG,
};

let dir = '';

afterEach(async () => {
  if (dir !== '') await rm(dir, { recursive: true, force: true });
  dir = '';
});

async function makeSite(files: Record<string, string>): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'conloca-data-schemas-'));
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }),
  );
  return dir;
}

function editOf(result: DataSchemasWiring, path: string): string | undefined {
  return result.edits.find((edit) => edit.path === join(dir, path))?.after;
}

function newFiles(result: DataSchemasWiring): string[] {
  const files = result.edits.filter((edit) => edit.before === null).map((edit) => relative(dir, edit.path));
  files.sort();
  return files;
}

/** What the package manager does for the packages the wiring asks for. */
async function addDependencies(site: string, packages: [string, string][]): Promise<void> {
  const path = join(site, 'package.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  for (const [name, range] of packages) manifest.dependencies[name] = range;
  await writeFile(path, JSON.stringify(manifest));
}

describe('wireDataSchemas on a site connect set up', () => {
  test('adds schemasPath, assetsPath and the Typia plugin to astro.config', async () => {
    await makeSite(CONNECTED);
    const after = editOf(await wireDataSchemas(dir), 'astro.config.mjs');
    expect(after).toContain("schemasPath: './src/schemas/data.ts'");
    expect(after).toContain("assetsPath: './public/media'");
    expect(after).toContain('plugins: [...schemaTypia()]');
    expect(after).toContain("import { schemaTypia } from './typia-vite.mjs';");
  });

  test('declares the data collections in content.config.ts', async () => {
    await makeSite(CONNECTED);
    const after = editOf(await wireDataSchemas(dir), 'src/content.config.ts');
    expect(after).toContain('...conlocaData({ dataSchemas })');
    expect(after).toContain("import { dataSchemas } from './schemas/data';");
  });

  test('writes the schema scaffold as new files and asks for the Typia packages', async () => {
    await makeSite(CONNECTED);
    const result = await wireDataSchemas(dir);
    expect(newFiles(result)).toEqual([
      'public/media/.gitkeep',
      'src/schemas/data.ts',
      'tsconfig.typia.json',
      'typia-vite.mjs',
    ]);
    expect(result.packages).toEqual([
      ['@ttsc/unplugin', '0.35.0'],
      ['ttsc', '0.35.0'],
      ['typia', '^14.0.6'],
      ['@typescript/native', 'npm:typescript@~7.0.2'],
    ]);
    expect(result.state).toBe('changed');
  });

  test('the schema scaffold declares settings as a single-entry collection with defineDataSchema', () => {
    expect(DATA_SCHEMAS_TEMPLATE).toContain("import { defineDataSchema } from '@conloca/astro-cms/page-schemas';");
    expect(DATA_SCHEMAS_TEMPLATE).not.toContain('defineHostSchema');
    expect(DATA_SCHEMAS_TEMPLATE).toContain("label: 'Site settings',\n    single: true,");
    expect(DATA_SCHEMAS_TEMPLATE).toContain("titleField: 'name',");
  });

  test('is done after its edits are written', async () => {
    await makeSite(CONNECTED);
    const result = await wireDataSchemas(dir);
    await writeEdits(result.edits);
    await addDependencies(dir, result.packages);
    expect(await wireDataSchemas(dir)).toMatchObject({ state: 'done', edits: [], packages: [] });
  });
});

/** The wiring of a connected site declaring `dependencies`, with the `installed` versions in its node_modules. */
async function wiringWith(
  dependencies: Record<string, string>,
  installed: Record<string, string> = {},
): Promise<DataSchemasWiring> {
  const manifest = { name: 'site', dependencies: { astro: '^7.3.1', ...dependencies } };
  await makeSite({
    ...CONNECTED,
    'package.json': JSON.stringify(manifest),
    ...Object.fromEntries(
      Object.entries(installed).map(([name, version]) => [
        `node_modules/${name}/package.json`,
        JSON.stringify({ name: 'typescript', version }),
      ]),
    ),
  });
  return wireDataSchemas(dir);
}

/** What the wiring asks for beyond the Typia packages. */
async function typescriptPackages(
  dependencies: Record<string, string>,
  installed?: Record<string, string>,
): Promise<[string, string][]> {
  const { packages } = await wiringWith(dependencies, installed);
  return packages.filter(([name]) => !['@ttsc/unplugin', 'ttsc', 'typia'].includes(name));
}

describe('wireDataSchemas and the TypeScript ttsc compiles with', () => {
  const NATIVE: [string, string] = ['@typescript/native', 'npm:typescript@~7.0.2'];

  test('asks for none when the site declares TypeScript 7.0, or has it installed from a wider range', async () => {
    expect(await typescriptPackages({ typescript: '~7.0.2' })).toEqual([]);
    expect(await typescriptPackages({ typescript: '7.0.2' })).toEqual([]);
    expect(await typescriptPackages({ typescript: '^7.0.2' }, { typescript: '7.0.2' })).toEqual([]);
  });

  test('adds TypeScript 7.0 beside a 7.1 of the site, which it leaves as declared', async () => {
    expect(await typescriptPackages({ typescript: '^7.1.2' })).toEqual([NATIVE]);
    expect(await typescriptPackages({ typescript: '^7.0.2' })).toEqual([NATIVE]);
    expect(await typescriptPackages({ typescript: '^7.0.2' }, { typescript: '7.1.2' })).toEqual([NATIVE]);
  });

  test('leaves TypeScript 7.1 alone in a site on a typia that compiles with it', async () => {
    expect(await typescriptPackages({ typescript: '^7.1.2', typia: '^15.7.0' })).toEqual([]);
    expect(await typescriptPackages({ tsgo: 'npm:typescript@^7.1.2', typia: '^15.7.0' })).toEqual([]);
  });

  test('needs you when the site aliases TypeScript 7.1: ttsc refuses a second alias', async () => {
    for (const result of [
      await wiringWith({ typescript: '^6.0.3', tsgo: 'npm:typescript@^7.1.0' }),
      await wiringWith({ tsgo: 'npm:typescript@latest' }),
      await wiringWith({ tsgo: 'npm:typescript@^7.0.2' }, { tsgo: '7.1.2' }),
    ]) {
      expect(result).toMatchObject({ state: 'needs-you', edits: [], packages: [] });
      expect(result.message).toContain('as tsgo, which typia 14 does not compile with');
      expect(result.lines).toEqual(['"tsgo": "npm:typescript@~7.0.2"']);
    }
  });

  test("adds native TypeScript when the site declares none: a TypeScript 6 already installed meets ttsc's peer", async () => {
    expect(await typescriptPackages({})).toEqual([NATIVE]);
  });

  test('adds native TypeScript when the declared range names no major', async () => {
    expect(await typescriptPackages({ typescript: 'latest' })).toEqual([NATIVE]);
  });

  test('adds native TypeScript under an alias beside the TypeScript 6 @astrojs/check needs', async () => {
    expect(await typescriptPackages({ '@astrojs/check': '^0.9.10', typescript: '^6.0.3' })).toEqual([NATIVE]);
  });

  test('declares TypeScript 6 for @astrojs/check alone, and raises TypeScript 5 to it, the lowest ttsc accepts', async () => {
    const both: [string, string][] = [['typescript', '^6.0.3'], NATIVE];
    expect(await typescriptPackages({ '@astrojs/check': '^0.9.10' })).toEqual(both);
    expect(await typescriptPackages({ typescript: '~5.9.3' })).toEqual(both);
  });

  test('keeps a TypeScript 7.0 alias the site already declares', async () => {
    expect(await typescriptPackages({ typescript: '^6.0.3', tsgo: 'npm:typescript@~7.0.2' })).toEqual([]);
    expect(await typescriptPackages({ tsgo: 'npm:typescript@^7.0.2' }, { tsgo: '7.0.2' })).toEqual([]);
  });

  test('adds native TypeScript beside an alias below 7, which ttsc skips', async () => {
    expect(await typescriptPackages({ typescript: '^6.0.3', ts6: 'npm:typescript@^6.0.3' })).toEqual([NATIVE]);
  });
});

describe('wireDataSchemas on a site that already has parts of it', () => {
  test('keeps the vite plugins the site has, appends the Typia one, and is done on a second run', async () => {
    await makeSite({
      ...CONNECTED,
      'astro.config.mjs': connectedConfig(STARTER_OPTIONS, '\n  vite: { plugins: [tailwind()] },'),
    });
    const result = await wireDataSchemas(dir);
    expect(editOf(result, 'astro.config.mjs')).toContain('plugins: [tailwind(), ...schemaTypia()]');

    await writeEdits(result.edits);
    await addDependencies(dir, result.packages);
    expect(await wireDataSchemas(dir)).toMatchObject({ state: 'done', edits: [], packages: [] });
    const config = await readFile(join(dir, 'astro.config.mjs'), 'utf8');
    expect(config.match(/schemaTypia/g)).toHaveLength(2);
  });

  test('keeps a schemasPath of its own, imports dataSchemas from it in content.config.ts, and is done on a second run', async () => {
    await makeSite({
      ...CONNECTED,
      'astro.config.mjs': connectedConfig("{ contentRoot: './content', schemasPath: './src/cms/schemas.ts' }"),
    });
    const result = await wireDataSchemas(dir);
    expect(editOf(result, 'src/content.config.ts')).toContain("import { dataSchemas } from './cms/schemas';");
    const config = editOf(result, 'astro.config.mjs');
    expect(config).toContain("schemasPath: './src/cms/schemas.ts'");
    expect(config).not.toContain('schemaTypia');
    expect(newFiles(result)).toEqual(['public/media/.gitkeep']);
    expect(result.packages).toEqual([]);

    await writeEdits(result.edits);
    expect(await wireDataSchemas(dir)).toMatchObject({ state: 'done', edits: [], packages: [] });
  });

  test('never overwrites an existing src/schemas/data.ts', async () => {
    await makeSite({ ...CONNECTED, 'src/schemas/data.ts': 'export const dataSchemas = {};\n' });
    const result = await wireDataSchemas(dir);
    expect(editOf(result, 'src/schemas/data.ts')).toBeUndefined();
    expect(newFiles(result)).not.toContain('src/schemas/data.ts');
  });

  test('writes src/content.config.ts when the site has no content config', async () => {
    const { 'src/content.config.ts': _, ...withoutContentConfig } = CONNECTED;
    await makeSite(withoutContentConfig);
    expect(editOf(await wireDataSchemas(dir), 'src/content.config.ts')).toBe(CONTENT_CONFIG_TEMPLATE);
  });

  test('edits the content config the site has where it is', async () => {
    const { 'src/content.config.ts': _, ...withoutContentConfig } = CONNECTED;
    await makeSite({ ...withoutContentConfig, 'src/content/config.ts': CONNECT_CONTENT_CONFIG });
    const result = await wireDataSchemas(dir);
    expect(editOf(result, 'src/content/config.ts')).toContain("import { dataSchemas } from '../schemas/data';");
    expect(editOf(result, 'src/content.config.ts')).toBeUndefined();
  });

  test('adds conlocaData to an empty collections object', async () => {
    await makeSite({ ...CONNECTED, 'src/content.config.ts': 'export const collections = {};\n' });
    const after = editOf(await wireDataSchemas(dir), 'src/content.config.ts');
    expect(after).toContain('...conlocaData({ dataSchemas })');
    // A file without strings shows no quote style to keep, so recast picks its own.
    expect(after).toMatch(/import \{ conlocaData \} from ['"]@conloca\/astro-cms\/node\/content['"];/);
    expect(after).toMatch(/import \{ dataSchemas \} from ['"]\.\/schemas\/data['"];/);
  });

  test('puts the media folder inside a custom publicDir', async () => {
    await makeSite({
      ...CONNECTED,
      'astro.config.mjs': connectedConfig(STARTER_OPTIONS, "\n  publicDir: './static',"),
    });
    const result = await wireDataSchemas(dir);
    expect(editOf(result, 'astro.config.mjs')).toContain("assetsPath: './static/media'");
    expect(newFiles(result)).toContain('static/media/.gitkeep');
  });
});

describe('wireDataSchemas on a site made with conloca create', () => {
  test('is done', async () => {
    await makeSite({
      'package.json': renderPackageJson({ name: 'site', manifest: await readCliManifest() }),
      'astro.config.mjs': renderAstroConfig('default'),
      'src/content.config.ts': CONTENT_CONFIG_TEMPLATE,
      'src/schemas/data.ts': DATA_SCHEMAS_TEMPLATE,
      'public/media/.gitkeep': '',
      'typia-vite.mjs': TYPIA_VITE_TEMPLATE,
      'tsconfig.typia.json': TYPIA_TSCONFIG_TEMPLATE,
    });
    expect(await wireDataSchemas(dir)).toMatchObject({ state: 'done', edits: [], packages: [] });
  });
});

/** A stand-in package `main` whose entry, and `./vite`, is `source`. */
function stubPackage(main: string, source: string) {
  return {
    [`node_modules/${main}/package.json`]: JSON.stringify({
      name: main,
      type: 'module',
      exports: { '.': './index.js', './vite': './index.js' },
    }),
    [`node_modules/${main}/index.js`]: source,
  };
}

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
/** The example site's install, which carries the real @ttsc/unplugin the scaffold uses. */
const EXAMPLE_NODE_MODULES = join(REPO_ROOT, 'example', 'website-with-cms', 'node_modules');

type TransformHook = ((code: string, id: string) => void) | { filter?: { id?: RegExp } };

/** The parts of a ttsc Vite or Rolldown plugin these tests read. */
interface TtscPlugin {
  name: string;
  transform?: TransformHook;
  configResolved?: (this: { meta: { rolldownVersion: string } }, config: ResolvedConfig) => void;
}

interface OptimizeDeps {
  rolldownOptions?: { plugins?: TtscPlugin[] };
}

interface ResolvedConfig {
  command: 'serve';
  root: string;
  resolve: { alias: never[] };
  server: { watch: object };
  build: object;
  optimizeDeps: OptimizeDeps;
  environments: { client: { optimizeDeps: OptimizeDeps } };
}

/** The plugins whose transform Vite or Rolldown calls for `id`: a hook's `filter.id` decides, as it does there. */
function transformersOf(plugins: TtscPlugin[], id: string): string[] {
  return plugins
    .filter(({ transform }) => {
      if (transform === undefined) return false;
      if (typeof transform === 'function') return true;
      return transform.filter?.id?.test(id) ?? true;
    })
    .map(({ name }) => name);
}

describe('typia-vite.mjs', () => {
  test("builds ttsc's plugins before handing Vite the transform, so a cold cache cannot outlast Astro's 60 s module load", async () => {
    // Stand-ins for ttsc and @ttsc/unplugin that record the order they are called in.
    await makeSite({
      'typia-vite.mjs': TYPIA_VITE_TEMPLATE,
      ...stubPackage(
        'ttsc',
        'export class TtscCompiler { constructor(c) { this.c = c; } prepare() { globalThis.calls.push(["prepare", this.c.tsconfig]); return []; } }',
      ),
      ...stubPackage(
        '@ttsc/unplugin',
        'export default (o) => { globalThis.calls.push(["plugin", o.project]); return { name: "ttsc" }; };',
      ),
    });
    const calls: [string, string][] = [];
    Object.assign(globalThis, { calls });
    const { schemaTypia } = await import(join(dir, 'typia-vite.mjs'));
    expect(schemaTypia()).toEqual([{ name: 'ttsc' }]);
    const tsconfig = join(await realpath(dir), 'tsconfig.typia.json');
    expect(calls).toEqual([
      ['prepare', tsconfig],
      ['plugin', tsconfig],
    ]);
  });

  test("keeps Astro's own aliases from ttsc, which prints a line for each, and passes on the site's", async () => {
    await makeSite({
      'typia-vite.mjs': TYPIA_VITE_TEMPLATE,
      ...stubPackage('ttsc', 'export class TtscCompiler { prepare() { return []; } }'),
      ...stubPackage(
        '@ttsc/unplugin',
        'export default () => ({ name: "ttsc", configResolved(config) { globalThis.ttscConfig = config; } });',
      ),
    });
    const { schemaTypia } = await import(join(dir, 'typia-vite.mjs'));
    const site = [
      { find: '~mine', replacement: './src/mine' },
      { find: 'astro:schema', replacement: 'my-schema' },
    ];
    const astro = [
      { find: 'randombytes', replacement: 'randombytes/browser' },
      { find: 'astro:middleware', replacement: 'astro/virtual-modules/middleware.js' },
      { find: 'astro:schema', replacement: 'astro/zod' },
      { find: 'astro:components', replacement: 'astro/components' },
    ];
    schemaTypia()[0].configResolved({ root: dir, resolve: { alias: [...site, ...astro] } });
    expect(globalThis).toHaveProperty('ttscConfig', { root: dir, resolve: { alias: site } });
  });

  test('hands ttsc only the schema modules, in the dependency scan as in the transform', async () => {
    // The real @ttsc/unplugin, borrowed from the example's install; only ttsc's slow prepare() is stood in for.
    await makeSite({
      'typia-vite.mjs': TYPIA_VITE_TEMPLATE,
      ...stubPackage('ttsc', 'export class TtscCompiler { prepare() { return []; } }'),
    });
    await mkdir(join(dir, 'node_modules', '@ttsc'));
    await symlink(
      join(EXAMPLE_NODE_MODULES, '@ttsc', 'unplugin'),
      join(dir, 'node_modules', '@ttsc', 'unplugin'),
      'dir',
    );
    const { schemaTypia } = await import(join(dir, 'typia-vite.mjs'));
    const plugins: TtscPlugin[] = schemaTypia();

    // A dev server's resolved config: ttsc installs its dependency-scan plugin into each optimizeDeps here.
    const config: ResolvedConfig = {
      command: 'serve',
      root: dir,
      resolve: { alias: [] },
      server: { watch: {} },
      build: {},
      optimizeDeps: {},
      environments: { client: { optimizeDeps: {} } },
    };
    for (const plugin of plugins) plugin.configResolved?.call({ meta: { rolldownVersion: '1.0.0' } }, config);
    const all = [
      ...plugins,
      ...(config.optimizeDeps.rolldownOptions?.plugins ?? []),
      ...(config.environments.client.optimizeDeps.rolldownOptions?.plugins ?? []),
    ];

    expect(transformersOf(all, join(REPO_ROOT, 'packages', 'cms-spa', 'src', 'main.tsx'))).toEqual([]);
    expect(transformersOf(all, join(dir, 'src', 'puck.config.tsx'))).toEqual([]);
    expect(transformersOf(all, join(dir, 'src', 'schemas', 'data.ts'))).toEqual([
      'ttsc-unplugin',
      'ttsc-dependency-scan',
      'ttsc-dependency-scan',
    ]);
  });
});

/** Whether the written typia-vite.mjs compiles the module `id`. */
const transforms = (vite: string | undefined, id: string) => {
  const pattern = /const SCHEMAS = \/(.+)\/;/.exec(vite ?? '')?.[1];
  return pattern !== undefined && new RegExp(pattern).test(id);
};

describe('wireDataSchemas on a site with its own srcDir', () => {
  test.each([
    ['./app', 'app/'],
    ['.', ''],
    ['site-a/source', 'site-a/source/'],
  ])('puts the schemas in srcDir %s and compiles them there', async (srcDir, prefix) => {
    const site = await makeSite({
      'package.json': PACKAGE_JSON,
      'astro.config.mjs': connectedConfig(STARTER_OPTIONS, `\n  srcDir: '${srcDir}',`),
      [`${prefix}content.config.ts`]: CONNECT_CONTENT_CONFIG,
    });
    const result = await wireDataSchemas(site);
    expect(editOf(result, 'astro.config.mjs')).toContain(`schemasPath: './${prefix}schemas/data.ts'`);
    expect(editOf(result, `${prefix}content.config.ts`)).toContain("from './schemas/data'");
    expect(editOf(result, `${prefix}schemas/data.ts`)).toBe(DATA_SCHEMAS_TEMPLATE);
    expect(editOf(result, 'tsconfig.typia.json')).toContain(`"include": ["${prefix}schemas/**/*.ts"]`);
    const vite = editOf(result, 'typia-vite.mjs');
    expect(transforms(vite, `${site}/${prefix}schemas/data.ts`)).toBe(true);
    expect(transforms(vite, `${site}/node_modules/other/schemas/data.ts`)).toBe(false);

    await writeEdits(result.edits);
    await addDependencies(site, result.packages);
    expect((await wireDataSchemas(site)).state).toBe('done');
  });

  test('needs you when it cannot read srcDir, but not for a site that names its schemas', async () => {
    const extra = '\n  srcDir: folder,';
    const site = await makeSite({ ...CONNECTED, 'astro.config.mjs': connectedConfig(STARTER_OPTIONS, extra) });
    const result = await wireDataSchemas(site);
    expect(result.state).toBe('needs-you');
    expect(result.message).toContain('srcDir as a plain string');
    expect(result.edits).toEqual([]);

    const named = STARTER_OPTIONS.replace('{', "{ schemasPath: './lib/schemas.ts', assetsPath: './public',");
    await writeFile(join(site, 'astro.config.mjs'), connectedConfig(named, extra));
    await mkdir(join(site, 'public'));
    expect((await wireDataSchemas(site)).state).toBe('done');
  });
});

describe('wireDataSchemas on a config it cannot edit', () => {
  test('needs you, with the lines to add, and writes nothing', async () => {
    await makeSite({ ...CONNECTED, 'astro.config.mjs': 'export default makeConfig();\n' });
    const result = await wireDataSchemas(dir);
    expect(result.state).toBe('needs-you');
    expect(result.edits).toEqual([]);
    expect(result.lines?.join('\n')).toContain("schemasPath: './src/schemas/data.ts'");
  });

  test('needs you when publicDir is computed', async () => {
    await makeSite({
      ...CONNECTED,
      'astro.config.mjs': connectedConfig(STARTER_OPTIONS, "\n  publicDir: resolve('x'),"),
    });
    const result = await wireDataSchemas(dir);
    expect(result.state).toBe('needs-you');
    expect(result.edits).toEqual([]);
    expect(result.message).toContain('publicDir');
  });

  test('writes the scaffold once the needs-you lines are pasted in', async () => {
    await makeSite({
      ...CONNECTED,
      'astro.config.mjs': `import { schemaTypia } from './typia-vite.mjs';\n${connectedConfig(
        "{ contentRoot: './content', schemasPath: './src/schemas/data.ts', assetsPath: './x/media' }",
        "\n  publicDir: resolve('x'),\n  vite: { plugins: [...schemaTypia()] },",
      )}`,
    });
    const result = await wireDataSchemas(dir);
    expect(result.state).toBe('changed');
    expect(editOf(result, 'astro.config.mjs')).toBeUndefined();
    expect(newFiles(result)).toEqual([
      'src/schemas/data.ts',
      'tsconfig.typia.json',
      'typia-vite.mjs',
      'x/media/.gitkeep',
    ]);
  });
});
