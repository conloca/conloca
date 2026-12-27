import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { DiscardDialog } from './DiscardDialog.js';

/** The question before typed text is dropped. It renders in a portal, so the stories query `document.body`. */
const meta = {
  component: DiscardDialog,
  args: {
    title: 'Leave without saving?',
    discardLabel: 'Leave',
    onDiscard: fn(),
    onCancel: fn(),
    children: "What you typed isn't saved.",
  },
} satisfies Meta<typeof DiscardDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The focus starts on keeping the text; the button, Escape and the close icon all keep it. */
export const KeepEditing: Story = {
  play: async ({ args }) => {
    const question = within(await within(document.body).findByRole('dialog', { name: 'Leave without saving?' }));
    await expect(question.getByText("What you typed isn't saved.")).toBeVisible();
    const keep = question.getByRole('button', { name: 'Keep editing' });
    await waitFor(() => expect(keep).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await expect(args.onCancel).toHaveBeenCalledTimes(1);
    await userEvent.click(keep);
    await expect(args.onCancel).toHaveBeenCalledTimes(2);
    await userEvent.click(question.getByRole('button', { name: 'Close dialog' }));
    await expect(args.onCancel).toHaveBeenCalledTimes(3);
    await expect(args.onDiscard).not.toHaveBeenCalled();
  },
};

export const Discard: Story = {
  play: async ({ args }) => {
    await userEvent.click(await within(document.body).findByRole('button', { name: 'Leave' }));
    await expect(args.onDiscard).toHaveBeenCalledTimes(1);
    await expect(args.onCancel).not.toHaveBeenCalled();
  },
};
