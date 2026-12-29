import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import '../../main.css';
import { UsageNotice } from './UsageNotice.js';

/** What a delete dialog says about the pages using the item, above the list of them. */
const meta = {
  component: UsageNotice,
  args: { noun: 'fragment', state: 'used', effect: 'Its text will disappear from them.', onRetry: fn() },
} satisfies Meta<typeof UsageNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Pages use it: a warning that says what they lose. */
export const Used: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('status')).toHaveTextContent(
      'These pages use this fragment. Its text will disappear from them.',
    );
  },
};

/** Still looking: a screen reader hears what is awaited, and nothing claims an answer yet. */
export const Checking: Story = {
  args: { state: 'pending' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Checking which pages use this fragment');
    await expect(canvas.queryByText(/These pages use/)).toBeNull();
  },
};

/** The usage could not be read: an alert says so, and Try again asks once more. */
export const UsageUnreadable: Story = {
  args: { state: 'error' },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('alert')).toHaveTextContent('Could not check which pages use this fragment.');
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};
