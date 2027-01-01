import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';
import { agentSkill } from '@conloca/cloud-astro';
import { $ } from 'bun';
import {
  type ConnectIo,
  type ConnectOptions,
  type ConnectReport,
  type ConnectStepId,
  exitCodeOf,
  olderPackages,
  runConnect,
} from '../src/commands/connect.js';
import { setup } from '../src/commands/setup.js';
import { wireDataSchemas } from '../src/lib/connect/data-schemas.js';
import * as projectModule from '../src/lib/project-module.js';
import { readCliManifest } from '../src/lib/project-template.js';
import { makeRepo as newRepo, OLD_WORKFLOW, PACKAGE_DIR, treeHashes } from './fixture-repo.js';
import { unsatisfiablePeers } from './peer-ranges.js';

const STATIC_CONFIG = `import { defineConfig } from 'astro/config';

export default defineConfig({ site: 'https://www.example.com' });
`;

const CMS_CONFIG = `import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://www.example.com',
  integrations: [react(), conlocaCMS({ contentRoot: './content' })],
});
`;

const TO = (await readCliManifest()).version;

const ALL_PACKAGES = {
  '@astrojs/react': '^6.0.5',
  '@conloca/astro-cms': TO,
  '@conloca/cloud-astro': TO,
  '@vitejs/plugin-react': '^5.2.0',
  astro: '^7.3.1',
};

function packageJson(dependencies: Record<string, string>): string {
  const manifest = { name: 'site', type: 'module', scripts: { build: 'astro build' }, dependencies };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function sitesJson(site: { domains?: Record<string, string> } = {}): string {
  const config = { sites: { default: { locales: ['en'], defaultLocale: 'en', ...site } }, globalLocales: ['en'] };
  return `${JSON.stringify(config, null, 2)}\n`;
}

const WIRED_CONTENT = `import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';

export const collections = { pages: conlocaPages(), ...conlocaFragments() };
`;

const FRESH_NPM = {
  'package.json': packageJson({ astro: '^7.3.1' }),
  'package-lock.json': '{}\n',
  'astro.config.mjs': STATIC_CONFIG,
  'src/pages/index.astro': '<h1>Hello</h1>\n',
};

const inApp = (config: string) => config.replace('defineConfig({', "defineConfig({ srcDir: './app',");
const APP_SITE = {
  'package.json': FRESH_NPM['package.json'],
  'astro.config.mjs': inApp(STATIC_CONFIG),
  'app/pages/index.astro': '<h1>Hello</h1>\n',
};

const FRESH_PNPM = {
  'package.json': FRESH_NPM['package.json'],
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  'astro.config.mjs': STATIC_CONFIG,
  'src/pages/index.astro': FRESH_NPM['src/pages/index.astro'],
};

const PNPM_WITH_CMS = {
  'package.json': packageJson(ALL_PACKAGES),
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  'astro.config.mjs': CMS_CONFIG,
  'content/sites.json': sitesJson(),
  'src/content.config.ts': WIRED_CONTENT,
};

const BUN_MONOREPO = {
  'package.json': `${JSON.stringify({ name: 'repo', private: true, workspaces: ['sites/*'] }, null, 2)}\n`,
  'bun.lock': '{}\n',
  'sites/a/package.json': packageJson(ALL_PACKAGES),
  'sites/a/astro.config.mjs': CMS_CONFIG,
  'sites/a/content/sites.json': sitesJson(),
  'sites/a/src/content.config.ts': WIRED_CONTENT,
  'sites/b/package.json': packageJson({ astro: '^7.3.1' }),
  'sites/b/astro.config.mjs': STATIC_CONFIG,
};

const D3_CONFIG = `import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { conlocaCloud } from '@conloca/cloud-astro';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://www.example.com',
  integrations: [react(), conlocaCMS({ contentRoot: './content' }), conlocaCloud({ repoUri: 'o/r', previewBuild: {} })],
});
`;

const D3_WRANGLER = '{\n  // the site\n  "name": "site",\n  "compatibility_date": "2026-03-15"\n}\n';
const D3_SITE = {
  ...PNPM_WITH_CMS,
  'astro.config.mjs': D3_CONFIG,
  'content/sites.json': sitesJson({ domains: { en: 'www.example.com' } }),
  'wrangler.jsonc': D3_WRANGLER,
};
/** A static site with previewBuild and no Cloudflare config: where it deploys is the host's to say. */
const STATIC_PREVIEW = Object.fromEntries(Object.entries(D3_SITE).filter(([path]) => path !== 'wrangler.jsonc'));
/** A site with @astrojs/node and previewBuild: d8 on the site server. */
const NODE_SITE = {
  ...STATIC_PREVIEW,
  'astro.config.mjs': D3_CONFIG.replace(
    "import { defineConfig } from 'astro/config';",
    "import node from '@astrojs/node';\nimport { defineConfig } from 'astro/config';",
  ).replace(
    "  site: 'https://www.example.com',\n",
    "  site: 'https://www.example.com',\n  adapter: node({ mode: 'standalone' }),\n",
  ),
};
const VERCEL_ISR_SITE = {
  ...STATIC_PREVIEW,
  'vercel.json': '{}\n',
  'astro.config.mjs': D3_CONFIG.replace(
    "import { defineConfig } from 'astro/config';",
    "import vercel from '@astrojs/vercel';\nimport { defineConfig } from 'astro/config';",
  ).replace(
    "  site: 'https://www.example.com',\n",
    "  site: 'https://www.example.com',\n  adapter: vercel({ isr: true }),\n",
  ),
};
const messageOf = (report: ConnectReport, id: string) => report.steps.find((step) => step.id === id)?.message ?? '';
const PREFIX_ROUTES = ['/_conloca/preview', '/_conloca/preview/*'];
const QUESTION = 'Is this account on the Cloudflare Workers Paid or Free plan? [paid/free]';
const manifestOf = async (dir: string) => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));

/** Every file under `dir` but Git's and the build's output, by relative path. */
async function filesUnder(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = relative(dir, join(entry.parentPath, entry.name));
    if (/^(\.git|dist|\.conloca|node_modules)(\/|$)/u.test(path)) continue;
    // oxlint-disable-next-line no-await-in-loop -- a handful of fixture files, read in order.
    files.set(path, await readFile(join(dir, path), 'utf8'));
  }
  return files;
}

let root = '';
let printed: string[] = [];

beforeEach(() => {
  printed = [];
  spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    printed.push(args.join(' '));
  });
});

afterEach(async () => {
  mock.restore();
  if (root !== '') await rm(root, { recursive: true, force: true });
  root = '';
});

/** A fixture checkout this test removes afterwards. */
async function makeRepo(files: Record<string, string>, installAt?: string[]): Promise<string> {
  root = await newRepo(files, installAt);
  return root;
}

/**
 * Stands in for the package manager: `add` writes the named ranges, `build` writes the editor page output and, given
 * `routes`, the route list the dispatcher build reports.
 */
function fakeIo(isTTY = false, answers: boolean[] = [], routes?: string[], replies: string[] = []) {
  const calls: { cmd: string; cwd: string; env?: Record<string, string> }[] = [];
  const questions: string[] = [];
  const io: ConnectIo = {
    isTTY,
    confirm: async (question) => {
      questions.push(question);
      return answers.shift() ?? false;
    },
    ask: async (question) => {
      questions.push(question);
      return replies.shift() ?? 'paid';
    },
    run: async (cmd, cwd, env) => {
      calls.push({ cmd, cwd, ...(env === undefined ? {} : { env }) });
      if (cmd.endsWith(' build')) {
        const editor = join(cwd, 'dist', '_conloca', 'editor');
        await mkdir(editor, { recursive: true });
        await writeFile(join(editor, 'index.html'), '<!doctype html>\n');
        await writeFile(join(editor, 'conloca.json'), `${JSON.stringify({ siteId: 'default', protocol: 1 })}\n`);
        if (routes !== undefined) {
          await mkdir(join(cwd, '.conloca', 'dispatcher'), { recursive: true });
          await writeFile(join(cwd, '.conloca', 'dispatcher', 'run_worker_first.json'), JSON.stringify(routes));
        }
      } else {
        const path = join(cwd, 'package.json');
        const manifest = JSON.parse(await readFile(path, 'utf8'));
        for (const [, name, range] of cmd.matchAll(/'(@?[^@']+)@([^']+)'/g)) manifest.dependencies[name] = range;
        await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
      }
      return true;
    },
  };
  return { io, calls, questions };
}

/** A terminal that says yes, and a site owner who saves `text` to `path` during the write question or the install. */
function ownerSaves(path: string, text: string, during: 'question' | 'install') {
  const fake = fakeIo(true);
  const io: ConnectIo = {
    ...fake.io,
    confirm: async (question) => {
      if (during === 'question' && question === 'Write these changes?') await writeFile(path, text);
      return true;
    },
    run: async (cmd, cwd, env) => {
      if (during === 'install' && !cmd.endsWith(' build')) {
        await writeFile(path, text);
        await writeFile(join(cwd, 'package-lock.json'), '{"installed":true}\n');
      }
      return fake.io.run(cmd, cwd, env);
    },
  };
  return { io, calls: fake.calls };
}

