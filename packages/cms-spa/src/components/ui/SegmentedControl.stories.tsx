import { ConlocaSegmentedControl } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';

/** The members filter as the editor draws it: an `sm` segmented control on the panel. */
function Filter() {
  const [value, setValue] = useState('current');
  return (
    <div className="p-6 bg-panel">
      <ConlocaSegmentedControl
        size="sm"
        aria-label="Show members"
        value={value}
        onValueChange={setValue}
        options={[
          { label: 'Current', value: 'current' },
          { label: 'Removed (2)', value: 'removed' },
        ]}
      />
    </div>
  );
}

const meta = {
  title: 'UI/SegmentedControl',
  render: () => <Filter />,
  // The theme lives on <html>, shared with every story in the preview; it goes back as it was.
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.remove('dark');
    return () => root.classList.toggle('dark', wasDark);
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Options are pressed toggles; the selected one reads on the indicator, the other on the track, in both themes. */
export const SmallOptionsReadInBothThemes: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const group = canvas.getByRole('group', { name: 'Show members' });
    const current = canvas.getByRole('button', { name: 'Current' });
    const removed = canvas.getByRole('button', { name: 'Removed (2)' });
    await expect(current).toHaveAttribute('aria-pressed', 'true');
    await expect(removed).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(removed);
    await expect(removed).toHaveAttribute('aria-pressed', 'true');
    await expect(current).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(current);

    const indicator = group.querySelector('[data-slot="conloca-segmented-control-indicator"]');
    if (!indicator) throw new Error('no indicator');
    const ratios = () => ({
      selected: contrast(getComputedStyle(current).color, getComputedStyle(indicator).backgroundColor) >= 4.5,
      unselected: contrast(getComputedStyle(removed).color, getComputedStyle(group).backgroundColor) >= 4.5,
    });
    const all = { selected: true, unselected: true };
    // The indicator and colours transition; wait for them to settle.
    await waitFor(async () => {
      await expect(ratios()).toEqual(all);
    });
    document.documentElement.classList.add('dark');
    await waitFor(async () => {
      await expect(ratios()).toEqual(all);
    });
  },
};
