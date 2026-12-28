import type { ToastErrorEvent } from '../toast.js';

const TOAST_ERROR: ToastErrorEvent = 'conloca:toast-error';

/** What the paste under way loses, in the writer's words. */
const lost = new Set<string>();
let place = '';

/** Tells the writer that `where` cannot hold `words`: in one message per paste, once all of it is read. */
export function tellNotKept(words: Iterable<string>, where: string): void {
  const toldAlready = lost.size > 0;
  for (const word of words) lost.add(word);
  if (lost.size === 0) return;
  place = where;
  if (toldAlready) return;
  queueMicrotask(() => {
    const detail = `${place} cannot hold everything you pasted. Not kept: ${[...lost].join(', ')}. The text is still there.`;
    lost.clear();
    window.dispatchEvent(new CustomEvent(TOAST_ERROR, { detail }));
  });
}
