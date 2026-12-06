import type { IconProps } from '../icon-props.js';
export function ChevronSelectorVerticalIcon({ size = 24, ...props }: IconProps) {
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
        d="M16.2929 14.2927C16.6834 13.9022 17.3164 13.9022 17.707 14.2927C18.0975 14.6833 18.0975 15.3163 17.707 15.7068L12.707 20.7068C12.5194 20.8943 12.2651 20.9998 11.9999 20.9998C11.7347 20.9998 11.4804 20.8943 11.2929 20.7068L6.29289 15.7068C5.90237 15.3163 5.90237 14.6833 6.29289 14.2927C6.68342 13.9022 7.31643 13.9022 7.70696 14.2927L11.9999 18.5857L16.2929 14.2927ZM11.3691 3.22438C11.7618 2.90402 12.3408 2.92662 12.707 3.29273L17.707 8.29273C18.0975 8.68326 18.0975 9.31627 17.707 9.7068C17.3164 10.0973 16.6834 10.0973 16.2929 9.7068L11.9999 5.41383L7.70696 9.7068C7.31643 10.0973 6.68342 10.0973 6.29289 9.7068C5.90237 9.31627 5.90237 8.68326 6.29289 8.29273L11.2929 3.29273L11.3691 3.22438Z"
        fill="currentColor"
      />
    </svg>
  );
}
