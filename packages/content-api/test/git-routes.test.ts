import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FileSystemContentAPI } from '../src/filesystem-content-api.js';
import { type ContentAPIRouterOptions, createContentAPIRouter } from '../src/middleware.js';
import { testTempDir } from './test-temp-dir.js';

/**
 * Commit, Push and Pull as the local editor presses them, against real repositories: a bare remote, the author's
 * checkout and a colleague's. The site sits in a folder of the repository whose name has a space.
 */
const SITE = 'apps/my site';
const PAGES = `${SITE}/content/default/pages`;
const about = `${PAGES}/about.en.mdx`;
const team = `${PAGES}/team.en.mdx`;
const page = (id: string, text: string) =>
  `---\nid: ${id}\ntitle: ${id}\ncreated: '2026-04-20T00:00:00.000Z'\nmodified: '2026-04-20T00:00:00.000Z'\n---\n\n${text}\n`;
const png = (byte: number) =>
  new Uint8Array([
    ...Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
    byte,
  ]);

let root: string;
let remote: string;
let author: string;
let colleague: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function identify(repo: string): void {
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
}
async function put(repo: string, path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), content);
}
const text = (path: string) => readFile(join(author, path), 'utf8');
function commit(repo: string, message: string): void {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
}
async function colleaguePushes(files: Record<string, string>): Promise<void> {
  await Promise.all(Object.entries(files).map(([path, content]) => put(colleague, path, content)));
  commit(colleague, 'colleague');
  git(colleague, 'push', '-q', 'origin', 'main');
}

/** The local editor's API over the author's checkout, as the dev server builds it for a request. */
async function editor(options: ContentAPIRouterOptions = {}) {
  FileSystemContentAPI.clearCaches();
  const contentRoot = join(author, SITE, 'content');
  const api = await FileSystemContentAPI.create({
    contentRoot,
    canvasDir: join(author, SITE, 'canvas'),
    validateDocumentMdx: async () => undefined,
  });
  const router = createContentAPIRouter(api, {
    contentRoot,
    assetsPath: join(author, SITE, 'public/media'),
    ...options,
  });
  const call = async (path: string, init?: RequestInit) => {
    const response = await router.request(path, init);
    // oxlint-disable-next-line typescript/no-explicit-any -- each route answers its own shape, which the assertions name.
    const body: any = await response.json();
    return { ok: response.ok, body, error: String(body.error?.message ?? '') };
  };
  return {
    call,
    status: async () => (await call('/git/status')).body,
    commit: () => call('/git/commit', { method: 'POST' }),
    push: () => call('/git/push', { method: 'POST' }),
    pull: () => call('/git/pull', { method: 'POST' }),
    upload: (name: string, bytes: Uint8Array) => {
      const form = new FormData();
      form.set('file', new File([bytes], name, { type: 'image/png' }));
      return call('/assets/upload', { method: 'POST', body: form });
    },
  };
}

