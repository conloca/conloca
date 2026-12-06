import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, fn, within } from 'storybook/test';
import '../../main.css';
import { AssetCard } from './AssetCard.js';

/** A card in the media library grid; selection is drawn as a primary border. */
const meta = {
  component: AssetCard,
  args: {
    asset: {
      filename: 'hero.png',
      originalName: 'hero.png',
      mimeType: 'image/png',
      size: 3,
      uploadedAt: '2026-01-01T00:00:00.000Z',
      folder: 'uploads',
    },
    isSelected: true,
    onClick: fn(),
  },
  decorators: [
    (Story) => (
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <div style={{ width: 200, padding: 16 }}>
          <Story />
        </div>
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof AssetCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Hovering a selected card keeps its focus-colour outline, so the selection stays visible under the pointer. */
export const SelectedKeepsItsBorderOnHover: Story = {
  tags: ['!dev', '!autodocs'],
  play: async ({ canvasElement }) => {
    const card = within(canvasElement).getByRole('button', { name: 'hero.png' });
    await expect(within(canvasElement).getByRole('checkbox', { name: 'Select hero.png' })).toBeChecked();
    const frame = card.querySelector<HTMLElement>('[data-slot="asset-tile-frame"]');
    if (!frame) throw new Error('no tile frame');
    const resting = getComputedStyle(frame).outlineColor;
    await expect(getComputedStyle(frame).outlineWidth).toBe('2px');
    // Dynamic: `vitest/browser` exists only in the browser test runner, not in a plain Storybook build.
    const { userEvent: real } = await import('vitest/browser');
    await real.hover(card);
    await expect(card.matches(':hover')).toBe(true);
    await expect(getComputedStyle(frame).outlineColor).toBe(resting);
    await real.unhover(card, { position: { x: 0, y: 0 } });
  },
};
