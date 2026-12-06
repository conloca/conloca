import type { IconProps } from '../icon-props.js';
export function User01Icon({ size = 24, ...props }: IconProps) {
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
        d="M19 21V20.5713C18.9999 18.0467 16.9533 16.0001 14.4287 16H9.57129C7.04667 16.0001 5.00008 18.0467 5 20.5713V21C5 21.5523 4.55228 22 4 22C3.44772 22 3 21.5523 3 21V20.5713C3.00008 16.9421 5.9421 14.0001 9.57129 14H14.4287C18.0579 14.0001 20.9999 16.9421 21 20.5713V21C21 21.5523 20.5523 22 20 22C19.4477 22 19 21.5523 19 21ZM15.5 7.5C15.5 5.567 13.933 4 12 4C10.067 4 8.5 5.567 8.5 7.5C8.5 9.433 10.067 11 12 11C13.933 11 15.5 9.433 15.5 7.5ZM17.5 7.5C17.5 10.5376 15.0376 13 12 13C8.96243 13 6.5 10.5376 6.5 7.5C6.5 4.46243 8.96243 2 12 2C15.0376 2 17.5 4.46243 17.5 7.5Z"
        fill="currentColor"
      />
    </svg>
  );
}
