import type { IconProps } from '../icon-props.js';
export function MailIcon({ size = 24, ...props }: IconProps) {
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
        d="M21 7C21 6.83763 20.9779 6.68045 20.9414 6.5293L13.6543 12.96C12.7093 13.7938 11.2907 13.7938 10.3457 12.96L3.05762 6.5293C3.02114 6.68038 3 6.83771 3 7V17C3 18.1046 3.89543 19 5 19H19C20.1046 19 21 18.1046 21 17V7ZM5 5C4.80536 5 4.61735 5.02823 4.43945 5.08008L11.6689 11.46C11.858 11.6267 12.142 11.6267 12.3311 11.46L19.5605 5.08105C19.3826 5.02915 19.1947 5 19 5H5ZM23 17C23 19.2091 21.2091 21 19 21H5C2.79086 21 1 19.2091 1 17V7C1 4.79086 2.79086 3 5 3H19C21.2091 3 23 4.79086 23 7V17Z"
        fill="currentColor"
      />
    </svg>
  );
}
