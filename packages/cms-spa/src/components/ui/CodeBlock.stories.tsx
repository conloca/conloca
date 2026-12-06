import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { CodeBlock, InlineCode } from './index.js';

const LONG =
  'TypeError: Cannot read properties of undefined (reading "frontmatter") at renderPage (src/pages/[...slug].astro:12:7)';

const meta = {
  title: 'UI/CodeBlock',
  render: () => (
    <div className="flex w-80 flex-col gap-3 p-6 bg-panel text-sm">
      <CodeBlock>{LONG}</CodeBlock>
      <p>
        Set <InlineCode>schemasPath</InlineCode> in astro.config.mjs.
      </p>
    </div>
  ),
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** A long line scrolls sideways inside the block instead of wrapping or widening the page. */
export const LongLinesScroll: Story = {
  play: async ({ canvasElement }) => {
    const block = within(canvasElement).getByText(LONG);
    await expect(block.tagName).toBe('PRE');
    await expect(getComputedStyle(block).overflowX).toBe('auto');
    await expect(block.scrollWidth).toBeGreaterThan(block.clientWidth);
    await expect(within(canvasElement).getByText('schemasPath').tagName).toBe('CODE');
  },
};
