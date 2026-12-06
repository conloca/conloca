import type { IconProps } from '../icon-props.js';
export function MinimizeIcon({ size = 24, ...props }: IconProps) {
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
        d="M9.01466 19.3163V16.414L4.70704 20.7216C4.31657 21.1119 3.68346 21.1119 3.29298 20.7216C2.90252 20.3311 2.90265 19.6981 3.29298 19.3075L7.6006 14.9999H4.69825C4.14597 14.9999 3.69825 14.5522 3.69825 13.9999C3.69828 13.4477 4.14599 12.9999 4.69825 12.9999H10.0147C10.2799 12.9999 10.5342 13.1054 10.7217 13.2929C10.9092 13.4804 11.0146 13.7347 11.0147 13.9999V19.3163C11.0147 19.8686 10.5669 20.3163 10.0147 20.3163C9.4624 20.3163 9.01466 19.8686 9.01466 19.3163ZM19.3076 3.29289C19.6982 2.90237 20.3312 2.90237 20.7217 3.29289C21.1122 3.68342 21.1122 4.31643 20.7217 4.70696L16.4141 9.01457H19.3164C19.8687 9.01457 20.3164 9.46229 20.3164 10.0146C20.3163 10.5668 19.8687 11.0146 19.3164 11.0146H14C13.4478 11.0146 13.0001 10.5668 13 10.0146V4.69817C13 4.14588 13.4477 3.69817 14 3.69817C14.5523 3.69817 15 4.14588 15 4.69817V7.60051L19.3076 3.29289Z"
        fill="currentColor"
      />
    </svg>
  );
}
