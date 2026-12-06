import type { HTMLAttributes, ReactElement, ReactNode } from 'react';
import { cn } from './cn.js';

export type BadgeTone = 'neutral' | 'accent' | 'warning' | 'danger' | 'success';

const tones = {
  neutral: 'bg-subtle text-muted',
  accent: 'bg-tint text-foreground',
  warning: 'bg-warning-subtle text-warning',
  danger: 'bg-danger-subtle text-danger',
  success: 'bg-success-subtle text-success',
} satisfies Record<BadgeTone, string>;

/** A short sentence-case label in a status tone; `className` places it, other attributes (`role`, …) pass through. */
export function Badge({
  tone = 'neutral',
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  tone?: BadgeTone;
  children: ReactNode;
}) {
  return (
    <span
      {...rest}
      data-slot="badge"
      className={cn(
        'inline-flex min-h-5 shrink-0 items-center gap-[4px] whitespace-nowrap rounded-[6px] px-[6px] text-xs leading-4 font-medium [&_svg]:size-[1em]',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * A number in a pill. `inverted` draws it inside a primary button, where the primary fill would vanish. `label` is what
 * assistive tech reads instead of the bare number (screen-reader text: `aria-label` on a plain span is not read). `sm` is
 * the 16px pill for a control's corner; `value` may be a capped string such as `9+`.
 */
export function Count({
  value,
  inverted = false,
  label,
  className,
  size = 'md',
}: {
  value: number | string;
  inverted?: boolean;
  label?: string;
  className?: string;
  size?: 'md' | 'sm';
}) {
  return (
    <span
      data-slot="count"
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-semibold tabular-nums',
        size === 'md'
          ? 'min-h-[1.125rem] min-w-[1.125rem] px-[5px] text-[0.6875rem] leading-4'
          : 'min-h-4 min-w-4 px-[4px] text-[0.625rem] leading-3',
        inverted ? 'bg-panel text-foreground' : 'bg-primary text-on-primary',
        className,
      )}
    >
      {label ? (
        <>
          <span aria-hidden="true">{value}</span>
          <span className="sr-only">{label}</span>
        </>
      ) : (
        value
      )}
    </span>
  );
}

/**
 * A small count on the top-right corner of `children` (an icon button), drawn past the icon's glyph and inside a margin
 * the wrapper always reserves, so a neighbour never moves or sits under it. Nothing is drawn at 0; above 9 it shows `9+`.
 * Decorative unless `label` is given, so name the count in the control's own label or pass `label`.
 */
export function CornerCount({ value, label, children }: { value: number; label?: string; children: ReactElement }) {
  return (
    <span data-slot="corner-count" className="relative inline-flex me-4">
      {children}
      {value > 0 ? (
        <span
          aria-hidden={label ? undefined : true}
          className="pointer-events-none absolute -top-1 start-[calc(100%-6px)]"
        >
          <Count size="sm" value={value > 9 ? '9+' : value} label={label} />
        </span>
      ) : null}
    </span>
  );
}
