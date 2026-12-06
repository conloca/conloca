import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { ChevronRightIcon } from '../icons/chevron-right.js';
import { cn } from './cn.js';

/** A `<ul>` of `ListRow`s, divided by 1px `line`, never boxed. */
export function List({ className, ...rest }: ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="list"
      {...rest}
      className={cn('flex flex-col [&>li+li]:border-t [&>li+li]:border-line', className)}
    />
  );
}

export type ListRowProps = Omit<ComponentProps<'li'>, 'title' | 'onClick'> & {
  title: ReactNode;
  meta?: ReactNode;
  /** An avatar or icon before the text. */
  leading?: ReactNode;
  /** The row's action; interactive rows default to a chevron. */
  trailing?: ReactNode;
  selected?: boolean;
  /** The row is one link. With `onClick` too, the click handler runs first (a router's link handler). */
  href?: string;
  /** The row is one button (or, with `href`, the link's click handler). */
  onClick?: (event: MouseEvent<HTMLElement>) => void;
};

const row = 'flex min-h-12 w-full items-center gap-3 rounded-[8px] px-3 py-2 text-left';

/**
 * One row: title 14/20 500, meta 12/16 `text-muted`, trailing action. An interactive row is a single `<a>` or
 * `<button>` with `bg-hover` on hover and its focus ring inside the row, so a scrolling list never clips it.
 */
export function ListRow({
  title,
  meta,
  leading,
  trailing,
  selected = false,
  href,
  onClick,
  className,
  ...li
}: ListRowProps) {
  const interactive = href !== undefined || onClick !== undefined;
  const end =
    trailing ?? (interactive ? <ChevronRightIcon size={16} aria-hidden="true" className="text-muted" /> : null);
  const body = (
    <>
      {leading ? <span className="shrink-0 text-muted">{leading}</span> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        {/* Wraps rather than clips: a control in the title keeps its focus ring. */}
        <span className="text-sm leading-5 font-medium break-words text-foreground">{title}</span>
        {meta ? <span className="text-xs leading-4 text-muted">{meta}</span> : null}
      </span>
      {end ? <span className="flex max-w-full shrink-0 items-center">{end}</span> : null}
    </>
  );
  const control = cn(
    row,
    'cursor-pointer transition-colors duration-[110ms] ease-linear hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
    selected && 'bg-selected',
  );
  return (
    <li
      data-slot="list-row"
      {...li}
      className={cn(!interactive && row, !interactive && selected && 'bg-selected', className)}
    >
      {href !== undefined ? (
        <a href={href} onClick={onClick} aria-current={selected || undefined} className={control}>
          {body}
        </a>
      ) : onClick ? (
        <button type="button" onClick={onClick} aria-current={selected || undefined} className={control}>
          {body}
        </button>
      ) : (
        body
      )}
    </li>
  );
}
