import { expect, mock, test } from 'bun:test';
import { act, render } from '@testing-library/react';
import { intersectionEntry } from '../../test/intersection-entry.js';
import { useNearViewport } from './use-near-viewport.js';

function Thumbnail() {
  const { ref, near } = useNearViewport<HTMLSpanElement>();
  return <span ref={ref}>{near ? 'ready' : 'waiting'}</span>;
}

test('observes the viewport when no ancestor scrolls, then stops observing once near', () => {
  const Original = globalThis.IntersectionObserver;
  let intersect: ((near: boolean) => void) | undefined;
  let observed: Element = document.body;
  const disconnect = mock(() => {});
  globalThis.IntersectionObserver = class extends Original {
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      super(callback, options);
      expect(options?.root).toBeNull();
      expect(options?.rootMargin).toBe('200px');
      intersect = (near) => callback([intersectionEntry(observed, near)], this);
    }
    override observe = mock((target: Element) => {
      observed = target;
    });
    override disconnect = disconnect;
  };
  try {
    const { container } = render(<Thumbnail />);
    act(() => intersect?.(false));
    expect(container.textContent).toBe('waiting');
    expect(disconnect).not.toHaveBeenCalled();
    act(() => intersect?.(true));
    expect(container.textContent).toBe('ready');
    expect(disconnect).toHaveBeenCalled();
    act(() => intersect?.(false));
    expect(container.textContent).toBe('ready');
  } finally {
    globalThis.IntersectionObserver = Original;
  }
});

test('a batch whose later entry intersects still counts as near', () => {
  const Original = globalThis.IntersectionObserver;
  let report: ((entries: boolean[]) => void) | undefined;
  let observed: Element = document.body;
  globalThis.IntersectionObserver = class extends Original {
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      super(callback, options);
      report = (entries) =>
        callback(
          entries.map((isIntersecting) => intersectionEntry(observed, isIntersecting)),
          this,
        );
    }
    override observe = mock((target: Element) => {
      observed = target;
    });
  };
  try {
    const { container } = render(<Thumbnail />);
    act(() => report?.([false, true]));
    expect(container.textContent).toBe('ready');
  } finally {
    globalThis.IntersectionObserver = Original;
  }
});

test('starts immediately in a browser without intersection observers', () => {
  const Original = globalThis.IntersectionObserver;
  Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  try {
    const { container } = render(<Thumbnail />);
    expect(container.textContent).toBe('ready');
  } finally {
    globalThis.IntersectionObserver = Original;
  }
});
