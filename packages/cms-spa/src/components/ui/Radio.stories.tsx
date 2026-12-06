import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';
import { ChoiceRow, Radio, RadioGroup } from './index.js';

const meta = {
  title: 'UI/Radio',
  render: () => (
    <div data-testid="panel" className="flex w-96 flex-col gap-6 p-6 bg-panel">
      <RadioGroup aria-label="Level" defaultValue="look">
        <Radio value="look" label="Can look" />
        <Radio value="act" label="Can act" />
        <Radio value="own" label="Can own" disabled />
      </RadioGroup>
      <RadioGroup aria-label="Format" defaultValue="puck">
        <ChoiceRow value="puck" title="Visual page" meta="Drag-and-drop blocks on a canvas." />
        <ChoiceRow value="mdx" title="Document page (MDX)" meta="Markdown page rendered by the host site." />
      </RadioGroup>
    </div>
  ),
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

/** The chosen row's outline reads at 3:1 on the panel, in both themes. */
export const ChoiceRowSelectedOutlineReads: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = canvas.getByRole('radio', { name: 'Visual page' }).closest('label');
    if (!row) throw new Error('the chosen row has no label');
    const ratio = () => {
      const style = getComputedStyle(row);
      return {
        width: style.outlineWidth,
        reads: contrast(style.outlineColor, getComputedStyle(canvas.getByTestId('panel')).backgroundColor) >= 3,
      };
    };
    await waitFor(async () => {
      await expect(ratio()).toEqual({ width: '2px', reads: true });
    });
    document.documentElement.classList.add('dark');
    await waitFor(async () => {
      await expect(ratio()).toEqual({ width: '2px', reads: true });
    });
  },
};

/** Arrow keys move the choice and skip a disabled radio, as native radios do. */
export const RadiosMoveByArrowKeys: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('radio', { name: 'Can look' }));
    await userEvent.keyboard('{ArrowDown}');
    const act = canvas.getByRole('radio', { name: 'Can act' });
    await expect(act).toBeChecked();
    await expect(act).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(canvas.getByRole('radio', { name: 'Can look' })).toBeChecked();
  },
};
