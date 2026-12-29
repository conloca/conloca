import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isUneditedSkill, skillChecksum, stampSkill } from '@conloca/content-api/skill-stamp';
import type { AstroIntegration, AstroIntegrationLogger } from 'astro';
import { PREVIEW_BUILD_ENV_FLAG } from '../constants.js';
import { agentSkill, conlocaCloud } from '../index.js';
import { packageVersion } from '../package-version.js';
import {
  findClaudeHome,
  LEGACY_SKILL_CHECKSUMS,
  SKILL_RELATIVE_PATH,
  scaffoldSkill,
  skillTemplateUrl,
} from '../skill.js';

const silent = { info: () => {}, debug: () => {}, warn: () => {} };

/** The config:setup hook, called with only the fields it reads. */
type SetupHook = (args: {
  logger: AstroIntegrationLogger;
  config: { root: URL; srcDir: URL; adapter: AstroIntegration };
  injectRoute: () => void;
  updateConfig: () => void;
  addMiddleware: () => void;
}) => void;
function isSetupHook(hook: unknown): hook is SetupHook {
  return typeof hook === 'function';
}

describe('findClaudeHome', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'agent-skill-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('walks up from the project to the git root and returns the directory carrying .claude/', async () => {
    await mkdir(join(root, '.git'));
    await mkdir(join(root, '.claude'));
    const project = join(root, 'apps', 'site');
    await mkdir(project, { recursive: true });
    expect(findClaudeHome(project)).toBe(root);
  });

  it('stops at the git root — a .claude/ above it does not count', async () => {
    await mkdir(join(root, '.claude'));
    const repo = join(root, 'repo');
    await mkdir(join(repo, '.git'), { recursive: true });
    expect(findClaudeHome(repo)).toBeUndefined();
  });

  it('prefers the nearest .claude/ to the project', async () => {
    await mkdir(join(root, '.git'));
    await mkdir(join(root, '.claude'));
    const project = join(root, 'apps', 'site');
    await mkdir(join(project, '.claude'), { recursive: true });
    expect(findClaudeHome(project)).toBe(project);
  });

  it('needs a git root — a project outside any repository gets nothing, even with a .claude/ above it', async () => {
    await mkdir(join(root, '.claude'));
    const project = join(root, 'a', 'b', 'site');
    await mkdir(project, { recursive: true });
    expect(findClaudeHome(project)).toBeUndefined();
    expect(scaffoldSkill(project, silent)).toBe('skipped');
  });

  it('treats a .git FILE (worktree or submodule checkout) as the git root too', async () => {
    await writeFile(join(root, '.git'), 'gitdir: elsewhere');
    await mkdir(join(root, '.claude'));
    const project = join(root, 'apps', 'site');
    await mkdir(project, { recursive: true });
    expect(findClaudeHome(project)).toBe(root);
  });
});

