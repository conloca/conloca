import type * as React from 'react';
import { ConlocaMarkIcon } from './icons/conloca-mark.js';
import { ConlocaWordmarkIcon } from './icons/conloca-wordmark.js';

/** The Conloca logo: the lime mark beside the wordmark, which takes the surrounding text colour. */
export function ConlocaLogo({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <span
      role="img"
      aria-label="Conloca"
      className={className}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, ...style }}
    >
      <ConlocaMarkIcon size={28} />
      {/* conloca.com's header scale: the full logo 28px tall. `width: auto` would take the `size` box's 1:1 ratio. */}
      <ConlocaWordmarkIcon width={80.6} height={16.8} />
    </span>
  );
}
