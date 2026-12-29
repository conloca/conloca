import type { BrowserCommandContext } from 'vitest/node';

// One turn at the browser's clipboard at a time. Story files run side by side in one browser: each has a page of its own,
// with nothing shared but the clipboard, so the turns are kept here, in the Vitest process.

/** Ends each turn that was asked for and not ended yet. */
const turns = new Map<string, () => void>();
let last = Promise.resolve();

/** Resolves when it is `turn`'s time, and fails if that turn was ended while it waited. */
export async function holdClipboard(turn: string): Promise<void> {
  const before = last;
  const ended = Promise.withResolvers<void>();
  turns.set(turn, ended.resolve);
  last = before.then(() => ended.promise);
  await before;
  if (!turns.has(turn)) throw new Error('The story ended before the clipboard was free.');
}

export function freeClipboard(turn: string): void {
  turns.get(turn)?.();
  turns.delete(turn);
}

/** For `browser.commands` in a Vitest config; `clipboard.ts` calls them from a story. */
export const clipboardCommands = {
  holdClipboard: (_context: BrowserCommandContext, turn: string) => holdClipboard(turn),
  freeClipboard: (_context: BrowserCommandContext, turn: string) => freeClipboard(turn),
};
