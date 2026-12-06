import { IconButton, Redo01Icon, Undo01Icon } from '@conloca/ui';
import { createUsePuck } from '@puckeditor/core';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type * as Y from 'yjs';
import { usePuckBinding } from '../../live/puck-binding.js';

const usePuck = createUsePuck();

// shortcut: finds Puck 0.23's ViewportControls by its CSS-module class; re-check on any Puck upgrade (the Puck loading stories compare every control).
const CANVAS_CONTROLS = '[class*="_ViewportControls-actionsInner_"]';

/** The undo manager's stack events, after any of which `canUndo()`/`canRedo()` may answer differently. */
const STACK_EVENTS = ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const;

/**
 * A box at the start of Puck's canvas controls row, placed after mount and placed again whenever Puck replaces the
 * row: what is drawn in it comes first by keyboard as on screen. It lays out as its contents (`display: contents`).
 */
function useCanvasControlsStart(): Element | null {
  const [start, setStart] = useState<Element | null>(null);
  useEffect(() => {
    const box = document.createElement('div');
    box.style.display = 'contents';
    // Puck 0.23 draws its canvas controls once, for phone and desktop alike.
    const place = () => {
      const controls = document.querySelector(CANVAS_CONTROLS);
      if (controls && controls.firstChild !== box) controls.prepend(box);
      setStart(controls ? box : null);
    };
    place();
    const observer = new MutationObserver(place);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      box.remove();
    };
  }, []);
  return start;
}

/** Whether this user's undo on a live page can step back and forward now; false on a page saved with Save. */
function useLiveUndoState(undo: Y.UndoManager | undefined) {
  const subscribe = useCallback(
    (changed: () => void) => {
      for (const event of STACK_EVENTS) undo?.on(event, changed);
      return () => {
        for (const event of STACK_EVENTS) undo?.off(event, changed);
      };
    },
    [undo],
  );
  const canUndo = useSyncExternalStore(subscribe, () => undo?.canUndo() ?? false);
  const canRedo = useSyncExternalStore(subscribe, () => undo?.canRedo() ?? false);
  return { canUndo, canRedo };
}

/**
 * Runs the step of the button pressed. A focused button that greys out drops the keyboard's place (to the page, or to a
 * dead button), so focus moves to the other one of the pair, which then has a step to take.
 */
function stepKeepingPlace(pressed: HTMLButtonElement, pair: HTMLElement | null, step: () => void) {
  const focused = document.activeElement === pressed;
  step();
  if (!focused) return;
  // The step's render commits before the next frame.
  requestAnimationFrame(() => {
    const other = [...(pair?.querySelectorAll('button') ?? [])].find((button) => button !== pressed);
    const placeLost = document.activeElement === pressed || document.activeElement === document.body;
    if (placeLost && pressed.disabled && other && !other.disabled) other.focus();
  });
}

/**
 * Inside <Puck> with `embeddedChrome`: Undo and Redo first in Puck's canvas controls, then a divider. On a live page
 * they step through this user's own undo, never a teammate's edit; on a page saved with Save, through Puck's history.
 */
export function PuckUndoRedo() {
  const start = useCanvasControlsStart();
  const undo = usePuckBinding()?.undo;
  const live = useLiveUndoState(undo);
  const back = usePuck((state) => state.history.back);
  const forward = usePuck((state) => state.history.forward);
  const hasPast = usePuck((state) => state.history.hasPast);
  const hasFuture = usePuck((state) => state.history.hasFuture);
  const pair = useRef<HTMLDivElement>(null);
  if (!start) return null;
  const canUndo = undo ? live.canUndo : hasPast;
  const canRedo = undo ? live.canRedo : hasFuture;
  return createPortal(
    // The buttons centre on Puck's 40px bar; the divider stretches to it.
    <div ref={pair} className="flex">
      <IconButton
        icon={Undo01Icon}
        label="Undo"
        className="self-center"
        disabled={!canUndo}
        onClick={(event) => stepKeepingPlace(event.currentTarget, pair.current, () => (undo ? undo.undo() : back()))}
      />
      <IconButton
        icon={Redo01Icon}
        label="Redo"
        className="self-center"
        disabled={!canRedo}
        onClick={(event) => stepKeepingPlace(event.currentTarget, pair.current, () => (undo ? undo.redo() : forward()))}
      />
      <div className="my-[8px] border-e border-line" />
    </div>,
    start,
  );
}
