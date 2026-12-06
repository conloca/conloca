import type * as React from 'react';

/** Props of an icon component: any SVG attribute, plus `size` for both width and height. */
export type IconProps = React.SVGProps<SVGSVGElement> & { size?: number | string };

/** An icon component from this package. */
export type IconComponent = (props: IconProps) => React.JSX.Element;
