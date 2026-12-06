import { Search01Icon } from '../icons/search-01.js';
import { X01Icon } from '../icons/x-01.js';
import { cn } from './cn.js';
import { IconButton } from './icon-button.js';
import { Input, type InputProps } from './input.js';

export type SearchInputProps = InputProps & { onClear: () => void; clearLabel?: string };

/** A search field: a leading search icon and, once it holds text, a button that clears it and refocuses the field. */
export function SearchInput({
  onClear,
  clearLabel = 'Clear search',
  className,
  size = 'md',
  ...props
}: SearchInputProps) {
  const filled = props.value != null && String(props.value) !== '';
  return (
    <div data-slot="search-input" className={cn('relative w-full', className)}>
      <Search01Icon
        size={16}
        className="pointer-events-none absolute top-1/2 left-[10px] -translate-y-1/2 text-muted"
      />
      {/* `type="search"` names the role searchbox; the browser's own clear button gives way to ours. */}
      <Input
        type="search"
        {...props}
        size={size}
        className={cn('pl-[32px] [&::-webkit-search-cancel-button]:appearance-none', filled && 'pr-[34px]')}
      />
      {filled && (
        // Positioned by a wrapper: IconButton sits inside the tooltip's own relative box.
        <span className="absolute top-1/2 right-[3px] flex -translate-y-1/2">
          <IconButton
            icon={X01Icon}
            label={clearLabel}
            size="sm"
            className={cn(size === 'sm' && 'size-[22px]')}
            onClick={(event) => {
              onClear();
              event.currentTarget.closest('[data-slot="search-input"]')?.querySelector('input')?.focus();
            }}
          />
        </span>
      )}
    </div>
  );
}
