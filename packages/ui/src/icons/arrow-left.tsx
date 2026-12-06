import type { IconProps } from '../icon-props.js';
export function ArrowLeftIcon({ size = 24, ...props }: IconProps) {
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
        d="M11.2932 4.29284C11.6837 3.90242 12.3168 3.90235 12.7073 4.29284C13.0976 4.68333 13.0976 5.3164 12.7073 5.7069L7.34301 11.0712H19.0715C19.6236 11.0714 20.0715 11.519 20.0715 12.0712C20.0714 12.6232 19.6235 13.0709 19.0715 13.0712H7.34301L12.7073 18.4344C13.0978 18.825 13.0978 19.459 12.7073 19.8495C12.3168 20.2398 11.6837 20.2396 11.2932 19.8495L4.22192 12.7782C3.83143 12.3877 3.8315 11.7547 4.22192 11.3641L11.2932 4.29284Z"
        fill="currentColor"
      />
    </svg>
  );
}
