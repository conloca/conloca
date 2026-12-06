import { expect, within } from 'storybook/test';

/** Small screens: a 320px phone, and phones at 200 % browser zoom (half the CSS pixels). */
export const smallViewports = {
  viewport: {
    options: {
      phone320: { name: 'Phone 320', styles: { width: '320px', height: '568px' } },
      phone375: { name: 'Phone 375', styles: { width: '375px', height: '667px' } },
      phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      zoom320: { name: 'Phone 320 at 200 %', styles: { width: '160px', height: '284px' } },
      zoom375: { name: 'Phone 375 at 200 %', styles: { width: '187px', height: '333px' } },
      zoom390: { name: 'Phone 390 at 200 %', styles: { width: '195px', height: '422px' } },
    },
  },
};
export type SmallViewport = keyof typeof smallViewports.viewport.options;
export const smallViewport = (value: SmallViewport) => ({
  parameters: smallViewports,
  globals: { viewport: { value, isRotated: false } },
});

/** Text at 200 % (the root font size) and, optionally, a keyboard covering the screen below `visualHeight`. */
export function largeText(visualHeight?: string) {
  const root = document.documentElement;
  root.style.fontSize = '200%';
  if (visualHeight) root.style.setProperty('--conloca-ds-visual-height', visualHeight);
  return () => {
    root.style.removeProperty('font-size');
    root.style.removeProperty('--conloca-ds-visual-height');
  };
}

function inside(rect: DOMRect, box: { top: number; left: number; bottom: number; right: number }) {
  return (
    rect.top >= box.top - 0.5 &&
    rect.left >= box.left - 0.5 &&
    rect.bottom <= box.bottom + 0.5 &&
    rect.right <= box.right + 0.5
  );
}

/**
 * The dialog lies inside the screen (above `visualBottom`, the keyboard's top), and scrolling it or its body brings
 * each named button fully inside both the dialog and the screen.
 */
export async function expectButtonsReachable(dialog: HTMLElement, names: string[], visualBottom = window.innerHeight) {
  const screen = { top: 0, left: 0, bottom: visualBottom, right: window.innerWidth };
  await expect(inside(dialog.getBoundingClientRect(), screen)).toBe(true);
  const unreachable = names.filter((name) => {
    const button = within(dialog).getByRole('button', { name });
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rect = button.getBoundingClientRect();
    return !(inside(rect, screen) && inside(rect, dialog.getBoundingClientRect()));
  });
  await expect(unreachable).toEqual([]);
}

/** Nothing in `root` reaches past the right edge of the screen, and each button's label lies inside its button. */
export async function expectFitsTheScreen(root: HTMLElement) {
  const past = [...root.querySelectorAll<HTMLElement>('*')]
    .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 0.5)
    .map((element) => `${element.tagName} ${element.textContent?.slice(0, 40)}`);
  await expect(past).toEqual([]);
  const spilled = within(root)
    .queryAllByRole('button')
    .filter((button) => {
      const label = document.createRange();
      label.selectNodeContents(button);
      return !inside(label.getBoundingClientRect(), button.getBoundingClientRect());
    });
  await expect(spilled.map((button) => button.textContent)).toEqual([]);
}

const TARGETS =
  'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"]';

/**
 * Every visible control in `root` is at least 24×24 CSS px (WCAG 2.5.8); lists the ones that are not, with sizes. A
 * field inside its `<label>` is measured by the label, which a press anywhere on toggles or focuses it.
 */
export async function expectMinimumTargets(root: HTMLElement) {
  const small = [...root.querySelectorAll<HTMLElement>(TARGETS)].flatMap((target) => {
    const { width, height } = target.getBoundingClientRect();
    // A visually hidden control (an sr-only input under its drawn box) is not the target the pointer hits.
    if (width <= 1 || height <= 1 || !target.checkVisibility({ visibilityProperty: true })) return [];
    const hit = (target.closest('label') ?? target).getBoundingClientRect();
    if (hit.width >= 24 && hit.height >= 24) return [];
    const name = target.getAttribute('aria-label') ?? target.textContent ?? '';
    return [`${target.tagName} "${name.trim().slice(0, 40)}" ${Math.round(hit.width)}×${Math.round(hit.height)}`];
  });
  await expect(small).toEqual([]);
}

/** Every visible control can be brought on screen and receives a pointer hit at the centre of its target. */
export async function expectControlsHitTestable(root: HTMLElement) {
  const document = root.ownerDocument;
  const blocked = [...root.querySelectorAll<HTMLElement>(TARGETS)].flatMap((control) => {
    if (!control.checkVisibility({ visibilityProperty: true })) return [];
    const target = control.closest('label') ?? control;
    target.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = target.getBoundingClientRect();
    const x = Math.min(Math.max(rect.left + rect.width / 2, 0), document.documentElement.clientWidth - 1);
    const y = Math.min(Math.max(rect.top + rect.height / 2, 0), document.documentElement.clientHeight - 1);
    const hit = document.elementFromPoint(x, y);
    if (hit === target || target.contains(hit)) return [];
    const name = control.getAttribute('aria-label') ?? control.textContent ?? '';
    return [`${control.tagName} "${name.trim().slice(0, 40)}"`];
  });
  await expect(blocked).toEqual([]);
}

/** Whether a user can scroll `element` sideways (a hidden or clipped overflow scrolls only for focus or script). */
const userScrollsX = (element: Element) => ['auto', 'scroll'].includes(getComputedStyle(element).overflowX);

/**
 * A narrow editor's formatting toolbar: one row whose box ends above the first line of `text`, and every control in it
 * reachable by pointer. Only overflows a user can scroll are scrolled (as a swipe or scrollbar would), the rest are put
 * back to their start, and a press at each control's centre must land on it, inside the screen.
 */
export async function expectToolbarReachable(toolbar: HTMLElement, text: HTMLElement) {
  const controls = [...toolbar.querySelectorAll<HTMLElement>('button, [role="radio"], [role="combobox"]')].filter(
    // A disabled control (Undo with nothing to undo) takes no pointer events.
    (control) => control.checkVisibility() && !control.matches(':disabled, [aria-disabled="true"], [data-disabled]'),
  );
  await expect(controls.length).toBeGreaterThan(10);
  console.log(
    'DBG bar',
    JSON.stringify(toolbar.getBoundingClientRect()),
    toolbar.scrollWidth,
    toolbar.clientWidth,
    JSON.stringify(toolbar.closest('.mdxeditor')?.getBoundingClientRect()),
    window.innerWidth,
  );
  const tops = controls.map((control) => control.getBoundingClientRect().top);
  const shortest = Math.min(...controls.map((control) => control.getBoundingClientRect().height));
  await expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(shortest);
  const firstLine = text.firstElementChild ?? text;
  await expect(toolbar.getBoundingClientRect().bottom).toBeLessThanOrEqual(firstLine.getBoundingClientRect().top + 0.5);
  const unreachable = controls.flatMap((control) => {
    for (let box = control.parentElement; box; box = box.parentElement) {
      if (!userScrollsX(box)) {
        box.scrollLeft = 0;
        continue;
      }
      const rect = control.getBoundingClientRect();
      const view = box.getBoundingClientRect();
      box.scrollLeft += rect.left + rect.width / 2 - (view.left + view.width / 2);
    }
    const rect = control.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = x >= 0 && x < document.documentElement.clientWidth ? document.elementFromPoint(x, y) : null;
    if (hit && (hit === control || control.contains(hit))) return [];
    return [control.getAttribute('aria-label') ?? control.textContent?.trim().slice(0, 40) ?? control.tagName];
  });
  await expect(unreachable).toEqual([]);
}
