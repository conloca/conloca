import type { IconProps } from '../icon-props.js';
export function InfoCircleIcon({ size = 24, ...props }: IconProps) {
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
        d="M21 12C21 7.02944 16.9706 3 12 3C7.02944 3 3 7.02944 3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12ZM11.0869 16V11.5C11.0869 10.9478 11.5347 10.5001 12.0869 10.5C12.6392 10.5 13.0869 10.9477 13.0869 11.5V16C13.0869 16.5523 12.6392 17 12.0869 17C11.5347 16.9999 11.0869 16.5522 11.0869 16ZM12.0869 7C12.6392 7 13.0869 7.44772 13.0869 8C13.0869 8.55227 12.6392 9 12.0869 9H12.0771C11.5249 9 11.0772 8.55227 11.0771 8C11.0771 7.44772 11.5249 7 12.0771 7H12.0869ZM23 12C23 18.0751 18.0751 23 12 23C5.92487 23 1 18.0751 1 12C1 5.92487 5.92487 1 12 1C18.0751 1 23 5.92487 23 12Z"
        fill="currentColor"
      />
    </svg>
  );
}
