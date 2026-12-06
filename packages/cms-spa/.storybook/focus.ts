import { waitFor } from 'storybook/test';

/**
 * Waits for focus to settle after a Base UI popup moves it, and returns the element that then holds it. Base UI moves
 * focus in two steps, now and again on the next animation frame: a popup that opens focuses its first control a frame
 * later, Tab past either end of a trap lands on a focus guard that hands focus round a frame later, and a dialog whose
 * focused element is removed takes focus now and once more a frame later. A key pressed, a click or a focus check in
 * between sees the half-way focus, or has its own focus pulled away. Call it after the event and before acting.
 */
export async function focusSettled(): Promise<Element | null> {
  await waitFor(() => {
    if (document.activeElement?.hasAttribute('data-base-ui-focus-guard')) throw new Error('Focus is on a focus guard.');
  });
  await new Promise(requestAnimationFrame);
  return document.activeElement;
}
