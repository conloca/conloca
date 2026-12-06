import { userEvent, waitFor } from 'storybook/test';

/**
 * Clicks what `find` returns once a pointer can reach it. A closed popup (menu, listbox, popover) stays mounted but
 * inert (`pointer-events: none`, `data-closed`) until its exit finishes, and a press opens one a frame later, so an
 * item found straight after a press can belong to the popup that is still closing. `find` runs again on every try,
 * since that stale item may be removed rather than reopened.
 */
export async function clickWhenInteractive(find: () => HTMLElement): Promise<void> {
  const target = await waitFor(() => {
    const element = find();
    if (getComputedStyle(element).pointerEvents === 'none' || element.closest('[data-closed]')) {
      throw new Error('The element belongs to a popup that is still closing.');
    }
    return element;
  });
  await userEvent.click(target);
}
