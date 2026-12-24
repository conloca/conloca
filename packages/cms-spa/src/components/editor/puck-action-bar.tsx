import { ArrowLeftIcon, Copy01Icon, type IconComponent, Trash01Icon } from '@conloca/ui';
import { ActionBar } from '@puckeditor/core';
import { Children, cloneElement, isValidElement, type ReactNode, useLayoutEffect, useRef } from 'react';

/** Puck's lucide action icons by `displayName`, and the `@conloca/ui` icon each becomes. */
const ACTION_ICONS = new Map([
  ['Copy', Copy01Icon],
  ['Trash', Trash01Icon],
]);

function iconName(icon: ReactNode): string | undefined {
  if (!isValidElement(icon)) return undefined;
  // lucide icons are forwardRef objects, which React's element type does not describe.
  const type: unknown = icon.type;
  if (typeof type !== 'object' || type === null || !('displayName' in type)) return undefined;
  return typeof type.displayName === 'string' ? type.displayName : undefined;
}

/**
 * Puck's own action, with its label and dispatch kept, drawing the `@conloca/ui` icon instead of Puck's. Anything else
 * Puck puts in the bar (the inline rich-text menu) passes through.
 */
function withConlocaIcon(action: ReactNode, Icon?: IconComponent): ReactNode {
  if (!isValidElement<{ children?: ReactNode }>(action)) return action;
  const name = iconName(action.props.children);
  const Next = Icon ?? (name ? ACTION_ICONS.get(name) : undefined);
  return Next ? cloneElement(action, undefined, <Next size={16} />) : action;
}

/**
 * The bar's rules inside the canvas, which gets no admin styles. The bar keeps its natural width in a block narrower than
 * itself, and wraps only at the `max-width` `keepInView` gives it. Puck also mounts a bar, transparent, for a block that
 * is only hovered: hidden, its buttons leave the tab order until the block is selected.
 */
export const ACTION_BAR_CANVAS_CSS = `
[data-conloca-action-bar] { display: flex; flex: none; width: max-content; }
[data-conloca-action-bar] > [class*="_ActionBar_"] { flex-wrap: wrap; min-width: 0; }
[data-conloca-action-bar] [class*="_ActionBar-group_"] { align-self: stretch; height: auto; min-width: 0; }
[data-conloca-action-bar] [class*="_ActionBar-group_"]:last-child { flex-wrap: wrap; }
[data-conloca-action-bar] [class*="_ActionBar-separator_"] { align-self: stretch; height: auto; }
[data-conloca-action-bar] [class*="_ActionBar-label_"] { min-width: 0; overflow: hidden; }
[data-puck-overlay]:not([class*="_DraggableComponent--isSelected_"]) > [class*="_DraggableComponent-actionsOverlay_"] { visibility: hidden; }`;

/** The bar's distance from the canvas's edges in screen pixels, as Puck keeps it from its block's edges. */
const EDGE_GAP = 8;

/** How far to move `start`–`end` so it lies within `min`–`max`; one that does not fit keeps its start inside. */
function shiftInside(start: number, end: number, min: number, max: number): number {
  if (start < min) return min - start;
  return end > max ? Math.max(max - end, min - start) : 0;
}

/**
 * Keeps `bar` inside the part of the canvas on screen while its block is there too. Puck draws the bar at full size on
 * the scaled-down page and corrects its place once, so by the canvas's top, beside a narrow block, or where the panels
 * leave less room than the page takes, the canvas cut it off. Runs on every frame, as Puck follows the selected block:
 * scrolling, the panels, the zoom's transition and Puck's own correction all move it, with no event in common.
 */
function keepInView(bar: HTMLElement): (() => void) | undefined {
  const page = bar.ownerDocument.documentElement;
  const view = bar.ownerDocument.defaultView;
  const frame = view?.frameElement;
  const canvas = frame?.closest('[class*="_PuckCanvas_"]');
  const block = bar.closest('[data-puck-overlay]');
  if (!view || !frame || !canvas || !block) return undefined;

  let x = 0;
  let y = 0;
  let request = 0;
  const place = () => {
    request = view.requestAnimationFrame(place);
    // Nothing is laid out while the canvas is not displayed.
    if (bar.offsetWidth === 0) return;
    const frameBox = frame.getBoundingClientRect();
    const canvasBox = canvas.getBoundingClientRect();
    const zoom = frameBox.width / view.innerWidth;
    const left = Math.max(0, (canvasBox.left - frameBox.left) / zoom);
    const top = Math.max(0, (canvasBox.top - frameBox.top) / zoom);
    const right = Math.min(page.clientWidth, (canvasBox.left + canvas.clientWidth - frameBox.left) / zoom);
    const bottom = Math.min(page.clientHeight, (canvasBox.top + canvas.clientHeight - frameBox.top) / zoom);

    // Puck scales the bar up by as much as the canvas is scaled down.
    const scale = bar.getBoundingClientRect().width / bar.offsetWidth;
    const gap = EDGE_GAP * scale;
    const maxWidth = `${Math.floor((right - left) / scale - 2 * EDGE_GAP)}px`;
    if (bar.style.maxWidth !== maxWidth) bar.style.maxWidth = maxWidth;

    const box = bar.getBoundingClientRect();
    const blockBox = block.getBoundingClientRect();
    const blockInView =
      blockBox.right > left && blockBox.left < right && blockBox.bottom > top && blockBox.top < bottom;
    // From where the bar would be without the last move.
    const from = { x: box.left - x * scale, y: box.top - y * scale };
    const nextX = blockInView ? shiftInside(from.x, from.x + box.width, left + gap, right - gap) / scale : 0;
    const nextY = blockInView ? shiftInside(from.y, from.y + box.height, top + gap, bottom - gap) / scale : 0;
    if (Math.abs(nextX - x) < 0.5 && Math.abs(nextY - y) < 0.5) return;
    x = nextX;
    y = nextY;
    bar.style.transform = `translate(${x}px, ${y}px)`;
  };
  place();
  return () => view.cancelAnimationFrame(request);
}

/** Puck's `actionBar` override: Puck's layout with select parent, duplicate and delete drawn with `@conloca/ui` icons. */
export function PuckActionBar({
  label,
  parentAction,
  children,
}: {
  label?: string;
  parentAction: ReactNode;
  children: ReactNode;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (barRef.current ? keepInView(barRef.current) : undefined), []);
  return (
    <div ref={barRef} data-conloca-action-bar="">
      <ActionBar>
        <ActionBar.Group>
          {withConlocaIcon(parentAction, ArrowLeftIcon)}
          {label && <ActionBar.Label label={label} />}
        </ActionBar.Group>
        <ActionBar.Group>{Children.map(children, (child) => withConlocaIcon(child))}</ActionBar.Group>
      </ActionBar>
    </div>
  );
}
