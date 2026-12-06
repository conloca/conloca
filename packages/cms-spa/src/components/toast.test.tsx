/// <reference lib="dom" />
import { afterEach, expect, it, spyOn } from 'bun:test';
import { CheckCircle01Icon } from '@conloca/ui';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Toaster, toast } from './toast.js';

afterEach(cleanup);

it('the toaster draws the @conloca/ui icons', async () => {
  render(<Toaster />);
  act(() => {
    toast.success('Saved');
  });
  const icon = await waitFor(() => {
    const found = document.querySelector('[data-sonner-toast] [data-icon] svg');
    if (!found) throw new Error('the toast has not drawn its icon yet');
    return found;
  });
  const conlocaPath = renderToStaticMarkup(<CheckCircle01Icon />).match(/ d="([^"]+)"/)?.[1];
  expect(conlocaPath).toBeDefined();
  expect(icon.innerHTML).toContain(`d="${conlocaPath}"`);
  expect(icon.innerHTML).not.toContain('M10 18a8 8');
});

it('a modal opened outside React makes the toaster inert without an out-of-act update', async () => {
  // Sonner's store is module-global and replays still-active toasts to a new Toaster, whose timers would then warn.
  toast.dismiss();
  const { container } = render(<Toaster />);
  const diagnostic = spyOn(console, 'error');
  const modal = document.createElement('div');
  try {
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    document.body.append(modal);
    await Bun.sleep(0);
    expect(container.firstElementChild?.hasAttribute('inert')).toBe(true);
    modal.remove();
    await Bun.sleep(0);
    expect(container.firstElementChild?.hasAttribute('inert')).toBe(false);
    expect(diagnostic.mock.calls).toEqual([]);
  } finally {
    modal.remove();
    diagnostic.mockRestore();
  }
});
