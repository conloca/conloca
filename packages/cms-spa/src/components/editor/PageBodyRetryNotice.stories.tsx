import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import '../../main.css';
import { PageBodyRetryNotice } from './PageBodyRetryNotice.js';

const meta = {
  title: 'Editor/PageBodyRetryNotice',
  component: PageBodyRetryNotice,
  args: { retry: fn(), isRetrying: false },
} satisfies Meta<typeof PageBodyRetryNotice>;
export default meta;

type Story = StoryObj<typeof meta>;

export const OffersRetry: Story = {
  play: async ({ args, canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Try again' }));
    await expect(args.retry).toHaveBeenCalledTimes(1);
  },
};

export const RetryInProgress: Story = {
  args: { isRetrying: true },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole('button', { name: 'Trying again...' })).toBeDisabled();
  },
};
