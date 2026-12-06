import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import '../../main.css';
import { SearchInput } from './index.js';

const meta = {
  title: 'UI/SearchInput',
  component: SearchInput,
  args: { onClear: fn(), 'aria-label': 'Search pages', placeholder: 'Search pages...' },
  render: function Render(args) {
    const [value, setValue] = useState('');
    return (
      <div className="w-80 p-6 bg-panel">
        <SearchInput
          {...args}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onClear={() => {
            args.onClear();
            setValue('');
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof SearchInput>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Typing shows one clear button; it calls onClear, empties the field and puts focus back in it. */
export const ClearsWithOneButton: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByRole('searchbox', { name: 'Search pages' });
    await expect(canvas.queryByRole('button', { name: 'Clear search' })).toBeNull();
    await userEvent.type(input, 'pric');
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }));
    await expect(args.onClear).toHaveBeenCalledOnce();
    await expect(input).toHaveValue('');
    await expect(input).toHaveFocus();
    await expect(canvas.queryByRole('button', { name: 'Clear search' })).toBeNull();
  },
};
