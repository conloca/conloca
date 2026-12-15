import { type RefCallback, useCallback, useState } from 'react';

export const NEAR_VIEWPORT_MARGIN = '200px';

/** Starts loading once the element approaches its scrolling container, or immediately without observer support. */
export function useNearViewport<T extends Element>() {
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const ref = useCallback<RefCallback<T>>(
    (element) => {
      if (!element || near) return undefined;
      let root = element.parentElement;
      while (root) {
        const { overflowY } = getComputedStyle(root);
        if (overflowY === 'auto' || overflowY === 'scroll') break;
        root = root.parentElement;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          // One callback may batch several entries in time order; any intersecting one counts.
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            setNear(true);
          }
        },
        { root, rootMargin: NEAR_VIEWPORT_MARGIN },
      );
      observer.observe(element);
      return () => observer.disconnect();
    },
    [near],
  );
  return { ref, near };
}
