import type { IconProps } from '../icon-props.js';
export function Check02Icon({ size = 24, ...props }: IconProps) {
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
        d="M18.6134 5.57801C19.1227 5.36461 19.7084 5.60404 19.922 6.11317C20.1354 6.62242 19.896 7.20819 19.3868 7.42176C17.4224 8.24498 15.5814 9.93127 14.0294 11.9266C12.4862 13.9108 11.292 16.1189 10.5958 17.869C10.4525 18.2294 10.1138 18.4747 9.72669 18.4979C9.3395 18.5211 8.97358 18.3181 8.78822 17.9774C7.55733 15.715 6.50223 14.5833 4.4679 13.3046C4.00045 13.0106 3.85958 12.3932 4.15345 11.9257C4.4474 11.4583 5.06487 11.3175 5.53236 11.6112C7.30519 12.7256 8.4727 13.7956 9.53724 15.3554C10.2847 13.8501 11.2709 12.2146 12.4503 10.6981C14.1066 8.56867 16.2031 6.58815 18.6134 5.57801Z"
        fill="currentColor"
      />
    </svg>
  );
}
