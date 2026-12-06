import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { HintForm } from '../forms/HintForm.js';

/** A page-settings form with one `switch` hint, its value held in state. */
function DraftForm() {
  const [values, setValues] = useState<ComponentProps<typeof HintForm>['values']>({});
  return (
    <div className="w-80 p-6 bg-panel">
      <HintForm hints={{ draft: { control: 'switch', label: 'Draft' } }} values={values} onChange={setValues} />
    </div>
  );
}

const meta = { title: 'UI/Switch', render: () => <DraftForm /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** HintForm's switch hint is a real switch: role `switch`, and click and Space flip `aria-checked`. */
export const HintFormSwitchHasSwitchRole: Story = {
  play: async ({ canvasElement }) => {
    const toggle = within(canvasElement).getByRole('switch', { name: 'Draft' });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await userEvent.keyboard(' ');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
  },
};
