/// <reference lib="dom" />
import { afterEach, expect, it } from 'bun:test';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CopyField } from './index.js';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
});

it.each(['takes', 'refuses'])('says nothing on a new value when the clipboard %s the old one late', async (answer) => {
  const late = Promise.withResolvers<void>();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => late.promise }, configurable: true });
  const { rerender } = render(<CopyField value="first line" label="Line" />);
  const copy = screen.getByRole('button', { name: 'Copy' });
  copy.focus();
  fireEvent.click(copy);
  rerender(<CopyField value="second line" label="Line" />);
  await act(async () => (answer === 'takes' ? late.resolve() : late.reject(new Error('Clipboard denied'))));
  expect(copy.textContent).toBe('Copy');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement === copy).toBe(true);
});
