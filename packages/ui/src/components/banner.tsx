import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn.js';
import { Spinner } from './spinner.js';

export type BannerVariant = 'info' | 'warning' | 'danger' | 'success';

const fills = {
  info: 'bg-tint',
  warning: 'bg-warning-subtle',
  danger: 'bg-danger-subtle',
  success: 'bg-success-subtle',
} satisfies Record<BannerVariant, string>;

const titles = {
  info: 'text-foreground',
  warning: 'text-warning',
  danger: 'text-danger',
  success: 'text-success',
} satisfies Record<BannerVariant, string>;

// The strip's bottom line, in the status edge colour; a shadow, so a host preflight's `border-color` cannot repaint it.
const strips = {
  info: 'shadow-[inset_0_-1px_0_var(--conloca-ds-role-line)]',
  warning: 'shadow-[inset_0_-1px_0_var(--conloca-ds-role-warning-edge)]',
  danger: 'shadow-[inset_0_-1px_0_var(--conloca-ds-role-danger-edge)]',
  success: 'shadow-[inset_0_-1px_0_var(--conloca-ds-role-success-edge)]',
} satisfies Record<BannerVariant, string>;

const outlines = {
  info: 'outline-line',
  warning: 'outline-warning',
  danger: 'outline-danger',
  success: 'outline-success',
} satisfies Record<BannerVariant, string>;

export interface BannerProps extends Omit<ComponentProps<'div'>, 'title'> {
  variant: BannerVariant;
  /** `strip` spans the width under a toolbar; `inline` is a box inside a panel or form. */
  layout?: 'strip' | 'inline';
  /** Lead text, 600 in the status colour, followed on the same line by the body. */
  title?: ReactNode;
  /** Trailing controls, usually `Button size="sm" variant="secondary"`. */
  actions?: ReactNode;
  /** Shows a decorative spinner; the banner is already the live region that says what is happening. */
  busy?: boolean;
}

/** A one-row status message without an icon; `role` is `alert` for danger and `status` otherwise. */
export function Banner({
  variant,
  layout = 'strip',
  title,
  actions,
  busy = false,
  className,
  role,
  children,
  ...rest
}: BannerProps) {
  return (
    <div
      role={role ?? (variant === 'danger' ? 'alert' : 'status')}
      {...rest}
      data-slot="banner"
      className={cn(
        'flex items-center gap-[8px] text-sm leading-5 text-foreground',
        fills[variant],
        layout === 'strip'
          ? cn('px-[16px] py-[8px]', strips[variant])
          : cn('rounded-[8px] px-[12px] py-[8px] outline outline-1 -outline-offset-1', outlines[variant]),
        className,
      )}
    >
      {busy ? <Spinner size="sm" decorative /> : null}
      <div className="min-w-0 flex-1">
        {title ? <strong className={cn('mr-[8px] font-semibold', titles[variant])}>{title}</strong> : null}
        {children}
      </div>
      {actions ? (
        <div data-slot="banner-actions" className="flex shrink-0 items-center gap-[8px]">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
