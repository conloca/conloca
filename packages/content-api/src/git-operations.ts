import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Tries at lining the shared index up after a commit; ~1.5s total covers a briefly held index.lock. */
const INDEX_SYNC_ATTEMPTS = 6;

/** What an unfinished merge, rebase, cherry-pick or revert keeps in the Git directory. */
const OPEN_OPERATION_FILES = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];

const OPERATION_OPEN =
  'A merge or rebase is still open in this repository, so nothing was changed. Ask a developer to finish or abort it in Git, then try again.';
const NOT_ON_A_BRANCH =
  'This project is not on a Git branch right now, so nothing was changed. Ask a developer to check one out, then try again.';
const NO_IDENTITY =
  'Git has no name and email to put on the commit, so nothing was committed. In a terminal, run these two commands with your own name and email, then press Commit again:\n' +
  'git config --global user.name "Your Name"\n' +
  'git config --global user.email "you@example.com"';

export interface GitStatus {
  isRepo: boolean;
  hasChanges: boolean;
  changedFiles: number;
  ahead: number;
  behind: number;
  branch: string;
  remoteConfigured?: boolean;
}

export interface GitCommitResult {
  success: boolean;
  commit?: string;
  summary?: string;
  error?: string;
}

export interface GitPushResult {
  success: boolean;
  error?: string;
}

export interface GitPullResult {
  success: boolean;
  summary?: string;
  error?: string;
}

export interface GitAuthor {
  name: string;
  email: string;
}

export interface GitOperations {
  getStatus(): Promise<GitStatus>;
  commitAll(message: string, author?: GitAuthor): Promise<GitCommitResult>;
  pushOrigin(): Promise<GitPushResult>;
  pull(): Promise<GitPullResult>;
}

export interface GitConfig {
  contentPath: string;
  /** Folder the editor uploads pictures to, committed with the content when the repository holds it */
  mediaPath?: string;
  branch?: string;
}

interface GitCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

