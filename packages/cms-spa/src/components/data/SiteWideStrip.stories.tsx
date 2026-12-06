import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router-dom';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { SiteWideStrip } from './SiteWideStrip.js';

/** The Data page's Site-wide strip: one collection set up, one not yet. */
const meta = {
  component: SiteWideStrip,
  args: {
    canSetUp: true,
    items: [
      { label: 'Site settings', isSetUp: true, id: 'data-collection-siteSettings', to: '/data/siteSettings' },
      { label: 'Footer', isSetUp: false, id: 'data-collection-footer', to: '/data/footer?new=footer' },
    ],
  },
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof SiteWideStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A set-up collection links to its entry; one not set up yet says so and offers Set up. */
export const SetUpAndNotYet: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Site-wide' })).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Site settings' })).toHaveAttribute('href', '/data/siteSettings');
    await expect(canvas.getByText(/^Not set up yet/)).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Set up Footer' })).toHaveAttribute(
      'href',
      '/data/footer?new=footer',
    );
  },
};

/** Without the right to set one up, an empty collection only says it is not set up yet. */
export const WithoutSetUp: Story = {
  args: { canSetUp: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Not set up yet')).toBeVisible();
    await expect(canvas.queryByRole('link', { name: 'Set up Footer' })).toBeNull();
  },
};
