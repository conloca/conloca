import type { IconProps } from '../icon-props.js';
export function SortVerticalIcon({ size = 24, ...props }: IconProps) {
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
        d="M16.2929 15.293C16.6834 14.9024 17.3164 14.9024 17.707 15.293C18.0975 15.6835 18.0975 16.3165 17.707 16.707L12.707 21.707C12.5194 21.8946 12.2651 22 11.9999 22C11.7347 22 11.4804 21.8946 11.2929 21.707L6.29289 16.707C5.90237 16.3165 5.90237 15.6835 6.29289 15.293C6.68342 14.9024 7.31643 14.9024 7.70696 15.293L11.9999 19.5859L16.2929 15.293ZM11.9999 2C12.2651 2 12.5194 2.10543 12.707 2.29297L17.707 7.29297C18.0975 7.68349 18.0975 8.31651 17.707 8.70703C17.3164 9.09756 16.6834 9.09756 16.2929 8.70703L11.9999 4.41406L7.70696 8.70703C7.31643 9.09756 6.68342 9.09756 6.29289 8.70703C5.90237 8.31651 5.90237 7.68349 6.29289 7.29297L11.2929 2.29297L11.3661 2.22656C11.5441 2.08073 11.7678 2 11.9999 2Z"
        fill="currentColor"
      />
    </svg>
  );
}
