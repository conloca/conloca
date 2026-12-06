import type { ComponentProps } from 'react';
import { cn } from './cn.js';

/**
 * A floating toolbar (bulk actions): radius 12, `bg-overlay`, 1px `line` outline, the floating shadow. Placement stays
 * on the caller via `className`.
 */
export function FloatingBar({
  className,
  ...rest
}: Omit<ComponentProps<'div'>, 'role' | 'aria-label'> & { 'aria-label': string }) {
  return (
    <div
      data-slot="floating-bar"
      role="toolbar"
      {...rest}
      className={cn(
        'z-50 flex items-center gap-3 rounded-[12px] bg-overlay px-4 py-3 text-foreground shadow-floating outline outline-1 -outline-offset-1 outline-line',
        className,
      )}
    />
  );
}
