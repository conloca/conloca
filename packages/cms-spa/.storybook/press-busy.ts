import { expect, userEvent } from 'storybook/test';

/**
 * Presses a busy button (kept focusable with `focusableWhenDisabled`) by click, Enter and Space, then checks that
 * nothing started: `started` counts what a press would start, and a submit button's form never submits. The button
 * keeps focus and reads as disabled (`aria-disabled`).
 */
export async function expectBusyIgnoresPresses(button: HTMLElement, started: () => number): Promise<void> {
  const form = button instanceof HTMLButtonElement ? button.form : null;
  let submits = 0;
  const countSubmit = () => {
    submits += 1;
  };
  form?.addEventListener('submit', countSubmit);
  const before = started();
  try {
    await userEvent.click(button);
    button.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
  } finally {
    form?.removeEventListener('submit', countSubmit);
  }
  await expect({ started: started() - before, submits }).toEqual({ started: 0, submits: 0 });
  await expect(button).toHaveFocus();
  await expect(button).toHaveAttribute('aria-disabled', 'true');
}
