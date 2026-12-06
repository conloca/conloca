import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import { box, expectSameGeometry, type Geometry, layoutViewport } from '../../../.storybook/layout-shift.js';
import '../../main.css';
import { UploadModal } from './UploadModal.js';

/** The upload dialog, open on its first tab; nothing is uploaded. */
function UploadStory() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={queryClient}>
      <UploadModal isOpen onClose={() => {}} folder="/" />
    </QueryClientProvider>
  );
}

const meta = { title: 'Media/UploadModal', render: () => <UploadStory /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const page = within(document.body);

/** The dialog's top edge and its tabs, which the pointer is on when it switches tab. */
function tabsGeometry(): Geometry {
  return {
    dialog: box(page.getByRole('dialog', { name: 'Upload Assets' }), ['x', 'y', 'width']),
    'upload file': box(page.getByRole('tab', { name: 'Upload file' })),
    'from url': box(page.getByRole('tab', { name: 'From URL' })),
  };
}

/** Switching to "From URL" and back leaves the dialog's top and its tabs where they were. */
const tabsHoldStill: Story = {
  play: async () => {
    await page.findByRole('dialog', { name: 'Upload Assets' });
    await document.fonts.ready;
    const first = tabsGeometry();
    await userEvent.click(page.getByRole('tab', { name: 'From URL' }));
    await expect(await page.findByLabelText('Image URL')).toBeVisible();
    await expectSameGeometry(tabsGeometry(), first);
    await userEvent.click(page.getByRole('tab', { name: 'Upload file' }));
    await expect(await page.findByText(/Drag and drop images here/)).toBeVisible();
    await expectSameGeometry(tabsGeometry(), first);
  },
};

export const TabsHoldStill390: Story = { ...tabsHoldStill, ...layoutViewport('phone390') };

export const TabsHoldStill1280: Story = { ...tabsHoldStill, ...layoutViewport('desktop1280') };
