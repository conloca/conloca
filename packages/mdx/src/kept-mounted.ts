import { type ReactNode, type ReactPortal, type RefCallback, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Keeps `children` mounted while the element that holds them changes its tag, as when the editor learns which element
 * wraps the site's content only after the author can type. React rebuilds everything inside an element whose tag
 * changes; an editor rebuilt under the caret drops it, and the keys typed after go nowhere.
 *
 * The children render into a box of their own (`display: contents`, so layout and inherited styles pass through it)
 * that moves into whichever element `holder` is attached to. Taking a node out of the page drops focus even so, so a
 * caret inside the box is put back as it was once the move is done, before another key can arrive.
 */
export function useKeptMounted(children: ReactNode): [holder: RefCallback<HTMLElement>, kept: ReactPortal] {
  const [kept] = useState(() => {
    const box = document.createElement('div');
    box.style.display = 'contents';
    const attach: RefCallback<HTMLElement> = (parent) => {
      parent?.append(box);
      // React detaches an element's ref before it removes the element, while the caret is still in the box.
      return () => keepCaret(box);
    };
    return { box, attach };
  });
  return [kept.attach, createPortal(children, kept.box)];
}

/**
 * The caret a move is taking away. One commit can move a box and a box inside it (the content and a code block in
 * it): the first to see the caret takes it, and it goes back when the commit is done and every box has landed.
 */
let caretToPutBack: (() => void) | undefined;

function keepCaret(box: HTMLElement): void {
  if (caretToPutBack) return;
  caretToPutBack = caretIn(box);
  if (!caretToPutBack) return;
  queueMicrotask(() => {
    // Cleared first: a restore that throws must not leave every later move without its caret.
    const putBack = caretToPutBack;
    caretToPutBack = undefined;
    putBack?.();
  });
}

/** Puts focus and the selection back as they are now, when focus is inside `box`. */
function caretIn(box: HTMLElement): (() => void) | undefined {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !box.contains(active)) return undefined;
  const selection = document.getSelection();
  // The values, not a Range: a live range collapses out of a node the moment the node leaves the page.
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection ?? {};
  // A text field keeps its own caret; the page's selection beside it would take its typing away.
  const inBox =
    active.isContentEditable && anchorNode && focusNode && box.contains(anchorNode) && box.contains(focusNode);
  return () => {
    // Focus something else took in the same update (a dialog, another field) stays there.
    const now = document.activeElement;
    if (!active.isConnected || (now && now !== document.body)) return;
    active.focus({ preventScroll: true });
    if (inBox) selection?.setBaseAndExtent(anchorNode, anchorOffset ?? 0, focusNode, focusOffset ?? 0);
  };
}
