import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { Select } from '@conloca/ui';

/**
 * The form select: a native `<select>` (so the combobox role, label association and keyboard
 * behaviour come from the browser) drawn with a visible chevron, so it reads as a dropdown and not
 * as a text field. The chevron is a background image whose colour is fixed per theme: an SVG
 * background cannot inherit `currentColor`. It used to be an arbitrary class whose data URI held
 * spaces, so the class attribute split it and no chevron was ever drawn.
 */

function TemplateSelect({ initial = 'blank' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <div className="w-80 p-6 space-y-2 bg-overlay">
      <label htmlFor="template" className="block text-sm font-medium text-grey-01 dark:text-grey-12">
        Template
      </label>
      <Select id="template" value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="blank">Blank</option>
        <option value="blog">Blog Post</option>
        <option value="landing">Landing page</option>
      </Select>
    </div>
  );
}

const meta = {
  component: Select,
  parameters: { layout: 'centered' },
  render: () => <TemplateSelect />,
  // The theme lives on <html>, shared with every story in the preview (a dashboard story can leave
  // `dark` there): the light stories need it off, and it goes back as it was.
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.remove('dark');
    return () => root.classList.toggle('dark', wasDark);
  },
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The select paints a chevron, sits as a combobox named by its label, and shows the current option. */
async function expectsDropdownAffordance(canvasElement: HTMLElement, chevronFill: string) {
  const select = within(canvasElement).getByRole('combobox', { name: 'Template' });
  await expect(select).toHaveDisplayValue('Blank');
  const style = getComputedStyle(select);
  await expect(style.appearance).toBe('none');
  await expect(style.cursor).toBe('pointer');
  // tailwind-merge must keep the panel colour, the right-side position and the room for the chevron.
  await expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  await expect(style.backgroundPositionX).not.toBe('0%');
  await expect(Number.parseFloat(style.paddingRight)).toBeGreaterThanOrEqual(36);
  await expect(decodeURIComponent(style.backgroundImage)).toContain(`fill='${chevronFill}'`);
  return select;
}

/** Closed, light theme: the chevron is the grey of the light theme, not the invisible default. */
export const Closed: Story = {
  play: async ({ canvasElement }) => {
    await expectsDropdownAffordance(canvasElement, '#57534e');
  },
};

/** Closed, dark theme: the chevron is light grey; it was black on the dark panel. */
export const ClosedDark: Story = {
  render: () => (
    <div className="dark">
      <TemplateSelect />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expectsDropdownAffordance(canvasElement, '#bab6b2');
  },
};

// A real `:hover` pseudo-class is the one not escaped by a backslash: the class names hold `\:hover`.
const realHover = /(?<!\\):hover/;

/** Every style rule of the loaded sheets, nested ones (`@media (hover: hover)`) included. */
function allRules(rules: CSSRuleList): CSSRule[] {
  const flattened: CSSRule[] = [];
  for (const rule of rules) {
    flattened.push(rule);
    if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) {
      for (const nested of allRules(rule.cssRules)) {
        flattened.push(nested);
      }
    }
  }
  return flattened;
}

/**
 * Hovering darkens the select's edge, and no ring is drawn any more. The synthetic pointer of
 * `userEvent.hover` never switches the browser's `:hover` state on, so the story checks that the
 * stylesheet defines the select's hover rule for the edge colour. An earlier story file in the
 * runner's page can leave the real pointer over the select, so it is parked in the corner first,
 * which needs the browser test runner.
 */