describe('scaffoldSkill', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'agent-skill-scaffold-'));
    await mkdir(join(root, '.git'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes the canonical page once and reports what it did', async () => {
    await mkdir(join(root, '.claude'));
    expect(scaffoldSkill(root, silent)).toBe('written');
    const written = await readFile(join(root, SKILL_RELATIVE_PATH), 'utf-8');
    const version = packageVersion();
    if (version === undefined) throw new Error('the package version is unreadable');
    expect(written).toBe(stampSkill(await readFile(skillTemplateUrl(), 'utf-8'), version));
    expect(written).toStartWith('---\nname: conloca-cloud\n');
    expect(scaffoldSkill(root, silent)).toBe('exists');
  });

  it('never overwrites a customized page', async () => {
    const custom = '---\nname: conloca-cloud\ndescription: mine\n---\n';
    await mkdir(join(root, '.claude', 'skills', 'conloca-cloud'), { recursive: true });
    await writeFile(join(root, SKILL_RELATIVE_PATH), custom);
    expect(scaffoldSkill(root, silent)).toBe('exists');
    expect(await readFile(join(root, SKILL_RELATIVE_PATH), 'utf-8')).toBe(custom);
  });

  it('knows every released unstamped page, one fixture per listed checksum', async () => {
    const fixtures = ['skill-0.2.2.md', 'skill-0.2.3.md'];
    const texts = await Promise.all(fixtures.map((name) => readFile(join(import.meta.dir, 'fixtures', name), 'utf-8')));
    for (const text of texts) expect(isUneditedSkill(text, LEGACY_SKILL_CHECKSUMS)).toBe(true);
    expect(new Set(texts.map(skillChecksum))).toEqual(new Set(LEGACY_SKILL_CHECKSUMS));
  });

  it('agentSkill names the page path and the stamped text, or nothing without a .claude home', async () => {
    expect(agentSkill(root)).toBeNull();
    await mkdir(join(root, '.claude'));
    expect(agentSkill(root)).toMatchObject({ path: join(root, SKILL_RELATIVE_PATH) });
    expect(agentSkill(root)?.text).toContain('metadata:\n  version: "');
  });

  it('skips a repo without .claude/', () => {
    expect(scaffoldSkill(root, silent)).toBe('skipped');
  });

  it('fails soft when the write is impossible (a read-only checkout must not break a build)', async () => {
    await mkdir(join(root, '.claude'));
    await writeFile(join(root, '.claude', 'skills'), 'a file where the directory should be');
    expect(scaffoldSkill(root, silent)).toBe('failed');
  });

  it('fails soft when .claude is a file where a directory is expected', async () => {
    await writeFile(join(root, '.claude'), 'a file where the directory should be');
    expect(scaffoldSkill(root, silent)).toBe('failed');
  });

  // A dangling symlink is invisible to existsSync yet makes the exclusive write fail with EEXIST — the same
  // outcome as a page appearing between the pre-check and the write (two builds racing), without mocking fs.
  it('reports a page that appears between the pre-check and the write as existing, not failed', async () => {
    await mkdir(join(root, '.claude', 'skills', 'conloca-cloud'), { recursive: true });
    await symlink('nowhere', join(root, SKILL_RELATIVE_PATH));
    expect(scaffoldSkill(root, silent)).toBe('exists');
  });
});

describe('the integration scaffolds the skill at config:setup', () => {
  let root: string;
  let restore: [string | undefined, string | undefined];
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'agent-skill-hook-'));
    await mkdir(join(root, '.git'));
    await mkdir(join(root, '.claude'));
    restore = [process.env[PREVIEW_BUILD_ENV_FLAG], process.env.CF_PAGES_BRANCH];
    delete process.env[PREVIEW_BUILD_ENV_FLAG];
    // The branch a preview child build serves, so its setup gets past the
    // preview checks.
    process.env.CF_PAGES_BRANCH = 'main';
  });
  afterEach(async () => {
    for (const [key, value] of [
      [PREVIEW_BUILD_ENV_FLAG, restore[0]],
      ['CF_PAGES_BRANCH', restore[1]],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  function runConfigSetup(): void {
    const hook = conlocaCloud({
      endpoint: 'https://app.example.test',
      puckConfigPath: './src/puck.config.tsx',
      repoUri: 'acme/site',
      siteId: 'website',
    }).hooks['astro:config:setup'];
    if (!isSetupHook(hook)) throw new Error('the integration has no astro:config:setup hook');
    hook({
      logger: silent as unknown as AstroIntegrationLogger,
      config: {
        root: pathToFileURL(`${root}/`),
        srcDir: pathToFileURL(`${root}/src/`),
        adapter: { name: '@astrojs/node', hooks: {} },
      },
      injectRoute: () => {},
      updateConfig: () => {},
      addMiddleware: () => {},
    });
  }

  it('writes the page for a repo with .claude/', async () => {
    runConfigSetup();
    expect(await readFile(join(root, SKILL_RELATIVE_PATH), 'utf-8')).toContain('conloca doctor --live');
  });

  it('does nothing inside the recursive preview child build', async () => {
    process.env[PREVIEW_BUILD_ENV_FLAG] = '1';
    runConfigSetup();
    await expect(readFile(join(root, SKILL_RELATIVE_PATH), 'utf-8')).rejects.toThrow();
  });
});
