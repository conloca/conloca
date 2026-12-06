import { cn } from './cn.js';

const tones = {
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-danger',
  neutral: 'text-muted',
} as const;

/** A 6px dot in a status tone. Decorative: always put it beside a text label that says the same. */
export function StatusDot({ tone, className }: { tone: keyof typeof tones; className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-slot="status-dot"
      className={cn('inline-block size-[6px] shrink-0 rounded-full bg-current', tones[tone], className)}
    />
  );
}
