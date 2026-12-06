import type { Ref, SelectHTMLAttributes } from 'react';
import { cn } from './cn.js';
import { useFieldControl } from './field.js';
import { type FieldSize, fieldClasses, fieldSizes } from './input.js';

export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & {
  size?: FieldSize;
  ref?: Ref<HTMLSelectElement>;
};

/**
 * The editor's select: a native `<select>`, so role, label and keyboard come from the browser. The chevron is a
 * background image per theme (`select-chevron`, from the editor theme): a background SVG cannot use `currentColor`.
 */
export function Select({ size = 'md', className, ...props }: SelectProps) {
  return (
    <select
      {...useFieldControl()}
      {...props}
      className={cn(
        fieldClasses,
        fieldSizes[size],
        // Named outside `bg-`, so tailwind-merge keeps `bg-panel`; the right padding clears the chevron.
        'cursor-pointer appearance-none bg-no-repeat bg-[length:1.25rem_1.25rem] bg-[position:right_0.625rem_center] pr-[36px] select-chevron dark:select-chevron-dark',
        className,
      )}
    />
  );
}
