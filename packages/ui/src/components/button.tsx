import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cn } from './cn.js';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
export type ButtonSize = 'md' | 'sm';
export type ButtonProps = Omit<ButtonPrimitive.Props, 'className'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
};

const base =
  'inline-flex shrink-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-[8px] font-medium outline-1 outline-offset-0 transition-[background-color,color,outline-color] duration-[110ms] ease-linear focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed aria-disabled:cursor-not-allowed';

// `h-fit` is not `auto`, so a stretching row cannot grow the button; the rem minimum keeps 34/28 px at default text
// and a wrapped label still grows it. The leading equals the font size, so `py` keeps a grown label's glyphs inside.
const sizes = {
  md: 'h-fit min-h-[2.125rem] gap-[6px] px-[10px] py-[0.125rem] text-sm leading-3.5 [&_svg]:size-[1em]',
  sm: 'h-fit min-h-[1.75rem] gap-[4px] px-[8px] py-[0.125rem] text-xs leading-3 [&_svg]:size-[1em]',
} satisfies Record<ButtonSize, string>;

const variants = {
  // Disabled paint is `!important`: a caller's own colour (`dark:text-…`) must not make a disabled button look live.
  // `aria-disabled` stays focusable, so its keyboard focus ring outranks the transparent outline.
  primary:
    'bg-primary text-on-primary outline-primary disabled:bg-disabled! disabled:text-on-disabled-fill! disabled:outline-transparent aria-disabled:bg-disabled! aria-disabled:text-on-disabled-fill! aria-disabled:not-focus-visible:outline-transparent',
  secondary:
    'bg-panel text-foreground outline-line not-disabled:not-aria-disabled:hover:bg-hover not-disabled:not-aria-disabled:active:bg-pressed aria-pressed:bg-selected disabled:text-disabled! aria-disabled:text-disabled!',
  ghost:
    'bg-transparent text-muted outline-transparent not-disabled:not-aria-disabled:hover:bg-hover not-disabled:not-aria-disabled:hover:text-foreground disabled:text-disabled! aria-disabled:text-disabled!',
  danger:
    'bg-danger text-on-primary outline-transparent disabled:bg-disabled! disabled:text-on-disabled-fill! aria-disabled:bg-disabled! aria-disabled:text-on-disabled-fill!',
  // `min-h-6` (24 px, rem) is the smallest target a pointer needs; no padding, so the text stays where it is.
  link: 'h-auto min-h-6 rounded-none bg-transparent p-0 font-mono-eyebrow font-normal text-muted outline-transparent not-disabled:not-aria-disabled:hover:underline focus-visible:underline disabled:text-disabled! aria-disabled:text-disabled!',
} satisfies Record<ButtonVariant, string>;

/** The editor button's classes, for an `<a>`, a router link or a third-party component's class-name prop. */
export function buttonClasses({
  variant = 'primary',
  size = 'md',
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
} = {}) {
  // The link variant is text-sized at every size: no padding or type scale of its own, only a 24 px minimum height.
  return cn(base, variant !== 'link' && sizes[size], variants[variant]);
}

/** The editor's button: `primary` (default), `secondary`, `ghost`, `danger` or `link`, at `md` (default) or `sm`. */
export function Button({ variant, size, className, type = 'button', ...props }: ButtonProps) {
  return (
    <ButtonPrimitive
      {...props}
      type={type}
      className={cn(buttonClasses({ variant, size }), className)}
      data-slot="button"
    />
  );
}
