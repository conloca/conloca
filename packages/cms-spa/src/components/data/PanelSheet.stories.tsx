import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';
import { expect, waitFor, within } from 'storybook/test';
import '../../main.css';
import { PanelSheet } from './PanelSheet.js';

/** The Data page's sheet on the right, open on one entry (`?entry=anna`). */
const meta = {
  component: PanelSheet,
  args: {
    label: 'Edit Authors: Anna',
    eyebrow: 'Authors',
    title: 'Anna',
    actions: null,
    children: <p>Anna's form</p>,
  },
  decorators: [
    (Story) => (
      <MemoryRouter initialEntries={['/data?entry=anna']}>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof PanelSheet>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The sheet is named after its entry, puts the focus on its title as it opens, and has Close. */
export const OpenOnAnEntry: Story = {
  play: async ({ canvasElement }) => {
    const sheet = await within(canvasElement.ownerDocument.body).findByTestId('edit-data-dialog');
    await expect(sheet).toHaveAccessibleName('Edit Authors: Anna');
    await expect(within(sheet).getByText('Authors')).toBeVisible();
    await waitFor(() => expect(within(sheet).getByRole('heading', { name: 'Anna' })).toHaveFocus());
    await expect(within(sheet).getByText("Anna's form")).toBeVisible();
    await expect(within(sheet).getByRole('button', { name: 'Close' })).toBeVisible();
  },
};
