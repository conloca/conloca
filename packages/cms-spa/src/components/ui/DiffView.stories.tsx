import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';
import { DiffView } from './index.js';

function Review() {
  const [file, setFile] = useState('pricing.vxjson');
  return (
    <div data-testid="page" className="w-[640px] bg-panel p-4">
      <DiffView
        files={[
          { path: 'pricing.vxjson', change: 'modified' },
          { path: 'logo.png', change: 'added' },
        ]}
        selectedFile={file}
        onSelectFile={setFile}
        lines={[
          { left: { kind: 'same', text: '{' }, right: { kind: 'same', text: '{' } },
          {
            left: { kind: 'removed', text: '  "title": "Pricing"' },
            right: { kind: 'added', text: '  "title": "Plans"' },
          },
          { left: { kind: 'blank', text: '' }, right: { kind: 'added', text: '  "draft": true' } },
          { left: { kind: 'same', text: '}' }, right: { kind: 'same', text: '}' } },
        ]}
      />
    </div>
  );
}

const meta = {
  title: 'UI/DiffView',
  render: () => <Review />,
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

/** Each added or removed line carries a "+" or "−" gutter, and its text reads at 4.5:1 on its fill, in both themes. */
export const ChangesReadWithoutColour: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const cells = () => [...canvasElement.querySelectorAll<HTMLElement>('[data-kind="added"], [data-kind="removed"]')];
    await expect(cells()).toHaveLength(3);
    await expect(cells().map((cell) => `${cell.dataset.kind}:${cell.firstElementChild?.textContent}`)).toEqual([
      'removed:−',
      'added:+',
      'added:+',
    ]);
    const readable = () =>
      cells().every((cell) => contrast(getComputedStyle(cell).color, getComputedStyle(cell).backgroundColor) >= 4.5);
    await expect(readable()).toBe(true);
    const colours = () =>
      cells()
        .map((cell) => getComputedStyle(cell).backgroundColor + getComputedStyle(cell).color)
        .join();
    const light = colours();
    document.documentElement.classList.add('dark');
    // Read once every colour transition ends. Two equal reads prove nothing: a busy browser can hold a
    // transition at its start colour across reads. Poll instead of awaiting `finished`: the pointer, left
    // wherever an earlier test put it, can hover a file button mid-fade, and a cut-short fade rejects.
    await waitFor(() => expect(canvasElement.getAnimations({ subtree: true })).toHaveLength(0));
    await expect(colours()).not.toBe(light);
    await expect(readable()).toBe(true);
    await userEvent.click(canvas.getByRole('button', { name: 'logo.png added' }));
    await expect(canvas.getByRole('button', { name: 'logo.png added' })).toHaveAttribute('aria-current', 'true');
  },
};

/** Named columns and per-side line numbers; a blank pad takes no number. */
export const NumberedWithHeaders: Story = {
  render: () => (
    <div className="w-[640px] bg-panel p-4">
      <DiffView
        files={[{ path: 'pricing.vxjson', change: 'modified' }]}
        selectedFile="pricing.vxjson"
        onSelectFile={() => {}}
        headers={{ left: 'Live (main)', right: 'Suggestion' }}
        lineNumbers
        lines={[
          { left: { kind: 'same', text: '{' }, right: { kind: 'same', text: '{' } },
          { left: { kind: 'blank', text: '' }, right: { kind: 'added', text: '  "draft": true' } },
          { left: { kind: 'same', text: '}' }, right: { kind: 'same', text: '}' } },
        ]}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Live (main)')).toBeVisible();
    await expect(canvas.getByText('Suggestion')).toBeVisible();
    const numbers = [...canvasElement.querySelectorAll('[data-slot="diff-line-number"]')].map((n) => n.textContent);
    await expect(numbers).toEqual(['1', '1', '', '2', '2', '3']);
  },
};
