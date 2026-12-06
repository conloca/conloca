import { PopoverContent, PopoverRoot, PopoverTitle, PopoverTrigger } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { Button, Input } from './index.js';

const meta = {
  title: 'UI/Popover',
  render: () => (
    <PopoverRoot>
      <PopoverTrigger render={<Button variant="secondary">Details</Button>} />
      <PopoverContent className="w-64">
        <PopoverTitle className="mb-2 text-[14px] font-semibold">Branch name</PopoverTitle>
        <Input aria-label="Branch name" />
      </PopoverContent>
    </PopoverRoot>
  ),
  decorators: [(Story) => <div className="p-12 bg-page">{Story()}</div>],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** A click opens it with focus inside; Escape closes it and returns focus to the trigger. */
export const OpensAndReturnsFocus: Story = {
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Details' });
    await userEvent.click(trigger);
    const popover = await within(document.body).findByRole('dialog', { name: 'Branch name' });
    await waitFor(() => expect(popover.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};
