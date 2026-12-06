import { expect, test } from 'bun:test';
import { isLiveEditing, markLiveEditing } from './selected-block.js';

/** `run` as code loaded in `doc` sees it: its global `document` is `doc`. */
function inDocument<T>(doc: Document, run: () => T): T {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  try {
    return run();
  } finally {
    if (own) Object.defineProperty(globalThis, 'document', own);
  }
}

test('an editor left open in a frame that is gone no longer counts as co-edited', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const frameDocument = frame.contentDocument;
  if (!frameDocument) throw new Error('no frame document');
  inDocument(frameDocument, markLiveEditing);
  expect(isLiveEditing()).toBe(true);
  // Dropped without its editor unmounting: the binding's release never runs.
  frame.remove();
  expect(isLiveEditing()).toBe(false);

  const release = markLiveEditing();
  expect(isLiveEditing()).toBe(true);
  release();
  expect(isLiveEditing()).toBe(false);
});
