import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { Checkbox } from './index.js';

const meta = {
  title: 'UI/Checkbox',
  render: () => (
    <div className="flex flex-col gap-3 p-6 bg-panel">
      <Checkbox label="Email me when someone comments" />
      <Checkbox label="Locked" disabled defaultChecked />
    </div>
  ),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** A click on the label text toggles the box, not only a click on the box. */
export const WholeRowToggles: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = canvas.getByRole('checkbox', { name: 'Email me when someone comments' });
    await userEvent.click(canvas.getByText('Email me when someone comments'));
    await expect(box).toBeChecked();
    await userEvent.click(canvas.getByText('Email me when someone comments'));
    await expect(box).not.toBeChecked();
  },
};

/** Tab lands on the box and draws the focus role, not the browser's blue. */
export const TabShowsTheFocusRole: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    const box = within(canvasElement).getByRole('checkbox', { name: 'Email me when someone comments' });
    await expect(box).toHaveFocus();
    const probe = document.createElement('div');
    probe.style.color = 'var(--conloca-ds-role-focus)';
    document.body.appendChild(probe);
    const focus = getComputedStyle(probe).color;
    probe.remove();
    await waitFor(async () => {
      const style = getComputedStyle(box);
      await expect({ width: style.outlineWidth, colour: style.outlineColor }).toEqual({ width: '2px', colour: focus });
    });
  },
};
