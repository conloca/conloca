import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent } from 'storybook/test';
import '../../main.css';
import { Spinner } from './index.js';

const meta = {
  title: 'UI/Spinner',
  component: Spinner,
} satisfies Meta<typeof Spinner>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AnnouncedAsLoading: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading…');
  },
};

export const Small: Story = { args: { size: 'sm' } };

export const Decorative: Story = {
  args: { decorative: true },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole('status')).toBeNull();
  },
};

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The status region holds both its "Loading…" text and the icon. */
export const IconSitsInsideItsStatus: Story = {
  play: async ({ canvas }) => {
    const status = canvas.getByRole('status');
    await expect(status).toHaveTextContent('Loading…');
    await expect(status.querySelector('[data-slot="spinner"]')).not.toBeNull();
  },
};

/** A button that mounts a spinner when clicked, so play times the delay from the spinner's own mount. */
function StartWait() {
  const [waiting, setWaiting] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setWaiting(true)}>
        Start
      </button>
      {waiting && <Spinner decorative />}
    </>
  );
}

/** The icon stays invisible for the first 300 ms of a wait, then shows. */
export const HiddenBeforeTheDelay: Story = {
  render: () => <StartWait />,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Start' }));
    const icon = canvasElement.querySelector<SVGElement>('[data-slot="spinner"]');
    if (!icon) throw new Error('No spinner.');
    await after(200);
    await expect(getComputedStyle(icon).opacity).toBe('0');
    await after(300);
    await expect(getComputedStyle(icon).opacity).toBe('1');
  },
};

/** A caller's `mx-auto` centres the spinner in a wide box, as list loaders use it. */
export const MxAutoCentresTheSpinner: Story = {
  render: () => (
    <div data-testid="box" className="w-80">
      <Spinner decorative className="h-8 w-8 mx-auto" />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const box = canvasElement.querySelector('[data-testid="box"]')?.getBoundingClientRect();
    const icon = canvasElement.querySelector('[data-slot="spinner"]')?.getBoundingClientRect();
    if (!box || !icon) throw new Error('No box or spinner.');
    await expect(Math.round(icon.left - box.left)).toBe(Math.round(box.right - icon.right));
    await expect(Math.round(icon.width)).toBe(32);
  },
};

/** A caller's margin class pushes the next item away from the spinner's box. */
export const MarginClassSpacesTheSpinner: Story = {
  render: () => (
    <div className="flex items-center">
      <Spinner className="h-6 w-6 mr-3" />
      <span data-testid="label">Loading</span>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const icon = canvasElement.querySelector('[data-slot="spinner"]')?.getBoundingClientRect();
    const label = canvasElement.querySelector('[data-testid="label"]')?.getBoundingClientRect();
    if (!icon || !label) throw new Error('No label or spinner.');
    await expect(Math.round(label.left - icon.right)).toBe(12);
  },
};
