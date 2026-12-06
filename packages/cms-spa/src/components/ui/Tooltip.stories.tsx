import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { DotsHorizontalIcon, MenuContent, MenuItem, MenuRoot, MenuTrigger, Plus01Icon, Sun01Icon } from '@conloca/ui';
import { Button, IconButton, Tooltip } from './index.js';

const meta = {
  title: 'UI/Tooltip',
  component: Tooltip,
  args: { content: 'Publish to the live site', children: <Button>Publish</Button> },
  decorators: [(Story) => <div className="p-12 bg-page">{Story()}</div>],
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Hidden at rest; keyboard focus on the trigger shows it. */
export const ShowsOnFocus: Story = {
  play: async ({ canvasElement }) => {
    const tip = canvasElement.querySelector<HTMLElement>('[data-slot="tooltip"]');
    if (!tip) throw new Error('no tooltip');
    await expect(getComputedStyle(tip).display).toBe('none');
    await userEvent.tab();
    await waitFor(() => expect(getComputedStyle(tip).display).toBe('block'));
  },
};

export const Below: Story = { args: { side: 'bottom' } };

/** Empty content draws no tooltip, even on focus: a trigger with a reason only sometimes keeps one wrapper. */
export const EmptyContentDrawsNothing: Story = {
  args: { content: '' },
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    await expect(canvasElement.querySelector('button')).toHaveFocus();
    await expect(canvasElement.querySelector('[data-slot="tooltip"]')).toBeNull();
  },
};

