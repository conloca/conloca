/// <reference lib="dom" />
import { afterEach, expect, test } from 'bun:test';
import { cleanup, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { Button } from '../src/components/ui/index.js';

afterEach(() => {
  cleanup();
});

// A dialog step's first control takes focus through this ref.
test('Button forwards its ref to the button element', () => {
  const ref = createRef<HTMLButtonElement>();
  render(<Button ref={ref}>Stay</Button>);
  expect(ref.current).toBe(screen.getByRole('button', { name: 'Stay' }));
});
