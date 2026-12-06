import type { CSSProperties } from 'react';
import { RefreshCwIcon } from '../icons/index.js';
import { cn } from './cn.js';

/**
 * The editor's loading indicator: the refresh icon spinning, still under reduced motion, announced as "Loading…".
 * `className` places the icon. `decorative` drops the announcement where a parent live region already says what is
 * loading, so the two do not nest. The icon holds its box from the first frame but fades in only after `delay` ms
 * (a CSS transition from `@starting-style`, no timer), so a short wait never flashes it and a busy button keeps its
 * width.
 */
export function Spinner({
  size = 'md',
  decorative = false,
  delay,
  className,
}: {
  size?: 'md' | 'sm';
  decorative?: boolean;
  /** Milliseconds before the icon shows; unset, `--conloca-ds-spinner-delay` (300 ms) applies. */
  delay?: number;
  className?: string;
}) {
  const style: (CSSProperties & { '--conloca-ds-spinner-delay': string }) | undefined =
    delay === undefined ? undefined : { '--conloca-ds-spinner-delay': `${delay}ms` };
  const icon = (
    <RefreshCwIcon
      aria-hidden="true"
      data-slot="spinner"
      style={style}
      className={cn(
        'animate-spin motion-reduce:animate-none',
        // A transition, not an animation, so `animate-spin` and its reduced-motion stop stay separate from the fade-in.
        'starting:opacity-0 transition-opacity duration-(--conloca-ds-duration-fast) delay-(--conloca-ds-spinner-delay)',
        // A decorative spinner sits inside a button or status pill and takes its colour.
        !decorative && 'text-muted',
        size === 'md' ? 'h-4 w-4' : 'h-3 w-3',
        className,
      )}
    />
  );
  if (decorative) return icon;
  return (
    <span role="status" className="inline-flex">
      {icon}
      <span className="sr-only">Loading…</span>
    </span>
  );
}
