import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { cn } from './cn.js';

export const PopoverRoot = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverClose = PopoverPrimitive.Close;
export const PopoverTitle = PopoverPrimitive.Title;

export type PopoverContentProps = PopoverPrimitive.Popup.Props & {
  side?: PopoverPrimitive.Positioner.Props['side'];
  align?: PopoverPrimitive.Positioner.Props['align'];
  /** Anchors a popover that has no trigger of its own (one opened from a menu item). */
  anchor?: PopoverPrimitive.Positioner.Props['anchor'];
  className?: string;
};

/** The Menu surface with 12px padding, for popups the kit does not own. */
export const popoverContentClasses =
  'rounded-[12px] bg-overlay p-3 text-foreground shadow-floating outline outline-1 -outline-offset-1 outline-line';

/** The Menu surface with 12px padding, for forms and status detail. Escape closes it and returns focus. */
export function PopoverContent({ side = 'bottom', align = 'start', anchor, className, ...popup }: PopoverContentProps) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner side={side} align={align} anchor={anchor} sideOffset={4} className="z-50">
        <PopoverPrimitive.Popup data-slot="popover" {...popup} className={cn(popoverContentClasses, className)} />
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}