/** `end` lines the tooltip's right edge up with its trigger's, so a button at a right edge keeps it inside. */
export const AlignedToTheEnd: Story = {
  args: { align: 'end' },
  // At the right, where an end-aligned tooltip has the room it grows into; at the left the viewport edge would hold it.
  render: (args) => (
    <div className="flex justify-end">
      <Tooltip {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const tip = canvasElement.querySelector<HTMLElement>('[data-slot="tooltip"]');
    const trigger = canvasElement.querySelector('button');
    if (!tip || !trigger) throw new Error('no tooltip');
    await userEvent.tab();
    await waitFor(() =>
      expect(Math.round(tip.getBoundingClientRect().right)).toBe(Math.round(trigger.getBoundingClientRect().right)),
    );
  },
};

function GrowingTooltip() {
  const [content, setContent] = useState('Copy');
  return (
    <div className="flex justify-end">
      <Tooltip content={content} align="end">
        <Button onClick={() => setContent('Copied the page path to the clipboard')}>Copy path</Button>
      </Tooltip>
    </div>
  );
}

/** Content that changes while the tooltip shows is placed again for its new width: it stays lined up with the trigger. */
export const NewContentIsPlacedAgain: Story = {
  render: () => <GrowingTooltip />,
  play: async ({ canvasElement }) => {
    const tip = () => canvasElement.querySelector<HTMLElement>('[data-slot="tooltip"]');
    const trigger = canvasElement.querySelector('button');
    if (!trigger) throw new Error('no trigger');
    const right = () => Math.round(tip()?.getBoundingClientRect().right ?? Number.NaN);
    await userEvent.tab();
    await waitFor(() => expect(right()).toBe(Math.round(trigger.getBoundingClientRect().right)));
    await userEvent.keyboard('{Enter}');
    await expect(tip()).toHaveTextContent('Copied the page path to the clipboard');
    await waitFor(() => expect(right()).toBe(Math.round(trigger.getBoundingClientRect().right)));
  },
};

/** `start` lines the left edges up. */
export const AlignedToTheStart: Story = {
  args: { align: 'start' },
  play: async ({ canvasElement }) => {
    const tip = canvasElement.querySelector<HTMLElement>('[data-slot="tooltip"]');
    const trigger = canvasElement.querySelector('button');
    if (!tip || !trigger) throw new Error('no tooltip');
    await userEvent.tab();
    await waitFor(() =>
      expect(Math.round(tip.getBoundingClientRect().left)).toBe(Math.round(trigger.getBoundingClientRect().left)),
    );
  },
};

/**
 * A hidden tooltip takes no space: an IconButton flush with the right edge of a 390px page (the Theme toggle on a
 * phone) leaves the document no wider than the viewport.
 */
export const HiddenAtTheRightEdgeTakesNoSpace: Story = {
  render: () => (
    <div style={{ position: 'absolute', top: 0, right: 0 }}>
      <IconButton icon={Sun01Icon} label="Theme: System" tooltipSide="bottom" />
    </div>
  ),
  play: async () => {
    // Only the browser test runner provides `vitest/browser`; a static import breaks the Storybook dev server.
    const { page } = await import('vitest/browser');
    const [width, height] = [window.innerWidth, window.innerHeight];
    await page.viewport(390, 844);
    try {
      await waitFor(() => expect(window.innerWidth).toBe(390));
      await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    } finally {
      await page.viewport(width, height);
    }
  },
};

/** The story's one tooltip. */
function tooltipIn(root: HTMLElement): HTMLElement {
  const tip = root.querySelector<HTMLElement>('[data-slot="tooltip"]');
  if (!tip) throw new Error('no tooltip');
  return tip;
}

const shown = (tip: HTMLElement) => getComputedStyle(tip).display !== 'none';

/** The browser runner's real input; a real key keeps `:focus-visible` honest after an earlier story's real click. */
const realInput = async () => (await import('vitest/browser')).userEvent;

/** A row's ⋯ menu, its trigger an IconButton with its own tooltip, as list rows and editor headers draw it. */
function OverflowMenu() {
  return (
    <div className="flex gap-3">
      <Button>Before</Button>
      <MenuRoot>
        <MenuTrigger render={<IconButton icon={DotsHorizontalIcon} label="More actions" />} />
        <MenuContent>
          <MenuItem>Rename</MenuItem>
          <MenuItem>Duplicate</MenuItem>
        </MenuContent>
      </MenuRoot>
    </div>
  );
}

/**
 * The trigger's tooltip hides while its menu is open, opened by pointer or keyboard, and stays hidden once Escape
 * closes the menu and focus comes back to the trigger; leaving and coming back shows it again.
 */
export const HiddenWhileItsMenuIsOpen: Story = {
  render: () => <OverflowMenu />,
  play: async ({ canvasElement }) => {
    const tip = tooltipIn(canvasElement);
    const trigger = within(canvasElement).getByRole('button', { name: 'More actions' });
    const before = within(canvasElement).getByRole('button', { name: 'Before' });
    const real = await realInput();
    await real.hover(trigger);
    await waitFor(() => expect(shown(tip)).toBe(true));
    await real.click(trigger);
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
    await expect(shown(tip)).toBe(false);
    await real.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(shown(tip)).toBe(false);
    await real.unhover(trigger, { position: { x: 0, y: 0 } });
    // Keyboard: Tab away and back shows it on focus, Enter opens the menu and hides it, Escape keeps it hidden.
    before.focus();
    await real.tab();
    await expect(trigger).toHaveFocus();
    await waitFor(() => expect(shown(tip)).toBe(true));
    await real.keyboard('{Enter}');
    await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
    await expect(shown(tip)).toBe(false);
    await real.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(shown(tip)).toBe(false);
  },
};

/** A tooltip shown by keyboard focus hides on Escape though the button keeps focus, and shows on the next focus. */
export const FocusTooltipHidesOnEscape: Story = {
  render: () => (
    <div className="flex gap-3">
      <Button>Before</Button>
      <IconButton icon={Plus01Icon} label="Insert component" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const tip = tooltipIn(canvasElement);
    const button = within(canvasElement).getByRole('button', { name: 'Insert component' });
    const before = within(canvasElement).getByRole('button', { name: 'Before' });
    const real = await realInput();
    before.focus();
    await real.tab();
    await expect(button).toHaveFocus();
    await waitFor(() => expect(shown(tip)).toBe(true));
    await real.keyboard('{Escape}');
    await expect(button).toHaveFocus();
    await waitFor(() => expect(shown(tip)).toBe(false));
    before.focus();
    await real.tab();
    await expect(button).toHaveFocus();
    await waitFor(() => expect(shown(tip)).toBe(true));
  },
};

/** An IconButton beside an embedded frame, as a host page's top bar sits over an embedded editor. */
function BesideAFrame() {
  return (
    <div className="flex items-start gap-3">
      <Button>Before</Button>
      <IconButton icon={DotsHorizontalIcon} label="More" />
      <iframe title="Editor" srcDoc="<!doctype html><input aria-label='Title'>" />
    </div>
  );
}

/** The frame's document once it has loaded. */
async function frameLoaded(root: HTMLElement) {
  const frame = root.querySelector('iframe');
  if (!frame) throw new Error('no frame');
  await waitFor(() => expect(frame.contentDocument?.querySelector('input')).toBeTruthy());
}

/** Focus that moves on into an embedded frame takes the tooltip with it, though the pointer still rests on the button. */
export const HiddenOnceFocusMovesIntoAFrame: Story = {
  render: () => <BesideAFrame />,
  play: async ({ canvasElement }) => {
    const tip = tooltipIn(canvasElement);
    const button = within(canvasElement).getByRole('button', { name: 'More' });
    const before = within(canvasElement).getByRole('button', { name: 'Before' });
    const real = await realInput();
    await frameLoaded(canvasElement);
    await real.hover(button);
    before.focus();
    await real.tab();
    await expect(button).toHaveFocus();
    await waitFor(() => expect(shown(tip)).toBe(true));
    await real.tab();
    await waitFor(() => expect(button).not.toHaveFocus());
    await waitFor(() => expect(shown(tip)).toBe(false));
  },
};

/**
 * A focus tooltip hides once the window loses focus, though the page still has the button as its focused element: a
 * browser can leave it so when focus moves into a frame or another window.
 */
export const HiddenWhenTheWindowLosesFocus: Story = {
  render: () => <BesideAFrame />,
  play: async ({ canvasElement }) => {
    const tip = tooltipIn(canvasElement);
    const button = within(canvasElement).getByRole('button', { name: 'More' });
    const before = within(canvasElement).getByRole('button', { name: 'Before' });
    before.focus();
    await (await realInput()).tab();
    await expect(button).toHaveFocus();
    await waitFor(() => expect(shown(tip)).toBe(true));
    window.dispatchEvent(new FocusEvent('blur'));
    await expect(button).toHaveFocus();
    await waitFor(() => expect(shown(tip)).toBe(false));
  },
};

/** How much of `element` the viewport shows once its ancestors' overflow clips it, 0 to 1. */
function visibleRatio(element: HTMLElement): Promise<number> {
  return new Promise((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry?.intersectionRatio ?? 0);
    });
    observer.observe(element);
  });
}

