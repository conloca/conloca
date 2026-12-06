import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from './cn.js';

/** The gap between trigger and tooltip, and the room kept from each viewport edge, in px. */
const GAP = 4;
const EDGE = 8;

/**
 * A label shown above (or below) its trigger on hover and keyboard focus (`:focus-visible`, so a dialog that focuses
 * its X on a click open does not flash it). Hidden from assistive tech: the trigger carries the same name itself. It
 * stays in the trigger's markup but shows in the browser's top layer (a manual popover), so no `overflow` or stacking
 * of a header clips or covers it; it flips to the other side when its own has no room and keeps 8px inside the
 * viewport's edges. It hides while the trigger's menu or popover is open (`aria-expanded`), on Escape, and once that
 * popup closes, until the pointer or focus leaves and comes back. It hides when its window loses focus, as to an
 * embedded frame, until the next hover or focus. `align="end"` lines it up with the trigger's right edge, `start` with
 * its left one. `multiline` wraps a sentence at 20rem, never wider than the viewport less 2rem. Empty `content` draws
 * no tooltip but keeps the wrapper, so a trigger that only sometimes has one keeps its element (and its focus) as the
 * content comes and goes.
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  multiline = false,
}: {
  content: string;
  children: ReactNode;
  side?: 'top' | 'bottom';
  align?: 'start' | 'center' | 'end';
  multiline?: boolean;
}) {
  const wrapper = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = Boolean(content) && (hovered || focused) && !expanded && !dismissed;

  // Native listeners, not React's: React bubbles events from a portalled menu up to here, the DOM does not.
  useEffect(() => {
    const root = wrapper.current;
    if (!root) return undefined;
    let wasExpanded = false;
    const onEnter = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      setHovered(true);
      setDismissed(false);
    };
    const onLeave = () => {
      setHovered(false);
      setDismissed(false);
    };
    const onFocusIn = (event: FocusEvent) => {
      setFocused(event.target instanceof Element && event.target.matches(':focus-visible'));
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
      setFocused(false);
      setDismissed(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDismissed(true);
    };
    // Focus that moves into a frame or another window may leave the trigger focused here, and the pointer resting on it.
    const onWindowBlur = () => {
      setHovered(false);
      setFocused(false);
    };
    // A closing popup hands focus back to its trigger; the tooltip waits for a fresh hover or focus.
    const onExpanded = () => {
      const isExpanded = root.querySelector('[aria-expanded="true"]') !== null;
      if (wasExpanded && !isExpanded) setDismissed(true);
      wasExpanded = isExpanded;
      setExpanded(isExpanded);
    };
    const observer = new MutationObserver(onExpanded);
    observer.observe(root, { subtree: true, attributeFilter: ['aria-expanded'] });
    onExpanded();
    root.addEventListener('pointerenter', onEnter);
    root.addEventListener('pointerleave', onLeave);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      observer.disconnect();
      root.removeEventListener('pointerenter', onEnter);
      root.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, []);

  // Placed before paint, and again while the page scrolls or resizes under it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: new content has a new size, so it is placed again.
  useLayoutEffect(() => {
    const root = wrapper.current;
    const label = tip.current;
    if (!open || !root || !label) return undefined;
    label.showPopover?.();
    const place = () => {
      const trigger = root.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = label;
      const viewport = document.documentElement;
      const above = trigger.top - GAP - height;
      const below = trigger.bottom + GAP;
      const roomAbove = above >= EDGE;
      const roomBelow = below + height <= viewport.clientHeight - EDGE;
      const top = side === 'top' ? (roomAbove || !roomBelow ? above : below) : roomBelow || !roomAbove ? below : above;
      const start =
        align === 'start'
          ? trigger.left
          : align === 'end'
            ? trigger.right - width
            : trigger.left + (trigger.width - width) / 2;
      label.style.top = `${top}px`;
      label.style.left = `${Math.max(EDGE, Math.min(start, viewport.clientWidth - EDGE - width))}px`;
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      label.hidePopover?.();
    };
  }, [open, side, align, content]);

  return (
    <span ref={wrapper} className="inline-flex">
      {children}
      {content && (
        <span
          ref={tip}
          aria-hidden="true"
          data-slot="tooltip"
          data-side={side}
          data-align={align}
          popover="manual"
          className={cn(
            // Closed, a popover is `display: none`, so a tooltip at a right edge never widens the page.
            'pointer-events-none fixed inset-auto m-0 overflow-visible rounded-[8px] border-0 bg-primary px-2 py-1 text-xs leading-4 font-medium text-on-primary shadow-floating',
            multiline ? 'w-max max-w-[min(20rem,calc(100vw-2rem))] whitespace-normal' : 'whitespace-nowrap',
            // Where the browser has no popover API the attribute alone hides nothing.
            !open && 'hidden',
          )}
        >
          {content}
        </span>
      )}
    </span>
  );
}
