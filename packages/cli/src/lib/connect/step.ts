import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** How one `connect` step left its file: `differs` keeps a value the site owner chose. */
export type StepState = 'done' | 'changed' | 'needs-you' | 'differs' | 'failed' | 'skipped';

/** One file a step would write; `before` is null for a new file. */
export interface FileEdit {
  path: string;
  before: string | null;
  after: string;
}

export interface StepResult {
  state: StepState;
  message: string;
  edits: FileEdit[];
  /** Lines the site owner adds by hand when the step cannot edit the file itself. */
  lines?: string[];
  /** For `differs`: the edits that replace the value the site already has, written only on an explicit terminal answer. */
  replacement?: FileEdit[];
  /** For `differs`: what the terminal is asked before `replacement` is written, instead of "Replace your value". */
  question?: string;
}

/** An array JSON.stringify spread over lines that holds only scalars (JSON strings never hold a raw newline). */
const SCALAR_ARRAY = /^(.*)\[\n[^[\]{}]*?\n\s*\](.*)$/gm;
/** A non-empty array written on one line, the way Prettier prints a short one. */
const INLINE_ARRAY = /\[[^\n[\]{}]*[^\s[\]{}][^\n[\]{}]*\]/;
/** Prettier's default line width, the limit up to which it keeps an array on one line. */
const PRINT_WIDTH = 80;

/**
 * `value` as JSON in the indentation and trailing newline of `before`, so a rewrite changes only what it must. When
 * `before` keeps short arrays on one line, so does the result, up to Prettier's line width.
 */
export function jsonLike(before: string, value: unknown): string {
  const indent = /^[ \t]+/m.exec(before)?.[0];
  let json = JSON.stringify(value, null, indent);
  if (INLINE_ARRAY.test(before)) {
    json = json.replace(SCALAR_ARRAY, (block: string, head: string, tail: string) => {
      const items = block
        .slice(head.length + 1, block.length - tail.length - 1)
        .trim()
        .split(/,\n\s*/);
      const line = `${head}[${items.join(', ')}]${tail}`;
      return line.length <= PRINT_WIDTH ? line : block;
    });
  }
  return `${json}${before.endsWith('\n') ? '\n' : ''}`;
}

/** A file as a journal keeps it: null when it is missing. An unreadable one throws, so a restore never deletes it. */
export function readSaved(path: string): Promise<Buffer | null> {
  return readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

/**
 * Put every journaled path back, each on its own, then remove the `folders` a write created once they are empty again;
 * returns the paths that could not be restored.
 */
export async function restoreJournal(
  journal: Map<string, Buffer | null>,
  folders: Iterable<string> = [],
): Promise<string[]> {
  const unrestored = await Promise.all(
    [...journal].map(async ([path, saved]) => {
      try {
        if (saved !== null) await writeFile(path, saved);
        else if (existsSync(path)) await rm(path);
        return [];
      } catch {
        return [path];
      }
    }),
  );
  // Deepest first; a folder that still holds something keeps it.
  const deepestFirst = [...folders];
  deepestFirst.sort((a, b) => b.length - a.length);
  for (const folder of deepestFirst) {
    // oxlint-disable-next-line no-await-in-loop -- a parent is empty only once its children are gone.
    await rmdir(folder).catch(() => undefined);
  }
  return unrestored.flat();
}

/** The files whose text is no longer what their edits were made from; a later edit of a file builds on the one before. */
export async function changedSince(edits: FileEdit[]): Promise<string[]> {
  const read = new Map<string, string | null>();
  for (const { path, before } of edits) if (!read.has(path)) read.set(path, before);
  const changed = await Promise.all(
    [...read].map(async ([path, before]) => {
      const current = await readFile(path, 'utf8').catch(() => null);
      return current === before ? [] : [path];
    }),
  );
  return changed.flat();
}

/** Write every edit, creating the folders new files need. */
export async function writeEdits(edits: FileEdit[]): Promise<void> {
  await Promise.all(
    edits.map(async (edit) => {
      await mkdir(dirname(edit.path), { recursive: true });
      await writeFile(edit.path, edit.after, 'utf8');
    }),
  );
}
