import type { IconProps } from '../icon-props.js';
export function AlertTriangleIcon({ size = 24, ...props }: IconProps) {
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
        d="M8.90865 3.17215C9.98715 1.01233 13.0453 0.945801 14.2163 3.05691L22.5229 18.0325C23.6319 20.032 22.1854 22.4875 19.8989 22.4876H4.11471C1.88525 22.4876 0.434194 20.1424 1.43014 18.1477L8.90865 3.17215ZM12.4672 4.02664C12.0769 3.32308 11.0572 3.34581 10.6977 4.0657L3.22018 19.0413C2.88817 19.7062 3.37155 20.4876 4.11471 20.4876H19.8989C20.6611 20.4876 21.1436 19.6687 20.7739 19.0022L12.4672 4.02664ZM11.5835 16.3216C12.1357 16.3216 12.5835 16.7693 12.5835 17.3216C12.5833 17.8737 12.1356 18.3216 11.5835 18.3216H11.5737C11.0216 18.3215 10.5739 17.8736 10.5737 17.3216C10.5737 16.7693 11.0215 16.3216 11.5737 16.3216H11.5835ZM10.5737 14.3216V9.32156C10.5737 8.76933 11.0215 8.32164 11.5737 8.32156C12.126 8.32156 12.5737 8.76928 12.5737 9.32156V14.3216C12.5735 14.8737 12.1259 15.3216 11.5737 15.3216C11.0216 15.3215 10.5739 14.8736 10.5737 14.3216Z"
        fill="currentColor"
      />
    </svg>
  );
}
