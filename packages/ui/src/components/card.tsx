import type { ComponentProps } from 'react';
import { cn } from './cn.js';

const paddings = {
  none: '',
  sm: 'p-[8px]',
  md: 'p-[16px]',
  lg: 'p-[24px]',
  xl: 'px-[32px] py-[40px]',
} as const;

export interface CardProps extends ComponentProps<'div'> {
  padding?: keyof typeof paddings;
  /** Menus and popovers only: lifts the card with the floating shadow. */
  floating?: boolean;
}

/** A panel surface: radius 12, `bg-panel`, 1px `line` outline. Layout stays on the caller via `className`. */
export function Card({ padding = 'md', floating = false, className, ...rest }: CardProps) {
  return (
    <div
      {...rest}
      className={cn(
        'rounded-[12px] bg-panel outline outline-1 -outline-offset-1 outline-line',
        paddings[padding],
        floating && 'shadow-floating',
        className,
      )}
    />
  );
}
