import { cn } from './cn.js';

/** A 1px `line` divider; vertical (20px tall) between toolbar groups by default. */
export function Separator({
  className,
  orientation = 'vertical',
}: {
  className?: string;
  orientation?: 'vertical' | 'horizontal';
}) {
  return orientation === 'horizontal' ? (
    <hr className={cn('h-px w-full border-0 bg-line', className)} />
  ) : (
    <hr aria-orientation="vertical" className={cn('h-5 w-px border-0 bg-line', className)} />
  );
}
