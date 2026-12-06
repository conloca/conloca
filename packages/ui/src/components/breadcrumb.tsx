import type { ReactNode } from 'react';
import { cn } from './cn.js';
import { MenuContent, MenuItem, MenuRoot, MenuTrigger } from './menu.js';

export interface BreadcrumbItem {
  label: string;
  href?: string;
  onClick?: () => void;
}

const parent =
  'cursor-pointer truncate text-muted transition-colors duration-[110ms] ease-linear hover:text-foreground focus-visible:underline';

function crumb(item: BreadcrumbItem) {
  return item.href === undefined ? (
    <button type="button" onClick={item.onClick} className={parent}>
      {item.label}
    </button>
  ) : (
    <a href={item.href} onClick={item.onClick} className={parent}>
      {item.label}
    </a>
  );
}

/**
 * Parents as links 14/20 `text-muted`, "/" separators, the current page 500 `text-foreground` with
 * `aria-current="page"`. Past four crumbs, the middle parents fold into a menu: first, menu, last parent, current.
 */
export function Breadcrumb({
  items,
  current,
  className,
}: {
  items: BreadcrumbItem[];
  current: string;
  className?: string;
}) {
  const folded = items.length + 1 > 4 ? items.slice(1, -1) : [];
  const parents: ReactNode[] =
    folded.length === 0
      ? items.map(crumb)
      : [
          crumb(items[0]),
          <MenuRoot key="folded">
            <MenuTrigger aria-label={`Show ${folded.length} more`} className={cn(parent, 'px-1')}>
              …
            </MenuTrigger>
            <MenuContent>
              {folded.map((item, at) => (
                <MenuItem
                  // Two folders may share a name at different depths.
                  // biome-ignore lint/suspicious/noArrayIndexKey: the path is rebuilt whole, never reordered.
                  key={at}
                  onClick={item.onClick}
                  render={item.href === undefined ? undefined : <a href={item.href}>{item.label}</a>}
                >
                  {item.label}
                </MenuItem>
              ))}
            </MenuContent>
          </MenuRoot>,
          crumb(items[items.length - 1]),
        ];
  return (
    <nav aria-label="Breadcrumb" data-slot="breadcrumb" className={cn('min-w-0', className)}>
      <ol className="flex min-w-0 items-center gap-2 text-sm leading-5">
        {parents.map((node, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the path is rebuilt whole, never reordered.
          <li key={at} className="flex min-w-0 items-center gap-2">
            {node}
            <span aria-hidden="true" className="text-muted">
              /
            </span>
          </li>
        ))}
        <li className="min-w-0">
          <span aria-current="page" className="block truncate font-medium text-foreground">
            {current}
          </span>
        </li>
      </ol>
    </nav>
  );
}
