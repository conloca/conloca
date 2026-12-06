import type { IconProps } from '../icon-props.js';
export function RefreshCwIcon({ size = 24, ...props }: IconProps) {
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
        d="M1 12C1 6.47715 5.47715 2 11 2C13.4138 2 15.448 3.1852 17.1621 4.63281C18.1661 5.48075 19.1156 6.47331 20 7.43359V4C20 3.44772 20.4477 3.00001 21 3C21.5523 3 22 3.44772 22 4V10C22 10.5523 21.5523 11 21 11H15C14.4477 11 14 10.5523 14 10C14 9.44772 14.4477 9.00001 15 9H18.7217C17.8069 7.99977 16.8796 7.01184 15.8711 6.16016C14.312 4.84356 12.7281 4 11 4C6.58172 4 3 7.58172 3 12C3 16.4183 6.58172 20 11 20C14.4816 20 17.4461 17.7754 18.5449 14.667C18.729 14.1463 19.3006 13.8736 19.8213 14.0576C20.3418 14.2417 20.6145 14.8124 20.4307 15.333C19.0584 19.2156 15.3556 22 11 22C5.47715 22 1 17.5228 1 12Z"
        fill="currentColor"
      />
    </svg>
  );
}
