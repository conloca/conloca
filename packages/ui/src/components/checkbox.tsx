import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from './cn.js';

export type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label: ReactNode;
  ref?: Ref<HTMLInputElement>;
};

/** A native checkbox in the primary colour with its label to the right; the whole row toggles it. */
export function Checkbox({ label, className, ...props }: CheckboxProps) {
  return (
    <label
      className={cn(
        'inline-flex cursor-pointer items-center gap-[8px] text-sm leading-5 text-foreground has-disabled:cursor-not-allowed has-disabled:text-disabled',
        className,
      )}
    >
      <input
        {...props}
        type="checkbox"
        className="m-0 size-[16px] shrink-0 cursor-[inherit] accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      />
      {label}
    </label>
  );
}
