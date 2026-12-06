import {
  createContext,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
} from 'react';
import type { IconComponent } from '../icon-props.js';
import { ChevronRightIcon } from '../icons/chevron-right.js';
import { cn } from './cn.js';

const IconOnlyBelowSm = createContext(false);

const itemsOf = (tree: HTMLElement) => [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const levelOf = (item: HTMLElement | undefined) => Number(item?.getAttribute('aria-level'));

/**
 * A `role="tree"` of `TreeItem`s, rendered flat in visible order with `depth` as `aria-level`. One tab stop (the item
 * last focused, else the selected one, else the first); Up/Down move, Right opens a closed item or enters an open
 * one, Left closes an open item or moves to its parent, Home/End jump. `iconOnlyBelowSm` hides labels on phones.
 */
export function Tree({
  'aria-label': label,
  iconOnlyBelowSm = false,
  children,
  className,
}: {
  'aria-label': string;
  iconOnlyBelowSm?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const rove = () => {
    const tree = ref.current;
    if (!tree) return;
    const items = itemsOf(tree);
    const stop =
      items.find((item) => item === lastFocused.current) ??
      items.find((item) => item.getAttribute('aria-selected') === 'true') ??
      items[0];
    for (const item of items) item.tabIndex = item === stop ? 0 : -1;
  };
  // Items mount and unmount as folders open and close; the tab stop follows after every render.
  useLayoutEffect(rove);

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (event.target.getAttribute('role') !== 'treeitem') return;
    lastFocused.current = event.target;
    rove();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const tree = ref.current;
    if (!tree) return;
    const items = itemsOf(tree);
    const at = event.target instanceof HTMLElement ? items.indexOf(event.target) : -1;
    if (at === -1) return;
    const level = levelOf(items[at]);
    let next: HTMLElement | undefined;
    if (event.key === 'ArrowDown') next = items[at + 1];
    else if (event.key === 'ArrowUp') next = items[at - 1];
    else if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items[items.length - 1];
    // `TreeItem` handles Right on a closed item and Left on an open one; what reaches here moves.
    else if (event.key === 'ArrowRight') next = levelOf(items[at + 1]) > level ? items[at + 1] : undefined;
    else if (event.key === 'ArrowLeft') {
      for (let i = at - 1; i >= 0 && !next; i--) if (levelOf(items[i]) < level) next = items[i];
    } else return;
    event.preventDefault();
    next?.focus();
  };

  return (
    <IconOnlyBelowSm.Provider value={iconOnlyBelowSm}>
      <div
        ref={ref}
        role="tree"
        aria-label={label}
        data-slot="tree"
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        className={cn('flex flex-col gap-0.5', className)}
      >
        {children}
      </div>
    </IconOnlyBelowSm.Provider>
  );
}

/**
 * One row of a `Tree`, like the editor sidebar's nav items: 32px, radius 8, 14/20 500 `text-muted`, hover
 * `bg-hover`; selected `bg-selected` + `text-foreground` with a 2px `bg-primary` marker. 16px indent per level, a
 * chevron when it has children (`expanded` set), a trailing count, and a dashed `primary` outline on `bg-tint` while
 * something dragged hovers it (`dropTarget`).
 */
export function TreeItem({
  depth,
  label,
  icon: Icon,
  expanded,
  onToggle,
  selected = false,
  onSelect,
  count,
  dropTarget = false,
  disabled = false,
  'aria-label': ariaLabel,
  title,
}: {
  depth: number;
  label: ReactNode;
  icon?: IconComponent;
  /** Undefined for an item without children. */
  expanded?: boolean;
  onToggle?: () => void;
  selected?: boolean;
  onSelect?: () => void;
  count?: ReactNode;
  dropTarget?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  title?: string;
}) {
  const iconOnly = useContext(IconOnlyBelowSm);
  const text = iconOnly && 'max-sm:hidden';
  const select = () => {
    if (!disabled) onSelect?.();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') select();
    else if (event.key === 'ArrowRight' && expanded === false) onToggle?.();
    else if (event.key === 'ArrowLeft' && expanded === true) onToggle?.();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div
      role="treeitem"
      aria-level={depth}
      aria-expanded={expanded}
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      aria-label={ariaLabel}
      title={title}
      tabIndex={-1}
      onClick={select}
      onKeyDown={onKeyDown}
      style={{ paddingInlineStart: `${8 + (depth - 1) * 16}px` }}
      className={cn(
        'relative flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-[8px] pr-2 text-sm leading-5 font-medium text-muted transition-colors duration-[110ms] ease-linear select-none',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
        selected
          ? 'bg-selected text-foreground before:absolute before:inset-y-2 before:left-0 before:w-[2px] before:rounded-full before:bg-primary'
          : 'hover:bg-hover',
        dropTarget && 'bg-tint outline-1 outline-dashed -outline-offset-1 outline-primary',
        disabled && 'cursor-not-allowed opacity-50',
        // `!` beats the inline indent.
        iconOnly && 'max-sm:justify-center max-sm:px-0!',
      )}
    >
      {expanded === undefined ? (
        <span aria-hidden="true" className={cn('size-4 shrink-0', text)} />
      ) : (
        <span
          aria-hidden="true"
          onClick={(event) => {
            event.stopPropagation();
            onToggle?.();
          }}
          className={cn('shrink-0', text)}
        >
          <ChevronRightIcon
            size={16}
            className={cn(
              'transition-transform duration-[110ms] ease-linear motion-reduce:transition-none',
              expanded && 'rotate-90',
            )}
          />
        </span>
      )}
      {Icon ? <Icon size={16} aria-hidden="true" className="shrink-0" /> : null}
      <span className={cn('min-w-0 flex-1 truncate', text)}>{label}</span>
      {count === undefined ? null : <span className={cn('text-xs leading-4 text-muted', text)}>{count}</span>}
    </div>
  );
}
