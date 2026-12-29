import { ContentAPIClient, setContentAPIClient, videoRefusal } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { box, expectSameGeometry, type Geometry, layoutViewport } from '../../../.storybook/layout-shift.js';
import '../../main.css';
import { UploadModal } from './UploadModal.js';

const answerUpload = fn(async () => Response.json({}, { status: 201 }));

/** The upload dialog, open on its first tab, over a server that answers with `answerUpload`. */
function UploadStory() {
  const [queryClient] = useState(() => {
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(answerUpload, { preconnect: fetch.preconnect }) }));
    return new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  const [open, setOpen] = useState(true);
  return (
    <QueryClientProvider client={queryClient}>
      <UploadModal isOpen={open} onClose={() => setOpen(false)} folder="/" />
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

/**
 * Files that fail stay listed by name until the window is closed. Escape waits for the uploads and then closes it, and
 * a long list scrolls inside the window instead of pushing its buttons off the screen.
 */
const failuresStay: Story = {
  play: async () => {
    const held = Promise.withResolvers<Response>();
    answerUpload.mockImplementationOnce(() => held.promise);
    const dialog = await page.findByRole('dialog', { name: 'Upload Assets' });
    const input = dialog.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('no file input');
    const videos = Array.from({ length: 12 }, (_, index) => `holiday-on-the-coast-with-a-very-long-name-${index}.mov`);
    await userEvent.upload(
      input,
      [new File(['GIF89a'], 'dot.gif', { type: 'image/gif' }), ...videos.map((name) => new File(['x'], name))],
      { applyAccept: false },
    );

    await page.findByText('Uploading 13 files...');
    await userEvent.keyboard('{Escape}');
    await expect(page.getByRole('button', { name: 'Close' })).toBeDisabled();
    held.resolve(Response.json({}, { status: 201 }));
    await page.findByText('Upload complete: 1/13 succeeded');

    await expect(page.getAllByRole('listitem').map((line) => line.textContent)).toEqual(videos.map(videoRefusal));
    // Past the moment after which a finished upload closes by itself.
    await new Promise((resolve) => setTimeout(resolve, 2300));
    const cancel = page.getByRole('button', { name: 'Cancel' }).getBoundingClientRect();
    await expect(cancel.bottom).toBeLessThanOrEqual(window.innerHeight);
    await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  },
};

export const FailuresStay390: Story = { ...failuresStay, ...layoutViewport('phone390') };

export const FailuresStay1280: Story = { ...failuresStay, ...layoutViewport('desktop1280') };
