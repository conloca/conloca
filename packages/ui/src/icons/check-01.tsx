import type { IconProps } from '../icon-props.js';
export function Check01Icon({ size = 24, ...props }: IconProps) {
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
        d="M19.2822 5.30365C19.6666 4.9073 20.2998 4.89774 20.6962 5.28216C21.0926 5.66665 21.1021 6.29979 20.7177 6.69623L10.0507 17.6962C9.8624 17.8903 9.60336 17.9999 9.33295 17.9999C9.06251 17.9999 8.80344 17.8904 8.61517 17.6962L3.28216 12.1962C2.89774 11.7998 2.9073 11.1666 3.30365 10.7822C3.70009 10.3977 4.33323 10.4073 4.71771 10.8036L9.33295 15.5634L19.2822 5.30365Z"
        fill="currentColor"
      />
    </svg>
  );
}
