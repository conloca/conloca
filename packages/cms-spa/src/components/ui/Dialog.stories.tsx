import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { userEvent as real } from 'vitest/browser';
import '../../main.css';
import { focusSettled } from '../../../.storybook/focus.js';
import { expectButtonsReachable, largeText, type SmallViewport, smallViewport } from '../../../.storybook/reachable.js';
import * as Dialog from '../dialog.js';
import { Toaster, toast } from '../toast.js';
import { Button } from './index.js';

function Example({ withToaster = false }: { withToaster?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Open
      </Button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Content size="sm">
          <Dialog.Header title="Rename page" description="The address stays the same." />
          <Dialog.Body>Body copy.</Dialog.Body>
          <Dialog.Footer>
            <Dialog.Close render={<Button variant="ghost">Cancel</Button>} />
            <Button>Rename</Button>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
      {withToaster ? <Toaster /> : null}
    </>
  );
}

// Kept out of the dev UI and docs, which have no vitest browser module.
const meta = { title: 'UI/Dialog', tags: ['!dev', '!autodocs'], render: () => <Example /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** A modal named by its title: Tab stays inside, Escape closes, focus goes back to the trigger. */
export const OpensModalWithTitleAndReturnsFocus: Story = {
  play: async () => {
    const body = within(document.body);
    const trigger = body.getByRole('button', { name: 'Open' });
    await userEvent.click(trigger);
    const dialog = await body.findByRole('dialog', { name: 'Rename page' });
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toHaveAccessibleDescription('The address stays the same.');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    for (let tab = 0; tab < 4; tab += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each Tab moves on from where the last one left focus.
      await userEvent.tab();
      // oxlint-disable-next-line no-await-in-loop -- checked after each Tab; a focus guard at the edge hands it back in.
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    }
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** Opened by a click, the dialog focuses its X without flashing the "Close" tooltip; keyboard focus on the X shows it. */
export const ClickOpenShowsNoTooltipUntilKeyboard: Story = {
  play: async () => {
    const body = within(document.body);
    await real.click(body.getByRole('button', { name: 'Open' }));
    const dialog = await body.findByRole('dialog', { name: 'Rename page' });
    const close = within(dialog).getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toHaveFocus());
    const tip = close.parentElement?.querySelector<HTMLElement>('[data-slot="tooltip"]');
    if (!tip) throw new Error('the X has no tooltip');
    await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
    await expect(getComputedStyle(tip).display).toBe('none');
    await real.tab();
    await real.tab({ shift: true });
    await waitFor(() => expect(close).toHaveFocus());
    await waitFor(() => expect(getComputedStyle(tip).display).toBe('block'));
    await userEvent.keyboard('{Escape}');
  },
};

/** A toast under an open modal takes no click and no focus; once the modal closes its action works again. */
export const ToastUnderModalIsInert: Story = {
  render: () => <Example withToaster />,
  play: async () => {
    const body = within(document.body);
    const onUndo = fn();
    toast('Page renamed', { action: { label: 'Undo', onClick: onUndo }, duration: Number.POSITIVE_INFINITY });
    const undo = await body.findByRole('button', { name: 'Undo' });
    await userEvent.click(body.getByRole('button', { name: 'Open' }));
    await body.findByRole('dialog', { name: 'Rename page' });
    const toaster = undo.closest('[data-sonner-toaster]');
    await waitFor(() => expect(toaster?.closest('[inert], [aria-hidden="true"]')).not.toBeNull());
    // A real click where the action is drawn lands on the backdrop, which sits above the toaster.
    await real.click(undo, { force: true });
    await expect(onUndo).not.toHaveBeenCalled();
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await userEvent.click(body.getByRole('button', { name: 'Open' }));
    await body.findByRole('dialog', { name: 'Rename page' });
    await focusSettled();
    for (let tab = 0; tab < 4; tab += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each Tab moves on from where the last one left focus.
      await userEvent.tab();
      // oxlint-disable-next-line no-await-in-loop -- checked after each Tab; a focus guard at the edge hands it back in.
      await expect(await focusSettled()).not.toBe(undo);
    }
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await real.click(undo);
    await expect(onUndo).toHaveBeenCalledTimes(1);
  },
};

function LongDialog() {
  return (
    <Dialog.Root defaultOpen>
      <Dialog.Content size="sm">
        <Dialog.Header title="Discard your changes?" description="They were never saved to the branch." />
        <Dialog.Body>{'A long explanation that wraps on a small screen. '.repeat(12)}</Dialog.Body>
        <Dialog.Footer>
          <Dialog.Close render={<Button variant="ghost">Keep editing</Button>} />
          <Button variant="danger">Discard every unsaved change</Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

const longDialog = async () => {
  const dialog = await within(document.body).findByRole('dialog', { name: 'Discard your changes?' });
  await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
  return dialog;
};

const reachable = (value: SmallViewport, text: 100 | 200): Story => ({
  ...smallViewport(value),
  render: () => <LongDialog />,
  beforeEach: () => (text === 200 ? largeText() : undefined),
  play: async () =>
    expectButtonsReachable(await longDialog(), ['Close', 'Keep editing', 'Discard every unsaved change']),
});

/** Phones and 200 % zoom, each with text at 100 % and 200 %: the dialog stays on screen and every button scrolls into it. */
export const EveryControlReachableAt320 = reachable('phone320', 100);
export const EveryControlReachableAt320LargeText = reachable('phone320', 200);
export const EveryControlReachableAt375 = reachable('phone375', 100);
export const EveryControlReachableAt375LargeText = reachable('phone375', 200);
export const EveryControlReachableAt390 = reachable('phone390', 100);
export const EveryControlReachableAt390LargeText = reachable('phone390', 200);
export const EveryControlReachableAtZoom320 = reachable('zoom320', 100);
export const EveryControlReachableAtZoom320LargeText = reachable('zoom320', 200);
export const EveryControlReachableAtZoom390 = reachable('zoom390', 100);
export const EveryControlReachableAtZoom390LargeText = reachable('zoom390', 200);

/** Below 24rem the footer stacks its buttons full width, wrapping their labels: none is wider than the dialog. */
export const FooterStacksWhenNarrow: Story = {
  ...smallViewport('zoom320'),
  render: () => <LongDialog />,
  play: async () => {
    const dialog = await longDialog();
    const width = dialog.getBoundingClientRect().width;
    const wide = within(dialog)
      .getAllByRole('button')
      .filter((button) => button.getBoundingClientRect().width > width);
    await expect(wide).toEqual([]);
    const [keep, discard] = ['Keep editing', 'Discard every unsaved change'].map((name) =>
      within(dialog).getByRole('button', { name }).getBoundingClientRect(),
    );
    // Primary on top.
    await expect(discard.bottom).toBeLessThanOrEqual(keep.top);
  },
};

/** With the keyboard up (a 340px visual viewport on a 568px screen) the dialog ends above it. */
export const FitsAboveTheKeyboard: Story = {
  ...smallViewport('phone320'),
  render: () => <LongDialog />,
  beforeEach: () => largeText('340px'),
  play: async () => {
    const dialog = await longDialog();
    await expect(dialog.getBoundingClientRect().bottom).toBeLessThanOrEqual(340);
    await expectButtonsReachable(dialog, ['Keep editing', 'Discard every unsaved change'], 340);
  },
};

/** At 200 % text on a phone the title and the description double. */
export const TitleGrowsWithTheTextSize: Story = {
  ...smallViewport('phone390'),
  render: () => <LongDialog />,
  beforeEach: () => largeText(),
  play: async () => {
    const dialog = within(await longDialog());
    await expect(
      ['Discard your changes?', 'They were never saved to the branch.'].map(
        (text) => getComputedStyle(dialog.getByText(text)).fontSize,
      ),
    ).toEqual(['36px', '28px']);
  },
};

/** At 1280 a one-line body keeps its natural height: the body's minimum applies only on a short screen. */
export const ShortBodyKeepsItsHeightOnDesktop: Story = {
  parameters: {
    viewport: { options: { desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' } } } },
  },
  globals: { viewport: { value: 'desktop1280', isRotated: false } },
  render: () => (
    <Dialog.Root defaultOpen>
      <Dialog.Content size="md">
        <Dialog.Header title="Recent versions" />
        <Dialog.Body className="pb-6 text-[14px] leading-5">
          <p>No earlier versions.</p>
        </Dialog.Body>
      </Dialog.Content>
    </Dialog.Root>
  ),
  play: async () => {
    const dialog = await within(document.body).findByRole('dialog', { name: 'Recent versions' });
    const body = dialog.querySelector('p')?.parentElement;
    if (!body) throw new Error('no body');
    // pt-4 (16) + one 20px line + pb-6 (24).
    await expect(body.getBoundingClientRect().height).toBe(60);
  },
};

/** A tall phone with the keyboard up and 200 % text: the layout viewport stays tall, yet the body keeps its 4.5rem floor. */
export const BodyKeepsItsFloorAboveTheKeyboardOnATallPhone: Story = {
  ...smallViewport('phone390'),
  render: () => <LongDialog />,
  beforeEach: () => largeText('340px'),
  play: async () => {
    const dialog = await longDialog();
    const body = dialog.querySelector('[data-slot="dialog"] > div:nth-child(2)') ?? dialog.children[1];
    if (!(body instanceof HTMLElement)) throw new Error('no body');
    await expect(body.getBoundingClientRect().height).toBeGreaterThanOrEqual(
      4.5 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize) - 0.5,
    );
    await expectButtonsReachable(dialog, ['Keep editing', 'Discard every unsaved change'], 340);
  },
};
