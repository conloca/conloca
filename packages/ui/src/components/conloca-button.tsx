import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from './cn.js';

const conlocaButtonVariants = cva(
  'group/button inline-flex shrink-0 appearance-none items-center justify-center whitespace-nowrap rounded-[var(--radius-control)] outline outline-1 outline-offset-0 select-none transition-[background-color,color,outline-color,text-decoration-color] duration-[110ms] ease-linear focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-stroke-accent)] disabled:pointer-events-none disabled:cursor-not-allowed',
  {
    variants: {
      variant: {
        primary:
          'bg-[var(--color-bg-primary-initial)] text-[var(--color-fg-strong-inverted-initial)] outline-[var(--color-stroke-accent)] hover:bg-[var(--color-bg-primary-hovered)] active:bg-[var(--color-bg-primary-pressed)] disabled:bg-[var(--color-bg-primary-disabled)] disabled:text-[var(--color-fg-disabled-default)] disabled:outline-[var(--color-bg-primary-disabled)]',
        secondary:
          'bg-[var(--color-bg-surface-initial)] text-[var(--color-fg-strong-default-initial)] outline-[var(--color-stroke-strong)] hover:bg-[var(--color-bg-surface-hovered)] active:bg-[var(--color-bg-surface-pressed)] disabled:text-[var(--color-fg-disabled-default)] disabled:outline-[var(--color-stroke-soft)]',
        iconWithBackground:
          'bg-[var(--color-bg-surface-initial)] text-[var(--color-fg-strong-default-initial)] outline-transparent hover:bg-[var(--color-bg-surface-hovered)] hover:outline-[var(--color-stroke-soft)] active:bg-[var(--color-bg-surface-pressed)] active:outline-[var(--color-stroke-soft)] disabled:text-[var(--color-fg-disabled-default)]',
        iconOnly:
          'bg-transparent text-[var(--color-fg-strong-default-initial)] outline-transparent hover:bg-[var(--color-bg-surface-hovered)] hover:outline-[var(--color-stroke-soft)] active:bg-[var(--color-bg-surface-pressed)] active:outline-[var(--color-stroke-soft)] disabled:text-[var(--color-fg-disabled-default)]',
        link: 'rounded-none bg-transparent p-0 font-[family-name:Roboto_Mono_Variable] font-normal tracking-[0] uppercase text-[var(--color-fg-softer-default-hovered)] outline-none hover:text-[var(--color-fg-softer-default-hovered)] hover:underline hover:underline-offset-auto active:text-[var(--color-fg-softer-default-pressed)] active:underline disabled:text-[var(--color-fg-disabled-default)] disabled:no-underline',
      },
      size: {
        default: '',
        small: '',
      },
    },
    compoundVariants: [
      {
        variant: ['primary', 'secondary'],
        size: 'default',
        className: "gap-[6px] px-[10px] py-[10px] font-['Inter'] text-[14px] leading-[14px] font-medium",
      },
      {
        variant: ['primary', 'secondary'],
        size: 'small',
        className: "gap-[4px] px-[8px] py-[8px] font-['Inter'] text-[12px] leading-[12px] font-medium",
      },
      {
        variant: ['iconWithBackground', 'iconOnly'],
        size: 'default',
        className: 'p-[8px]',
      },
      {
        variant: ['iconWithBackground', 'iconOnly'],
        size: 'small',
        className: 'p-[8px]',
      },
      {
        variant: 'link',
        size: 'default',
        className: 'text-[14px] leading-[16px]',
      },
      {
        variant: 'link',
        size: 'small',
        className: 'text-[12px] leading-[16px]',
      },
    ],
    defaultVariants: {
      variant: 'primary',
      size: 'small',
    },
  },
);

type ConlocaButtonVariantProps = VariantProps<typeof conlocaButtonVariants>;

export type ConlocaButtonProps = ButtonPrimitive.Props & ConlocaButtonVariantProps;

const ConlocaButton = React.forwardRef<HTMLElement, ConlocaButtonProps>(function ConlocaButton(
  { children, className, size = 'small', variant = 'primary', ...props },
  ref,
) {
  const isTextButton = variant === 'primary' || variant === 'secondary';

  return (
    <ButtonPrimitive
      {...props}
      ref={ref}
      className={cn(conlocaButtonVariants({ variant, size }), className)}
      data-slot="conloca-button"
    >
      {isTextButton || variant === 'link' ? children : null}
    </ButtonPrimitive>
  );
});

export { ConlocaButton, conlocaButtonVariants };
