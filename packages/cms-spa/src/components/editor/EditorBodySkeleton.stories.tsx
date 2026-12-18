import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { configureUI, getUIConfig } from '../../ui-config.js';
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

/** Adjacent controls should not read as one solid bar while the editor opens. */
async function expectSeparateControls(row: HTMLElement) {
  const boxes = [...row.querySelectorAll('[data-slot="skeleton"]')]
    .map((shape) => shape.getBoundingClientRect())
    .filter((box) => box.width > 0);
  await expect(boxes.length).toBeGreaterThan(1);
  const touching = boxes.filter((box, index) => {
    const next = boxes[index + 1];
    return next && next.top < box.bottom && next.left <= box.right;
  });
  await expect(touching).toEqual([]);
}

export const PuckHeader: Story = {
  args: { header: 'puck' },
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
  play: async ({ canvasElement }) => {
    await expectSeparateControls(within(canvasElement).getByTestId('editor-skeleton-header'));
  },
};

export const EmbeddedFormattingTools: Story = {
  args: { header: 'mdx' },
  beforeEach: () => {
    const previous = getUIConfig();
    configureUI({ ...previous, embeddedChrome: true });
    return () => configureUI(previous);
  },
  play: async ({ canvasElement }) => {
    await expectSeparateControls(within(canvasElement).getByTestId('editor-skeleton-tools'));
  },
};

/** Embedded Puck pages have their header in the shell's toolbar, so the skeleton has no header row either. */
export const NoHeaderRow: Story = {
  args: { header: 'none' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByTestId('editor-skeleton-header')).toBeNull();
    await expectSeparateControls(within(canvasElement).getByTestId('editor-skeleton-canvas-controls'));
  },
};
