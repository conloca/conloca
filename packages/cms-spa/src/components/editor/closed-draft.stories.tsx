import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Blocker } from 'react-router-dom';
import { expect, fn, userEvent, within } from 'storybook/test';
import '../../main.css';
import { type ClosedDraft, ClosedPageDraft } from './closed-draft.js';

const REFUSAL = 'Failed to fetch content: Forbidden';
const OFFER = 'Download my version';

const retry = fn();
const stay = fn();
const leave = fn();

const closed: ClosedDraft = { error: new Error(REFUSAL), offered: true, retry, isRetrying: false };
const staying: Blocker = { state: 'unblocked', reset: undefined, proceed: undefined, location: undefined };
const leaving: Blocker = {
  state: 'blocked',
  reset: stay,
  proceed: leave,
  location: { pathname: '/pages', search: '', hash: '', state: null, key: 'pages' },
};

/** What an author sees in place of a page whose reading was refused while it held their unsaved text. */
const meta = {
  component: ClosedPageDraft,
  parameters: { layout: 'fullscreen' },
  args: { closed, blocker: staying, onDownload: fn(), onBack: fn() },
  decorators: [
    (Story) => (
      <div className="h-screen">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ClosedPageDraft>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The page says why it closed and that the text is still there, to download or to have back with Try again. */
export const OffersTheText: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: "This page didn't load" })).toBeVisible();
    await expect(canvas.getByText(REFUSAL)).toBeVisible();
    await expect(canvas.getByText(/^Your unsaved changes are still here/)).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: OFFER }));
    await expect(args.onDownload).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await expect(retry).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Back to pages' }));
    await expect(args.onBack).toHaveBeenCalledTimes(1);
  },
};

/** While the server does not say who is signed in, the page does not mention the text: it may be someone else's. */
export const KeepsTheTextToItself: Story = {
  args: { closed: { ...closed, offered: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(REFUSAL)).toBeVisible();
    await expect(canvas.queryByText(/unsaved changes/)).toBeNull();
    await expect(canvas.queryByRole('button', { name: OFFER })).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeEnabled();
  },
};

/** The page is read again: Try again waits, and the text can still be downloaded. */
export const TryingAgain: Story = {
  args: { closed: { ...closed, isRetrying: true } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Trying again...' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: OFFER })).toBeEnabled();
  },
};

/** Leaving would drop the text, so the page asks first. */
export const AsksToDiscard: Story = {
  args: { blocker: leaving },
  play: async () => {
    const dialog = within(document.body);
    await expect(await dialog.findByText('Discard unsaved changes?')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await expect(stay).toHaveBeenCalledTimes(1);
    await expect(leave).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Discard changes' }));
    await expect(leave).toHaveBeenCalledTimes(1);
  },
};
