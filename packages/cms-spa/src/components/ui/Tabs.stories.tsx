import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { UploadModal } from '../media/UploadModal.js';

function UploadModalStory() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <UploadModal isOpen onClose={() => {}} folder="/" />
    </QueryClientProvider>
  );
}

const meta = { title: 'UI/Tabs', render: () => <UploadModalStory /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** The upload sources are tabs: ArrowRight selects "From URL", which shows its panel and flips `aria-selected`. */
export const UploadModalTabsSwapPanels: Story = {
  play: async () => {
    // The dialog portals out of the canvas.
    const body = within(document.body);
    const list = await body.findByRole('tablist');
    const file = within(list).getByRole('tab', { name: 'Upload file' });
    const url = within(list).getByRole('tab', { name: 'From URL' });
    await expect(file).toHaveAttribute('aria-selected', 'true');
    await expect(body.getByRole('tabpanel')).toHaveTextContent('Drag and drop images here');
    file.focus();
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(url).toHaveAttribute('aria-selected', 'true'));
    await expect(file).toHaveAttribute('aria-selected', 'false');
    // The old panel stays in the tree until Base UI unmounts it.
    await waitFor(() => expect(body.getByRole('tabpanel')).toContainElement(body.getByLabelText('Image URL')));
  },
};
