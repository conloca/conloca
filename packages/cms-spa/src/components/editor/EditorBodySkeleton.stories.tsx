import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { EditorBodySkeleton } from './EditorBodySkeleton.js';

/**
 * An editor while its document loads: the header row and canvas it is about to show, announced once. Each editor's
 * `MatchesTheLoadedHeader*` stories compare this header row with the real one.
 */

const meta = {
  component: EditorBodySkeleton,
  parameters: { layout: 'fullscreen' },
  // The MDX header reads the route and the sites config, so its stories are the page editor's.
  args: { label: 'Loading page', header: 'fragment' },
  render: (args) => (
    <div className="h-[600px]">
      <EditorBodySkeleton {...args} />
    </div>
  ),
} satisfies Meta<typeof EditorBodySkeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One status region names the wait; the shapes sit in the busy container, hidden from assistive tech. */
export const AnnouncedOnce: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('status')).toEqual([canvas.getByText('Loading page')]);
    await expect(canvasElement.querySelector('[aria-busy="true"] [data-slot="skeleton"]')).toBeVisible();
  },
};

/** Embedded Puck pages have their header in the shell's toolbar, so the skeleton has no header row either. */
export const NoHeaderRow: Story = {
  args: { header: 'none' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByTestId('editor-skeleton-header')).toBeNull();
  },
};
