import { useId } from 'react';
import type { IconProps } from '../icon-props.js';
export function GrokIcon({ size = 24, ...props }: IconProps) {
  // An icon given an accessible name is announced as an image; any other is decoration.
  const named = props['aria-label'] != null || props['aria-labelledby'] != null;
  const uid = useId();
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      aria-hidden={named ? undefined : true}
      role={named ? 'img' : undefined}
      focusable="false"
      {...props}
    >
      <g clipPath={`url(#clip0_40002662_12597${uid})`}>
        <path
          d="M7.97875 7.74699C11.4903 4.23412 16.6621 3.34845 20.9819 5.12808C21.9376 5.48345 22.7704 5.98942 23.4203 6.45962L19.8134 8.12716C16.4548 6.71655 12.6074 7.67609 10.2591 10.0271C7.13292 13.1542 6.46216 18.5409 9.99219 22.1037L10.1606 22.2745L0 31.3616C0.644419 30.4731 1.44455 29.6339 2.24187 28.7947C4.49187 26.4272 6.72534 24.0816 5.36281 20.7656C3.53878 16.3286 4.60097 11.1287 7.97875 7.74699Z"
          fill="currentColor"
        />
        <path
          d="M31.7625 0.972309C28.4174 5.58421 26.7846 7.83973 28.0953 13.4823L28.0872 13.4742C28.991 17.3151 28.0244 21.5742 24.9034 24.6989C20.9686 28.6411 14.6717 29.5186 9.48625 25.9701L13.1016 24.2945C16.411 25.5957 20.0318 25.0244 22.6341 22.4191C25.2363 19.8138 25.8207 16.0191 24.5128 12.8616C24.2643 12.2629 23.5187 12.1128 22.9972 12.4982L12.3562 20.3633L27.5984 5.03475V5.04844L32 0.641602C31.921 0.753665 31.8415 0.862978 31.7625 0.972309Z"
          fill="currentColor"
        />
      </g>
      <defs>
        <clipPath id={`clip0_40002662_12597${uid}`}>
          <rect width={32} height={32} fill="white" />
        </clipPath>
      </defs>
    </svg>
  );
}
