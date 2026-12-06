import type { ReactNode } from 'react';
import { ChevronRightIcon } from '../icons/chevron-right.js';
import { cn } from './cn.js';

/**
 * A native `<details>`: a 14/20 500 summary, a 24 px target, whose chevron turns down when open, the body indented
 * 20px, no box.
 */
export function Disclosure({
  summary,
  children,
  defaultOpen,
  className,
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
}) {
  return (
    <details data-slot="disclosure" open={defaultOpen} className={cn('group/disclosure', className)}>
      <summary className="flex min-h-6 w-fit cursor-pointer list-none items-center gap-1 rounded-[4px] text-sm leading-5 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          size={16}
          aria-hidden="true"
          className="shrink-0 text-muted transition-transform duration-[110ms] ease-linear group-open/disclosure:rotate-90 motion-reduce:transition-none"
        />
        {summary}
      </summary>
      <div className="mt-2 pl-5">{children}</div>
    </details>
  );
}
