import type { IconProps } from '../icon-props.js';
export function CheckCircle01Icon({ size = 24, ...props }: IconProps) {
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
        d="M21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12ZM11.3887 15.7793C11.1988 15.9966 10.9243 16.1221 10.6357 16.1221C10.3472 16.1221 10.0727 15.9966 9.88281 15.7793L10.6357 15.1221L11.3887 15.7793ZM15.3398 8.2207C15.7033 7.80493 16.3351 7.76169 16.751 8.125C17.1667 8.48841 17.209 9.1203 16.8457 9.53613L11.3887 15.7793L10.6357 15.1211L9.88281 15.7793L7.1543 12.6582C6.79085 12.2424 6.83325 11.6105 7.24902 11.2471C7.66484 10.8836 8.29669 10.926 8.66016 11.3418L10.6357 13.6016L15.3398 8.2207ZM23 12C23 18.0751 18.0751 23 12 23C5.92487 23 1 18.0751 1 12C1 5.92487 5.92487 1 12 1C18.0751 1 23 5.92487 23 12Z"
        fill="currentColor"
      />
    </svg>
  );
}
