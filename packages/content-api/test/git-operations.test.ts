import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createGitOperations } from '../src/git-operations.js';

/** `git ls-files --stage` output without the content entry the CMS commit adds. */
function withoutContentEntry(index: string): string {
  return index
    .split('\n')
    .filter((line) => line && !line.endsWith('content/page.json'))
    .join('\n');
}

describe('createGitOperations', () => {
  let tempDir: string;
  let contentPath: string;

  /**
   * Helper to initialize a real git repo in tempDir with user config.
   * contentPath is set to a "content" subdirectory inside the repo.
   */
  async function initGitRepo(): Promise<void> {
    execSync('git init', { cwd: tempDir, stdio: 'ignore' });
    execSync('git config core.fsync none', { cwd: tempDir, stdio: 'ignore' });
    execSync('git config user.email "test@test.com"', { cwd: tempDir, stdio: 'ignore' });
    execSync('git config user.name "Test User"', { cwd: tempDir, stdio: 'ignore' });
    // Create content directory (simulates contentPath inside repo)
    await mkdir(contentPath, { recursive: true });
  }

  /** Helper to create an initial commit so branch exists */
  async function createInitialCommit(): Promise<void> {
    await writeFile(join(tempDir, '.gitkeep'), '');
    execSync('git add -A', { cwd: tempDir, stdio: 'ignore' });
    execSync('git commit -m "init"', { cwd: tempDir, stdio: 'ignore' });
  }

  beforeEach(async () => {
    tempDir = join(tmpdir(), `conloca-git-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await mkdir(tempDir, { recursive: true });
    contentPath = join(tempDir, 'content');
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe('getStatus', () => {
    test('returns isRepo:true for initialized git repo', async () => {
      await initGitRepo();
      await createInitialCommit();
      const ops = createGitOperations({ contentPath });
      const status = await ops.getStatus();
      expect(status.isRepo).toBe(true);
    });

    test('returns hasChanges:true when uncommitted files exist', async () => {
      await initGitRepo();
      await createInitialCommit();
      // Create an uncommitted file
      await writeFile(join(contentPath, 'new-file.txt'), 'hello');
      const ops = createGitOperations({ contentPath });
      const status = await ops.getStatus();
      expect(status.hasChanges).toBe(true);
      expect(status.changedFiles).toBeGreaterThan(0);
    });

    test('returns hasChanges:false in clean repo', async () => {
      await initGitRepo();
      await createInitialCommit();
      const ops = createGitOperations({ contentPath });
      const status = await ops.getStatus();
      expect(status.hasChanges).toBe(false);
      expect(status.changedFiles).toBe(0);
    });

    test('returns correct branch name', async () => {
      await initGitRepo();
      await createInitialCommit();
      // Get whatever default branch name git uses
      const branchName = execSync('git rev-parse --abbrev-ref HEAD', { cwd: tempDir }).toString().trim();
      const ops = createGitOperations({ contentPath });
      const status = await ops.getStatus();
      expect(status.branch).toBe(branchName);
    });

    test('names the branch git is on before the first commit', async () => {
      await initGitRepo();
      execSync('git symbolic-ref HEAD refs/heads/new/site', { cwd: tempDir, stdio: 'ignore' });
      expect((await createGitOperations({ contentPath }).getStatus()).branch).toBe('new/site');
    });

    test('keeps reporting HEAD on a detached checkout, and no repository without git', async () => {
      await initGitRepo();
      await createInitialCommit();
      execSync('git checkout --detach', { cwd: tempDir, stdio: 'ignore' });
      expect((await createGitOperations({ contentPath }).getStatus()).branch).toBe('HEAD');
      await rm(join(tempDir, '.git'), { recursive: true });
      expect(await createGitOperations({ contentPath }).getStatus()).toMatchObject({
        isRepo: false,
        branch: 'unknown',
      });
    });

    test('only reports changes within contentPath', async () => {
      await initGitRepo();
      await createInitialCommit();
      // Write a file OUTSIDE contentPath
      await writeFile(join(tempDir, 'outside-status.txt'), 'outside content');
      const ops = createGitOperations({ contentPath });
      // Should NOT report changes for files outside contentPath
      const status1 = await ops.getStatus();
      expect(status1.hasChanges).toBe(false);
      expect(status1.changedFiles).toBe(0);
      // Write a file INSIDE contentPath
      await writeFile(join(contentPath, 'inside-status.txt'), 'inside content');
      const status2 = await ops.getStatus();
      expect(status2.hasChanges).toBe(true);
      expect(status2.changedFiles).toBe(1);
    });

    test('sees changes when the repo root is above the directory that holds contentPath', async () => {
      // Production shape: the server's cwd is the site directory, contentPath is relative to it
      // (`./content`), and the git repo root is a parent of the site directory.
      await initGitRepo();
      await createInitialCommit();
      const siteDir = join(tempDir, 'site');
      await mkdir(join(siteDir, 'content'), { recursive: true });
      await writeFile(join(siteDir, 'content', 'about.vxjson'), '{}');
      const originalCwd = process.cwd();
      process.chdir(siteDir);
      try {
        const ops = createGitOperations({ contentPath: './content' });
        const status = await ops.getStatus();
        expect(status.hasChanges).toBe(true);
        expect(status.changedFiles).toBe(1);
        const result = await ops.commitAll('test: nested site');
        expect(result.success).toBe(true);
        const showOutput = execSync('git show --stat HEAD', { cwd: tempDir }).toString();
        expect(showOutput).toContain('site/content/about.vxjson');
      } finally {
        process.chdir(originalCwd);
      }
    });

    test('returns isRepo:false when contentPath is not in a git repo', async () => {
      // Use a plain temp dir (no git init)
      const plainDir = join(tmpdir(), `conloca-nongit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      await mkdir(plainDir, { recursive: true });
      try {
        const ops = createGitOperations({ contentPath: plainDir });
        const status = await ops.getStatus();
        expect(status.isRepo).toBe(false);
        expect(status.branch).toBe('unknown');
      } finally {
        await rm(plainDir, { recursive: true, force: true });
      }
    });
  });

  describe('commitAll', () => {
    test('stages and commits changes, returns success:true with commit SHA', async () => {
      await initGitRepo();
      await createInitialCommit();
      await writeFile(join(contentPath, 'file.txt'), 'content');
      const ops = createGitOperations({ contentPath });
      const result = await ops.commitAll('test: add file');
      expect(result.success).toBe(true);
      expect(result.commit).toBeDefined();
      expect(result.commit).toHaveLength(40); // Full SHA
      expect(result.summary).toContain('1 files committed');
    });

    test('does not stage files outside contentPath', async () => {
      await initGitRepo();
      await createInitialCommit();
      // Write a file OUTSIDE contentPath (repo root)
      await writeFile(join(tempDir, 'outside.txt'), 'should not be staged');
      // Write a file INSIDE contentPath
      await writeFile(join(contentPath, 'inside.txt'), 'should be staged');
      const ops = createGitOperations({ contentPath });
      const result = await ops.commitAll('test: scoped commit');
      expect(result.success).toBe(true);
      // Check committed files via git show --stat
      const showOutput = execSync('git show --stat HEAD', { cwd: tempDir }).toString();
      expect(showOutput).toContain('content/inside.txt');
      expect(showOutput).not.toContain('outside.txt');
      // Verify outside.txt still appears as untracked
      const statusOutput = execSync('git status --porcelain', { cwd: tempDir }).toString();
      expect(statusOutput).toContain('outside.txt');
    });

    test('commits only content and leaves staged, partly staged and unstaged work outside it exactly as it was', async () => {
      await initGitRepo();
      await writeFile(join(tempDir, 'app-config.txt'), 'v1\n');
      await writeFile(join(tempDir, 'partly.txt'), 'base\n');
      await writeFile(join(tempDir, 'unstaged.txt'), 'base\n');
      execSync('git add -A && git commit -m init', { cwd: tempDir, stdio: 'ignore' });
      // Fully staged, partly staged (index differs from both HEAD and worktree), and unstaged.
      await writeFile(join(tempDir, 'app-config.txt'), 'v2\n');
      await writeFile(join(tempDir, 'partly.txt'), 'staged half\n');
      execSync('git add app-config.txt partly.txt', { cwd: tempDir, stdio: 'ignore' });
      await writeFile(join(tempDir, 'partly.txt'), 'staged half\nworktree half\n');
      await writeFile(join(tempDir, 'unstaged.txt'), 'edited\n');
      await writeFile(join(contentPath, 'page.json'), '{}');
      const indexBefore = execSync('git ls-files --stage', { cwd: tempDir }).toString();

      const ops = createGitOperations({ contentPath });
      const result = await ops.commitAll('test: scoped commit with foreign index entries');

      expect(result.success).toBe(true);
      expect(result.summary).toBe('1 files committed');
      const committed = execSync('git show --name-only --format= HEAD', { cwd: tempDir }).toString().trim();
      expect(committed).toBe('content/page.json');
      // Foreign index entries keep their exact blobs; only the content entry is new.
      const indexAfter = execSync('git ls-files --stage', { cwd: tempDir }).toString();
      expect(withoutContentEntry(indexAfter)).toBe(withoutContentEntry(indexBefore));
      expect(execSync('git diff --cached --name-only', { cwd: tempDir }).toString().trim().split('\n')).toEqual([
        'app-config.txt',
        'partly.txt',
      ]);
      expect(await readFile(join(tempDir, 'partly.txt'), 'utf-8')).toBe('staged half\nworktree half\n');
      expect(await readFile(join(tempDir, 'unstaged.txt'), 'utf-8')).toBe('edited\n');
      // The committed content file is clean in the shared index, not shown as a staged reversal.
      expect(execSync('git status --porcelain -- content', { cwd: tempDir }).toString()).toBe('');
    });

    test('concurrent commits from separate requests each hold only their own snapshot, one after the other', async () => {
      await initGitRepo();
      await createInitialCommit();
      // The router builds a fresh GitOperations per request, so the queue must span instances.
      await writeFile(join(contentPath, 'first.json'), '1');
      const first = createGitOperations({ contentPath }).commitAll('test: first');
      const second = (async () => {
        await writeFile(join(contentPath, 'second.json'), '2');
        return createGitOperations({ contentPath }).commitAll('test: second');
      })();
      const results = await Promise.all([first, second]);

      const succeeded = results.filter((r) => r.success);
      expect(succeeded.length).toBeGreaterThanOrEqual(1);
      for (const r of results) {
        if (!r.success) expect(r.error).toBe('No changes to commit');
      }
      // History is linear and, together, the commits hold both files exactly once.
      const log = execSync('git log --format=%H --name-only', { cwd: tempDir }).toString();
      expect(log.match(/content\/first\.json/g)).toHaveLength(1);
      expect(log.match(/content\/second\.json/g)).toHaveLength(1);
      expect(execSync('git rev-list --merges HEAD', { cwd: tempDir }).toString()).toBe('');
      expect(execSync('git status --porcelain', { cwd: tempDir }).toString()).toBe('');
    });

    test('does not report a clean success when the shared index stays locked after the commit', async () => {
      await initGitRepo();
      await createInitialCommit();
      await writeFile(join(contentPath, 'page.json'), '{}');
      // Another Git process holding the shared index: the private-index commit still lands,
      // but the shared index cannot be lined up with it.
      await writeFile(join(tempDir, '.git', 'index.lock'), '');
      try {
        const result = await createGitOperations({ contentPath }).commitAll('test: locked index');
        expect(result.success).toBe(false);
        expect(result.commit).toHaveLength(40);
        expect(result.error).toContain(`Committed ${result.commit}`);
        expect(execSync('git show --name-only --format= HEAD', { cwd: tempDir }).toString().trim()).toBe(
          'content/page.json',
        );
      } finally {
        await rm(join(tempDir, '.git', 'index.lock'), { force: true });
      }
    });

    test('with author sets --author flag', async () => {
      await initGitRepo();
      await createInitialCommit();
      await writeFile(join(contentPath, 'authored.txt'), 'data');
      const ops = createGitOperations({ contentPath });
      const result = await ops.commitAll('test: authored commit', {
        name: 'Custom Author',
        email: 'custom@example.com',
      });
      expect(result.success).toBe(true);
      // Verify via git log
      const log = execSync('git log -1 --format=%an', { cwd: tempDir }).toString().trim();
      expect(log).toBe('Custom Author');
      const email = execSync('git log -1 --format=%ae', { cwd: tempDir }).toString().trim();
      expect(email).toBe('custom@example.com');
    });

    test('returns error when nothing to commit', async () => {
      await initGitRepo();
      await createInitialCommit();
      const ops = createGitOperations({ contentPath });
      const result = await ops.commitAll('empty commit');
      expect(result.success).toBe(false);
      expect(result.error).toContain('No changes to commit');
    });

    test('returns error when not a git repo', async () => {
      const plainDir = join(tmpdir(), `conloca-nongit-commit-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      await mkdir(plainDir, { recursive: true });
      try {
        const ops = createGitOperations({ contentPath: plainDir });
        const result = await ops.commitAll('should fail');
        expect(result.success).toBe(false);
        expect(result.error).toContain('Not a git repository');
      } finally {
        await rm(plainDir, { recursive: true, force: true });
      }
    });
  });

  describe('pushOrigin', () => {
    test('returns error for repo without remote', async () => {
      await initGitRepo();
      await createInitialCommit();
      const ops = createGitOperations({ contentPath });
      const result = await ops.pushOrigin();
      expect(result.success).toBe(false);
      expect(result.error).toContain('No git remote "origin" configured');
    });
  });

  describe('pull', () => {
    test('returns error for repo without remote', async () => {
      await initGitRepo();
      await createInitialCommit();
      const ops = createGitOperations({ contentPath });
      const result = await ops.pull();
      expect(result.success).toBe(false);
      // pull will fail because there's no origin configured
      expect(result.error).toBeDefined();
    });
  });

  test('caches resolveRepoRoot across multiple method calls', async () => {
    await initGitRepo();
    await createInitialCommit();
    // Call getStatus() twice, commitAll() once -- all should work
    // This proves caching doesn't break any method
    const ops = createGitOperations({ contentPath });
    const status1 = await ops.getStatus();
    expect(status1.isRepo).toBe(true);
    const status2 = await ops.getStatus();
    expect(status2.isRepo).toBe(true);
    // commitAll should also work (uses same cached root)
    await writeFile(join(contentPath, 'cache-test.txt'), 'data');
    const result = await ops.commitAll('test: cache validation');
    expect(result.success).toBe(true);
  });
});