/** Everything a Pull that gives up must leave as it was. */
async function checkoutState() {
  const files = (await readdir(join(author, SITE), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  return {
    head: git(author, 'rev-parse', 'HEAD'),
    branch: git(author, 'rev-parse', '--abbrev-ref', 'HEAD'),
    status: git(author, 'status', '--porcelain', '--untracked-files=all'),
    index: git(author, 'ls-files', '-s'),
    stash: git(author, 'stash', 'list'),
    worktrees: git(author, 'worktree', 'list'),
    files: Object.fromEntries(await Promise.all(files.map(async (file) => [file, await readFile(file, 'utf8')]))),
  };
}

/** What the remote's branch holds now. */
const published = (path: string) => git(remote, 'show', `main:${path}`);
const publishedFiles = () =>
  git(remote, '-c', 'core.quotepath=off', 'ls-tree', '-r', '--name-only', 'main').split('\n');

beforeEach(async () => {
  root = testTempDir('git routes');
  remote = join(root, 'remote.git');
  author = join(root, 'author');
  colleague = join(root, 'colleague');
  await mkdir(root, { recursive: true });
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'init', '-q', '-b', 'main', author);
  identify(author);
  git(author, 'remote', 'add', 'origin', remote);
  await put(
    author,
    `${SITE}/content/sites.json`,
    JSON.stringify({ sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
  );
  await put(author, about, page('about', 'About us'));
  await put(author, team, page('team', 'The team'));
  await put(author, 'package.json', '{}\n');
  commit(author, 'init');
  git(author, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'clone', '-q', remote, colleague);
  identify(colleague);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('Pull', () => {
  for (const [name, pages, uncommitted] of [
    ['one page', [about], []],
    ['two pages, each changed in its own commit', [about, team], []],
    [
      'one page, with uncommitted edits in that page, another page and a new page',
      [about],
      [about, team, `${PAGES}/new.en.mdx`],
    ],
  ] as const) {
    test(`a conflict in ${name} changes nothing and names every page`, async () => {
      await colleaguePushes(Object.fromEntries(pages.map((path) => [path, page('x', 'Colleague')])));
      await Promise.all(pages.map((path) => put(author, path, page('x', 'Author'))));
      for (const path of pages) git(author, 'commit', '-qm', path, '--', path);
      await Promise.all(uncommitted.map((path) => put(author, path, page('x', 'Not committed'))));
      const { pull } = await editor();
      const before = await checkoutState();

      const result = await pull();

      expect(await checkoutState()).toEqual(before);
      expect(result.ok).toBe(false);
      for (const path of pages) expect(result.error).toContain(path);
      expect(result.error).toMatch(/nothing here changed[\s\S]*developer[\s\S]*Git/i);
    });
  }

  for (const [name, path] of [
    ['an uncommitted edit', about],
    ['an untracked new page', `${PAGES}/new.en.mdx`],
  ] as const) {
    test(`${name} the remote changed too stays as it is, and once committed Pull names the conflict`, async () => {
      // Settings that would make Git put the edits aside and merge them back into the page.
      git(author, 'config', 'merge.autoStash', 'true');
      git(author, 'config', 'rebase.autoStash', 'true');
      await colleaguePushes({ [path]: page('x', 'Colleague') });
      await put(author, path, page('x', 'Author'));
      const { pull, commit: press } = await editor();
      const before = await checkoutState();

      const result = await pull();

      expect(await checkoutState()).toEqual(before);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(path);
      expect(result.error).toContain('Press Commit');

      expect((await press()).ok).toBe(true);
      expect((await pull()).error).toMatch(/both changed[\s\S]*developer/);
      expect(await text(path)).toBe(page('x', 'Author'));
    });
  }

  test("a developer's uncommitted file in the way is not one the Commit button takes", async () => {
    await colleaguePushes({ 'package.json': '{"a":1}\n' });
    await put(author, 'package.json', '{"b":1}\n');
    const { pull } = await editor();
    const before = await checkoutState();
    const result = await pull();
    expect(result.error).toContain('package.json');
    expect(result.error).not.toContain('Press Commit');
    expect(await checkoutState()).toEqual(before);
  });

  for (const ownCommit of [false, true]) {
    test(`without a conflict takes the colleague's text and keeps the author's (${ownCommit ? 'own commit' : 'only behind'})`, async () => {
      await colleaguePushes({ [about]: page('about', 'Colleague') });
      if (ownCommit) {
        await put(author, `${PAGES}/own.en.mdx`, page('own', 'Author committed'));
        commit(author, 'own');
      }
      await put(author, team, page('team', 'Author uncommitted'));
      await put(author, `${PAGES}/new.en.mdx`, page('new', 'Author untracked'));
      await put(author, 'package.json', '{"staged":1}\n');
      git(author, 'add', 'package.json');
      await put(author, 'package.json', '{"unstaged":1}\n');
      const { pull, status } = await editor();

      expect(await pull()).toMatchObject({ ok: true });

      expect(await text(about)).toBe(page('about', 'Colleague'));
      expect(await text(team)).toBe(page('team', 'Author uncommitted'));
      expect(await text(`${PAGES}/new.en.mdx`)).toBe(page('new', 'Author untracked'));
      expect(git(author, 'show', ':package.json')).toBe('{"staged":1}');
      expect(await text('package.json')).toBe('{"unstaged":1}\n');
      if (ownCommit) expect(await text(`${PAGES}/own.en.mdx`)).toBe(page('own', 'Author committed'));
      expect(await status()).toMatchObject({ branch: 'main', behind: 0, ahead: ownCommit ? 1 : 0, changedFiles: 2 });
      expect(git(author, 'rev-list', '--merges', 'HEAD')).toBe('');
      expect(git(author, 'stash', 'list')).toBe('');
      expect(git(author, 'worktree', 'list').split('\n')).toHaveLength(1);
    });
  }

  test('with nothing new leaves own commits alone', async () => {
    await put(author, about, page('about', 'Author'));
    commit(author, 'own');
    const { pull } = await editor();
    const before = await checkoutState();
    expect(await pull()).toMatchObject({ ok: true });
    expect(await checkoutState()).toEqual(before);
  });

  test('says that the remote cannot be reached', async () => {
    git(author, 'remote', 'set-url', 'origin', join(root, 'gone.git'));
    await put(author, about, page('about', 'Not committed'));
    const { pull } = await editor();
    const before = await checkoutState();
    const result = await pull();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('gone.git');
    expect(await checkoutState()).toEqual(before);
  });

  test('says that the remote does not have the branch', async () => {
    git(author, 'checkout', '-q', '-b', 'news/may');
    const { pull } = await editor();
    const before = await checkoutState();
    const result = await pull();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('no branch "news/may"');
    expect(result.error).toContain('Push');
    expect(await checkoutState()).toEqual(before);
  });

  test('and Push say that no branch is checked out', async () => {
    git(author, 'checkout', '-q', '--detach');
    await put(author, about, page('about', 'Not committed'));
    const { pull, push } = await editor();
    const before = await checkoutState();
    for (const result of [await pull(), await push()]) expect(result.error).toContain('not on a Git branch');
    expect(await checkoutState()).toEqual(before);
  });

  test('shows what a hook that refuses says, and is not undone by one that fails afterwards', async () => {
    await colleaguePushes({ [team]: page('team', 'Colleague') });
    await put(author, about, page('about', 'Author'));
    commit(author, 'own');
    const hook = async (name: string) => {
      await writeFile(join(author, '.git/hooks', name), '#!/bin/sh\necho "never rebase here" >&2\nexit 1\n');
      await chmod(join(author, '.git/hooks', name), 0o755);
    };
    const { pull } = await editor();
    await hook('pre-rebase');
    const before = await checkoutState();
    expect((await pull()).error).toContain('never rebase here');
    expect(await checkoutState()).toEqual(before);

    await rm(join(author, '.git/hooks/pre-rebase'));
    await hook('post-checkout');
    expect(await pull()).toMatchObject({ ok: true });
    expect(await text(team)).toBe(page('team', 'Colleague'));
    expect(await text(about)).toBe(page('about', 'Author'));
  });

  for (const operation of ['merge', 'rebase']) {
    test(`touches nothing while a developer has a ${operation} open, and neither does Commit`, async () => {
      await colleaguePushes({ [about]: page('about', 'Colleague') });
      await put(author, about, page('about', 'Author'));
      commit(author, 'own');
      git(author, 'fetch', '-q');
      expect(() => git(author, operation, 'origin/main')).toThrow();
      await colleaguePushes({ [team]: page('team', 'Colleague') });
      const { pull, commit: press } = await editor();
      const before = await checkoutState();
      for (const result of [await pull(), await press()]) {
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/merge or rebase/);
      }
      expect(await checkoutState()).toEqual(before);
    });
  }
});

describe('Commit and Push', () => {
  test('publish the text and the picture as saved in the editor, and nothing of the developer', async () => {
    const { call, status, upload, commit: press, push } = await editor();
    const { body } = await call('/content/about/en');
    const saved = await call(`/content/about?locale=en&etag=${encodeURIComponent(body.localized.etag)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: { mdx: 'Written in the editor ![A tree](/media/tree.png)' } }),
    });
    expect(saved).toMatchObject({ ok: true, body: { success: true } });
    expect((await upload('tree.png', png(1))).ok).toBe(true);
    expect((await upload('unused.png', png(2))).ok).toBe(true);
    await put(author, 'package.json', '{"mine":1}\n');
    await put(author, `${SITE}/public/favicon.svg`, '<svg/>');

    // The page, two pictures and their two records.
    expect(await status()).toMatchObject({ hasChanges: true, changedFiles: 5 });
    expect(await press()).toMatchObject({ ok: true, body: { summary: '5 files committed' } });
    expect(await push()).toMatchObject({ ok: true });

    expect(published(about)).toContain('Written in the editor ![A tree](/media/tree.png)');
    expect(publishedFiles()).toEqual(
      expect.arrayContaining([
        `${SITE}/public/media/tree.png`,
        `${SITE}/public/media/unused.png`,
        `${SITE}/content/.asset-metadata/tree.png.json`,
      ]),
    );
    expect(published('package.json')).toBe('{}');
    expect(git(author, 'status', '--porcelain')).toBe(`M package.json\n?? "${SITE}/public/favicon.svg"`);
    expect(await status()).toMatchObject({ hasChanges: false, changedFiles: 0, ahead: 0 });
  });

  test('take a replaced and a deleted picture, in the media folder the site configures', async () => {
    const media = `${SITE}/src/pictures`;
    await put(author, `${media}/replaced.png`, png(1));
    await put(author, `${media}/deleted.png`, png(1));
    await put(author, `${SITE}/public/media/other.png`, png(1));
    commit(author, 'pictures');
    const { status, commit: press, push } = await editor({ assetsPath: join(author, media) });
    await put(author, `${media}/replaced.png`, png(2));
    await rm(join(author, media, 'deleted.png'));
    await put(author, `${SITE}/public/media/other.png`, png(2));

    expect(await status()).toMatchObject({ hasChanges: true, changedFiles: 2 });
    expect((await press()).ok).toBe(true);
    expect((await push()).ok).toBe(true);
    expect(git(remote, 'rev-parse', `main:${media}/replaced.png`)).toBe(
      git(author, 'hash-object', `${media}/replaced.png`),
    );
    expect(publishedFiles()).not.toContain(`${media}/deleted.png`);
    expect(git(author, 'status', '--porcelain')).toBe(`M "${SITE}/public/media/other.png"`);
  });

  for (const [name, arrange] of [
    ['does not exist yet', async () => {}],
    [
      'is outside the repository',
      async () => {
        await mkdir(join(root, 'elsewhere'));
        await symlink(join(root, 'elsewhere'), join(author, SITE, 'public/media'));
      },
    ],
    [
      'is ignored by Git',
      async () => {
        await put(author, '.gitignore', 'media/\n');
        await put(author, `${SITE}/public/media/ignored.png`, png(1));
      },
    ],
  ] as const) {
    test(`commit the pages when the media folder ${name}`, async () => {
      await mkdir(join(author, SITE, 'public'), { recursive: true });
      await arrange();
      await put(author, about, page('about', 'Author'));
      const { status, commit: press } = await editor();
      expect(await status()).toMatchObject({ hasChanges: true, changedFiles: 1 });
      expect(await press()).toMatchObject({ ok: true, body: { summary: '1 files committed' } });
      expect(git(author, 'show', `HEAD:${about}`)).toContain('Author');
    });
  }

  test('take pictures behind a link from the public folder', async () => {
    await mkdir(join(author, SITE, 'pictures'));
    await mkdir(join(author, SITE, 'public'));
    await symlink('../pictures', join(author, SITE, 'public/media'));
    git(author, 'add', '-A');
    git(author, 'commit', '-qm', 'link');
    const { upload, status, commit: press } = await editor();
    expect((await upload('tree.png', png(1))).ok).toBe(true);
    expect(await status()).toMatchObject({ changedFiles: 2 });
    expect((await press()).ok).toBe(true);
    expect(git(author, 'ls-tree', '-r', '--name-only', 'HEAD')).toContain('pictures/tree.png');
  });

  test('the first Push fills a new empty remote', async () => {
    const empty = join(root, 'empty.git');
    git(root, 'init', '-q', '--bare', empty);
    git(author, 'remote', 'set-url', 'origin', empty);
    git(author, 'update-ref', '-d', 'refs/remotes/origin/main');
    const { status, push } = await editor();
    expect(await status()).toMatchObject({ ahead: 1, behind: 0 });
    expect(await push()).toMatchObject({ ok: true });
    expect(git(empty, 'show', `main:${about}`)).toContain('About us');
    expect(await status()).toMatchObject({ ahead: 0, behind: 0 });
  });

  test('the first Push of a branch counts the commits the remote does not have', async () => {
    git(author, 'checkout', '-q', '-b', 'news');
    const { status, push } = await editor();
    expect(await status()).toMatchObject({ ahead: 0 });
    await put(author, about, page('about', 'News'));
    commit(author, 'news');
    expect(await status()).toMatchObject({ ahead: 1 });
    expect((await push()).ok).toBe(true);
    expect(await status()).toMatchObject({ ahead: 0 });
  });

  test('Push shows what a refusing hook says, on this side and on the remote', async () => {
    await put(author, about, page('about', 'Author'));
    commit(author, 'own');
    const { push } = await editor();
    const pushPast = async (hook: string) => {
      await mkdir(dirname(hook), { recursive: true });
      await writeFile(hook, '#!/bin/sh\necho "main is frozen: rejected" >&2\nexit 1\n');
      await chmod(hook, 0o755);
      const result = await push();
      expect(result.ok).toBe(false);
      expect(result.error).toContain('main is frozen');
      expect(result.error).not.toContain('Pull first');
      await rm(hook);
    };
    await pushPast(join(author, '.git/hooks/pre-push'));
    await pushPast(join(remote, 'hooks/pre-receive'));
    await colleaguePushes({ [team]: page('team', 'Colleague') });
    expect((await push()).error).toContain('Pull first');
  });

  test('a Commit without a Git name and email says how to set them', async () => {
    git(author, 'config', '--unset', 'user.name');
    git(author, 'config', '--unset', 'user.email');
    git(author, 'config', 'user.useConfigOnly', 'true');
    const kept = { ...process.env };
    for (const name of Object.keys(kept)) if (/^GIT_(AUTHOR|COMMITTER)_|^EMAIL$/.test(name)) delete process.env[name];
    process.env.GIT_CONFIG_GLOBAL = join(root, 'no-config');
    try {
      await put(author, about, page('about', 'Author'));
      const { commit: press } = await editor();
      const before = await checkoutState();
      const result = await press();
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/name and email[\s\S]*git config --global user\.name[\s\S]*user\.email/);
      expect(result.error).not.toMatch(/fatal|\*\*\*/);
      expect(await checkoutState()).toEqual(before);
    } finally {
      delete process.env.GIT_CONFIG_GLOBAL;
      Object.assign(process.env, kept);
    }
  });

  test('without Git on the computer every button fails with a message', async () => {
    const { call, commit: press, push, pull } = await editor();
    const path = process.env.PATH;
    process.env.PATH = join(root, 'nothing');
    try {
      expect((await call('/git/status')).body.error.code).toBe('GIT_NOT_REPO');
      for (const result of [await press(), await push(), await pull()]) {
        expect(result.ok).toBe(false);
        expect(result.error).not.toBe('');
      }
    } finally {
      process.env.PATH = path;
    }
  });
});
