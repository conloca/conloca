import type { IconProps } from '../icon-props.js';
export function ChevronLeftIcon({ size = 24, ...props }: IconProps) {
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
        d="M15.707 17.2929C16.0976 17.6834 16.0976 18.3164 15.707 18.707C15.3165 19.0975 14.6835 19.0975 14.293 18.707L8.29297 12.707C8.10543 12.5194 8 12.2651 8 11.9999C8 11.7347 8.10543 11.4804 8.29297 11.2929L14.293 5.29289C14.6835 4.90237 15.3165 4.90237 15.707 5.29289C16.0976 5.68342 16.0976 6.31643 15.707 6.70696L10.4141 11.9999L15.707 17.2929Z"
        fill="currentColor"
      />
    </svg>
  );
}