/** Inside an `overflow: hidden` header no taller than its button, the tooltip above it still shows whole. */
export const NotClippedByAnOverflowContainer: Story = {
  render: () => (
    <div className="mt-16 flex h-[34px] items-center overflow-hidden bg-panel">
      <IconButton icon={Plus01Icon} label="Insert component" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const tip = tooltipIn(canvasElement);
    await (await realInput()).tab();
    await waitFor(() => expect(shown(tip)).toBe(true));
    await expect(await visibleRatio(tip)).toBe(1);
  },
};

/** A trigger at the top of the viewport shows its top tooltip below instead, whole, and inside the left edge. */
export const FlipsAtTheTopEdge: Story = {
  render: () => (
    <div style={{ position: 'fixed', top: 0, left: 0 }} className="overflow-hidden">
      <Tooltip content="More actions for the About page">
        <Button>More</Button>
      </Tooltip>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const tip = tooltipIn(canvasElement);
    const button = canvasElement.querySelector('button');
    if (!button) throw new Error('no button');
    await (await realInput()).tab();
    await waitFor(() => expect(shown(tip)).toBe(true));
    await expect(await visibleRatio(tip)).toBe(1);
    await expect(tip.getBoundingClientRect().top).toBeGreaterThanOrEqual(button.getBoundingClientRect().bottom);
  },
};