/** A question connect asks after it wrote its first files, and the file a yes writes. */
interface LaterQuestion {
  question: string;
  files: Record<string, string>;
  options?: Partial<ConnectOptions>;
  file: string;
  step: ConnectStepId;
  /** What the yes adds to `file`. */
  adds: string;
  /** The text saved meanwhile: `file` with `mark` in it. */
  save: (text: string) => string;
  mark: string;
  /** The step's state after a no. */
  declined: string;
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

const withComment = (text: string) => `// saved meanwhile\n${text}`;

const { importFromProject } = projectModule;

/** A terminal that says yes, but `answer` to `later.question`, during which `onQuestion` runs. */
function laterIo(later: LaterQuestion, answer = true, onQuestion: () => Promise<void> = async () => {}) {
  const fake = fakeIo(true, [], [...PREFIX_ROUTES, '/api/*']);
  // The packages load once the install has declared them. Bun remembers a failed lookup, so the fixture has them from
  // the start and this hides them.
  spyOn(projectModule, 'importFromProject').mockImplementation(async (dir, specifier) =>
    (await readFile(join(dir, 'package.json'), 'utf8')).includes('@conloca/cloud-astro')
      ? importFromProject(dir, specifier)
      : 'missing',
  );
  const io: ConnectIo = {
    ...fake.io,
    confirm: async (question) => {
      fake.questions.push(question);
      if (!question.startsWith(later.question)) return true;
      await onQuestion();
      return answer;
    },
  };
  return { io, calls: fake.calls, questions: fake.questions };
}

/** `fakeIo` whose build command fails. */
function failingBuild(routes: string[]) {
  const fake = fakeIo(false, [], routes);
  const io: ConnectIo = {
    ...fake.io,
    run: async (cmd, cwd, env) => (cmd.endsWith(' build') ? false : fake.io.run(cmd, cwd, env)),
  };
  return io;
}

/** Connects while the install leaves `writes` (null: deleted). It fails, or with `conflict` a config is saved meanwhile. */
function connectWriting(dir: string, writes: Record<string, string | null>, conflict = false) {
  return runConnect(dir, options(), {
    ...fakeIo().io,
    run: async (_cmd, cwd) => {
      await writeFile(join(cwd, 'package.json'), '{}');
      await Promise.all(
        Object.entries(writes).map(([path, text]) =>
          text === null ? rm(join(dir, path)) : writeFile(join(dir, path), text),
        ),
      );
      if (conflict) await writeFile(join(cwd, 'astro.config.mjs'), withComment(STATIC_CONFIG));
      return conflict;
    },
  });
}

/** A terminal that says yes to everything but the `site` question, which gets `answer`, and `Write these changes?`. */
function siteIo(answer: boolean, write = true) {
  const fake = fakeIo(true, [], PREFIX_ROUTES);
  const io: ConnectIo = {
    ...fake.io,
    confirm: async (question) => {
      fake.questions.push(question);
      if (question === 'Write these changes?') return write;
      return question.startsWith('Set site') ? answer : true;
    },
  };
  return { io, questions: fake.questions };
}

function options(overrides: Partial<ConnectOptions> = {}): ConnectOptions {
  return { yes: true, dryRun: false, install: true, build: true, json: false, ...overrides };
}

function stateOf(report: ConnectReport, id: string): string | undefined {
  return report.steps.find((step) => step.id === id)?.state;
}

/** Connects `files` on a terminal that says yes; `build` also writes the skill page conlocaCloud() adds. */
async function connectNaming(files: Record<string, string>, overrides: Partial<ConnectOptions> = {}) {
  const dir = await makeRepo(files);
  const before = await filesUnder(dir);
  const fake = fakeIo(true);
  let named = '';
  const io: ConnectIo = {
    ...fake.io,
    confirm: async (question) => {
      if (question === 'Write these changes?') named = printed.join('\n');
      return true;
    },
    run: async (cmd, cwd, env) => {
      const skill = cmd.endsWith(' build') ? agentSkill(cwd) : null;
      if (skill !== null && !existsSync(skill.path)) {
        await mkdir(dirname(skill.path), { recursive: true });
        await writeFile(skill.path, skill.text);
      }
      return fake.io.run(cmd, cwd, env);
    },
  };
  const report = await runConnect(dir, options({ yes: false, ...overrides }), io);
  const written = [...(await filesUnder(dir))].flatMap(([path, text]) => (before.get(path) === text ? [] : [path]));
  // A line of its own, not a mention inside another file's diff.
  const names = new Set(named.split('\n').map((line) => line.replace('+++ ', '').trim()));
  return { report, names, written, unnamed: written.filter((path) => !names.has(path)) };
}

describe('runConnect', () => {
  test('connects a fresh static site end to end with --yes', async () => {
    const dir = await makeRepo(FRESH_NPM);
    const { io, calls } = fakeIo();
    const report = await runConnect(dir, options(), io);
    expect(report.steps.map((step) => step.id)).toEqual([
      'project',
      'packages',
      'config',
      'address',
      'framing',
      'build',
      'leftovers',
    ]);
    expect(report).toMatchObject({ ok: true, project: '.', siteId: 'default', packageManager: 'npm' });
    expect(stateOf(report, 'packages')).toBe('changed');
    expect(stateOf(report, 'config')).toBe('changed');
    expect(stateOf(report, 'address')).toBe('changed');
    expect(stateOf(report, 'build')).toBe('done');
    expect(exitCodeOf(report)).toBe(0);
    expect(calls.map((call) => call.cmd)).toEqual([
      expect.stringMatching(/^npm install '@conloca\/astro-cms@/),
      'npm run build',
    ]);
    const config = await readFile(join(dir, 'astro.config.mjs'), 'utf8');
    expect(config).toContain("conlocaCloud({ repoUri: 'o/r' })");
    expect(config).not.toContain('adapter');
    expect(config).not.toContain('output');
    expect(JSON.parse(await readFile(join(dir, 'content/sites.json'), 'utf8')).sites.default.domains).toEqual({
      en: 'www.example.com',
    });
    expect(await readFile(join(dir, 'src/content.config.ts'), 'utf8')).toContain('conlocaPages()');
    expect(report.next.join('\n')).toContain('<slug>.conloca.com');
  });

  test('declares the starter imports on pnpm, which hides transitive packages from site files', async () => {
    const dir = await makeRepo(FRESH_PNPM);
    const report = await runConnect(dir, options(), fakeIo().io);
    expect(report.ok).toBe(true);
    expect((await manifestOf(dir)).dependencies).toMatchObject({
      react: expect.stringMatching(/^19\./),
      'react-dom': expect.stringMatching(/^19\./),
      '@puckeditor/core': expect.stringMatching(/0\.23\./),
    });
  });

  test('keeps existing React ranges and adds only missing starter packages to the pnpm instructions', async () => {
    const dir = await makeRepo({
      ...FRESH_PNPM,
      'package.json': JSON.stringify({
        dependencies: { astro: '^7.3.1', react: '^19.0.0' },
        devDependencies: { 'react-dom': '^19.0.0' },
      }),
    });
    const report = await runConnect(dir, options({ install: false }), fakeIo().io);
    const command = messageOf(report, 'packages');
    expect(command).toContain('pnpm add');
    expect(command).toContain("'@puckeditor/core@");
    expect(command).not.toContain("'react@");
    expect(command).not.toContain("'react-dom@");
  });

  test.each(['src', 'app'])(
    'adds what the starter in %s imports on pnpm when an earlier run wrote it and its build failed',
    async (folder) => {
      const files = folder === 'src' ? FRESH_PNPM : { ...APP_SITE, 'pnpm-lock.yaml': FRESH_PNPM['pnpm-lock.yaml'] };
      const dir = await makeRepo(files);
      expect(stateOf(await runConnect(dir, options(), failingBuild([])), 'build')).toBe('failed');
      // As an earlier release left the site: the starter is there, the packages it imports are not declared.
      const { react: _, ...declared } = (await manifestOf(dir)).dependencies;
      const { 'react-dom': __, '@puckeditor/core': ___, ...dependencies } = declared;
      const devDependencies = { react: '^19.0.0' };
      await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies, devDependencies }));

      const report = await runConnect(dir, options(), fakeIo().io);
      expect(report.ok).toBe(true);
      expect(await manifestOf(dir)).toEqual({ dependencies: declared, devDependencies });
    },
  );

  test('adds no starter packages to a pnpm site with the CMS and its own components', async () => {
    const dir = await makeRepo({ ...PNPM_WITH_CMS, 'src/components/puck/Heading.tsx': 'export const Heading = {};\n' });
    const report = await runConnect(dir, options(), fakeIo().io);
    expect(report.packageManager).toBe('pnpm');
    expect(stateOf(report, 'packages')).toBe('done');
  });

  test('adds no starter packages to an npm site with the starter', async () => {
    const { 'pnpm-lock.yaml': _, ...site } = PNPM_WITH_CMS;
    const dir = await makeRepo({ ...site, 'package-lock.json': '{}\n' });
    await setup(dir, 'default', { dataSchemas: false });
    const report = await runConnect(dir, options(), fakeIo().io);
    expect(report.packageManager).toBe('npm');
    expect(stateOf(report, 'packages')).toBe('done');
  });

  describe('undoes a pnpm add', () => {
    const LOCKED = `${FRESH_PNPM['pnpm-lock.yaml']}
packages:

  '@conloca/astro-cms@${TO}':
    resolution: {integrity: sha512-a}

  react@19.3.0:
    resolution: {integrity: sha512-b}
`;
    // pnpm's own additions: a build script nobody decided on, and the releases it let in below the minimum age.
    const UNDECIDED = "allowBuilds:\n  '@parcel/watcher': set this to true or false\n";
    const YOUNG = `minimumReleaseAgeExclude:\n  - '@conloca/astro-cms@${TO}'\n  - react@19.3.0\n`;
    const ADDED = UNDECIDED + YOUNG;
    const { 'pnpm-lock.yaml': LOCK, ...SITE } = FRESH_PNPM;
    const inFolder = (folder: string) =>
      Object.fromEntries(Object.entries(SITE).map(([path, text]) => [join(folder, path), text]));

    // pnpm writes to the workspace the site belongs to, else to the site, wherever the lockfile above is.
    test.each([
      ['of a site on its own', '.', null, '.', ADDED],
      [
        'of a workspace member',
        'site',
        'packages: [site]\n\n\nallowBuilds:\n  esbuild: true\n',
        '.',
        `packages: [ site ]\n\nallowBuilds:\n  esbuild: true\n  '@parcel/watcher': set this to true or false\n\n${YOUNG}`,
      ],
      ['of a site below a lockfile without a workspace', 'site', null, 'site', ADDED],
      ['of a site the workspace above does not list', 'site', 'packages:\n- docs\n', 'site', ADDED],
    ])('%s, and explains how to skip the watcher build', async (_, site, workspace, writesTo, written) => {
      const dir = await makeRepo(
        {
          ...inFolder(site),
          // A lockfile the install does not use may hold the same releases.
          'pnpm-lock.yaml': writesTo === '.' ? LOCK : LOCKED,
          ...(workspace === null ? {} : { 'pnpm-workspace.yaml': workspace }),
        },
        [site],
      );
      const before = await treeHashes(dir);
      const report = await connectWriting(dir, {
        [join(writesTo, 'pnpm-workspace.yaml')]: written,
        [join(writesTo, 'pnpm-lock.yaml')]: LOCKED,
      });
      expect(exitCodeOf(report)).toBe(1);
      expect(messageOf(report, 'packages')).toContain('your files are as they were');
      expect(messageOf(report, 'packages')).toContain("pnpm approve-builds '!@parcel/watcher'");
      expect(await treeHashes(dir)).toEqual(before);
    });

    const OWN = 'packages:\n- .\n';
    const SAVES: [string, string | null, string | null, string | null][] = [
      [
        'a setting saved before pnpm wrote',
        OWN,
        `packages:\n  - .\nnodeLinker: hoisted\n${ADDED}`,
        'packages:\n  - .\nnodeLinker: hoisted\n',
      ],
      [
        'a setting saved into the file pnpm created',
        null,
        `${ADDED}# mine\nnodeLinker: hoisted\n`,
        '# mine\nnodeLinker: hoisted\n',
      ],
      ['a save over what pnpm wrote', OWN, 'packages:\n- .\n- docs\n', 'packages:\n- .\n- docs\n'],
      ['a comment alone', OWN, `# mine\npackages:\n  - .\n${ADDED}`, '# mine\npackages:\n  - .\n'],
      [
        'the answer to what pnpm left open',
        null,
        "allowBuilds:\n  '@parcel/watcher': false\n",
        "allowBuilds:\n  '@parcel/watcher': false\n",
      ],
      [
        'a build script allowed beside the open one',
        null,
        `${UNDECIDED}\n  sharp: true\n${YOUNG}`,
        'allowBuilds:\n\n  sharp: true\n',
      ],
      [
        'releases excluded beside those pnpm let in',
        null,
        `${YOUNG}  - left-pad@1.3.0\n  - '@conloca/*'\n`,
        "minimumReleaseAgeExclude:\n  - left-pad@1.3.0\n  - '@conloca/*'\n",
      ],
      [
        'a build script left open before connect ran',
        'allowBuilds:\n  sharp: set this to true or false\n',
        `${UNDECIDED}  sharp: set this to true or false\nnodeLinker: hoisted\n`,
        'allowBuilds:\n  sharp: set this to true or false\nnodeLinker: hoisted\n',
      ],
      ['the file deleted', OWN, null, null],
    ];
    for (const conflict of [false, true]) {
      test.each(SAVES)(
        `and keeps %s, after ${conflict ? 'a config changed too' : 'the add failed'}`,
        async (_, workspace, saved, left) => {
          const dir = await makeRepo({
            ...FRESH_PNPM,
            ...(workspace === null ? {} : { 'pnpm-workspace.yaml': workspace }),
          });
          const before = await filesUnder(dir);
          const writes = { 'pnpm-workspace.yaml': saved, 'pnpm-lock.yaml': LOCKED };
          const report = await connectWriting(dir, writes, conflict);
          const after = await filesUnder(dir);
          expect(after.get('pnpm-workspace.yaml') ?? null).toBe(left);
          for (const path of ['package.json', 'pnpm-lock.yaml']) expect(after.get(path)).toBe(before.get(path));
          expect(messageOf(report, conflict ? 'config' : 'packages')).toContain(
            'kept the other changes in pnpm-workspace.yaml; your other files are as they were',
          );
        },
      );
    }
  });

