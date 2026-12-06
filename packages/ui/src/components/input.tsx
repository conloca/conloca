import type { InputHTMLAttributes, Ref } from 'react';
import { cn } from './cn.js';
import { useFieldControl } from './field.js';

export type FieldSize = 'md' | 'sm';

/** The edge, type and states every text field shares: Input, Textarea and Select. */
export const fieldClasses =
  'w-full min-w-0 rounded-[8px] bg-panel px-[10px] text-sm leading-5 text-foreground placeholder-muted outline-1 -outline-offset-1 outline-line transition-[outline-color] duration-[110ms] ease-linear enabled:hover:not-focus-visible:not-aria-invalid:outline-hover-edge aria-invalid:not-focus-visible:outline-danger focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:bg-subtle disabled:text-disabled';

// A height, not a minimum: an input centres its one line in its own height, so the pixels stay exact at 100 %.
export const fieldSizes = { md: 'h-[2.125rem]', sm: 'h-[1.75rem]' } satisfies Record<FieldSize, string>;

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> & {
  size?: FieldSize;
  ref?: Ref<HTMLInputElement>;
};

/** The editor's text input, at `md` (default, 34px) or `sm` (28px). Invalid is `aria-invalid`. */
export function Input({ size = 'md', className, ...props }: InputProps) {
  return <input {...useFieldControl()} {...props} className={cn(fieldClasses, fieldSizes[size], className)} />;
}
