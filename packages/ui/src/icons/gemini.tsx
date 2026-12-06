import { useId } from 'react';
import type { IconProps } from '../icon-props.js';
export function GeminiIcon({ size = 24, ...props }: IconProps) {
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
      <g clipPath={`url(#clip0_40002662_12576${uid})`}>
        <mask
          id={`mask0_40002662_12576${uid}`}
          style={{
            maskType: 'alpha',
          }}
          maskUnits="userSpaceOnUse"
          x={-1}
          y={-1}
          width={33}
          height={34}
        >
          <path
            d="M15.265 0.39615C15.5124 -0.272837 16.4622 -0.262103 16.6945 0.412197L17.3434 2.29556C18.3128 5.10897 19.8992 7.66992 21.9864 9.79082C24.0737 11.9117 26.609 13.5388 29.4066 14.553L31.4996 15.3117C32.1657 15.5531 32.1671 16.4946 31.5018 16.738L29.4037 17.5059C26.6822 18.5018 24.2103 20.0788 22.16 22.127C20.1098 24.1752 18.5304 26.6455 17.5316 29.366L16.7105 31.6028C16.4676 32.2647 15.5321 32.2664 15.2866 31.6055L14.4291 29.2964C13.4263 26.5956 11.8505 24.1441 9.80997 22.1103C7.76945 20.0766 5.31266 18.5089 2.60856 17.5151L0.472788 16.7302C-0.188827 16.487 -0.190562 15.5519 0.470077 15.3063L2.64759 14.4967C5.34041 13.4956 7.78524 11.9246 9.81487 9.89135C11.8445 7.85808 13.411 5.41043 14.4074 2.71581L15.265 0.39615Z"
            fill="#3186FF"
          />
        </mask>
        <g mask={`url(#mask0_40002662_12576${uid})`}>
          <g filter={`url(#filter0_f_40002662_12576${uid})`}>
            <path
              d="M17.6294 33.2636C29.3663 33.2636 38.8809 25.5451 38.8809 16.0239C38.8809 6.50266 29.3663 -1.21582 17.6294 -1.21582C5.89254 -1.21582 -3.62207 6.50266 -3.62207 16.0239C-3.62207 25.5451 5.89254 33.2636 17.6294 33.2636Z"
              fill="#3689FF"
            />
          </g>
          <g filter={`url(#filter1_f_40002662_12576${uid})`}>
            <path
              d="M3.58733 23.1778C7.68924 23.1778 11.0145 19.6584 11.0145 15.3169C11.0145 10.9755 7.68924 7.45605 3.58733 7.45605C-0.514585 7.45605 -3.83984 10.9755 -3.83984 15.3169C-3.83984 19.6584 -0.514585 23.1778 3.58733 23.1778Z"
              fill="#F6C013"
            />
          </g>
          <g filter={`url(#filter2_f_40002662_12576${uid})`}>
            <path
              d="M2.06877 23.8292C6.17069 23.8292 9.49595 20.3097 9.49595 15.9683C9.49595 11.6269 6.17069 8.10742 2.06877 8.10742C-2.03314 8.10742 -5.3584 11.6269 -5.3584 15.9683C-5.3584 20.3097 -2.03314 23.8292 2.06877 23.8292Z"
              fill="#F6C013"
            />
          </g>
          <g filter={`url(#filter3_f_40002662_12576${uid})`}>
            <path
              d="M20.9896 1.00747C18.6042 8.81413 7.05685 14.4342 2.39453 14.5065L15.5683 -7.28711L20.9896 1.00747Z"
              fill="#FA4340"
            />
          </g>
          <g filter={`url(#filter4_f_40002662_12576${uid})`}>
            <path
              d="M20.6107 -1.48472C18.2253 6.32195 6.67794 11.942 2.01562 12.0143L15.1894 -9.7793L20.6107 -1.48472Z"
              fill="#FA4340"
            />
          </g>
          <g filter={`url(#filter5_f_40002662_12576${uid})`}>
            <path
              d="M21.0443 30.1738C18.6589 22.3672 7.11153 16.7471 2.44922 16.6748L15.623 38.4684L21.0443 30.1738Z"
              fill="#14BB69"
            />
          </g>
          <g filter={`url(#filter6_f_40002662_12576${uid})`}>
            <path
              d="M21.2601 34.6191C18.8747 26.8125 7.32735 21.1924 2.66504 21.1201L15.8388 42.9137L21.2601 34.6191Z"
              fill="#14BB69"
            />
          </g>
        </g>
      </g>
      <defs>
        <filter
          id={`filter0_f_40002662_12576${uid}`}
          x={-9.03924}
          y={-6.63299}
          width={53.3373}
          height={45.3138}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={2.70858} result="effect1_foregroundBlur_40002662_12576" />
        </filter>
        <filter
          id={`filter1_f_40002662_12576${uid}`}
          x={-13.4704}
          y={-2.17447}
          width={34.1155}
          height={34.9827}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={4.81526} result="effect1_foregroundBlur_40002662_12576" />
        </filter>
        <filter
          id={`filter2_f_40002662_12576${uid}`}
          x={-14.9889}
          y={-1.5231}
          width={34.1155}
          height={34.9827}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={4.81526} result="effect1_foregroundBlur_40002662_12576" />
        </filter>
        <filter
          id={`filter3_f_40002662_12576${uid}`}
          x={-7.23599}
          y={-16.9176}
          width={37.8558}
          height={41.055}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={4.81526} result="effect1_foregroundBlur_40002662_12576" />
        </filter>
        <filter
          id={`filter4_f_40002662_12576${uid}`}
          x={-7.6149}
          y={-19.4098}
          width={37.8558}
          height={41.055}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={4.81526} result="effect1_foregroundBlur_40002662_12576" />
        </filter>
        <filter
          id={`filter5_f_40002662_12576${uid}`}
          x={-7.1813}
          y={7.04428}
          width={37.8558}
          height={41.055}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={4.81526} result="effect1_foregroundBlur_40002662_12576" />
        </filter>
        <filter
          id={`filter6_f_40002662_12576${uid}`}
          x={-6.96548}
          y={11.4896}
          width={37.8558}
          height={41.055}
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity={0} result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={4.81526} result="effect1_foregroundBlur_40002662_12576" />
        </filter>
        <clipPath id={`clip0_40002662_12576${uid}`}>
          <rect width={32} height={32} fill="white" />
        </clipPath>
      </defs>
    </svg>
  );
}
