import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import type { ReactNode } from 'react';
import { Check01Icon } from '../icons/check-01.js';
import { cn } from './cn.js';

export const MenuRoot = MenuPrimitive.Root;
export const MenuTrigger = MenuPrimitive.Trigger;
export const MenuGroup = MenuPrimitive.Group;
export const MenuRadioGroup = MenuPrimitive.RadioGroup;

/** The menu surface, for popups the kit does not own. */
export const menuContentClasses =
  'z-50 min-w-[192px] rounded-[12px] bg-overlay p-1 text-foreground shadow-floating outline outline-1 -outline-offset-1 outline-line';

/** One row of a menu, for popups the kit does not own; highlighted by Base UI's `data-highlighted`. */
export const menuItemClasses =
  'flex h-8 cursor-default items-center gap-2 rounded-[8px] px-2 text-sm leading-5 text-foreground outline-none select-none data-[highlighted]:bg-selected data-[disabled]:text-disabled';

export type MenuContentProps = MenuPrimitive.Popup.Props & {
  side?: MenuPrimitive.Positioner.Props['side'];
  align?: MenuPrimitive.Positioner.Props['align'];
  /** What the popup is placed against instead of its trigger. */
  anchor?: MenuPrimitive.Positioner.Props['anchor'];
  className?: string;
};

/**
 * The popup in a portal, 4px off its trigger, no taller than the room Base UI measures, so a long menu scrolls. Base UI
 * supplies roving focus, Escape and focus return.
 */
export function MenuContent({ side = 'bottom', align = 'start', anchor, className, ...popup }: MenuContentProps) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner side={side} align={align} anchor={anchor} sideOffset={4} className="z-50">
        <MenuPrimitive.Popup
          data-slot="menu"
          {...popup}
          className={cn(menuContentClasses, 'max-h-[var(--available-height)] overflow-y-auto', className)}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function MenuItem({
  danger = false,
  className,
  ...item
}: MenuPrimitive.Item.Props & { danger?: boolean; className?: string }) {
  return <MenuPrimitive.Item {...item} className={cn(menuItemClasses, danger && 'text-danger', className)} />;
}

/** The 16px check on the left; an unchecked item keeps the gap so labels line up. */
function CheckSlot({ indicator }: { indicator: ReactNode }) {
  return <span className="inline-flex size-4 shrink-0 items-center justify-center">{indicator}</span>;
}

export function MenuCheckboxItem({
  className,
  children,
  ...item
}: MenuPrimitive.CheckboxItem.Props & { className?: string; children?: ReactNode }) {
  return (
    <MenuPrimitive.CheckboxItem {...item} className={cn(menuItemClasses, className)}>
      <CheckSlot
        indicator={
          <MenuPrimitive.CheckboxItemIndicator>
            <Check01Icon size={16} aria-hidden="true" />
          </MenuPrimitive.CheckboxItemIndicator>
        }
      />
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

export function MenuRadioItem({
  className,
  children,
  ...item
}: MenuPrimitive.RadioItem.Props & { className?: string; children?: ReactNode }) {
  return (
    <MenuPrimitive.RadioItem {...item} className={cn(menuItemClasses, className)}>
      <CheckSlot
        indicator={
          <MenuPrimitive.RadioItemIndicator>
            <Check01Icon size={16} aria-hidden="true" />
          </MenuPrimitive.RadioItemIndicator>
        }
      />
      {children}
    </MenuPrimitive.RadioItem>
  );
}

export function MenuSeparator({ className }: { className?: string }) {
  return <MenuPrimitive.Separator className={cn('my-1 h-px bg-line', className)} />;
}

export function MenuLabel({ className, ...props }: MenuPrimitive.GroupLabel.Props & { className?: string }) {
  return <MenuPrimitive.GroupLabel {...props} className={cn('px-2 py-1 font-mono-eyebrow text-muted', className)} />;
}