  test('changes no byte on a second run', async () => {
    const dir = await makeRepo(FRESH_NPM);
    await runConnect(dir, options(), fakeIo().io);
    const before = await treeHashes(dir);
    const report = await runConnect(dir, options(), fakeIo().io);
    expect(await treeHashes(dir)).toEqual(before);
    expect(report.steps.every((step) => step.state === 'done')).toBe(true);
    expect(exitCodeOf(report)).toBe(0);
  });

  describe('names every file it writes before it asks', () => {
    const INTEGRATION_SKILL = '.claude/skills/conloca-cloud/SKILL.md';

    test('on a site without the CMS: the starter files and both skill pages', async () => {
      const { report, written, unnamed } = await connectNaming(FRESH_NPM);
      expect(exitCodeOf(report)).toBe(0);
      expect(written).toContain('src/components/puck/Heading.tsx');
      expect(written).toContain('src/layouts/Layout.astro');
      expect(written).toContain('.claude/skills/conloca/SKILL.md');
      expect(written).toContain(INTEGRATION_SKILL);
      expect(unnamed).toEqual([]);
    });

    test('sites.json, when only the starter writes it', async () => {
      const { 'astro.config.mjs': config } = FRESH_NPM;
      const { written, unnamed } = await connectNaming({
        ...FRESH_NPM,
        'astro.config.mjs': config.replace("{ site: 'https://www.example.com' }", '{}'),
      });
      expect(written).toContain('content/sites.json');
      expect(unnamed).toEqual([]);
    });

    test('but no file the site has already, which it keeps', async () => {
      const own = { 'src/layouts/Layout.astro': '<slot />\n', 'src/components/Section.tsx': 'export {};\n' };
      const { names, written, unnamed } = await connectNaming({ ...FRESH_NPM, ...own });
      for (const path of Object.keys(own)) {
        expect(names).not.toContain(path);
        expect(written).not.toContain(path);
      }
      expect(unnamed).toEqual([]);
    });

    test('the skill page alone on a site with the CMS and a .claude folder, and only when it builds', async () => {
      const files = { ...PNPM_WITH_CMS, '.claude/settings.json': '{}\n' };
      const built = await connectNaming(files);
      expect(built.written).toContain(INTEGRATION_SKILL);
      expect(built.unnamed).toEqual([]);
      expect(built.names).not.toContain('src/components/Section.tsx');
      await rm(root, { recursive: true, force: true });

      printed = [];
      const unbuilt = await connectNaming(files, { build: false });
      expect(unbuilt.written).not.toContain(INTEGRATION_SKILL);
      expect(unbuilt.names).not.toContain(INTEGRATION_SKILL);
      await rm(root, { recursive: true, force: true });

      printed = [];
      const plain = await connectNaming(PNPM_WITH_CMS);
      expect(plain.written).not.toContain(INTEGRATION_SKILL);
      expect(plain.names).not.toContain(INTEGRATION_SKILL);
    });

    test('with --dry-run too, which writes none of them', async () => {
      const dir = await makeRepo(FRESH_NPM);
      const before = await treeHashes(dir);
      await runConnect(dir, options({ yes: false, dryRun: true }), fakeIo(true).io);
      expect(await treeHashes(dir)).toEqual(before);
      expect(printed.join('\n')).toContain('src/components/ComponentLayout.tsx');
      expect(printed.join('\n')).toContain('.claude/skills/conloca/SKILL.md');
    });
  });

  test('adds its collections to the content config a site has, shown before it is written, once', async () => {
    const own = "import { blog } from './blog';\n\nexport const collections = { blog };\n";
    const dir = await makeRepo({ ...FRESH_NPM, 'src/content.config.mjs': own });
    const report = await runConnect(dir, options(), fakeIo().io);
    expect(exitCodeOf(report)).toBe(0);
    expect(printed.join('\n')).toContain('+++ src/content.config.mjs');
    const after = await readFile(join(dir, 'src/content.config.mjs'), 'utf8');
    expect(after).toContain('export const collections = { blog, pages: conlocaPages(), ...conlocaFragments() };');
    expect(existsSync(join(dir, 'src/content.config.ts'))).toBe(false);

    const before = await treeHashes(dir);
    expect((await runConnect(dir, options(), fakeIo().io)).steps.every((step) => step.state === 'done')).toBe(true);
    expect(await treeHashes(dir)).toEqual(before);
  });

  describe('on a site with srcDir ./app', () => {
    test('writes and names its files there, and nothing on a second run', async () => {
      const { report, written, unnamed } = await connectNaming(APP_SITE);
      expect(exitCodeOf(report)).toBe(0);
      expect(unnamed).toEqual([]);
      expect(written).toContain('app/content.config.ts');
      expect(written).toContain('app/layouts/Layout.astro');
      expect(written.filter((path) => path.startsWith('src/'))).toEqual([]);
      const config = await readFile(join(root, 'astro.config.mjs'), 'utf8');
      expect(config).toContain("puckConfigPath: './app/puck.config.tsx'");
      expect(config).toContain("layout: './app/layouts/Layout.astro'");

      const before = await treeHashes(root);
      expect((await runConnect(root, options(), fakeIo().io)).steps.every((step) => step.state === 'done')).toBe(true);
      expect(await treeHashes(root)).toEqual(before);
    });

    test.each(['content.config.ts', 'content.config.js', 'content.config.mjs', 'content/config.ts'])(
      'adds its collections to app/%s',
      async (file) => {
        const own = "import { blog } from './blog';\n\nexport const collections = { blog };\n";
        const { written } = await connectNaming({ ...APP_SITE, [`app/${file}`]: own });
        expect(await readFile(join(root, 'app', file), 'utf8')).toContain('{ blog, pages: conlocaPages(),');
        expect(written.filter((path) => /content(\.|\/)config/.test(path))).toEqual([`app/${file}`]);
      },
    );

    test('adds the missing content config to a site an earlier release gave one in src', async () => {
      const dir = await makeRepo({ ...PNPM_WITH_CMS, 'astro.config.mjs': inApp(CMS_CONFIG) });
      const report = await runConnect(dir, options(), fakeIo().io);
      expect(messageOf(report, 'config')).toContain('writes app/content.config.ts');
      expect(await readFile(join(dir, 'app/content.config.ts'), 'utf8')).toContain('pages: conlocaPages()');
    });
  });

  test('installs and writes nothing when astro.config takes its srcDir from a variable, and says so', async () => {
    const config = STATIC_CONFIG.replace('defineConfig({', 'defineConfig({ srcDir: folder,');
    const dir = await makeRepo({ ...FRESH_NPM, 'astro.config.mjs': config });
    const before = await treeHashes(dir);
    const { io, calls } = fakeIo();
    const report = await runConnect(dir, options(), io);
    expect(exitCodeOf(report)).toBe(2);
    expect(messageOf(report, 'config')).toContain('srcDir as a plain string');
    expect(calls).toEqual([]);
    expect(await treeHashes(dir)).toEqual(before);
  });

