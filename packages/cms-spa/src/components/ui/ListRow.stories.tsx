import { List, ListRow } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';

function Versions() {
  const [picked, setPicked] = useState('Monday');
  return (
    <div className="w-80 max-h-40 overflow-y-auto bg-panel" data-testid="scroller">
      <List aria-label="Versions">
        {['Monday', 'Tuesday', 'Wednesday', 'Thursday'].map((day) => (
          <ListRow key={day} title={day} meta="Saved by Ada" selected={picked === day} onClick={() => setPicked(day)} />
        ))}
      </List>
    </div>
  );
}

const meta = { title: 'UI/ListRow', render: () => <Versions /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each row is one button holding title, meta and chevron; its focus ring draws inside the scrolling list. */
export const InteractiveRowIsOneControl: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const rows = within(canvas.getByRole('list', { name: 'Versions' })).getAllByRole('listitem');
    await expect(rows).toHaveLength(4);
    await expect(rows.map((row) => within(row).getAllByRole('button').length)).toEqual([1, 1, 1, 1]);
    const tuesday = canvas.getByRole('button', { name: /Tuesday/ });
    await expect(tuesday).toHaveTextContent('Saved by Ada');
    await userEvent.tab();
    await userEvent.tab();
    await expect(tuesday).toHaveFocus();
    const style = getComputedStyle(tuesday);
    await expect(style.outlineStyle).toBe('solid');
    await expect(style.outlineOffset).toBe('-2px');
    const scroller = canvas.getByTestId('scroller').getBoundingClientRect();
    const box = tuesday.getBoundingClientRect();
    await expect(box.left).toBeGreaterThanOrEqual(scroller.left);
    await expect(box.right).toBeLessThanOrEqual(scroller.right);
    await userEvent.keyboard('{Enter}');
    await expect(tuesday).toHaveAttribute('aria-current', 'true');
    await expect(canvas.getByRole('button', { name: /Monday/ })).not.toHaveAttribute('aria-current');
  },
};

/**
 * A hovered row's meta reads at 4.5:1 on `bg-hover` in dark (Recent Activity under the pointer). A `bg-hover` swatch
 * stands in for `:hover`, which a script cannot set.
 */
export const HoveredMetaReadsInDark: Story = {
  render: () => (
    <div className="w-80 bg-panel">
      <span data-testid="hover" className="block h-2 bg-hover" />
      <Versions />
    </div>
  ),
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.add('dark');
    return () => root.classList.toggle('dark', wasDark);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const saved = canvas.getAllByText('Saved by Ada')[0];
    const hover = getComputedStyle(canvas.getByTestId('hover')).backgroundColor;
    await expect(contrast(getComputedStyle(saved).color, hover)).toBeGreaterThanOrEqual(4.5);
  },
};
