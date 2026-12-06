import type { IconProps } from '../icon-props.js';
export function Bold01Icon({ size = 24, ...props }: IconProps) {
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
        d="M18.5 16C18.5 14.3431 17.1569 13 15.5 13H7.5V19H15.5C17.1569 19 18.5 17.6569 18.5 16ZM17.5 8C17.5 6.34315 16.1569 5 14.5 5H7.5V11H14.5C16.1569 11 17.5 9.65685 17.5 8ZM19.5 8C19.5 9.43116 18.8973 10.7204 17.9336 11.6318C19.4645 12.4866 20.5 14.1221 20.5 16C20.5 18.7614 18.2614 21 15.5 21H4.5C3.94772 21 3.5 20.5523 3.5 20C3.5 19.4477 3.94772 19 4.5 19H5.5V5H4.5C3.94772 5 3.5 4.55228 3.5 4C3.5 3.44772 3.94772 3 4.5 3H14.5C17.2614 3 19.5 5.23858 19.5 8Z"
        fill="currentColor"
      />
    </svg>
  );
}
