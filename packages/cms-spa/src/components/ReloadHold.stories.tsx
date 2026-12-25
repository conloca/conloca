import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../main.css';
import type { PageMetadata } from '../types.js';
import { PageMetadataDialog } from './dialogs/PageMetadataDialog.js';
import { ReloadHold } from './ReloadHold.js';

const NOTICE = 'The editor will load again once you close this window.';

const page: PageMetadata = {
  title: 'Home',
  pathname: '/',
  description: '',
  customMeta: {},
  publishDate: null,
  unpublishDate: null,
  collection: 'pages',
  type: 'puck',
};

/** The hold beside an open Page settings window, as the editor mounts it. */
function Editor() {
  const [queryClient] = useState(() => new QueryClient());
  const [open, setOpen] = useState(true);
  return (
    <QueryClientProvider client={queryClient}>
      <PageMetadataDialog open={open} onOpenChange={setOpen} page={page} onSave={() => {}} />
      <ReloadHold />
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Editor/ReloadHold',
  component: ReloadHold,
  parameters: { layout: 'fullscreen' },
  render: () => <Editor />,
} satisfies Meta<typeof ReloadHold>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The dev server asks to load the editor again over typed text: the window stays and says what happens on closing it. */
export const TypedTextHoldsTheReload: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole('dialog');
    const description = within(dialog).getByRole('textbox', { name: /^Description/ });
    await userEvent.type(description, 'Everything we bake');

    const waitingFor: Promise<void>[] = [];
    window.dispatchEvent(new CustomEvent('conloca:before-reload', { detail: waitingFor }));
    await expect(waitingFor).toHaveLength(1);
    const notice = await within(dialog).findByText(NOTICE);
    await waitFor(() => expect(notice).toBeVisible());
    // Inside the window's own frame, not cut off below it.
    await expect(notice.getBoundingClientRect().bottom).toBeLessThanOrEqual(dialog.getBoundingClientRect().bottom);
    await expect(description).toHaveValue('Everything we bake');
  },
};
