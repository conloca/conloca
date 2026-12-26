import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { ChipField } from './ChipField.js';

const meta = {
  title: 'Fields/ChipField',
  component: ChipField,
  args: { label: 'Tags', values: ['astro'], onValuesChange: fn() },
  render: function Tags(args) {
    const [values, setValues] = useState(args.values);
    return (
      <div className="w-80 p-6 bg-panel">
        <ChipField {...args} values={values} onValuesChange={setValues} />
      </div>
    );
  },
} satisfies Meta<typeof ChipField>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Whether the browser would ask before this page closes or loads again. */
function asksBeforeLeaving(): boolean {
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  return unload.defaultPrevented;
}

/** A value typed and not added yet is asked about; once it is a chip, the form holds it and the field stops asking. */
export const TypedValueIsAskedAboutUntilAdded: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = canvas.getByRole('textbox', { name: 'Tags' });
    await expect(asksBeforeLeaving()).toBe(false);
    await userEvent.type(field, 'cms');
    await waitFor(() => expect(asksBeforeLeaving()).toBe(true));
    await userEvent.type(field, '{Enter}');
    await expect(canvas.getByRole('button', { name: 'Remove cms' })).toBeVisible();
    await waitFor(() => expect(asksBeforeLeaving()).toBe(false));
  },
};
