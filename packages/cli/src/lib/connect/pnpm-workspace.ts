import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readSaved } from './step.js';

/** An `allowBuilds` entry with the value pnpm writes for a build script nobody has decided on. */
const UNDECIDED_BUILD = /^\s+[^\s#].*: set this to true or false\s*$/;
/** A list item of one plain or quoted string. */
const LIST_ITEM = /^\s*- (['"]?)([^'"#]+)\1\s*$/;

/**
 * The folders `pnpm add` in `projectDir` may write its workspace file and lockfile to: the nearest workspace above, or
 * the project itself when there is none or it does not list the project. A lockfile further up does not count.
 */
export function pnpmFolders(projectDir: string): string[] {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir === projectDir ? [dir] : [projectDir, dir];
    if (dir === dirname(dir)) return [projectDir];
  }
}

/** Whether a `minimumReleaseAgeExclude` line (`name@1.0.0 || 1.0.1`) names only releases this install brought in. */
function namesInstalled(line: string, installed: (release: string) => boolean): boolean {
  const spec = LIST_ITEM.exec(line)?.[2] ?? '';
  const at = spec.indexOf('@', 1);
  if (at === -1) return false;
  const name = spec.slice(0, at);
  return spec
    .slice(at + 1)
    .split(' || ')
    .every((version) => installed(`${name}@${version}`));
}

/** `text` without what pnpm changes when it only prints the file again: blank lines, list indents and padding. */
function layoutless(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .trimEnd()
        .replace(/^\s+(?=- )/, '')
        .replace(/([[{]) | (?=[\]}])/g, '$1')
        .replace(/\s+#/, ' #'),
    )
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * `current` without the entries only `pnpm add` can have put there since `before`; null when that leaves no file. Any
 * other difference may be a save of the site owner, so it stays. Only when nothing else differs is it `before` again.
 */
function withoutPnpmEntries(
  before: string | null,
  current: string,
  installed: (release: string) => boolean,
): string | null {
  const earlier = new Set(before?.split('\n').map((line) => line.trim()));
  const shortened = new Set<string>();
  let setting = '';
  const lines = current.split('\n').filter((line) => {
    if (/^[^\s#-]/.test(line)) setting = line.slice(0, line.indexOf(':'));
    const added =
      !earlier.has(line.trim()) &&
      ((setting === 'allowBuilds' && UNDECIDED_BUILD.test(line)) ||
        (setting === 'minimumReleaseAgeExclude' && namesInstalled(line, installed)));
    if (added) shortened.add(setting);
    return !added;
  });
  if (shortened.size === 0) return current;
  const rest = lines
    .filter((line, index) => {
      const header = /^(\w+):\s*$/.exec(line)?.[1];
      if (header === undefined || !shortened.has(header) || earlier.has(line.trim())) return true;
      // pnpm's own setting goes with its last entry, never from above one that stays.
      return /^(\s|- )/.test(lines.slice(index + 1).find((next) => next.trim() !== '') ?? '');
    })
    .join('\n');
  if (before === null) return rest.trim() === '' ? null : rest;
  return layoutless(rest) === layoutless(before) ? before : rest;
}

/**
 * Take the entries of a `pnpm add` out of the workspace file `path` again, which held `saved` before it. Returns
 * whether the file is as it was: false when it keeps another change.
 */
export async function undoWorkspaceFile(
  path: string,
  saved: Buffer | null,
  installed: (release: string) => boolean,
): Promise<boolean> {
  const before = saved?.toString() ?? null;
  const current = (await readSaved(path))?.toString();
  if (current === undefined) return before === null;
  const after = withoutPnpmEntries(before, current, installed);
  if (after === null) await rm(path);
  else if (after !== current) await writeFile(path, after);
  return after === before;
}
