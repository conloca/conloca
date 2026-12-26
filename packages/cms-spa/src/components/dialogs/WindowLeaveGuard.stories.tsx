import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import type { PageMetadata } from '../../types.js';
import { PageMetadataDialog } from './PageMetadataDialog.js';
import { WindowLeaveGuard } from './WindowLeaveGuard.js';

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

function EditorWithSettings() {
  const [open, setOpen] = useState(true);
  return <PageMetadataDialog open={open} onOpenChange={setOpen} page={page} onSave={() => {}} />;
}

/** The list, then the editor with Page settings open over it, so Back goes to the list. */
const openRouter = () =>
  createMemoryRouter(
    [
      {
        element: <WindowLeaveGuard />,
        children: [
          { path: '/pages', element: <h1>All pages</h1> },
          { path: '/pages/home', element: <EditorWithSettings /> },
        ],
      },
    ],
    { initialEntries: ['/pages', '/pages/home'] },
  );

let router: ReturnType<typeof openRouter>;

/** The question before Back drops the text typed in a window, over that window. */
const meta = {
  title: 'Editor/WindowLeaveGuard',
  component: WindowLeaveGuard,
  parameters: { layout: 'fullscreen' },
  render: () => <RouterProvider router={router} />,
  beforeEach: () => {
    router = openRouter();
  },
} satisfies Meta<typeof WindowLeaveGuard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const BackAsksOverTheWindow: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const typed = 'Everything we bake';
    const description = await body.findByRole('textbox', { name: /^Description/ });
    await userEvent.type(description, typed);

    const askOnBack = async () => {
      void router.navigate(-1);
      const question = await body.findByRole('dialog', { name: 'Leave without saving?' });
      const keep = within(question).getByRole('button', { name: 'Keep editing' });
      await waitFor(() => expect(keep).toHaveFocus());
      // On top of the window, where it can be pressed.
      const { x, y, width, height } = keep.getBoundingClientRect();
      await expect(document.elementFromPoint(x + width / 2, y + height / 2)).toBe(keep);
      return question;
    };
    const stays = async (question: HTMLElement) => {
      await waitFor(() => expect(question).not.toBeInTheDocument());
      await expect(description).toBeVisible();
      await expect(description).toHaveValue(typed);
    };

    const pressed = await askOnBack();
    await userEvent.click(within(pressed).getByRole('button', { name: 'Keep editing' }));
    await stays(pressed);

    // Escape answers the question alone; the window under it stays open.
    const escaped = await askOnBack();
    await userEvent.keyboard('{Escape}');
    await stays(escaped);

    await userEvent.click(within(await askOnBack()).getByRole('button', { name: 'Leave' }));
    await body.findByRole('heading', { name: 'All pages' });
  },
};
