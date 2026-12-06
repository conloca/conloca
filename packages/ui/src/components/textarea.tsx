import type { Ref, TextareaHTMLAttributes } from 'react';
import { cn } from './cn.js';
import { useFieldControl } from './field.js';
import { fieldClasses } from './input.js';

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> };

/** The editor's multi-line text field: at least 80px tall, resizable vertically. Invalid is `aria-invalid`. */
export function Textarea({ className, ...props }: TextareaProps) {
  return (
    <textarea {...useFieldControl()} {...props} className={cn(fieldClasses, 'min-h-20 resize-y py-[8px]', className)} />
  );
}
