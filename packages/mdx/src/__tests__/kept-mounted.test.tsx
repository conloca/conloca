import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, render, screen } from '@testing-library/react';
import { createElement, useLayoutEffect, useRef } from 'react';
import { useKeptMounted } from '../kept-mounted.js';

afterEach(() => cleanup());

/** An editing area held by an element whose tag changes; with `focusOutside`, the same update focuses another field. */
function Held({ tag, focusOutside = false }: { tag: string; focusOutside?: boolean }) {
  const [holder, kept] = useKeptMounted(<textarea aria-label="body" />);
  const outside = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (focusOutside) outside.current?.focus();
  }, [focusOutside]);
  return (
    <>
      {createElement(tag, { ref: holder })}
      {kept}
      <input ref={outside} aria-label="outside" />
    </>
  );
}

/** Lets the caret a move took away go back: it does once the update that moved it is done. */
const settled = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe('useKeptMounted', () => {
  test('keeps the same node through every tag, back to the first, without errors', () => {
    const errors = spyOn(console, 'error');
    const { rerender } = render(<Held tag="div" />);
    const body = screen.getByLabelText('body');
    for (const tag of ['section', 'article', 'div']) {
      rerender(<Held tag={tag} />);
      expect(screen.getByLabelText('body')).toBe(body);
      expect(body.parentElement?.parentElement?.tagName).toBe(tag.toUpperCase());
    }
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  test('puts the caret back in the editing area it moved', async () => {
    const { rerender } = render(<Held tag="div" />);
    const body = screen.getByLabelText('body');
    body.focus();
    rerender(<Held tag="section" />);
    await settled();
    expect(document.activeElement).toBe(body);
  });

  test('leaves focus where the same update put it', async () => {
    const { rerender } = render(<Held tag="div" />);
    screen.getByLabelText('body').focus();
    rerender(<Held tag="section" focusOutside />);
    await settled();
    expect(document.activeElement).toBe(screen.getByLabelText('outside'));
  });
});
