import { useId } from 'react';
import type { IconProps } from '../icon-props.js';
export function ConlocaMarkIcon({ size = 24, ...props }: IconProps) {
  // An icon given an accessible name is announced as an image; any other is decoration.
  const named = props['aria-label'] != null || props['aria-labelledby'] != null;
  const uid = useId();
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      aria-hidden={named ? undefined : true}
      role={named ? 'img' : undefined}
      focusable="false"
      {...props}
    >
      <g id={`Favicon${uid}`}>
        <g clipPath={`url(#clip0_40002149_1467${uid})`}>
          <rect width={48} height={48} rx={14.6667} fill="#BBF451" />
          <path
            id={`Subtract${uid}`}
            d="M10.0866 15.5641C11.8018 9.16262 18.3823 5.3633 24.7838 7.07843L47.7754 13.2392C47.9667 14.9899 48.0312 17.0736 48.0527 19.6566C47.6905 19.4738 47.3044 19.325 46.8971 19.2158L23.2304 12.874C20.0298 12.0167 16.7397 13.9162 15.8821 17.1168L9.67837 40.2679L19.207 25.7601C22.8451 20.2209 30.2848 18.6796 35.8242 22.3174L48.0221 30.3278C47.9591 33.1545 47.7981 35.3077 47.3854 37.0882L32.5306 27.3323C29.7609 25.5136 26.041 26.2842 24.222 29.0537L12.431 47.0062L24.666 37.3056C29.859 33.1882 37.4065 34.06 41.5241 39.2529L44.3646 42.8356C43.1122 44.2705 41.5907 45.4627 39.8737 46.3375C39.7811 46.3847 39.6874 46.4298 39.5931 46.4743L36.8229 42.9808C34.7642 40.3843 30.9904 39.9483 28.3939 42.0068L20.875 47.9678C14.544 47.9419 11.0282 47.7511 8.25389 46.3375C6.33524 45.3599 4.66092 43.986 3.33331 42.32C3.33504 41.3983 3.44382 40.4632 3.6686 39.5303L3.74542 39.2301L10.0866 15.5641Z"
            fill="#303523"
          />
        </g>
      </g>
      <defs>
        <clipPath id={`clip0_40002149_1467${uid}`}>
          <rect width={48} height={48} rx={14.6667} fill="white" />
        </clipPath>
      </defs>
    </svg>
  );
}
