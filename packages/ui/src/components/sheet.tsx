import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { cn } from './cn.js';

export type SheetSide = 'left' | 'right';
export type SheetWidth = 'panel' | 'nav' | 'data';

export type SheetContentProps = DialogPrimitive.Popup.Props & {
  side?: SheetSide;
  width?: SheetWidth;
  className?: string;
};

const sides = {
  left: 'left-0 border-r data-[starting-style]:-translate-x-full data-[ending-style]:-translate-x-full',
  right: 'right-0 border-l data-[starting-style]:translate-x-full data-[ending-style]:translate-x-full',
} satisfies Record<SheetSide, string>;

const widths = { panel: 'w-[320px]', nav: 'w-[280px]', data: 'w-[520px]' } satisfies Record<SheetWidth, string>;

/** The popup's width class per size. */
export function sheetWidthClasses(width: SheetWidth) {
  return widths[width];
}

/** A full-height modal panel from a side edge, on the Dialog backdrop; used inside `DialogRoot`. */
export function SheetContent({ side = 'right', width = 'panel', className, ...popup }: SheetContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        data-slot="sheet-backdrop"
        className="fixed inset-0 z-40 bg-[#0c0a09]/40 backdrop-blur-sm transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 motion-reduce:transition-none"
      />
      <DialogPrimitive.Popup
        data-slot="sheet"
        data-side={side}
        // Base UI traps focus and hides the rest from assistive tech but does not say so on the popup.
        aria-modal="true"
        {...popup}
        className={cn(
          'fixed inset-y-0 z-50 flex max-w-full flex-col border-line bg-panel text-foreground transition-transform duration-[320ms] ease-[cubic-bezier(.05,.7,.1,1)] motion-reduce:transition-none',
          sides[side],
          widths[width],
          className,
        )}
      />
    </DialogPrimitive.Portal>
  );
}
