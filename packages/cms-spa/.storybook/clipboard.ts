declare module 'vitest/browser' {
  interface BrowserCommands {
    /** See `clipboard-lock.ts`. */
    holdClipboard: (turn: string) => Promise<void>;
    freeClipboard: (turn: string) => Promise<void>;
  }
}

/**
 * Pastes `data` (its content by type, or a file) into `field`. The paste carries its data itself, so it cannot get what
 * another story file, run side by side, has just copied.
 */
export function pasteInto(field: Element, data: Record<string, string> | File): void {
  const clipboardData = new DataTransfer();
  if (data instanceof File) clipboardData.items.add(data);
  else for (const [type, content] of Object.entries(data)) clipboardData.setData(type, content);
  field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
}

/**
 * How long a story may keep the clipboard: far less than the 30 seconds a test has, so that a story which gets stuck
 * does not take the stories waiting behind it along.
 */
const LONGEST_TURN = 10_000;

/**
 * Copies or cuts the selection with the browser's own keys, lets `placeCaret` pick the place, and pastes there. For a
 * story about what the editor itself puts on the clipboard. No other story file gets the clipboard from the copy to the
 * paste, or until this story ends, however it ends.
 */
export async function throughClipboard(take: 'copy' | 'cut', placeCaret: () => Promise<void>): Promise<void> {
  // Only the browser test runner provides these; a static import breaks the Storybook dev server.
  const [{ commands, userEvent }, { onTestFinished }] = await Promise.all([import('vitest/browser'), import('vitest')]);
  const turn = crypto.randomUUID();
  onTestFinished(() => commands.freeClipboard(turn));
  await commands.holdClipboard(turn);
  await userEvent[take]();
  const stuck = Promise.withResolvers<never>();
  const timer = setTimeout(() => stuck.reject(new Error('No place to paste after 10 seconds.')), LONGEST_TURN);
  await Promise.race([placeCaret(), stuck.promise]).finally(() => clearTimeout(timer));
  await userEvent.paste();
  await commands.freeClipboard(turn);
}
