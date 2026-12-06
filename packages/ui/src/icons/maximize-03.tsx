import type { IconProps } from '../icon-props.js';
export function Maximize03Icon({ size = 24, ...props }: IconProps) {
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
        d="M8.3407 14.2773C8.73122 13.8868 9.36424 13.8868 9.75476 14.2773C10.1452 14.6679 10.1453 15.3009 9.75476 15.6914L5.44714 19.999H8.34949C8.90177 19.999 9.34949 20.4467 9.34949 20.999C9.34922 21.5511 8.90161 21.999 8.34949 21.999H3.03308C2.48096 21.999 2.03334 21.5511 2.03308 20.999V15.6816C2.03331 15.1296 2.48094 14.6816 3.03308 14.6816C3.58522 14.6816 4.03285 15.1296 4.03308 15.6816V18.584L8.3407 14.2773ZM19.9843 8.31641V5.41406L15.6766 9.72168C15.2861 10.112 14.653 10.1121 14.2626 9.72168C13.8721 9.33121 13.8722 8.69814 14.2626 8.30762L18.5702 4H15.6678C15.1156 3.99991 14.6678 3.55223 14.6678 3C14.6678 2.44777 15.1156 2.00009 15.6678 2H20.9843C21.5365 2 21.9843 2.44772 21.9843 3V8.31641C21.9843 8.86869 21.5365 9.31641 20.9843 9.31641C20.4321 9.31629 19.9843 8.86862 19.9843 8.31641Z"
        fill="currentColor"
      />
    </svg>
  );
}
