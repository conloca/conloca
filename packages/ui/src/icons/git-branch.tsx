import type { IconProps } from '../icon-props.js';
export function GitBranchIcon({ size = 24, ...props }: IconProps) {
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
        d="M8 19C8 17.8954 7.10457 17 6 17C4.89543 17 4 17.8954 4 19C4 20.1046 4.89543 21 6 21C7.10457 21 8 20.1046 8 19ZM8 5C8 3.89543 7.10457 3 6 3C4.89543 3 4 3.89543 4 5C4 6.10457 4.89543 7 6 7C7.10457 7 8 6.10457 8 5ZM20 5C20 3.89543 19.1046 3 18 3C16.8954 3 16 3.89543 16 5C16 6.10457 16.8954 7 18 7C19.1046 7 20 6.10457 20 5ZM22 5C22 6.86657 20.7213 8.4336 18.9922 8.875C18.9821 9.32107 18.9543 9.6955 18.8633 10.0352C18.4934 11.4155 17.4155 12.4934 16.0352 12.8633C15.4944 13.0082 14.8656 13 14 13H7V15.126C8.72523 15.57 10 17.1362 10 19C10 21.2091 8.20914 23 6 23C3.79086 23 2 21.2091 2 19C2 17.1362 3.27477 15.57 5 15.126V8.87402C3.27477 8.42998 2 6.86384 2 5C2 2.79086 3.79086 1 6 1C8.20914 1 10 2.79086 10 5C10 6.86384 8.72523 8.42998 7 8.87402V11H14C14.9943 11 15.2953 10.9912 15.5176 10.9316C16.2078 10.7467 16.7467 10.2078 16.9316 9.51758C16.9684 9.38033 16.9843 9.21308 16.9922 8.87109C15.271 8.42427 14 6.86095 14 5C14 2.79086 15.7909 1 18 1C20.2091 1 22 2.79086 22 5Z"
        fill="currentColor"
      />
    </svg>
  );
}
