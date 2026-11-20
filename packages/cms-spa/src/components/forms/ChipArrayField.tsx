import { X } from 'lucide-react';
import { useId, useState } from 'react';
import { cn } from '../../utils/cn.js';

interface ChipArrayFieldProps {
  inputId?: string;
  value: string[];
  onChange: (value: string[]) => void;
}

/**
 * Chip/pill input for z.array(z.string) schema fields.
 * Enter or comma adds a chip, Backspace on empty input removes the last chip.
 */
export function ChipArrayField({ value, onChange, inputId }: ChipArrayFieldProps) {
  const generatedInputId = useId();
  const resolvedInputId = inputId ?? generatedInputId;
  const [input, setInput] = useState('');

  const addChip = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (value.includes(trimmed)) return;
    onChange([...value, trimmed]);
    setInput('');
  };

  const removeChip = (index: number) => {
    onChange(value.filter((_, i) => i !== index));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Keys that pick or cancel an input method's text are its own (229: Safari's Enter that ends a composition).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addChip(input);
    } else if (e.key === 'Backspace' && input === '' && value.length > 0) {
      removeChip(value.length - 1);
    }
  };

  return (
    <div
      className={cn(
        'flex flex-wrap gap-1.5 p-2 border border-line bg-panel rounded-md',
        'focus-within:ring-2 focus-within:ring-azure-04',
        'min-h-[38px] items-center cursor-text',
      )}
    >
      {value.map((chip, index) => (
        <span
          key={chip}
          className="inline-flex items-center gap-1 bg-azure-10 text-azure-02 border border-azure-08 rounded-full px-2.5 py-0.5 text-sm"
        >
          {chip}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              removeChip(index);
            }}
            className="hover:bg-azure-08 rounded-full p-0.5 transition-colors"
          >
            <X className="w-3 h-3" />
          </button>
        </span>
      ))}
      <label htmlFor={resolvedInputId} className="flex flex-1 min-w-[120px] cursor-text">
        <input
          id={resolvedInputId}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => addChip(input)}
          placeholder={value.length === 0 ? 'Type and press Enter to add' : ''}
          className="w-full outline-none text-sm bg-transparent"
        />
      </label>
    </div>
  );
}