function runGitCommand(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
  input?: string,
): Promise<GitCommandResult> {
  return new Promise((resolveCommand, reject) => {
    const process = spawn('git', args, { cwd, env, stdio: 'pipe' });
    process.stdin.end(input);
    let stdout = '';
    let stderr = '';

    process.stdout.on('data', (data: Buffer) => {
      stdout += data.toString();
    });

    process.stderr.on('data', (data: Buffer) => {
      stderr += data.toString();
    });

    process.on('error', reject);

    process.on('close', (exitCode) => {
      resolveCommand({
        exitCode: exitCode ?? 1,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
  });
}

/** One path a commit changed, from `git diff-tree -r -z` raw output. */
interface TreeChange {
  path: string;
  oldBlob: string;
  newMode: string;
  newBlob: string;
}

function parseRawDiff(raw: string): TreeChange[] {
  const fields = raw.split('\0');
  const changes: TreeChange[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // ":oldmode newmode oldblob newblob status" then the path
    const [, newMode, oldBlob, newBlob] = fields[i].replace(/^:/, '').split(' ');
    if (!newBlob) continue;
    changes.push({ path: fields[i + 1], oldBlob, newMode, newBlob });
  }
  return changes;
}

/**
 * Point the shared index at the committed blobs, so committed files do not show as staged
 * reversals — but only for entries that still hold what the parent commit had. An entry
 * someone staged differently in the meantime is theirs and is left alone, as is everything
 * outside the commit. Retries while another Git process briefly holds index.lock, re-reading
 * the index each time so a `git add` made during the wait is not overwritten.
 */
async function syncSharedIndex(
  repoRoot: string,
  folders: string[],
  changes: TreeChange[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (changes.length === 0) return { ok: true };
  let error = 'git update-index failed';
  for (let attempt = 0; attempt < INDEX_SYNC_ATTEMPTS; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each retry waits for the lock holder to finish.
    if (attempt > 0) await sleep(attempt * 100);
    // A commit only ever changes paths under the editor's folders, so these cover them all
    // without passing each path on the command line.
    // oxlint-disable-next-line no-await-in-loop -- each attempt must see the index as it is now.
    const staged = await runGitCommand(repoRoot, ['ls-files', '-s', '-z', '--', ...folders]);
    const stagedBlob = new Map<string, string>();
    for (const entry of staged.stdout.split('\0')) {
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const [, blob, stage] = entry.slice(0, tab).split(' ');
      if (stage === '0') stagedBlob.set(entry.slice(tab + 1), blob);
    }
    const lines = changes
      .filter((c) => (stagedBlob.get(c.path) ?? '0'.repeat(c.oldBlob.length)) === c.oldBlob)
      .map((c) => (/^0+$/.test(c.newBlob) ? `0 ${c.newBlob}\t${c.path}\0` : `${c.newMode} ${c.newBlob}\t${c.path}\0`));
    if (lines.length === 0) return { ok: true };
    // oxlint-disable-next-line no-await-in-loop -- retries are sequential by design.
    const result = await runGitCommand(repoRoot, ['update-index', '-z', '--index-info'], undefined, lines.join(''));
    if (result.exitCode === 0) return { ok: true };
    error = result.stderr || error;
  }
  return { ok: false, error };
}

/**
 * Resolve the git repository root from a content path.
 * Uses `git rev-parse --show-toplevel` starting from the parent of the content directory.
 */
async function resolveRepoRoot(contentPath: string): Promise<string | null> {
  const contentRoot = resolve(contentPath);
  const startDir = dirname(contentRoot);
  const result = await runGitCommand(startDir, ['rev-parse', '--show-toplevel']);
  if (result.exitCode !== 0) {
    return null;
  }
  return result.stdout;
}

/** The branch that is checked out, also before its first commit; undefined on a detached HEAD. */
async function checkedOutBranch(repoRoot: string): Promise<string | undefined> {
  const head = await runGitCommand(repoRoot, ['symbolic-ref', '--quiet', 'HEAD']);
  return head.stdout.replace(/^refs\/heads\//, '') || undefined;
}

/** The commit that is checked out; empty before the first one. */
async function headCommit(repoRoot: string): Promise<string> {
  return (await runGitCommand(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'])).stdout;
}

async function isContainedIn(repoRoot: string, commit: string, other: string): Promise<boolean> {
  return (await runGitCommand(repoRoot, ['merge-base', '--is-ancestor', commit, other])).exitCode === 0;
}

async function hasOpenOperation(repoRoot: string): Promise<boolean> {
  const paths = await runGitCommand(repoRoot, [
    'rev-parse',
    ...OPEN_OPERATION_FILES.flatMap((file) => ['--git-path', file]),
  ]);
  return paths.stdout.split('\n').some((path) => existsSync(resolve(repoRoot, path)));
}

const fileList = (files: Iterable<string>) => Array.from(files, (file) => `- ${file}`).join('\n');

/** Why the remote could not be used, in plain words where Git's own are not. */
function remoteFailure(stderr: string): string {
  if (stderr.includes('Could not resolve host')) {
    return 'Cannot reach git remote. Check your network connection.';
  }
  if (stderr.includes('Permission denied') || stderr.includes('Authentication failed')) {
    return 'Git remote authentication failed. Check server SSH key or credential configuration.';
  }
  return stderr;
}

/**
 * Rebase the commits of `head` onto `upstream` in a temporary checkout. The site and the editor read and write the
 * real files all the while, so a conflict must never reach them.
 */
async function rebaseAside(
  repoRoot: string,
  head: string,
  upstream: string,
): Promise<{ commit: string } | { error: string }> {
  const parent = await mkdtemp(join(tmpdir(), 'conloca-git-pull-'));
  const checkout = join(parent, 'checkout');
  const git = (...args: string[]) => runGitCommand(checkout, args);
  const conflicts = async () =>
    (await git('diff', '--name-only', '--diff-filter=U', '-z')).stdout.split('\0').filter(Boolean);
  try {
    // Filled by a reset, because a checkout would run the project's post-checkout hook here.
    const added = await runGitCommand(repoRoot, ['worktree', 'add', '--detach', '--no-checkout', checkout, head]);
    if (added.exitCode !== 0) return { error: added.stderr };
    const filled = await git('reset', '--hard');
    if (filled.exitCode !== 0) return { error: filled.stderr };

    // `updateRefs` would move the developer's other branches along.
    const rebase = await git('-c', 'rebase.updateRefs=false', 'rebase', upstream);
    if (rebase.exitCode === 0) return { commit: await headCommit(checkout) };
    const files = new Set(await conflicts());
    if (files.size === 0) return { error: rebase.stderr };

    // The rebase stopped at the first commit in conflict; merging both sides whole finds the other pages.
    await git('rebase', '--abort');
    await git('merge', '--no-commit', '--no-ff', upstream);
    for (const file of await conflicts()) files.add(file);
    return {
      error: `Nothing was pulled and nothing here changed. You and someone else both changed:\n${fileList(files)}\nAsk a developer to bring the two versions together, or run "git pull --rebase" in a terminal and resolve the conflict in Git.`,
    };
  } finally {
    await runGitCommand(repoRoot, ['worktree', 'remove', '--force', checkout]);
    await rm(parent, { recursive: true, force: true });
  }
}

/**
 * Commits and pulls both move HEAD; queueing them per repository keeps one request's commit
 * from landing inside another's. Module-wide and keyed by repo root because the router builds
 * a fresh GitOperations for every request.
 */
const headQueues = new Map<string, Promise<unknown>>();
function serializedOnRepo<T>(repoRoot: string, operation: () => Promise<T>): Promise<T> {
  const run = (headQueues.get(repoRoot) ?? Promise.resolve()).then(operation, operation);
  const settled = run.catch(() => undefined);
  headQueues.set(repoRoot, settled);
  void settled.then(() => {
    if (headQueues.get(repoRoot) === settled) headQueues.delete(repoRoot);
  });
  return run;
}

/**
 * Create git operations using local git CLI commands.
 * Requires git binary available on PATH and CONTENT_PATH inside a git repository.
 */
export function createGitOperations(config: GitConfig): GitOperations {
  // Git commands run with the repo root as cwd, so a project-relative contentPath
  // (`./content`) would match nothing there when the repo root is a parent of the site.
  const contentPath = resolve(config.contentPath);
  const { branch, mediaPath } = config;

  let cachedRepoRoot: string | null | undefined;

  async function getCachedRepoRoot(): Promise<string | null> {
    if (cachedRepoRoot === undefined) {
      cachedRepoRoot = await resolveRepoRoot(contentPath);
    }
    return cachedRepoRoot;
  }

  /** The folders the editor writes to that this repository holds. */
  async function editorFolders(repoRoot: string): Promise<string[]> {
    if (!mediaPath) return [contentPath];
    // Git refuses a path behind a link, and the site may serve its pictures through one.
    const media = await realpath(mediaPath).catch(() => resolve(mediaPath));
    const fromRoot = relative(repoRoot, media);
    const outside = fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
    return outside ? [contentPath] : [contentPath, media];
  }

  async function commitContent(repoRoot: string, message: string, author?: GitAuthor): Promise<GitCommitResult> {
    if (await hasOpenOperation(repoRoot)) return { success: false, error: OPERATION_OPEN };
    const folders = await editorFolders(repoRoot);
    // Build the commit in a private index seeded from HEAD. The shared index may hold work
    // someone staged outside the editor's folders; it must neither ride along nor lose its staging.
    // Writing the tree from the private index (not a pathspec commit, which re-reads the
    // working tree) also pins the snapshot `git add` took against content writes meanwhile.
    const indexDir = await mkdtemp(join(tmpdir(), 'conloca-git-index-'));
    const privateIndex = { ...process.env, GIT_INDEX_FILE: join(indexDir, 'index') };
    try {
      const parent = (await headCommit(repoRoot)) || null;
      const seed = await runGitCommand(
        repoRoot,
        parent ? ['read-tree', parent] : ['read-tree', '--empty'],
        privateIndex,
      );
      if (seed.exitCode !== 0) {
        return { success: false, error: seed.stderr || 'Failed to prepare commit' };
      }

      for (const folder of folders) {
        // `git add` fails on a folder without a file it may take: one not created yet, or ignored.
        const listFiles = ['ls-files', '--cached', '--others', '--exclude-standard', '--', folder];
        // oxlint-disable-next-line no-await-in-loop -- both folders are staged in the one private index.
        if ((await runGitCommand(repoRoot, listFiles, privateIndex)).stdout === '') continue;
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const addResult = await runGitCommand(repoRoot, ['add', '-A', '--', folder], privateIndex);
        if (addResult.exitCode !== 0) {
          return { success: false, error: addResult.stderr || 'Failed to stage changes' };
        }
      }

      const treeResult = await runGitCommand(repoRoot, ['write-tree'], privateIndex);
      if (treeResult.exitCode !== 0) {
        return { success: false, error: treeResult.stderr || 'Failed to write tree' };
      }
      const tree = treeResult.stdout;
      if (parent && (await runGitCommand(repoRoot, ['rev-parse', `${parent}^{tree}`])).stdout === tree) {
        return { success: false, error: 'No changes to commit' };
      }

      // author.name/author.email set only the author; the committer stays the server's identity,
      // as `git commit --author` left it.
      const authorConfig = author ? ['-c', `author.name=${author.name}`, '-c', `author.email=${author.email}`] : [];
      const commitResult = await runGitCommand(repoRoot, [
        ...authorConfig,
        'commit-tree',
        tree,
        ...(parent ? ['-p', parent] : []),
        '-m',
        message,
      ]);
      if (commitResult.exitCode !== 0) {
        const identities = await Promise.all(
          ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map((name) =>
            runGitCommand(repoRoot, [...authorConfig, 'var', name]),
          ),
        );
        if (identities.some(({ exitCode }) => exitCode !== 0)) return { success: false, error: NO_IDENTITY };
        return { success: false, error: commitResult.stderr || 'Commit failed' };
      }
      const commitSha = commitResult.stdout;

      // Move HEAD only if it still points where the tree was built from. A commit another
      // process made meanwhile would otherwise be silently reverted by this stale tree.
      const expected = parent ?? '0'.repeat(commitSha.length);
      const moveHead = await runGitCommand(repoRoot, [
        'update-ref',
        '-m',
        `commit: ${message}`,
        'HEAD',
        commitSha,
        expected,
      ]);
      if (moveHead.exitCode !== 0) {
        return { success: false, error: 'The branch moved while committing; nothing was committed. Try again.' };
      }

      // Count and sync from the commit just made, never from HEAD, which others may move again.
      const changesResult = await runGitCommand(repoRoot, [
        'diff-tree',
        '-r',
        '-z',
        '--no-renames',
        '--no-commit-id',
        ...(parent ? [parent, commitSha] : ['--root', commitSha]),
      ]);
      const changes = parseRawDiff(changesResult.stdout);

      const synced = await syncSharedIndex(repoRoot, folders, changes);
      if (!synced.ok) {
        return {
          success: false,
          commit: commitSha,
          error: `Committed ${commitSha}, but the Git index could not be updated for the editor's folders (${synced.error}). Run \`git reset -- ${folders.map((folder) => `"${folder}"`).join(' ')}\` before committing outside the CMS.`,
        };
      }

      return {
        success: true,
        commit: commitSha,
        summary: `${changes.length} files committed`,
      };
    } finally {
      await rm(indexDir, { recursive: true, force: true });
    }
  }

  /**
   * Take in the remote's commits and put own ones on top. Only the last step touches the checkout, and Git refuses it
   * as a whole when an uncommitted edit is in the way, so a pull either succeeds or changes nothing.
   */
  async function pullBranch(repoRoot: string): Promise<GitPullResult> {
    if (await hasOpenOperation(repoRoot)) return { success: false, error: OPERATION_OPEN };
    const current = await checkedOutBranch(repoRoot);
    const remoteBranch = branch || current;
    if (!remoteBranch) return { success: false, error: NOT_ON_A_BRANCH };

    const remoteRef = `refs/heads/${remoteBranch}`;
    const trackingRef = `refs/remotes/origin/${remoteBranch}`;
    const fetched = await runGitCommand(repoRoot, ['fetch', 'origin', `+${remoteRef}:${trackingRef}`]);
    if (fetched.exitCode !== 0) {
      // Exit code 2: the remote answered, and has no such branch.
      const listed = await runGitCommand(repoRoot, ['ls-remote', '--exit-code', 'origin', remoteRef]);
      if (listed.exitCode === 2) {
        return {
          success: false,
          error: `The remote has no branch "${remoteBranch}" yet, so there is nothing to pull. Commit your changes and press Push to create it.`,
        };
      }
      return { success: false, error: remoteFailure(fetched.stderr) || 'Pull failed' };
    }

    const head = await headCommit(repoRoot);
    const upstream = (await runGitCommand(repoRoot, ['rev-parse', '--verify', trackingRef])).stdout;
    // Before the first commit there is none to put on top.
    const onlyBehind = head === '' || (await isContainedIn(repoRoot, head, upstream));
    let target = upstream;
    if (!onlyBehind) {
      if (await isContainedIn(repoRoot, upstream, head)) return { success: true, summary: 'Already up to date.' };
      const rebased = await rebaseAside(repoRoot, head, upstream);
      if ('error' in rebased) return { success: false, error: rebased.error || 'Pull failed' };
      target = rebased.commit;
    }

    if ((await headCommit(repoRoot)) !== head || (await checkedOutBranch(repoRoot)) !== current) {
      return { success: false, error: 'The branch moved while pulling; nothing was pulled. Try again.' };
    }
    const moved = await runGitCommand(
      repoRoot,
      onlyBehind
        ? // An autostash would merge uncommitted edits back into the page, conflict marks included.
          ['-c', 'merge.autoStash=false', 'merge', '--ff-only', target]
        : ['checkout', '--quiet', ...(current ? ['-B', current] : ['--detach']), target, '--'],
    );
    // Not the exit code: a hook that runs after the move can fail it too.
    if ((await headCommit(repoRoot)) === target) {
      return { success: true, summary: `Pulled latest changes from origin/${remoteBranch}` };
    }
    // Git lists the files in the way, one to a line behind a tab.
    const inTheWay = Array.from(moved.stderr.matchAll(/^\t(.+)$/gm), ([, file]) => file);
    if (inTheWay.length === 0) return { success: false, error: moved.stderr || 'Pull failed' };
    // As Git names the repository root: with every link on the way resolved.
    const folders = await Promise.all(
      (await editorFolders(repoRoot)).map((folder) => realpath(folder).catch(() => folder)),
    );
    const committable = inTheWay.every((file) =>
      folders.some((folder) => resolve(repoRoot, file).startsWith(folder + sep)),
    );
    const nextStep = committable
      ? 'Press Commit, then Pull again.'
      : 'Ask a developer to commit them or put them aside in Git, then Pull again.';
    return {
      success: false,
      error: `Nothing was pulled and nothing here changed. Someone else also changed files you have not committed yet:\n${fileList(inTheWay)}\n${nextStep}`,
    };
  }

  return {
    async getStatus(): Promise<GitStatus> {
      try {
        const repoRoot = await getCachedRepoRoot();
        if (!repoRoot) {
          return { isRepo: false, hasChanges: false, changedFiles: 0, ahead: 0, behind: 0, branch: 'unknown' };
        }

        // Get current branch
        const branchResult = await runGitCommand(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
        let currentBranch = branchResult.exitCode === 0 ? branchResult.stdout : '';
        // Before the first commit HEAD names a branch that resolves to nothing, and rev-parse fails.
        currentBranch ||= (await runGitCommand(repoRoot, ['symbolic-ref', '--short', 'HEAD'])).stdout || 'unknown';

        // Get changed files count
        const statusResult = await runGitCommand(repoRoot, [
          'status',
          '--porcelain',
          '--untracked-files=all',
          '--',
          ...(await editorFolders(repoRoot)),
        ]);
        const changedLines = statusResult.stdout ? statusResult.stdout.split('\n').filter((l) => l.trim()) : [];
        const changedFiles = changedLines.length;
        const hasChanges = changedFiles > 0;

        // Check if remote origin is configured
        const remoteResult = await runGitCommand(repoRoot, ['remote', 'get-url', 'origin']);
        const remoteConfigured = remoteResult.exitCode === 0;

        // Get ahead/behind counts
        let ahead = 0;
        let behind = 0;
        if (remoteConfigured) {
          const trackingBranch = branch || currentBranch;
          const revListResult = await runGitCommand(repoRoot, [
            'rev-list',
            '--left-right',
            '--count',
            `HEAD...origin/${trackingBranch}`,
          ]);
          if (revListResult.exitCode === 0 && revListResult.stdout) {
            const [a, b] = revListResult.stdout.split('\t').map(Number);
            ahead = a || 0;
            behind = b || 0;
          } else {
            // The remote does not have this branch yet: a first push sends the commits none of its branches has.
            const unpushed = await runGitCommand(repoRoot, [
              'rev-list',
              '--count',
              'HEAD',
              '--not',
              '--remotes=origin',
            ]);
            ahead = Number(unpushed.stdout) || 0;
          }
        }

        return { isRepo: true, hasChanges, changedFiles, ahead, behind, branch: currentBranch, remoteConfigured };
      } catch {
        return { isRepo: false, hasChanges: false, changedFiles: 0, ahead: 0, behind: 0, branch: 'unknown' };
      }
    },

    async commitAll(message: string, author?: GitAuthor): Promise<GitCommitResult> {
      try {
        const repoRoot = await getCachedRepoRoot();
        if (!repoRoot) {
          return { success: false, error: 'Not a git repository' };
        }
        return await serializedOnRepo(repoRoot, () => commitContent(repoRoot, message, author));
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Commit failed',
        };
      }
    },

    async pushOrigin(): Promise<GitPushResult> {
      try {
        const repoRoot = await getCachedRepoRoot();
        if (!repoRoot) {
          return { success: false, error: 'Not a git repository' };
        }

        // Pre-check: verify remote is configured
        const remoteResult = await runGitCommand(repoRoot, ['remote', 'get-url', 'origin']);
        if (remoteResult.exitCode !== 0) {
          return {
            success: false,
            error: 'No git remote "origin" configured. Please configure a remote to enable push.',
          };
        }

        // Determine branch to push
        const targetBranch = branch || (await checkedOutBranch(repoRoot));
        if (!targetBranch) return { success: false, error: NOT_ON_A_BRANCH };

        const pushResult = await runGitCommand(repoRoot, ['push', 'origin', targetBranch]);
        if (pushResult.exitCode !== 0) {
          const stderr = pushResult.stderr || '';
          // Not "rejected" alone: Git says that of a push a hook refused, too.
          if (stderr.includes('(non-fast-forward)') || stderr.includes('(fetch first)')) {
            return {
              success: false,
              error: 'Push rejected: remote has changes. Pull first, then try pushing again.',
            };
          }
          return { success: false, error: remoteFailure(stderr) || 'Push failed' };
        }

        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Push failed',
        };
      }
    },

    async pull(): Promise<GitPullResult> {
      try {
        const repoRoot = await getCachedRepoRoot();
        if (!repoRoot) {
          return { success: false, error: 'Not a git repository' };
        }
        return await serializedOnRepo(repoRoot, () => pullBranch(repoRoot));
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Pull failed',
        };
      }
    },
  };
}
