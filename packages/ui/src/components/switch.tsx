import { Switch as SwitchPrimitive } from '@base-ui/react/switch';
import type { ReactNode } from 'react';

/** An on/off switch with its label to the left; the whole row toggles it. Role `switch`, Space toggles. */
export function Switch({
  label,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled,
  name,
}: {
  label: ReactNode;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the Base UI switch inside renders the hidden input this label names
    <label className="inline-flex cursor-pointer items-center gap-[8px] text-sm leading-5 text-foreground has-data-disabled:cursor-not-allowed has-data-disabled:text-disabled">
      {label}
      <SwitchPrimitive.Root
        checked={checked}
        defaultChecked={defaultChecked}
        onCheckedChange={onCheckedChange ? (next) => onCheckedChange(next) : undefined}
        disabled={disabled}
        name={name}
        className="relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full bg-subtle p-[2px] outline-1 -outline-offset-1 outline-line transition-colors duration-[110ms] data-checked:not-focus-visible:outline-transparent data-checked:bg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus data-disabled:opacity-60"
      >
        <SwitchPrimitive.Thumb className="size-[14px] rounded-full bg-panel shadow-sm transition-transform duration-[110ms] data-checked:translate-x-[14px]" />
      </SwitchPrimitive.Root>
    </label>
  );
}
