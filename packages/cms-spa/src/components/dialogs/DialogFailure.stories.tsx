import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { DialogFailureBanner } from './DialogFailure.js';

/** Why an action in a dialog failed, shown in that dialog: an alert, with Reload only when a retry cannot work. */
const meta = {
  component: DialogFailureBanner,
  args: { failure: { message: 'The store is read-only' } },
} satisfies Meta<typeof DialogFailureBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A refusal a retry may get past: the reason alone. */
export const Refused: Story = {
  play: async ({ canvasElement }) => {
    const alert = within(canvasElement).getByRole('alert');
    await expect(alert).toHaveTextContent('The store is read-only');
    await expect(within(alert).queryByRole('button')).toBeNull();
  },
};

/** Someone else changed the item meanwhile: only reading it again helps, so the alert offers Reload. */
export const ChangedElsewhere: Story = {
  args: { failure: { message: 'This entry has been modified by someone else.', reload: true } },
  play: async ({ canvasElement }) => {
    const alert = within(canvasElement).getByRole('alert');
    await expect(within(alert).getByRole('button', { name: 'Reload' })).toBeVisible();
  },
};
