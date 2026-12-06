import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check01Icon } from '../icons/check-01.js';
import { ChevronDownIcon } from '../icons/chevron-down.js';
import { buttonClasses } from './button.js';
import { cn } from './cn.js';
import { menuContentClasses, menuItemClasses } from './menu.js';

export type ListSelectOption = {
  value: string;
  label: string;
  /** Drawn in the muted colour, e.g. a locale without a translation yet. */
  muted?: boolean;
  testId?: string;
};

export type ListSelectProps = {
  value: string;
  onValueChange: (value: string) => void;
  options: ListSelectOption[];
  disabled?: boolean;
  'aria-label': string;
};

/** A short list picked from a button, drawn as a menu; the current option carries the check, not a fill. */
export function ListSelect({ value, onValueChange, options, disabled, 'aria-label': ariaLabel }: ListSelectProps) {
  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={(next) => next !== null && onValueChange(next)}
      items={options}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger aria-label={ariaLabel} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon className="inline-flex">
          <ChevronDownIcon size={16} aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-50">
          <SelectPrimitive.Popup className={menuContentClasses}>
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                data-testid={option.testId}
                className={cn(menuItemClasses, option.muted && 'text-muted')}
              >
                <span className="inline-flex size-4 shrink-0 items-center justify-center">
                  <SelectPrimitive.ItemIndicator>
                    <Check01Icon size={16} aria-hidden="true" />
                  </SelectPrimitive.ItemIndicator>
                </span>
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
