import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { X01Icon } from '../icons/index.js';
import { Badge } from './badge.js';
import { cn } from './cn.js';
import { IconButton } from './icon-button.js';
import { fieldClasses } from './input.js';

/**
 * A text field holding a list of short values as removable chips. Enter or comma adds the typed value (blank and
 * repeated values are dropped), leaving the field adds it too, and Backspace in the empty field removes the last chip.
 * `id` lets a `<label htmlFor>` name the field; `label` names it when there is no visible label. `aria-invalid` and
 * `aria-describedby` go on the text field, so a message about the list describes it. `onTextChange` tells what is typed
 * and not added yet. `trackDraft` lets a form that saves with the caret still in the field have the typed value added
 * first: it is handed a function that answers whether one waits and, asked to `save`, adds it; it returns the release.
 * Asked to `write`, as something around the form changes, the field keeps its text: adding a value half typed would
 * split it.
 */
export function ChipInput({
  values,
  onValuesChange,
  onTextChange,
  label,
  placeholder,
  id,
  'aria-invalid': invalid,
  'aria-describedby': describedBy,
  trackDraft,
}: {
  values: string[];
  onValuesChange: (values: string[]) => void;
  onTextChange?: (text: string) => void;
  label?: string;
  placeholder?: string;
  id?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  trackDraft?: (draft: (request: 'check' | 'write' | 'save') => boolean) => () => void;
}) {
  const [text, setText] = useState('');
  const field = useRef<HTMLInputElement>(null);

  const type = (next: string) => {
    setText(next);
    onTextChange?.(next);
  };

  const add = (request: 'check' | 'write' | 'save' = 'save') => {
    const value = text.trim();
    if (!value || values.includes(value)) return false;
    if (request !== 'save') return true;
    onValuesChange([...values, value]);
    type('');
    return true;
  };
  const latestAdd = useRef(add);
  latestAdd.current = add;
  useEffect(() => trackDraft?.((request) => latestAdd.current(request)), [trackDraft]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Keys that pick or cancel an input method's text are its own (229: Safari's Enter that ends a composition).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    } else if (e.key === 'Backspace' && text === '' && values.length > 0) {
      onValuesChange(values.slice(0, -1));
    }
  };

  return (
    <div
      className={cn(
        fieldClasses,
        'flex h-auto min-h-[2.125rem] flex-wrap items-center gap-[4px] py-[6px] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus',
      )}
    >
      {values.map((value, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: stored lists may repeat a value, so the position is part of the key
        <Badge key={`${value}-${index}`} tone="accent" className="pr-0">
          {value}
          <IconButton
            icon={X01Icon}
            label={`Remove ${value}`}
            size="sm"
            className="size-[20px] [&_svg]:size-[12px]"
            onClick={() => {
              onValuesChange(values.filter((_, i) => i !== index));
              // The button goes with its chip; keep the keyboard in the field.
              field.current?.focus();
            }}
          />
        </Badge>
      ))}
      <input
        ref={field}
        id={id}
        type="text"
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        value={text}
        onChange={(e) => type(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => add()}
        placeholder={values.length === 0 ? placeholder : undefined}
        className="min-w-[120px] flex-1 bg-transparent outline-none placeholder-muted"
      />
    </div>
  );
}
