import type { IconProps } from '../icon-props.js';
export function XCircle01Icon({ size = 24, ...props }: IconProps) {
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
        d="M21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12ZM13.793 8.79297C14.1835 8.40244 14.8165 8.40244 15.207 8.79297C15.5976 9.18349 15.5976 9.81651 15.207 10.207L13.4141 12L15.207 13.793C15.5976 14.1835 15.5976 14.8165 15.207 15.207C14.8165 15.5976 14.1835 15.5976 13.793 15.207L12 13.4141L10.207 15.207C9.81651 15.5976 9.18349 15.5976 8.79297 15.207C8.40244 14.8165 8.40244 14.1835 8.79297 13.793L10.5859 12L8.79297 10.207C8.40244 9.81651 8.40244 9.18349 8.79297 8.79297C9.18349 8.40244 9.81651 8.40244 10.207 8.79297L12 10.5859L13.793 8.79297ZM23 12C23 18.0751 18.0751 23 12 23C5.92487 23 1 18.0751 1 12C1 5.92487 5.92487 1 12 1C18.0751 1 23 5.92487 23 12Z"
        fill="currentColor"
      />
    </svg>
  );
}
