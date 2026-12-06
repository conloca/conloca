import type { ReactNode } from 'react';
import { cn } from './cn.js';

const shapes = {
  line: 'h-4 w-full rounded',
  block: 'h-24 w-full rounded-[8px]',
  // ListRow's height.
  row: 'min-h-12 w-full rounded-[8px]',
  tile: 'aspect-square w-full rounded-[8px]',
} as const;

/** A placeholder shape in the content's final layout, hidden from assistive tech; its `SkeletonGroup` announces the wait. */
export function Skeleton({ shape = 'line', className }: { shape?: keyof typeof shapes; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-slot="skeleton"
      className={cn('block bg-line motion-safe:animate-skeleton', shapes[shape], className)}
    />
  );
}

/**
 * A wait's skeletons: the container is busy until the content replaces it, and a sibling status region carries the one
 * sr-only label, outside the busy container so assistive tech does not hold it back.
 */
export function SkeletonGroup({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <>
      <span role="status" className="sr-only">
        {label}
      </span>
      <div aria-busy="true" data-slot="skeleton-group" className={className}>
        {children}
      </div>
    </>
  );
}