  test('installs nothing for a config built elsewhere on a site without a src folder, and prints lines without one', async () => {
    const config = "import { site } from './site.mjs';\n\nexport default defineConfig(site);\n";
    const files = { ...FRESH_NPM, 'astro.config.mjs': config, 'app/pages/index.astro': '' };
    const dir = await makeRepo(Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith('src/'))));
    const { io, calls } = fakeIo();
    expect(exitCodeOf(await runConnect(dir, options(), io))).toBe(2);
    expect(calls).toEqual([]);
    expect(printed.join('\n')).toContain("puckConfigPath: '<your srcDir>/puck.config.tsx'");
  });

  test('still connects a site with the CMS whose srcDir it cannot read, and leaves the content config to the build', async () => {
    const config = CMS_CONFIG.replace('defineConfig({', 'defineConfig({ srcDir: folder,');
    const dir = await makeRepo({ ...PNPM_WITH_CMS, 'astro.config.mjs': config });
    const report = await runConnect(dir, options(), fakeIo().io);
    expect(exitCodeOf(report)).toBe(0);
    expect(messageOf(report, 'config')).toContain('the content config was not checked');
    expect(stateOf(report, 'build')).toBe('done');
  });

  test('repairs a site whose astro.config is wired and whose content config is not', async () => {
    const dir = await makeRepo({ ...PNPM_WITH_CMS, 'src/content.config.ts': 'export const collections = {};\n' });
    const report = await runConnect(dir, options(), fakeIo().io);
    expect(stateOf(report, 'config')).toBe('changed');
    expect(await readFile(join(dir, 'src/content.config.ts'), 'utf8')).toContain('pages: conlocaPages()');
  });

  test('installs and writes nothing for a content config it cannot edit, and prints the lines', async () => {
    const own = "import { collections } from './all';\n\nexport { collections };\n";
    const dir = await makeRepo({ ...FRESH_NPM, 'src/content.config.ts': own });
    const before = await treeHashes(dir);
    const { io, calls, questions } = fakeIo(true, [true, true]);
    const report = await runConnect(dir, options({ yes: false }), io);
    expect(report.steps.map((step) => [step.id, step.state])).toEqual([
      ['project', 'done'],
      ['config', 'needs-you'],
    ]);
    expect(exitCodeOf(report)).toBe(2);
    expect(calls).toEqual([]);
    expect(questions).toEqual([]);
    expect(await treeHashes(dir)).toEqual(before);
    expect(printed.join('\n')).toContain('pages: conlocaPages(),');
  });

  test.each([
    ['put back', FRESH_NPM],
    ['removed again', Object.fromEntries(Object.entries(FRESH_NPM).filter(([path]) => path !== 'package-lock.json'))],
  ])('writes nothing when the install fails: package.json is put back, the lockfile %s', async (_, files) => {
    const dir = await makeRepo(files);
    const before = await treeHashes(dir);
    const io: ConnectIo = {
      ...fakeIo().io,
      run: async (_cmd, cwd) => {
        await writeFile(join(cwd, 'package.json'), '{"half":"written"}\n');
        await writeFile(join(cwd, 'package-lock.json'), '{"half":"written"}\n');
        return false;
      },
    };
    const report = await runConnect(dir, options(), io);
    expect(stateOf(report, 'packages')).toBe('failed');
    expect(messageOf(report, 'config')).toContain('(not written: the install failed)');
    expect(stateOf(report, 'build')).toBe('skipped');
    expect(exitCodeOf(report)).toBe(1);
    expect(await treeHashes(dir)).toEqual(before);
  });

  const OWN_CONTENT = "import { blog } from './blog';\n\nexport const collections = { blog };\n";
  const BLOG = { ...FRESH_NPM, 'src/content.config.mjs': OWN_CONTENT };

  for (const file of ['src/content.config.mjs', 'astro.config.mjs'] as const) {
    test.each([
      ['the question', 'question', false],
      ['the install', 'install', false],
      ['the install with --yes', 'install', true],
    ] as const)(
      `keeps a save of ${file} during %s, puts package.json back, and a new run connects`,
      async (_, during, yes) => {
        const dir = await makeRepo(BLOG);
        const before = await filesUnder(dir);
        const saved = `// saved meanwhile\n${BLOG[file]}`;
        const { io, calls } = ownerSaves(join(dir, file), saved, during);
        const report = await runConnect(dir, options({ yes }), io);
        expect(Object.fromEntries(await filesUnder(dir))).toEqual({ ...Object.fromEntries(before), [file]: saved });
        expect(exitCodeOf(report)).toBe(1);
        expect(report.steps.filter((step) => step.state === 'failed').map((step) => step.id)).toEqual(['config']);
        expect(messageOf(report, 'config')).toContain(`${file} changed since the dry run`);
        expect(messageOf(report, 'packages')).toContain('not written');
        expect(stateOf(report, 'build')).toBe('skipped');
        expect(calls.filter((call) => call.cmd.endsWith(' build'))).toEqual([]);

        expect(exitCodeOf(await runConnect(dir, options({ yes }), fakeIo(true, [true]).io))).toBe(0);
        const connected = await filesUnder(dir);
        expect(connected.get(file)).toStartWith('// saved meanwhile\n');
        expect(connected.get('src/content.config.mjs')).toContain('blog, pages: conlocaPages()');
        expect(connected.get('astro.config.mjs')).toContain('conlocaCloud(');
        await runConnect(dir, options({ yes }), fakeIo(true, [true]).io);
        expect(await filesUnder(dir)).toEqual(connected);
      },
    );
  }

  test('keeps a content config the owner creates during the question, when there is nothing to install', async () => {
    const { 'src/content.config.ts': _, ...bare } = PNPM_WITH_CMS;
    const dir = await makeRepo({ ...bare, 'src/pages/index.astro': '<h1>Hello</h1>\n' });
    const before = await filesUnder(dir);
    const { io, calls } = ownerSaves(join(dir, 'src/content.config.ts'), OWN_CONTENT, 'question');
    const report = await runConnect(dir, options({ yes: false }), io);
    expect(exitCodeOf(report)).toBe(1);
    expect(messageOf(report, 'config')).toContain('src/content.config.ts changed since the dry run');
    expect(calls).toEqual([]);
    expect(Object.fromEntries(await filesUnder(dir))).toEqual({
      ...Object.fromEntries(before),
      'src/content.config.ts': OWN_CONTENT,
    });
  });

  test('keeps a save of a file it only offers to replace a value in', async () => {
    const own = sitesJson({ domains: { en: 'old.example.com' } });
    const dir = await makeRepo({ ...BLOG, 'content/sites.json': own });
    const saved = sitesJson({ domains: { en: 'new.example.com' } });
    const { io } = ownerSaves(join(dir, 'content/sites.json'), saved, 'question');
    const report = await runConnect(dir, options({ yes: false }), io);
    expect(stateOf(report, 'address')).toBe('failed');
    expect(await readFile(join(dir, 'content/sites.json'), 'utf8')).toBe(saved);
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(STATIC_CONFIG);
  });

  const SITE_WIDE_XFO = '/*\n  X-Frame-Options: DENY\n';
  const LATER: [string, LaterQuestion][] = [
    [
      'a kept value',
      {
        question: 'Replace your value',
        files: { ...PNPM_WITH_CMS, 'content/sites.json': sitesJson({ domains: { en: 'old.example.com' } }) },
        file: 'content/sites.json',
        step: 'address',
        adds: '"en": "www.example.com"',
        save: (text) => text.replace('{\n', '{\n  "siteId": "default",\n'),
        mark: '"siteId": "default"',
        declined: 'differs',
      },
    ],
    [
      'site, in the astro.config connect wrote the adapter into',
      {
        question: 'Set site',
        files: {
          ...STATIC_PREVIEW,
          'vercel.json': '{}\n',
          'astro.config.mjs': D3_CONFIG.replace("  site: 'https://www.example.com',\n", ''),
        },
        options: { host: 'vercel' },
        file: 'astro.config.mjs',
        step: 'site',
        adds: "site: 'https://www.example.com'",
        save: withComment,
        mark: '// saved meanwhile',
        declined: 'differs',
      },
    ],
    [
      'the header rules',
      {
        question: 'Write these header changes too?',
        files: { ...FRESH_NPM, 'public/_headers': SITE_WIDE_XFO },
        file: 'public/_headers',
        step: 'framing',
        adds: '/_conloca/editor/*',
        save: (text) => `# saved meanwhile\n${text}`,
        mark: '# saved meanwhile',
        declined: 'needs-you',
      },
    ],
    [
      'the routes, in the wrangler.jsonc connect wrote before the build',
      {
        question: 'Write these route changes too?',
        files: D3_SITE,
        options: { cfPlan: 'paid' },
        file: 'wrangler.jsonc',
        step: 'preview',
        adds: '"/api/*"',
        save: withComment,
        mark: '// saved meanwhile',
        declined: 'needs-you',
      },
    ],
  ];

  describe.each(LATER)('the question about %s', (_, later) => {
    const { file, step, adds } = later;
    const run = (dir: string, io: ConnectIo) => runConnect(dir, options({ yes: false, ...later.options }), io);

    test('keeps a save of its file, prints what is missing and stops; a new run adds it to the save', async () => {
      const dir = await makeRepo(later.files);
      let atQuestion = new Map<string, string>();
      const { io, calls, questions } = laterIo(later, true, async () => {
        const path = join(dir, file);
        await writeFile(path, later.save(await readFile(path, 'utf8')));
        atQuestion = await filesUnder(dir);
      });
      const report = await run(dir, io);
      expect(atQuestion.get(file)).toContain(later.mark);
      expect(await filesUnder(dir)).toEqual(atQuestion);
      expect(report.steps.filter((entry) => entry.state === 'failed').map((entry) => entry.id)).toEqual([step]);
      expect(exitCodeOf(report)).toBe(1);
      expect(messageOf(report, step)).toContain(`${file} changed`);
      expect(messageOf(report, step)).toContain('run connect again');
      const summary = printed.slice(printed.findIndex((line) => line.startsWith('failed'))).join('\n');
      expect(summary).toContain(adds);
      expect(questions.at(-1)).toStartWith(later.question);
      expect(calls.filter((call) => call.cmd.endsWith(' build'))).toHaveLength(step === 'preview' ? 1 : 0);

      const again = await run(dir, laterIo(later).io);
      expect(stateOf(again, step)).toBe('changed');
      expect(again.steps.map((entry) => entry.state)).not.toContain('failed');
      const connected = await readFile(join(dir, file), 'utf8');
      expect(connected).toContain(later.mark);
      expect(connected).toContain(adds);
    });

    test('a save of an unrelated file changes nothing', async () => {
      const clean = await makeRepo(later.files);
      const expected = await run(clean, laterIo(later).io);
      const files = await filesUnder(clean);
      expect(stateOf(expected, step)).toBe('changed');
      expect(files.get(file)).toContain(adds);
      await rm(clean, { recursive: true, force: true });

      const dir = await makeRepo(later.files);
      const saved = laterIo(later, true, () => writeFile(join(dir, 'notes.md'), 'mine\n'));
      const report = await run(dir, saved.io);
      expect(report.steps.map(({ id, state }) => [id, state])).toEqual(
        expected.steps.map(({ id, state }) => [id, state]),
      );
      expect(await filesUnder(dir)).toEqual(files.set('notes.md', 'mine\n'));
    });

    test('a no leaves the file as it was', async () => {
      const dir = await makeRepo(later.files);
      let atQuestion: string | undefined;
      const { io } = laterIo(later, false, async () => {
        atQuestion = await readFile(join(dir, file), 'utf8');
      });
      const report = await run(dir, io);
      expect(stateOf(report, step)).toBe(later.declined);
      expect(await readFile(join(dir, file), 'utf8')).toBe(atQuestion ?? '');
    });
  });

  test('writes neither header file when one was saved meanwhile, so a new run still finds both to do', async () => {
    const later = LATER[2][1];
    const vercel = `${JSON.stringify({ headers: [{ source: '/(.*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }] }, null, 2)}\n`;
    const dir = await makeRepo({ ...later.files, 'vercel.json': vercel });
    const saved = vercel.replace('{\n', '{\n  "cleanUrls": true,\n');
    const { io } = laterIo(later, true, () => writeFile(join(dir, 'vercel.json'), saved));
    const report = await runConnect(dir, options({ yes: false }), io);
    expect(messageOf(report, 'framing')).toStartWith('vercel.json changed');
    expect(await readFile(join(dir, 'vercel.json'), 'utf8')).toBe(saved);
    expect(await readFile(join(dir, 'public/_headers'), 'utf8')).toBe(SITE_WIDE_XFO);

    expect(exitCodeOf(await runConnect(dir, options({ yes: false }), laterIo(later).io))).toBe(0);
    expect(await readFile(join(dir, 'vercel.json'), 'utf8')).toContain('/_conloca/editor/');
    expect(await readFile(join(dir, 'vercel.json'), 'utf8')).toContain('"cleanUrls": true');
    expect(await readFile(join(dir, 'public/_headers'), 'utf8')).toContain('/_conloca/editor/*');
  });

  test('does not mistake the site the starter adds to sites.json for a save of the owner', async () => {
    const own = { locales: ['en'], defaultLocale: 'en', domains: { en: 'old.example.com' } };
    const sites = `${JSON.stringify({ sites: { blog: own }, globalLocales: ['en'] }, null, 2)}\n`;
    const dir = await makeRepo({ ...FRESH_NPM, 'content/sites.json': sites });
    const report = await runConnect(dir, options({ yes: false }), laterIo(LATER[0][1]).io);
    expect(stateOf(report, 'address')).toBe('changed');
    expect(exitCodeOf(report)).toBe(0);
    expect(await readFile(join(dir, 'content/sites.json'), 'utf8')).toBe(
      sites.replace('old.example.com', 'www.example.com'),
    );
  });

  test.each([
    ['there was none', {}],
    ['it names another address', { 'content/sites.json': sitesJson({ domains: { en: 'old.example.com' } }) }],
  ])('keeps a save of sites.json made while the starter files are written, when %s', async (_, files) => {
    const dir = await makeRepo({ ...FRESH_NPM, ...files });
    const saved = sitesJson({ domains: { en: 'new.example.com' } });
    spyOn(console, 'log').mockImplementation((...line: string[]) => {
      if (line.join(' ').includes('Astro setup complete')) writeFileSync(join(dir, 'content/sites.json'), saved);
    });
    const { io, calls } = laterIo(LATER[0][1]);
    const report = await runConnect(dir, options({ yes: false }), io);
    expect(messageOf(report, 'address')).toStartWith('content/sites.json changed since connect read it (kept yours)');
    expect(exitCodeOf(report)).toBe(1);
    expect(await readFile(join(dir, 'content/sites.json'), 'utf8')).toBe(saved);
    expect(calls.filter((call) => call.cmd.endsWith(' build'))).toEqual([]);
  });

  test('installs and writes nothing when both configs need a manual edit, and prints the lines for both', async () => {
    const dir = await makeRepo({
      ...FRESH_NPM,
      'astro.config.mjs': "import { defineConfig } from 'astro/config';\nexport default defineConfig(makeConfig());\n",
      'src/content.config.ts': "import { collections } from './all';\n\nexport { collections };\n",
    });
    const before = await treeHashes(dir);
    const { io, calls, questions } = fakeIo(true, [true, true]);
    const report = await runConnect(dir, options({ siteUrl: 'https://www.example.com' }), io);
    expect(exitCodeOf(report)).toBe(2);
    expect(calls).toEqual([]);
    expect(questions).toEqual([]);
    expect(await treeHashes(dir)).toEqual(before);
    expect(messageOf(report, 'config')).toContain('astro.config.mjs');
    expect(messageOf(report, 'config')).toContain('src/content.config.ts');
    const output = printed.join('\n');
    expect(output).toContain("import { conlocaCMS } from '@conloca/astro-cms/node';");
    expect(output).toContain('pages: conlocaPages(),');
  });

  describe('with a shell that stays alive beside the package manager, as on Ubuntu', () => {
    let bin: string;
    beforeEach(async () => {
      bin = await mkdtemp(join(tmpdir(), 'conloca-fake-npm-'));
    });
    afterEach(async () => {
      await rm(bin, { recursive: true, force: true });
    });

    /** The built CLI connecting `dir`, with the script `npm` as npm. Killed after a minute, so no test waits for ever. */
    async function connectWith(npm: string, dir: string) {
      const shell = join(bin, 'shell');
      const preload = join(bin, 'preload.cjs');
      // The exit after the eval keeps a shell that would replace itself with its last command, as bash does.
      await writeFile(shell, '#!/bin/sh\neval "$2"\nexit $?\n');
      await writeFile(join(bin, 'npm'), `#!/usr/bin/env node\nconst { writeFileSync } = require('node:fs');\n${npm}`);
      await Promise.all([shell, join(bin, 'npm')].map((file) => chmod(file, 0o755)));
      // Node always takes /bin/sh for `shell: true`, whichever shell that is on this machine.
      await writeFile(
        preload,
        `const childProcess = require('node:child_process');
const { spawn } = childProcess;
childProcess.spawn = (...args) =>
  spawn(...args.map((arg) => (arg?.shell === true ? { ...arg, shell: ${JSON.stringify(shell)} } : arg)));
require('node:module').syncBuiltinESMExports();
`,
      );
      const cli = join(import.meta.dir, '..', 'dist', 'conloca.js');
      return Bun.spawn(['node', '--require', preload, cli, 'connect', dir, '--yes', '--no-build'], {
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
        stdout: 'pipe',
        stderr: 'ignore',
        timeout: 60_000,
        killSignal: 'SIGKILL',
      });
    }

    test.each(['SIGINT', 'SIGTERM'] as const)('%s ends the install, then every file is put back', async (signal) => {
      const dir = await makeRepo(FRESH_NPM);
      const before = await treeHashes(dir);
      // It writes once more on its way out, which only a connect that waited for its end puts back. Left alone it ends
      // too, after connect's own limit, so it never holds the pipe read below for ever.
      const child = await connectWith(
        `process.on('${signal}', () => setTimeout(() => {
  writeFileSync('package.json', 'late');
  process.exit(1);
}, 200));
writeFileSync('package.json', '{}');
writeFileSync('package-lock.json', '');
console.log('npm runs as ' + process.pid);
setTimeout(() => {}, 120_000);
`,
        dir,
      );
      // Not cancelled after the line: connect still has its report to write to this pipe.
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let output = '';
      let npm = Number.NaN;
      while (Number.isNaN(npm)) {
        // oxlint-disable-next-line no-await-in-loop -- one stream, read in order until the install is under way.
        const { done, value } = await reader.read();
        if (done) break;
        output += decoder.decode(value, { stream: true });
        npm = Number(/npm runs as (\d+)\n/.exec(output)?.[1]);
      }
      expect(npm).toBeGreaterThan(0);
      child.kill(signal);
      const exitCode = await child.exited;
      const left = isAlive(npm);
      if (left) process.kill(npm, 'SIGKILL');
      expect({ exitCode, left }).toEqual({ exitCode: 1, left: false });
      expect(await treeHashes(dir)).toEqual(before);
    });

    test('an install that succeeds shows its output and keeps what it wrote', async () => {
      const dir = await makeRepo(FRESH_NPM);
      const child = await connectWith(
        `writeFileSync('package.json', ${JSON.stringify(packageJson(ALL_PACKAGES))});
writeFileSync('package-lock.json', '{"installed":true}');
console.log('added 5 packages for', process.argv.slice(2).join(' '));
`,
        dir,
      );
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(output).toContain(`added 5 packages for install @conloca/astro-cms@${TO} `);
      expect(await readFile(join(dir, 'package.json'), 'utf8')).toBe(packageJson(ALL_PACKAGES));
      expect(await readFile(join(dir, 'package-lock.json'), 'utf8')).toBe('{"installed":true}');
    });

    test('allows framing with the @conloca/cloud-astro this run installed beside the site’s other packages', async () => {
      const dir = await makeRepo(
        { ...FRESH_NPM, 'public/_headers': SITE_WIDE_XFO, 'node_modules/astro/package.json': '{"name":"astro"}\n' },
        [],
      );
      const child = await connectWith(
        `const { mkdirSync, symlinkSync } = require('node:fs');
writeFileSync('package.json', ${JSON.stringify(packageJson(ALL_PACKAGES))});
mkdirSync('node_modules/@conloca', { recursive: true });
symlinkSync(${JSON.stringify(PACKAGE_DIR)}, 'node_modules/@conloca/cloud-astro', 'dir');
`,
        dir,
      );
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(output).not.toContain('install @conloca/cloud-astro first');
      expect(output).toContain('framing: added the editor page rules to public/_headers');
      expect(await readFile(join(dir, 'public/_headers'), 'utf8')).toContain('/_conloca/editor/*');
    });

    test('says to install @conloca/cloud-astro when the install did not bring it', async () => {
      const dir = await makeRepo({ ...FRESH_NPM, 'public/_headers': SITE_WIDE_XFO }, []);
      const child = await connectWith(
        `writeFileSync('package.json', ${JSON.stringify(packageJson(ALL_PACKAGES))});\n`,
        dir,
      );
      const output = await new Response(child.stdout).text();
      expect(await child.exited).toBe(0);
      expect(output).toContain('framing: install @conloca/cloud-astro first');
      expect(await readFile(join(dir, 'public/_headers'), 'utf8')).toBe(SITE_WIDE_XFO);
    });

    test('an install that fails leaves every file as it was', async () => {
      const dir = await makeRepo(FRESH_NPM);
      const before = await treeHashes(dir);
      const child = await connectWith(
        `writeFileSync('package.json', '{}');
writeFileSync('package-lock.json', '');
process.exit(1);
`,
        dir,
      );
      expect(await child.exited).toBe(1);
      expect(await treeHashes(dir)).toEqual(before);
    });
  });

  test('a starter connect writes no unwired schema files', async () => {
    const dir = await makeRepo(FRESH_NPM);
    await runConnect(dir, options({ build: false }), fakeIo().io);
    expect(await Bun.file(join(dir, 'src/schemas/data.ts')).exists()).toBe(false);
    expect(await Bun.file(join(dir, 'typia-vite.mjs')).exists()).toBe(false);
  });

  test('refuses to pick between two projects without a terminal', async () => {
    const dir = await makeRepo(BUN_MONOREPO, []);
    const before = await treeHashes(dir);
    const { io, calls } = fakeIo();
    const report = await runConnect(dir, options(), io);
    expect(exitCodeOf(report)).toBe(2);
    expect(report.steps[0]).toMatchObject({ id: 'project', state: 'needs-you' });
    expect(report.steps[0]?.message).toContain('sites/a');
    expect(report.steps[0]?.message).toContain('sites/b');
    expect(calls).toEqual([]);
    expect(await treeHashes(dir)).toEqual(before);
  });

  test('uses --project to pick one of several', async () => {
    const dir = await makeRepo(BUN_MONOREPO, ['sites/b']);
    const { io, calls } = fakeIo();
    const report = await runConnect(dir, options({ project: 'sites/b', build: false }), io);
    expect(report).toMatchObject({ project: 'sites/b', packageManager: 'bun' });
    expect(calls[0]?.cmd).toStartWith('bun add ');
    expect(calls[0]?.cwd).toBe(join(dir, 'sites/b'));
    expect(await readFile(join(dir, 'sites/a/astro.config.mjs'), 'utf8')).toBe(CMS_CONFIG);
    expect(await readFile(join(dir, 'sites/b/astro.config.mjs'), 'utf8')).toContain('conlocaCloud(');
  });

  test('hands a site on an older Conloca release to upgrade and writes nothing', async () => {
    const dir = await makeRepo({
      ...PNPM_WITH_CMS,
      'package.json': packageJson({ ...ALL_PACKAGES, '@conloca/astro-cms': '^0.2.1' }),
    });
    const before = await treeHashes(dir);
    const { io, calls } = fakeIo();
    const report = await runConnect(dir, options(), io);
    expect(report.steps.map((step) => [step.id, step.state])).toEqual([
      ['project', 'done'],
      ['packages', 'needs-you'],
    ]);
    expect(report.ok).toBe(false);
    expect(stateOf(report, 'packages')).toBe('needs-you');
    expect(report.steps[1]?.message).toBe(
      `this site's @conloca packages (@conloca/astro-cms 0.2.1) are older than the versions this CLI (${TO}) pins: upgrade them first`,
    );
    const output = printed.join('\n');
    expect(output).toContain(`npx @conloca/cli@${TO} upgrade\n`);
    expect(output).toContain(`npx @conloca/cli@${TO} connect`);
    expect(calls).toEqual([]);
    expect(await treeHashes(dir)).toEqual(before);
    expect(exitCodeOf(report)).toBe(2);
  });

  test('names the project in the hand-off when run from a repository root', async () => {
    const dir = await makeRepo(
      {
        ...BUN_MONOREPO,
        'sites/a/package.json': packageJson({ ...ALL_PACKAGES, '@conloca/astro-cms': '^0.2.1' }),
      },
      ['sites/a'],
    );
    const before = await treeHashes(dir);
    const { io, calls } = fakeIo();
    const report = await runConnect(dir, options({ project: 'sites/a' }), io);
    const output = printed.join('\n');
    expect(output).toContain(`npx @conloca/cli@${TO} upgrade sites/a`);
    expect(output).toContain(`npx @conloca/cli@${TO} connect sites/a`);
    expect(report).toMatchObject({ ok: false, project: 'sites/a' });
    expect(calls).toEqual([]);
    expect(await treeHashes(dir)).toEqual(before);
    expect(exitCodeOf(report)).toBe(2);
  });

  test('compares each package with the version upgrade writes for it, and skips one this CLI does not pin', async () => {
    const cli = {
      version: '0.2.5',
      dependencies: { '@conloca/astro-cms': '^0.2.3' },
      devDependencies: { '@conloca/cloud-astro': '0.2.4' },
    };
    const lagging = await makeRepo({ 'package.json': packageJson({ '@conloca/astro-cms': '^0.2.3' }) });
    expect(await olderPackages(lagging, cli)).toEqual([]);
    await writeFile(
      join(lagging, 'package.json'),
      packageJson({ '@conloca/astro-cms': '^0.2.2', '@conloca/cloud-astro': '^0.2.3', '@conloca/mdx': '^0.2.1' }),
    );
    expect(await olderPackages(lagging, cli)).toEqual(['@conloca/astro-cms 0.2.2', '@conloca/cloud-astro 0.2.3']);
  });

  test('exits 2 and edits nothing for a config it cannot edit', async () => {
    const config = "import { defineConfig } from 'astro/config';\nexport default defineConfig(makeConfig());\n";
    const dir = await makeRepo({ ...PNPM_WITH_CMS, 'astro.config.mjs': config });
    const report = await runConnect(dir, options({ siteUrl: 'https://www.example.com' }), fakeIo().io);
    expect(stateOf(report, 'config')).toBe('needs-you');
    expect(exitCodeOf(report)).toBe(2);
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(config);
    expect(printed.join('\n')).toContain('conlocaCloud(');
  });

  test('writes nothing with --dry-run but prints every diff', async () => {
    const dir = await makeRepo({ ...FRESH_NPM, '.github/workflows/conloca.yml': OLD_WORKFLOW });
    const before = await treeHashes(dir);
    const { io, calls } = fakeIo(true, [true]);
    const report = await runConnect(dir, options({ yes: false, dryRun: true }), io);
    expect(await treeHashes(dir)).toEqual(before);
    expect(calls).toEqual([]);
    const output = printed.join('\n');
    for (const file of ['astro.config.mjs', 'content/sites.json', 'package.json', '.github/workflows/conloca.yml']) {
      expect(output).toContain(`+++ ${file}`);
    }
    expect(exitCodeOf(report)).toBe(2);
  });

  test('acts as a dry run without a terminal and without --yes', async () => {
    const dir = await makeRepo(FRESH_NPM);
    const before = await treeHashes(dir);
    const report = await runConnect(dir, options({ yes: false }), fakeIo(false).io);
    expect(await treeHashes(dir)).toEqual(before);
    expect(exitCodeOf(report)).toBe(2);
  });

  test('keeps a different domains host and reports differs even with --yes', async () => {
    const sites = sitesJson({ domains: { en: 'old.example.com' } });
    const dir = await makeRepo({ ...PNPM_WITH_CMS, 'content/sites.json': sites });
    const report = await runConnect(dir, options(), fakeIo(true, [true, true]).io);
    expect(stateOf(report, 'address')).toBe('differs');
    expect(await readFile(join(dir, 'content/sites.json'), 'utf8')).toBe(sites);
    expect(exitCodeOf(report)).toBe(0);
  });

  test('replaces a different domains host only on an explicit answer in a terminal', async () => {
    const dir = await makeRepo({
      ...PNPM_WITH_CMS,
      'content/sites.json': sitesJson({ domains: { en: 'old.example.com' } }),
    });
    const report = await runConnect(dir, options({ yes: false, build: false }), fakeIo(true, [true, true]).io);
    expect(stateOf(report, 'address')).toBe('changed');
    expect(JSON.parse(await readFile(join(dir, 'content/sites.json'), 'utf8')).sites.default.domains).toEqual({
      en: 'www.example.com',
    });
  });

  test('checks the build when it keeps a config that names another repository', async () => {
    const config = CMS_CONFIG.replace(
      "import { defineConfig } from 'astro/config';",
      "import { conlocaCloud } from '@conloca/cloud-astro';\nimport { defineConfig } from 'astro/config';",
    ).replace(
      "conlocaCMS({ contentRoot: './content' })]",
      "conlocaCMS({ contentRoot: './content' }), conlocaCloud({ repoUri: 'upstream/r' })]",
    );
    const dir = await makeRepo({ ...PNPM_WITH_CMS, 'astro.config.mjs': config });
    const { io, calls } = fakeIo();
    const report = await runConnect(dir, options(), io);
    expect(stateOf(report, 'config')).toBe('differs');
    expect(stateOf(report, 'build')).toBe('done');
    expect(calls.map((call) => call.cmd)).toEqual(['pnpm run build']);
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(config);
    expect(exitCodeOf(report)).toBe(0);
  });

  test('lists the key lines of an old workflow with a deletion diff', async () => {
    const dir = await makeRepo({ ...PNPM_WITH_CMS, '.github/workflows/conloca.yml': OLD_WORKFLOW });
    const report = await runConnect(dir, options({ build: false }), fakeIo().io);
    expect(report.steps.find((step) => step.id === 'leftovers')).toMatchObject({
      state: 'changed',
      files: ['.github/workflows/conloca.yml'],
    });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression the workflow carries literally
    expect(printed.join('\n')).toContain('-          CONLOCA_BUILD_TOKEN: ${{ secrets.CONLOCA_BUILD_TOKEN }}');
    const workflow = await readFile(join(dir, '.github/workflows/conloca.yml'), 'utf8');
    expect(workflow).not.toContain('CONLOCA_BUILD_TOKEN');
    expect(workflow).toContain('- run: npm run build');
    // No `env:` is left behind with nothing under it.
    expect(workflow).not.toMatch(/env:\s*\n\s*- /);
    expect(workflow.trimEnd()).not.toEndWith('env:');
  });

  test('prints one JSON report on stdout with --json', async () => {
    const dir = await makeRepo(PNPM_WITH_CMS, []);
    const cli = join(import.meta.dir, '..', 'dist', 'conloca.js');
    const result = await $`${cli} connect ${dir} --yes --no-install --no-build --json`.quiet().nothrow();
    const report = JSON.parse(result.stdout.toString());
    const keys = Object.keys(report);
    keys.sort();
    expect(keys).toEqual(['next', 'ok', 'packageManager', 'project', 'siteId', 'steps']);
    expect(report).toMatchObject({ project: '.', siteId: 'default', packageManager: 'pnpm' });
    for (const step of report.steps) {
      expect(Object.keys(step).every((key) => ['id', 'state', 'files', 'message'].includes(key))).toBe(true);
    }
    expect(report.ok).toBe(true);
    expect(result.exitCode).toBe(0);
  });

  test('writes the preview deploy settings and rate limit, records the plan, then the routes its own build reports', async () => {
    const dir = await makeRepo(D3_SITE);
    const { io, calls, questions } = fakeIo(false, [], [...PREFIX_ROUTES, '/api/*']);
    const report = await runConnect(dir, options({ cfPlan: 'paid' }), io);
    expect(stateOf(report, 'preview')).toBe('changed');
    // The summary names what both passes wrote: the settings before the build and the routes after it.
    const message = report.steps.find((step) => step.id === 'preview')?.message ?? '';
    expect(message).toContain('main');
    expect(message).toContain('/_conloca/preview/*');
    expect(message).toContain('/api/*');
    const wrangler = await readFile(join(dir, 'wrangler.jsonc'), 'utf8');
    expect(wrangler).toContain('// the site');
    expect(wrangler).toContain('"main": ".conloca/dispatcher/index.mjs"');
    expect(wrangler).toContain('"conlocaPreviewLimit"');
    expect(wrangler).toContain('"/api/*"');
    expect((await manifestOf(dir)).conloca).toEqual({ cfPlan: 'paid' });
    expect(questions).not.toContain(QUESTION);
    expect(calls.find((call) => call.cmd.endsWith(' build'))?.env).toEqual({ CONLOCA_CONNECT: '1' });
  });

  test('asks for the plan once on a terminal, until it reads paid or free, and never again once recorded', async () => {
    const dir = await makeRepo(D3_SITE);
    const first = fakeIo(true, [true], PREFIX_ROUTES, ['', 'maybe', 'p']);
    await runConnect(dir, options({ yes: false }), first.io);
    expect(first.questions.slice(0, 3)).toEqual([QUESTION, QUESTION, QUESTION]);
    expect((await manifestOf(dir)).conloca).toEqual({ cfPlan: 'paid' });
    const second = fakeIo(true, [true, true], PREFIX_ROUTES);
    await runConnect(dir, options({ yes: false }), second.io);
    expect(second.questions).not.toContain(QUESTION);
  });

  test('reads f as the Free plan', async () => {
    const dir = await makeRepo(D3_SITE);
    await runConnect(dir, options({ yes: false }), fakeIo(true, [true, true], PREFIX_ROUTES, ['F']).io);
    expect((await manifestOf(dir)).conloca).toEqual({ cfPlan: 'free' });
  });

  test('without a terminal and without --cf-plan, writes nothing D3, names the flag and records nothing', async () => {
    const dir = await makeRepo(D3_SITE);
    const { io, questions } = fakeIo(false, [], PREFIX_ROUTES);
    const report = await runConnect(dir, options(), io);
    expect(questions).toEqual([]);
    expect(stateOf(report, 'preview')).toBe('needs-you');
    expect(report.steps.find((step) => step.id === 'preview')?.message).toContain('--cf-plan');
    expect(exitCodeOf(report)).toBe(2);
    expect((await manifestOf(dir)).conloca).toBeUndefined();
    // The plan decides D3 or D4, so no D3 setting is written before it is known.
    expect(await readFile(join(dir, 'wrangler.jsonc'), 'utf8')).toBe(D3_WRANGLER);
  });

  test('sets not_found_handling "none" only with --negotiate-404', async () => {
    const plain = await makeRepo(D3_SITE);
    await runConnect(plain, options({ cfPlan: 'paid' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(await readFile(join(plain, 'wrangler.jsonc'), 'utf8')).toContain('"not_found_handling": "404-page"');
    const asked = await makeRepo(D3_SITE);
    await runConnect(asked, options({ cfPlan: 'paid', negotiate404: true }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(await readFile(join(asked, 'wrangler.jsonc'), 'utf8')).toContain('"not_found_handling": "none"');
  });

  test('records the plan in the package.json the package manager wrote', async () => {
    const dir = await makeRepo({ ...D3_SITE, 'package.json': packageJson({ astro: '^7.3.1' }) });
    await runConnect(dir, options({ cfPlan: 'free' }), fakeIo(false, [], PREFIX_ROUTES).io);
    const manifest = await manifestOf(dir);
    expect(manifest.dependencies['@conloca/cloud-astro']).toBeDefined();
    expect(manifest.conloca).toEqual({ cfPlan: 'free' });
  });

  test('on the Free plan, previews next to a site with on-demand routes, warns that they share the daily quota, and is done', async () => {
    const dir = await makeRepo(D3_SITE);
    const report = await runConnect(
      dir,
      options({ cfPlan: 'free' }),
      fakeIo(false, [], [...PREFIX_ROUTES, '/_image', '/api/*', '/mcp']).io,
    );
    const step = report.steps.find((entry) => entry.id === 'preview');
    expect(step?.state).toBe('changed');
    expect(exitCodeOf(report)).toBe(0);
    const warning =
      'On the Free plan, previews and your on-demand routes (/api/*, /mcp) share one daily request quota; a flood of preview requests can stop those routes until 00:00 UTC. Cloudflare Workers Paid removes the daily limit.';
    // Its own sentence in the step's message (which --json carries), printed once in the summary.
    expect(step?.message).toContain(`. ${warning}`);
    expect(printed.join('\n').split(warning)).toHaveLength(2);
    const wrangler = await readFile(join(dir, 'wrangler.jsonc'), 'utf8');
    expect(wrangler).toContain('"main": ".conloca/dispatcher/index.mjs"');
    expect(wrangler).toContain('"/mcp"');
    expect(wrangler).not.toContain('conlocaPreviewLimit');
    expect((await manifestOf(dir)).conloca).toEqual({ cfPlan: 'free' });
  });

  test('on the Free plan, a site with no on-demand routes gets the D3 settings, no rate limit and no warning', async () => {
    const dir = await makeRepo(D3_SITE);
    const report = await runConnect(dir, options({ cfPlan: 'free' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'preview')).toBe('changed');
    expect(report.steps.find((step) => step.id === 'preview')?.message).not.toContain('daily request quota');
    const wrangler = await readFile(join(dir, 'wrangler.jsonc'), 'utf8');
    expect(wrangler).toContain('"main": ".conloca/dispatcher/index.mjs"');
    // On Free a blocked request still counts against the quota, so no binding is written.
    expect(wrangler).not.toContain('conlocaPreviewLimit');
  });

  test('removes the rate limit it wrote when --update changes the plan from paid to free', async () => {
    const dir = await makeRepo(D3_SITE);
    await runConnect(dir, options({ cfPlan: 'paid' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(await readFile(join(dir, 'wrangler.jsonc'), 'utf8')).toContain('conlocaPreviewLimit');
    await runConnect(dir, options({ update: true, cfPlan: 'free' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(await readFile(join(dir, 'wrangler.jsonc'), 'utf8')).not.toContain('conlocaPreviewLimit');
    expect((await manifestOf(dir)).conloca).toEqual({ cfPlan: 'free' });
  });

  test('on the Free plan, writes the D3 settings before the build, as on Paid, so --no-build and a failed build keep them', async () => {
    const unbuilt = await makeRepo(D3_SITE);
    const report = await runConnect(unbuilt, options({ cfPlan: 'free', build: false }), fakeIo(false, []).io);
    expect(stateOf(report, 'preview')).toBe('changed');
    expect(await readFile(join(unbuilt, 'wrangler.jsonc'), 'utf8')).toContain(
      '"main": ".conloca/dispatcher/index.mjs"',
    );
    const failed = await makeRepo(D3_SITE);
    const broken = await runConnect(failed, options({ cfPlan: 'free' }), failingBuild(PREFIX_ROUTES));
    expect(stateOf(broken, 'build')).toBe('failed');
    expect(stateOf(broken, 'preview')).toBe('changed');
  });

  test('on the Free plan, reports what the wrangler config refuses, a wrangler.toml included', async () => {
    const { 'wrangler.jsonc': _jsonc, ...withoutJsonc } = D3_SITE;
    const toml = await makeRepo({ ...withoutJsonc, 'wrangler.toml': 'name = "site"\n' });
    const report = await runConnect(toml, options({ cfPlan: 'free' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'preview')).toBe('needs-you');
    expect(report.steps.find((step) => step.id === 'preview')?.message).toContain('convert it to wrangler.jsonc');
    expect(exitCodeOf(report)).toBe(2);
    const own = await makeRepo({ ...D3_SITE, 'wrangler.jsonc': '{ "name": "site", "main": "src/entry.ts" }\n' });
    const refused = await runConnect(own, options({ cfPlan: 'free' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(refused.steps.find((step) => step.id === 'preview')?.message).toContain('sets its own main');
  });

  test('needs you when the build reports no routes', async () => {
    const dir = await makeRepo(D3_SITE);
    const report = await runConnect(dir, options({ cfPlan: 'free' }), fakeIo(false, []).io);
    expect(stateOf(report, 'preview')).toBe('needs-you');
    expect(report.steps.find((step) => step.id === 'preview')?.message).toContain('run_worker_first.json');
  });

  test('on the Free plan, a rerun with nothing to change is done, and waits for nothing', async () => {
    const dir = await makeRepo(D3_SITE);
    await runConnect(dir, options({ cfPlan: 'free' }), fakeIo(false, [], PREFIX_ROUTES).io);
    const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'preview')).toBe('done');
    expect(report.steps.find((step) => step.id === 'preview')?.message).not.toContain('wait');
  });

  test('a separate preview deploy is deployed with the project’s own runner when it lists wrangler, else npx', async () => {
    const d4 = D3_CONFIG.replace('previewBuild: {}', 'previewBuild: { separate: true }');
    const listed = await makeRepo({
      ...D3_SITE,
      'astro.config.mjs': d4,
      'package.json': `${JSON.stringify({ ...JSON.parse(packageJson(ALL_PACKAGES)), devDependencies: { wrangler: '^4.141.0' } }, null, 2)}\n`,
    });
    await runConnect(listed, options(), fakeIo(false, []).io);
    expect(printed.join('\n')).toContain('Deploy command: pnpm exec wrangler deploy');
    printed = [];
    const unlisted = await makeRepo({ ...D3_SITE, 'astro.config.mjs': d4 });
    await runConnect(unlisted, options(), fakeIo(false, []).io);
    expect(printed.join('\n')).toContain('Deploy command: npx wrangler deploy');
  });

  test('--update builds and refreshes only the preview settings', async () => {
    const dir = await makeRepo(D3_SITE);
    await runConnect(dir, options({ cfPlan: 'paid' }), fakeIo(false, [], PREFIX_ROUTES).io);
    const { io, calls } = fakeIo(false, [], [...PREFIX_ROUTES, '/api/new']);
    const report = await runConnect(dir, options({ update: true }), io);
    expect(report.steps.map((step) => step.id)).toEqual(['project', 'preview', 'build']);
    expect(calls.map((call) => call.cmd)).toEqual(['pnpm run build']);
    expect(await readFile(join(dir, 'wrangler.jsonc'), 'utf8')).toContain('"/api/new"');
  });

  test('--update installs nothing and writes no file of its own but wrangler.jsonc and the plan, even when packages are missing', async () => {
    // D3_SITE already holds src/content.config.ts and a conlocaCMS() call, so the proof is that nothing else moved.
    const fixture = { ...D3_SITE, 'package.json': packageJson({ astro: '^7.3.1' }) };
    const dir = await makeRepo(fixture);
    const before = await filesUnder(dir);
    const { io, calls } = fakeIo(false, [], PREFIX_ROUTES);
    await runConnect(dir, options({ update: true, cfPlan: 'paid' }), io);
    expect(calls.map((call) => call.cmd)).toEqual(['pnpm run build']);
    const after = await filesUnder(dir);
    for (const [path, text] of before) {
      if (path !== 'wrangler.jsonc' && path !== 'package.json') expect(after.get(path), path).toBe(text);
    }
    expect([...after.keys()].filter((path) => !before.has(path))).toEqual([]);
    expect(JSON.parse(after.get('package.json') ?? '{}').dependencies).toEqual(
      JSON.parse(fixture['package.json']).dependencies,
    );
  });

  test('leaves a wrangler.jsonc with its own main as it is, and says why', async () => {
    const text = '{ "name": "site", "main": "src/entry.ts" }\n';
    const dir = await makeRepo({ ...D3_SITE, 'wrangler.jsonc': text });
    const report = await runConnect(dir, options({ cfPlan: 'paid' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'preview')).toBe('needs-you');
    expect(exitCodeOf(report)).toBe(2);
    expect(await readFile(join(dir, 'wrangler.jsonc'), 'utf8')).toBe(text);
  });

  test('adds no preview step to a site without previewBuild, and asks nothing', async () => {
    const dir = await makeRepo(FRESH_NPM);
    const { io, questions } = fakeIo(true, [true]);
    const report = await runConnect(dir, options(), io);
    expect(report.steps.map((step) => step.id)).not.toContain('preview');
    expect(questions).not.toContain(QUESTION);
  });

  describe('proposes site on Vercel, asking first', () => {
    const noSite = {
      ...STATIC_PREVIEW,
      'vercel.json': '{}\n',
      'astro.config.mjs': D3_CONFIG.replace("  site: 'https://www.example.com',\n", ''),
    };
    test('a terminal yes writes site, and the address step reads the same host', async () => {
      const dir = await makeRepo(noSite);
      const { io, questions } = siteIo(true);
      const report = await runConnect(dir, options({ yes: false, host: 'vercel' }), io);
      expect(questions).toContain(
        'Set site to https://www.example.com in astro.config? It changes canonical, sitemap, RSS and Open Graph URLs on your live pages.',
      );
      expect(stateOf(report, 'site')).toBe('changed');
      expect(stateOf(report, 'address')).toBe('done');
      const config = await readFile(join(dir, 'astro.config.mjs'), 'utf8');
      expect(config).toContain("site: 'https://www.example.com'");
      expect(config).toContain('adapter: vercel()');
    });

    test('a terminal no leaves astro.config without site', async () => {
      const dir = await makeRepo(noSite);
      const report = await runConnect(dir, options({ yes: false, host: 'vercel' }), siteIo(false).io);
      expect(stateOf(report, 'site')).toBe('differs');
      expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).not.toContain('site:');
    });

    test('--yes never writes site: needs-you with the line, nothing asked', async () => {
      const dir = await makeRepo(noSite);
      const { io, questions } = fakeIo(false, [], PREFIX_ROUTES);
      const report = await runConnect(dir, options({ host: 'vercel' }), io);
      expect(questions).toEqual([]);
      expect(stateOf(report, 'site')).toBe('needs-you');
      expect(printed.join('\n')).toContain("site: 'https://www.example.com',");
      expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).not.toContain('site:');
    });

    test('no terminal without --yes never writes site', async () => {
      const dir = await makeRepo(noSite);
      const report = await runConnect(dir, options({ yes: false, host: 'vercel' }), fakeIo(false).io);
      expect(stateOf(report, 'site')).toBe('needs-you');
      expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(noSite['astro.config.mjs']);
    });

    for (const [name, overrides, write] of [
      ['a terminal --dry-run', { dryRun: true }, true],
      ['an adapter left uninstalled (--no-install)', { install: false }, true],
      ['a declined write', {}, false],
    ] as const) {
      test(`${name} never asks for or writes site`, async () => {
        const dir = await makeRepo(noSite);
        const { io, questions } = siteIo(true, write);
        const report = await runConnect(dir, options({ yes: false, host: 'vercel', ...overrides }), io);
        expect(questions.filter((question) => question.startsWith('Set site'))).toEqual([]);
        expect(stateOf(report, 'site')).toBe('needs-you');
        expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).not.toContain('site:');
      });
    }
  });

  test('--yes --host vercel adds @astrojs/vercel to a static site and names the firewall rule', async () => {
    const dir = await makeRepo({ ...STATIC_PREVIEW, 'vercel.json': '{}\n' });
    const { io, calls } = fakeIo(false, [], PREFIX_ROUTES);
    const report = await runConnect(dir, options({ host: 'vercel' }), io);
    const out = printed.join('\n');
    expect(out).toContain("+import vercel from '@astrojs/vercel';");
    expect(out).toMatch(/\+.*adapter: vercel\(\)/);
    expect(calls[0]?.cmd).toContain("'@astrojs/vercel@11.0.18'");
    expect(out).toContain(
      'If Request Path starts with /_conloca/preview/ → Rate Limit, 60 requests per 10 seconds per IP',
    );
    expect(stateOf(report, 'adapter')).toBe('changed');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toContain('adapter: vercel()');
  });

  test('writes the adapter on top of the config step when both change astro.config', async () => {
    const unwired = D3_CONFIG.replace("import react from '@astrojs/react';\n", '').replace('react(), ', '');
    const dir = await makeRepo({ ...STATIC_PREVIEW, 'astro.config.mjs': unwired, 'vercel.json': '{}\n' });
    const report = await runConnect(dir, options({ host: 'vercel' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'config')).toBe('changed');
    expect(stateOf(report, 'adapter')).toBe('changed');
    const config = await readFile(join(dir, 'astro.config.mjs'), 'utf8');
    expect(config).toContain('react()');
    expect(config).toContain('adapter: vercel()');
  });

  test('refuses the corpos shape, node() deployed as static files by wrangler.toml, naming both', async () => {
    const toml = 'name = "s"\n[assets]\ndirectory = "./dist/"\n';
    const dir = await makeRepo({ ...NODE_SITE, 'wrangler.toml': toml });
    const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(messageOf(report, 'adapter')).toContain('astro.config names node but wrangler.toml deploys to cloudflare');
    expect(report.steps.map((step) => step.id)).not.toContain('preview');
  });

  test('refuses an explicit --host that is not the adapter the site has', async () => {
    const dir = await makeRepo(NODE_SITE);
    const report = await runConnect(dir, options({ host: 'vercel' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(NODE_SITE['astro.config.mjs']);
  });

  test('names no start command while the installed cloud-astro predates d8', async () => {
    const old = '{ "name": "@conloca/cloud-astro", "version": "0.2.5" }\n';
    const dir = await makeRepo({ ...NODE_SITE, 'node_modules/@conloca/cloud-astro/package.json': old }, []);
    const report = await runConnect(dir, options({ host: 'node' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(messageOf(report, 'adapter')).toContain('conloca upgrade');
    expect(printed.join('\n')).not.toContain('entry.mjs');
  });

  test('refuses vercel.json beside netlify.toml under --yes', async () => {
    const dir = await makeRepo({ ...STATIC_PREVIEW, 'vercel.json': '{}\n', 'netlify.toml': '' });
    const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(messageOf(report, 'adapter')).toContain('vercel.json names vercel but netlify.toml deploys to netlify');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(D3_CONFIG);
  });

  test('leaves a D3 dispatcher site with a leftover vercel.json on D3', async () => {
    const wrangler = '{ "name": "site", "main": ".conloca/dispatcher/index.mjs" }\n';
    const dir = await makeRepo({ ...D3_SITE, 'wrangler.jsonc': wrangler, 'vercel.json': '{}\n' });
    const report = await runConnect(dir, options({ cfPlan: 'paid' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(report.steps.map((step) => step.id)).not.toContain('adapter');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(D3_CONFIG);
  });

  for (const [name, fixture, host] of [
    ['node', { ...NODE_SITE, Procfile: 'web: node dist/server/entry.mjs\n' }, undefined],
    ['netlify', { ...STATIC_PREVIEW, 'netlify.toml': '' }, undefined],
    ['vercel with isr', VERCEL_ISR_SITE, undefined],
  ] as const) {
    test(`changes nothing in astro.config on a second run: ${name}`, async () => {
      const dir = await makeRepo(fixture);
      await runConnect(dir, options(host === undefined ? {} : { host }), fakeIo(false, [], PREFIX_ROUTES).io);
      const first = await readFile(join(dir, 'astro.config.mjs'), 'utf8');
      const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
      expect(stateOf(report, 'adapter')).toBe('done');
      expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(first);
    });
  }

  test('names Cloudflare, not our own name for the host, when a node() site has a dispatcher config', async () => {
    const wrangler = '{ "name": "site", "main": ".conloca/dispatcher/index.mjs" }\n';
    const dir = await makeRepo({ ...NODE_SITE, 'wrangler.jsonc': wrangler });
    const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(messageOf(report, 'adapter')).toBe(
      'astro.config uses @astrojs/node, but wrangler.jsonc says the site deploys to cloudflare: pass --host node if the adapter is right',
    );
  });

  test('needs --host node for a node() site with no start command in its files', async () => {
    const dir = await makeRepo(NODE_SITE);
    const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(messageOf(report, 'adapter')).toContain('--host node');
    expect(printed.join('\n')).not.toContain('start the server with');
    const given = await runConnect(dir, options({ host: 'node' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(given, 'adapter')).not.toBe('needs-you');
  });

  test('writes no adapter the package manager failed to install', async () => {
    const dir = await makeRepo({ ...STATIC_PREVIEW, 'vercel.json': '{}\n' });
    const { io } = fakeIo(false, [], PREFIX_ROUTES);
    const failing: ConnectIo = {
      ...io,
      run: async (cmd, cwd, env) => (cmd.endsWith(' build') ? io.run(cmd, cwd, env) : false),
    };
    const report = await runConnect(dir, options({ host: 'vercel' }), failing);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(D3_CONFIG);
  });

  test('writes the adapter when package.json declares it already', async () => {
    const declared = packageJson({ ...ALL_PACKAGES, '@astrojs/vercel': '11.0.18' });
    const dir = await makeRepo({ ...STATIC_PREVIEW, 'package.json': declared, 'vercel.json': '{}\n' });
    const report = await runConnect(dir, options({ host: 'vercel' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'packages')).toBe('done');
    expect(stateOf(report, 'adapter')).toBe('changed');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toContain('adapter: vercel()');
  });

  test('writes no adapter under --no-install', async () => {
    const dir = await makeRepo({ ...STATIC_PREVIEW, 'vercel.json': '{}\n' });
    const report = await runConnect(
      dir,
      options({ host: 'vercel', install: false }),
      fakeIo(false, [], PREFIX_ROUTES).io,
    );
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(D3_CONFIG);
  });

  test('asks to remove previewBuild.adapter from a separate preview deploy, and still shows its D4 step', async () => {
    const config = D3_CONFIG.replace('previewBuild: {}', 'previewBuild: { separate: true, adapter: node() }');
    const dir = await makeRepo({ ...D3_SITE, 'astro.config.mjs': config });
    const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(messageOf(report, 'adapter')).toContain('remove previewBuild.adapter');
    expect(messageOf(report, 'preview')).toContain('separate preview deploy');
  });

  test('keeps a D3 site whose previewBuild.config names an adapter on D3', async () => {
    const config = D3_CONFIG.replace('previewBuild: {}', "previewBuild: { config: { adapter: 'x' } }");
    const dir = await makeRepo({ ...D3_SITE, 'astro.config.mjs': config });
    const report = await runConnect(dir, options({ cfPlan: 'paid' }), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(report.steps.map((step) => step.id)).not.toContain('adapter');
    expect(await readFile(join(dir, 'wrangler.jsonc'), 'utf8')).toContain('.conloca/dispatcher/index.mjs');
  });

  test('--update never adds an adapter', async () => {
    const dir = await makeRepo({ ...STATIC_PREVIEW, 'vercel.json': '{}\n' });
    const report = await runConnect(
      dir,
      options({ update: true, host: 'vercel' }),
      fakeIo(false, [], PREFIX_ROUTES).io,
    );
    expect(report.steps.map((step) => step.id)).not.toContain('adapter');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(D3_CONFIG);
  });

  test('asks where the site deploys in a terminal when nothing tells, and adds that host’s adapter', async () => {
    const dir = await makeRepo(STATIC_PREVIEW);
    const { io, questions } = fakeIo(true, [true], PREFIX_ROUTES, ['netlify']);
    const report = await runConnect(dir, options({ yes: false }), io);
    expect(questions).toContain('Where does this site deploy? [vercel/netlify/cloudflare/node]');
    expect(stateOf(report, 'adapter')).toBe('changed');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toContain('session: false');
  });

  test('--yes with no host evidence refuses naming --host and adds no adapter', async () => {
    const dir = await makeRepo(STATIC_PREVIEW);
    const report = await runConnect(dir, options(), fakeIo(false, [], PREFIX_ROUTES).io);
    expect(stateOf(report, 'adapter')).toBe('needs-you');
    expect(report.steps.find((step) => step.id === 'adapter')?.message).toContain('--host');
    expect(await readFile(join(dir, 'astro.config.mjs'), 'utf8')).toBe(D3_CONFIG);
  });
});

describe('connect, then the data wiring, on a site that type-checks with @astrojs/check', () => {
  for (const typescript of ['^5.9.3', '^6.0.3']) {
    test(`leaves no peer npm cannot satisfy beside typescript ${typescript}, so npm installs without ERESOLVE`, async () => {
      const site = { astro: '^7.3.1', '@astrojs/check': '^0.9.10', typescript };
      const dir = await makeRepo({ ...FRESH_NPM, 'package.json': packageJson(site) });
      expect((await runConnect(dir, options(), fakeIo().io)).ok).toBe(true);
      const wiring = await wireDataSchemas(dir);
      const declared = { ...(await manifestOf(dir)).dependencies, ...Object.fromEntries(wiring.packages) };
      expect(await unsatisfiablePeers(declared)).toEqual([]);
    });
  }
});
