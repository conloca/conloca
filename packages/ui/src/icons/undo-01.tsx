import type { IconProps } from '../icon-props.js';
export function Undo01Icon({ size = 24, ...props }: IconProps) {
  // An icon given an accessible name is announced as an image; any other is decoration.
  const named = props['aria-label'] != null || props['aria-labelledby'] != null;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      aria-hidden={named ? undefined : true}
      role={named ? 'img' : undefined}
      focusable="false"
      {...props}
    >
      <path
        d="M19 11.9994C18.9998 9.23822 16.7613 6.99944 14 6.99944H7.41406L9.9502 9.53557C10.3403 9.92604 10.3404 10.5592 9.9502 10.9496C9.55967 11.3402 8.92568 11.3402 8.53516 10.9496L4.29297 6.70744C3.90244 6.31692 3.90244 5.68293 4.29297 5.29241L8.53516 1.05022C8.92568 0.659693 9.55967 0.659693 9.9502 1.05022C10.3404 1.44068 10.3404 2.07382 9.9502 2.46428L7.41504 4.99944H14C17.8658 4.99944 20.9998 8.13365 21 11.9994C21 15.8654 17.866 18.9994 14 18.9994H5C4.44772 18.9994 4 18.5517 4 17.9994C4.00025 17.4474 4.44787 16.9994 5 16.9994H14C16.7614 16.9994 19 14.7609 19 11.9994Z"
        fill="currentColor"
      />
    </svg>
  );
}
