import type { IconProps } from '../icon-props.js';
export function Redo01Icon({ size = 24, ...props }: IconProps) {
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
        d="M4 11.9994C4.00024 8.13365 7.13416 4.99944 11 4.99944H17.585L15.0498 2.46428C14.6596 2.07382 14.6596 1.44068 15.0498 1.05022C15.4403 0.659693 16.0743 0.659693 16.4648 1.05022L20.707 5.29241C21.0976 5.68293 21.0976 6.31692 20.707 6.70744L16.4648 10.9496C16.0743 11.3402 15.4403 11.3402 15.0498 10.9496C14.6596 10.5592 14.6597 9.92604 15.0498 9.53557L17.5859 6.99944H11C8.23873 6.99944 6.00024 9.23822 6 11.9994C6 14.7609 8.23858 16.9994 11 16.9994H20C20.5521 16.9994 20.9998 17.4474 21 17.9994C21 18.5517 20.5523 18.9994 20 18.9994H11C7.13401 18.9994 4 15.8654 4 11.9994Z"
        fill="currentColor"
      />
    </svg>
  );
}
