import { Combobox as ComboboxPrimitive } from '@base-ui/react/combobox';
import { useMemo } from 'react';
import { Check01Icon } from '../icons/check-01.js';
import { cn } from './cn.js';
import { fieldClasses, fieldSizes } from './input.js';
import { menuContentClasses, menuItemClasses } from './menu.js';

export type ComboboxOption = {
  value: string;
  label: string;
  /** A second, muted line under the label. */
  description?: string;
  /** Options sharing a group are listed under its name, in the order the groups first appear. */
  group?: string;
  /** More words the search matches, e.g. a category the option is not listed under. */
  keywords?: string;
};

export type ComboboxProps = {
  options: readonly ComboboxOption[];
  value: string | null;
  onValueChange: (value: string | null) => void;
  placeholder?: string;
  'aria-label': string;
  emptyText?: string;
};

type OptionGroup = { value: string; items: ComboboxOption[] };

function groupOptions(options: readonly ComboboxOption[]): OptionGroup[] {
  const groups = new Map<string, ComboboxOption[]>();
  for (const option of options) {
    const name = option.group ?? '';
    groups.set(name, [...(groups.get(name) ?? []), option]);
  }
  return [...groups].map(([value, items]) => ({ value, items }));
}

function Option({ option }: { option: ComboboxOption }) {
  return (
    <ComboboxPrimitive.Item
      value={option}
      className={cn(menuItemClasses, option.description && 'h-auto min-h-8 items-start py-1.5')}
    >
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        <ComboboxPrimitive.ItemIndicator>
          <Check01Icon size={16} aria-hidden="true" />
        </ComboboxPrimitive.ItemIndicator>
      </span>
      <span className="flex min-w-0 flex-col">
        {option.label}
        {option.description ? (
          <span className="line-clamp-1 text-[0.75rem] text-muted">{option.description}</span>
        ) : null}
      </span>
    </ComboboxPrimitive.Item>
  );
}

/** A text field that filters a list as you type; the arrows move the highlight and Enter picks it. */
export function Combobox({
  options,
  value,
  onValueChange,
  placeholder,
  'aria-label': ariaLabel,
  emptyText = 'No matches',
}: ComboboxProps) {
  // Memoised: Base UI rewrites the input to the selected label whenever the selected item changes identity.
  const grouped = useMemo(() => (options.some((option) => option.group) ? groupOptions(options) : null), [options]);
  const selected = useMemo(
    () => (value ? (options.find((option) => option.value === value) ?? { value, label: value }) : null),
    [options, value],
  );
  return (
    <ComboboxPrimitive.Root
      items={grouped ?? options}
      // A value outside the list (hand-edited, or set before its option existed) still shows as typed.
      value={selected}
      // Erasing the text is not a choice: only a picked option changes the value.
      onValueChange={(next: ComboboxOption | null, details) => {
        if (details.reason !== 'input-clear') onValueChange(next?.value ?? null);
      }}
      itemToStringLabel={(option: ComboboxOption) => option.label}
      filter={(option: ComboboxOption, query: string) => {
        const needle = query.trim().toLowerCase();
        return [option.label, option.value, option.description, option.group, option.keywords].some((text) =>
          text?.toLowerCase().includes(needle),
        );
      }}
      isItemEqualToValue={(a: ComboboxOption, b: ComboboxOption) => a.value === b.value}
    >
      <ComboboxPrimitive.Input
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={cn(fieldClasses, fieldSizes.sm)}
      />
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner sideOffset={4} className="z-50">
          <ComboboxPrimitive.Popup
            className={cn(menuContentClasses, 'max-h-72 w-[var(--anchor-width)] overflow-y-auto scrollbar-visible')}
          >
            <ComboboxPrimitive.Empty className="px-2 py-1.5 text-[0.875rem] text-muted empty:hidden">
              {emptyText}
            </ComboboxPrimitive.Empty>
            <ComboboxPrimitive.List>
              {grouped
                ? (group: OptionGroup) => (
                    <ComboboxPrimitive.Group key={group.value} items={group.items}>
                      <ComboboxPrimitive.GroupLabel className="px-2 py-1 font-mono-eyebrow text-muted">
                        {group.value}
                      </ComboboxPrimitive.GroupLabel>
                      <ComboboxPrimitive.Collection>
                        {(option: ComboboxOption) => <Option key={option.value} option={option} />}
                      </ComboboxPrimitive.Collection>
                    </ComboboxPrimitive.Group>
                  )
                : (option: ComboboxOption) => <Option key={option.value} option={option} />}
            </ComboboxPrimitive.List>
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}
