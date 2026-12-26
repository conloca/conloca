import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../main.css';
import type { PageMetadata } from '../types.js';
import { useUnsavedWork } from '../unsaved-work.js';
import { PageMetadataDialog } from './dialogs/PageMetadataDialog.js';
import { ReloadHold } from './ReloadHold.js';
import { Toaster } from './toast.js';

const NOTICE = 'The editor will load again once your changes are saved or discarded.';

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

/** The hold beside an editor with unsaved text and no window open. */
function UnsavedPage() {
  const [queryClient] = useState(() => new QueryClient());
  const [unsaved, setUnsaved] = useState(true);
  useUnsavedWork(unsaved);
  return (
    <QueryClientProvider client={queryClient}>
      <button type="button" onClick={() => setUnsaved(false)}>
        Save
      </button>
      <Toaster />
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
    const reload = within(dialog).getByRole('button', { name: 'Reload now' });
    const frame = dialog.getBoundingClientRect();
    const shown = [notice, reload].map((element) => element.getBoundingClientRect());
    await expect(Math.max(...shown.map(({ bottom }) => bottom))).toBeLessThanOrEqual(frame.bottom);
    await expect(Math.max(...shown.map(({ right }) => right))).toBeLessThanOrEqual(frame.right);
    await expect(description).toHaveValue('Everything we bake');
  },
};

/** With no window open the toast says it, stays until the text is saved, and offers the reload. */
export const UnsavedTextHoldsTheReload: Story = {
  render: () => <UnsavedPage />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const waitingFor: Promise<void>[] = [];
    window.dispatchEvent(new CustomEvent('conloca:before-reload', { detail: waitingFor }));
    await expect(waitingFor).toHaveLength(1);
    const notice = await body.findByText(NOTICE);
    await waitFor(() => expect(notice).toBeVisible());
    await expect(body.getByRole('button', { name: 'Reload now' })).toBeVisible();

    await userEvent.click(body.getByRole('button', { name: 'Save' }));
    await Promise.all(waitingFor);
    await waitFor(() => expect(body.queryByText(NOTICE)).not.toBeInTheDocument());
  },
};
