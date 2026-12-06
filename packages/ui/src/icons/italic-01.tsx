import type { IconProps } from '../icon-props.js';
export function Italic01Icon({ size = 24, ...props }: IconProps) {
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
        d="M19 3C19.5523 3 20 3.44772 20 4C20 4.55228 19.5523 5 19 5H15.6934L10.4434 19H14C14.5523 19 15 19.4477 15 20C15 20.5523 14.5523 21 14 21H5C4.44772 21 4 20.5523 4 20C4 19.4477 4.44772 19 5 19H8.30664L13.5566 5H10C9.44772 5 9 4.55228 9 4C9 3.44772 9.44772 3 10 3H19Z"
        fill="currentColor"
      />
    </svg>
  );
}
