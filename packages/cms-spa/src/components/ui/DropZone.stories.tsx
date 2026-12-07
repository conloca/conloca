import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import '../../main.css';
import { contrast, over } from '../editor/wcag-contrast.js';
import { DropZone, Progress } from './index.js';

function Upload() {
  const [names, setNames] = useState<string[]>([]);
  return (
    <div className="flex w-96 flex-col gap-3 bg-panel p-4">
      <DropZone onFiles={(files) => setNames(files.map((file) => file.name))} accept="image/*">
        <p className="text-sm text-muted">Drag and drop images here, or click to browse</p>
      </DropZone>
      <Progress label="Upload progress" value={names.length} max={4} />
      <p data-testid="names">{names.join(', ')}</p>
    </div>
  );
}

const meta = { title: 'UI/DropZone', render: () => <Upload /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** Dragging over tints the zone; dropped files reach `onFiles`, and the bar announces its value. */
export const DragOverTintsAndProgressAnnounces: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const zone = canvasElement.querySelector<HTMLElement>('[data-slot="drop-zone"]');
    if (!zone) throw new Error('no drop zone');
    await expect(zone).toHaveClass('outline-dashed');
    await expect(zone).not.toHaveClass('bg-tint');
    const bar = canvas.getByRole('progressbar', { name: 'Upload progress' });
    await expect(bar).toHaveAttribute('aria-valuenow', '0');
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['png'], 'hero.png', { type: 'image/png' }));
    // Real DragEvents: Chromium hands their DataTransfer, files included, to the handlers.
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    await waitFor(() => expect(zone).toHaveClass('bg-tint'));
    await expect(zone).not.toHaveClass('outline-dashed');
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    await waitFor(() => expect(zone).not.toHaveClass('bg-tint'));
    await waitFor(() => expect(canvas.getByTestId('names')).toHaveTextContent('hero.png'));
    await expect(bar).toHaveAttribute('aria-valuenow', '1');
    await expect(bar).toHaveAttribute('aria-valuemax', '4');
  },
};

/** While a drag is over it, the zone's muted help text still reads at 4.5:1 on the tint, in dark, in a dialog. */
export const DragOverTextReadsInDark: Story = {
  render: () => (
    <div className="w-96 bg-overlay p-4">
      <DropZone onFiles={() => {}}>
        <p className="text-sm text-muted">Drag and drop images here, or click to browse</p>
      </DropZone>
    </div>
  ),
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.add('dark');
    return () => root.classList.toggle('dark', wasDark);
  },
  play: async ({ canvasElement }) => {
    const zone = canvasElement.querySelector<HTMLElement>('[data-slot="drop-zone"]');
    const panel = zone?.parentElement;
    if (!zone || !panel) throw new Error('no drop zone');
    zone.dispatchEvent(
      new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }),
    );
    await waitFor(() => expect(zone).toHaveClass('bg-tint'));
    // The tint fades in; measure the colour it settles on. Polled: a fade cut short rejects `finished`.
    await waitFor(() => expect(zone.getAnimations()).toHaveLength(0));
    const fill = over(getComputedStyle(zone).backgroundColor, getComputedStyle(panel).backgroundColor);
    const text = within(zone).getByText(/Drag and drop/);
    await expect(contrast(getComputedStyle(text).color, fill)).toBeGreaterThanOrEqual(4.5);
  },
};
