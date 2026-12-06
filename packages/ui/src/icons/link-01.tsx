import type { IconProps } from '../icon-props.js';
export function Link01Icon({ size = 24, ...props }: IconProps) {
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
        d="M1 12C1 8.68629 3.68629 6 7 6H8C8.55228 6 9 6.44772 9 7C9 7.55228 8.55228 8 8 8H7C4.79086 8 3 9.79086 3 12C3 14.2091 4.79086 16 7 16H8C8.55228 16 9 16.4477 9 17C9 17.5523 8.55228 18 8 18H7C3.68629 18 1 15.3137 1 12ZM21 12C21 9.79086 19.2091 8 17 8H16C15.4477 8 15 7.55228 15 7C15 6.44772 15.4477 6 16 6H17C20.3137 6 23 8.68629 23 12C23 15.3137 20.3137 18 17 18H16C15.4477 18 15 17.5523 15 17C15 16.4477 15.4477 16 16 16H17C19.2091 16 21 14.2091 21 12ZM16 11C16.5523 11 17 11.4477 17 12C17 12.5523 16.5523 13 16 13H8C7.44772 13 7 12.5523 7 12C7 11.4477 7.44772 11 8 11H16Z"
        fill="currentColor"
      />
    </svg>
  );
}