export const HoverEdge: Story = {
  tags: ['!dev', '!autodocs'],
  play: async ({ canvasElement }) => {
    const select = await expectsDropdownAffordance(canvasElement, '#57534e');
    const { userEvent: real } = await import('vitest/browser');
    await real.unhover(select, { position: { x: 0, y: 0 } });
    await expect(select.matches(':hover')).toBe(false);
    await expect(getComputedStyle(select).boxShadow).toBe('none');
    const utility = [...select.classList].find((name) => name.endsWith(':outline-hover-edge'));
    // Matched by the select's own utility class, so another component's hover rule cannot satisfy the check.
    const rule = Array.from(document.styleSheets)
      .flatMap((sheet) => allRules(sheet.cssRules))
      .filter((candidate) => candidate instanceof CSSStyleRule)
      .filter((candidate) => realHover.test(candidate.cssText))
      .find((candidate) => utility !== undefined && candidate.cssText.includes(`.${utility.replaceAll(':', '\\:')}`));
    await expect(rule?.cssText).toContain('outline-color');
    await expect(rule?.cssText).toContain(':enabled');
  },
};

/** Tab reaches the select and it draws the focus role as a 2px outline, with no ring. */
export const KeyboardFocus: Story = {
  play: async ({ canvasElement }) => {
    const select = await expectsDropdownAffordance(canvasElement, '#57534e');
    await userEvent.tab();
    await expect(select).toHaveFocus();
    await expect(getComputedStyle(select).boxShadow).toBe('none');
    await expect(getComputedStyle(select).outlineWidth).toBe('2px');
    await expect(getComputedStyle(select).outlineStyle).toBe('solid');
  },
};

/** The options are the select's own: all of them are listed, the first is chosen, and picking another changes the value. */
export const OpensWithOptionsAndChangesValue: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const select = await expectsDropdownAffordance(canvasElement, '#57534e');
    const options = canvas.getAllByRole('option').map((option) => option.textContent);
    await expect(options).toEqual(['Blank', 'Blog Post', 'Landing page']);
    await userEvent.selectOptions(select, 'Blog Post');
    await expect(select).toHaveValue('blog');
    await expect(select).toHaveDisplayValue('Blog Post');
  },
};

/**
 * A native popup needs trusted browser input, so this story runs in the browser test runner only.
 * Synthetic selectOptions can change the value without ever opening the dropdown. Chromium on macOS hands the
 * open menu to the system, outside the page, so keys sent to the page never reach it (Escape included): there
 * the story proves a click opens the menu and a second click closes it unchanged, and the keyboard pick runs
 * where Chromium draws the menu in the page (Linux, Windows).
 */
export const NativeMenuOpensAndSelectsByKeyboard: Story = {
  tags: ['!dev', '!autodocs'],
  play: async ({ canvasElement }) => {
    const select = await expectsDropdownAffordance(canvasElement, '#57534e');
    const { userEvent: browserUserEvent } = await import('vitest/browser');
    const systemDrawsMenu = /Mac/.test(navigator.platform);
    await expect(select.matches(':open')).toBe(false);
    try {
      await browserUserEvent.click(select);
      await expect(select.matches(':open')).toBe(true);
      if (systemDrawsMenu) {
        await browserUserEvent.click(select);
        await expect(select.matches(':open')).toBe(false);
        await expect(select).toHaveValue('blank');
      } else {
        await browserUserEvent.keyboard('{ArrowDown}{Enter}');
        await expect(select.matches(':open')).toBe(false);
        await expect(select).toHaveValue('blog');
        await expect(select).toHaveDisplayValue('Blog Post');
      }
    } finally {
      await browserUserEvent.keyboard('{Escape}');
      // Park the real pointer away from centered content in subsequent stories.
      await browserUserEvent.unhover(select, { position: { x: 0, y: 0 } });
    }
  },
};

/** A disabled select stops looking interactive: no pointer cursor and no hover ring. */
export const Disabled: Story = {
  render: () => (
    <div className="w-80 p-6 bg-overlay">
      <Select aria-label="Template" disabled defaultValue="blank">
        <option value="blank">Blank</option>
      </Select>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const select = within(canvasElement).getByRole('combobox', { name: 'Template' });
    await expect(select).toBeDisabled();
    await expect(getComputedStyle(select).cursor).toBe('not-allowed');
    await expect(getComputedStyle(select).boxShadow).toBe('none');
  },
};
