import { Settings01Icon } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import '../../main.css';
import { IconButton } from './index.js';

const meta = {
  title: 'UI/IconButton',
  component: IconButton,
  args: { icon: Settings01Icon, label: 'Page settings' },
  decorators: [(Story) => <div className="p-10 bg-panel">{Story()}</div>],
} satisfies Meta<typeof IconButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The label names the button; the tooltip repeats it out of the accessibility tree. */
export const NamedByItsLabel: Story = {
  play: async ({ canvas }) => {
    const button = canvas.getByRole('button', { name: 'Page settings' });
    await expect(button).not.toHaveAttribute('title');
    await expect(button.getBoundingClientRect().height).toBe(34);
  },
};

export const SmallSecondary: Story = {
  args: { size: 'sm', variant: 'secondary' },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: 'Page settings' }).getBoundingClientRect().height).toBe(28);
  },
};
