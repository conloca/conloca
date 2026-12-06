import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { ChipInput } from './index.js';

function Tags() {
  const [values, setValues] = useState(['astro']);
  return (
    <div className="w-80 p-6 bg-panel">
      <ChipInput label="Tags" placeholder="Add a tag" values={values} onValuesChange={setValues} />
    </div>
  );
}

const meta = {
  title: 'UI/ChipInput',
  render: () => <Tags />,
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Enter and comma add a chip, Backspace in the empty field removes the last, and each chip's remove is named. */
export const EnterCommaAndBackspaceEditChips: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByRole('textbox', { name: 'Tags' });
    const removes = () => canvas.queryAllByRole('button').map((button) => button.getAttribute('aria-label'));
    await userEvent.type(field, 'cms{Enter}');
    await userEvent.type(field, 'git,');
    await expect(removes()).toEqual(['Remove astro', 'Remove cms', 'Remove git']);
    await expect(field).toHaveValue('');
    await userEvent.type(field, '{Backspace}');
    await expect(removes()).toEqual(['Remove astro', 'Remove cms']);
    await userEvent.click(canvas.getByRole('button', { name: 'Remove astro' }));
    await expect(removes()).toEqual(['Remove cms']);
  },
};

/** Removing a chip puts focus back in the text field, so the keyboard user keeps their place. */
export const RemovingAChipFocusesTheField: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Remove astro' }));
    await expect(canvas.getByRole('textbox', { name: 'Tags' })).toHaveFocus();
  },
};

function Repeats() {
  const [values, setValues] = useState(['x', 'x', 'y']);
  return <ChipInput label="Tags" values={values} onValuesChange={setValues} />;
}

/** A stored list may repeat a value; one Remove takes out one chip, not every copy. */
export const DuplicateStoredValuesRemoveOneAtATime: Story = {
  render: () => <Repeats />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getAllByRole('button', { name: 'Remove x' })[0]);
    const names = canvas.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    await expect(names).toEqual(['Remove x', 'Remove y']);
  },
};
