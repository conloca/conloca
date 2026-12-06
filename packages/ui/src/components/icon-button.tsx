import type { IconComponent } from '../icon-props.js';
import { Button, type ButtonProps, type ButtonSize } from './button.js';
import { cn } from './cn.js';
import { Tooltip } from './tooltip.js';

const sizes = {
  md: 'size-[34px] min-h-0 p-0 [&_svg]:size-[18px]',
  sm: 'size-[28px] min-h-0 p-0 [&_svg]:size-[16px]',
} satisfies Record<ButtonSize, string>;

export type IconButtonProps = Omit<ButtonProps, 'children' | 'variant' | 'size'> & {
  icon: IconComponent;
  label: string;
  size?: ButtonSize;
  variant?: 'ghost' | 'secondary';
  /** Where the tooltip shows; `bottom` for buttons at the top edge of a panel, dialog or the viewport. */
  tooltipSide?: 'top' | 'bottom';
  /** `end` for buttons at a right edge (a banner's dismiss), `start` at a left one; centred by default. */
  tooltipAlign?: 'start' | 'center' | 'end';
};

/** A square icon-only button, named by `label`, which its tooltip also shows. */
export function IconButton({
  icon: Icon,
  label,
  size = 'md',
  variant = 'ghost',
  tooltipSide,
  tooltipAlign,
  className,
  ...rest
}: IconButtonProps) {
  return (
    <Tooltip content={label} side={tooltipSide} align={tooltipAlign}>
      <Button {...rest} variant={variant} size={size} aria-label={label} className={cn(sizes[size], className)}>
        <Icon aria-hidden="true" />
      </Button>
    </Tooltip>
  );
}
