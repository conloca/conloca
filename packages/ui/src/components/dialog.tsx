import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import type { ComponentProps, ReactNode } from 'react';
import { X01Icon } from '../icons/x-01.js';
import { cn } from './cn.js';
import { IconButton } from './icon-button.js';

export type DialogSize = 'sm' | 'md' | 'lg';

const sizes = {
  sm: 'max-w-[400px]',
  md: 'max-w-[520px]',
  lg: 'max-w-[720px]',
} satisfies Record<DialogSize, string>;

/** The popup's width cap per size. */
export function dialogSizeClasses(size: DialogSize) {
  return sizes[size];
}

export const DialogRoot = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export type DialogContentProps = DialogPrimitive.Popup.Props & { size?: DialogSize; className?: string };

/** The modal popup on its backdrop, in a portal. `initialFocus` and `finalFocus` pass through to Base UI. */
export function DialogContent({ size = 'md', className, ...popup }: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        data-slot="dialog-backdrop"
        className="fixed inset-0 z-40 bg-[#0c0a09]/40 backdrop-blur-sm transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 motion-reduce:transition-none"
      />
      <DialogPrimitive.Popup
        data-slot="dialog"
        // Base UI traps focus and hides the rest from assistive tech but does not say so on the popup.
        aria-modal="true"
        {...popup}
        className={cn(
          // Centred in and capped by the visual viewport (above the keyboard); scrolls whole only when even the body's minimum does not fit.
          '@container fixed top-[calc(var(--conloca-ds-visual-height,100dvh)/2)] left-1/2 z-50 flex max-h-[calc(var(--conloca-ds-visual-height,100dvh)-2rem)] w-[calc(100%-32px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto overscroll-contain rounded-[20px] bg-overlay text-foreground outline outline-1 -outline-offset-1 outline-line',
          sizes[size],
          className,
        )}
      />
    </DialogPrimitive.Portal>
  );
}

export function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props & { className?: string }) {
  return (
    <DialogPrimitive.Title {...props} className={cn('text-lg leading-6 font-semibold text-foreground', className)} />
  );
}

export function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props & { className?: string }) {
  return <DialogPrimitive.Description {...props} className={cn('text-sm leading-5 text-muted', className)} />;
}

/** Title, optional description and the close button. The title names the dialog. */
export function DialogHeader({
  title,
  description,
  closeLabel = 'Close',
  closeDisabled = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  closeLabel?: string;
  /** While a submit is pending. */
  closeDisabled?: boolean;
}) {
  return (
    <div className="flex shrink-0 items-start gap-4 px-6 pt-6 @max-[12rem]:px-[8px]">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
      </div>
      <DialogPrimitive.Close
        disabled={closeDisabled}
        render={<IconButton icon={X01Icon} label={closeLabel} size="sm" tooltipSide="bottom" tooltipAlign="end" />}
      />
    </div>
  );
}

export function DialogBody({ className, ...props }: ComponentProps<'div'>) {
  // A 4.5rem floor only while the visible height is under 40rem (keyboard, zoom, large text): the clamp is 0 above it
  // and 4.5rem below, so a short body on a tall screen keeps its own height. Under 12rem wide (zoom, large text) the
  // gutters stay 8 px, as in the header and footer, so 200 % text does not double them into the text's room.
  return (
    <div
      {...props}
      className={cn(
        'min-h-[clamp(0rem,(40rem-var(--conloca-ds-visual-height,100dvh))*1000,4.5rem)] flex-1 overflow-y-auto px-6 pt-4 @max-[12rem]:px-[8px]',
        className,
      )}
    />
  );
}

/**
 * Buttons right-aligned, primary last. Its top padding is the gap below the Body, or below the Header without one.
 * In a dialog narrower than 24rem they stack full width, primary on top, and their labels wrap, within a word if need be.
 */
export function DialogFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      {...props}
      className={cn(
        'flex shrink-0 flex-wrap justify-end gap-2 px-6 pt-4 pb-6 @max-[12rem]:px-[8px] @max-[24rem]:flex-col-reverse @max-[24rem]:items-stretch @max-[24rem]:[&>*]:h-auto! @max-[24rem]:[&>*]:py-[10px]! @max-[24rem]:[&>*]:whitespace-normal! @max-[24rem]:[&>*]:[overflow-wrap:anywhere]',
        className,
      )}
    />
  );
}
