/// <reference lib="dom" />
import { afterEach, expect, it } from 'bun:test';
import { cleanup, render, screen } from '@testing-library/react';
import { DeleteConfirmDialog } from './DeleteConfirmDialog.js';

afterEach(cleanup);

it('the deleting button is named by its text alone, its spinner adds no second "Loading…"', () => {
  render(<DeleteConfirmDialog isOpen isDeleting title="Delete page" onConfirm={() => {}} onCancel={() => {}} />);
  expect(screen.getByRole('button', { name: 'Deleting...' })).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
});
