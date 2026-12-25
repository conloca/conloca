import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { ChangedElsewhereNotice } from './use-changed-elsewhere.js';

const meta = {
  title: 'Editor/ChangedElsewhereNotice',
  component: ChangedElsewhereNotice,
  args: { what: 'page' },
} satisfies Meta<typeof ChangedElsewhereNotice>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Page: Story = {
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/^This page changed elsewhere\. Saving keeps both/)).toBeVisible();
  },
};

export const Fragment: Story = {
  args: { what: 'fragment' },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText(/^This fragment changed elsewhere\. Saving keeps both/)).toBeVisible();
  },
};
