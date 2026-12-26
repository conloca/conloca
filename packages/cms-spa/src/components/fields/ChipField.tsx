import { type ComponentProps, useState } from 'react';
import { useUnsavedWork } from '../../unsaved-work.js';
import { ChipInput } from '../ui/index.js';

/** A form's `ChipInput`: a value typed and not added yet is unsaved work, which the form's own values do not show. */
export function ChipField(props: Omit<ComponentProps<typeof ChipInput>, 'onTextChange'>) {
  const [text, setText] = useState('');
  useUnsavedWork(text !== '');
  return <ChipInput {...props} onTextChange={setText} />;
}
