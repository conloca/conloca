import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { focusSettled } from '../../../.storybook/focus.js';
import { smallViewport } from '../../../.storybook/reachable.js';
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
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Page settings
      </button>
      <PageMetadataDialog open={open} onOpenChange={setOpen} page={page} onSave={() => {}} />
    </>
  );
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

/** The question before Back, or closing a window, drops the text typed in it, over that window. */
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

const body = within(document.body);
const findDescription = () => body.findByRole('textbox', { name: /^Description/ });
const findQuestion = () => body.findByRole('dialog', { name: 'Leave without saving?' });
const gone = (element: HTMLElement) => waitFor(() => expect(element).not.toBeInTheDocument());

/** Escape, a click beside the window and its X, by the real keyboard and mouse, on a phone where its fields scroll. */
export const ClosingAsksOverTheWindow: Story = {
  ...smallViewport('phone320'),
  // The browser runner that sends real input is not in the static catalog build.
  tags: ['!dev', '!autodocs'],
  play: async () => {
    const { userEvent: real } = await import('vitest/browser');
    const clickBeside = () => {
      const backdrop = document.querySelector('[data-slot="dialog-backdrop"]');
      if (!backdrop) throw new Error('the window has no backdrop');
      return real.click(backdrop, { position: { x: 4, y: 4 } });
    };
    const pressX = () => real.click(body.getByRole('button', { name: 'Close' }));
    const pressEscape = () => real.keyboard('{Escape}');
    const typed = 'Everything we bake';
    const description = await findDescription();
    await focusSettled();
    await real.click(description);
    await real.keyboard(typed);
    let scroller = description.parentElement;
    while (scroller && getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement;
    if (!scroller) throw new Error('the fields do not scroll');
    scroller.scrollTop = scroller.scrollHeight;
    const { scrollTop } = scroller;
    await expect(scrollTop).toBeGreaterThan(0);

    const keep = () => real.click(body.getByRole('button', { name: 'Keep editing' }));
    const answers = [
      [pressEscape, keep],
      [clickBeside, keep],
      [pressX, keep],
      // Escape answers the question alone.
      [pressEscape, pressEscape],
    ] as const;
    for (const [close, stay] of answers) {
      // oxlint-disable no-await-in-loop -- each answer starts from the window the last one left.
      await close();
      const question = await findQuestion();
      await waitFor(() => expect(within(question).getByRole('button', { name: 'Keep editing' })).toHaveFocus());
      await stay();
      await gone(question);
      await expect(await focusSettled()).toBe(description);
      await expect(description).toHaveValue(typed);
      await expect(scroller.scrollTop).toBe(scrollTop);
      // oxlint-enable no-await-in-loop
    }

    const opener = body.getByRole('button', { name: 'Page settings', hidden: true });
    /** Opened again by its button, the window holds nothing of what was left. */
    const reopen = async () => {
      await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
      await real.click(opener);
      const reopened = await findDescription();
      await focusSettled();
      await expect(reopened).toHaveValue('');
      await real.click(reopened);
      return reopened;
    };
    const leave = () => real.click(body.getByRole('button', { name: 'Leave' }));
    await pressEscape();
    await findQuestion();
    await leave();
    await gone(description);

    const left = await reopen();
    await real.keyboard(typed);
    await clickBeside();
    await findQuestion();
    await leave();
    await gone(left);
    await waitFor(() => expect(opener).toHaveFocus());

    const emptied = await reopen();
    await real.keyboard('ab{Backspace}{Backspace}{Escape}');
    await gone(emptied);
    await waitFor(() => expect(opener).toHaveFocus());
    await expect(body.queryByRole('dialog')).toBeNull();
  },
};

/** Escape while an input method composes ends the composition; the next one asks. */
export const EscapeEndsACompositionOnly: Story = {
  tags: ['!dev', '!autodocs'],
  play: async () => {
    const { userEvent: real } = await import('vitest/browser');
    const description = await findDescription();
    await focusSettled();
    await real.click(description);
    await real.keyboard('nihon');
    // The runner has no input method: its composition is announced as the browser does, around the real key.
    description.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await real.keyboard('{Escape}');
    description.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await focusSettled();
    await expect(body.queryByRole('dialog', { name: 'Leave without saving?' })).toBeNull();
    await expect(description).toBeVisible();
    await expect(description).toHaveValue('nihon');

    await real.keyboard('{Escape}');
    await real.click(within(await findQuestion()).getByRole('button', { name: 'Keep editing' }));
    await expect(description).toHaveValue('nihon');
  },
};
