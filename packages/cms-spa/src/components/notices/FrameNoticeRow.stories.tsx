import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { clash, config, data, fakeTools, PAGE, setUp, WithQueries } from '../../../test/draft-page-stories.js';
import '../../main.css';
import { EditorNoticeStrip } from '../conflicts/EditorNoticeStrip.js';
import { FrameNoticeRow } from './FrameNoticeRow.js';
import { type FrameNotice, frameNotices } from './frame-notices.js';

/** The editor frame's notices: pinned items each on a line, the rest behind "{n} more", clashes behind Review. */
const meta = {
  component: FrameNoticeRow,
  args: { pinned: [], first: null, more: [] },
} satisfies Meta<typeof FrameNoticeRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Popovers and dialogs render outside the story's canvas. */
const page = () => within(document.body);

const openReview = async (canvasElement: HTMLElement) =>
  userEvent.click(await within(canvasElement).findByRole('button', { name: 'Review' }));

export const ConflictReviewComparesSideBySide: Story = {
  render: () => (
    <WithQueries>
      <EditorNoticeStrip page={PAGE} data={data} config={config} />
    </WithQueries>
  ),
  beforeEach: setUp(fakeTools([[clash()]])),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('1 field needs a decision')).toBeVisible();
    await openReview(canvasElement);
    const yours = await page().findByRole('radio', { name: 'Yours' });
    const github = page().getByRole('radio', { name: 'GitHub' });
    await expect(yours.getBoundingClientRect().top).toBe(github.getBoundingClientRect().top);
    await expect(yours.getBoundingClientRect().left).toBeLessThan(github.getBoundingClientRect().left);
  },
};

const restoreSpy = fn();
const bodyRestore = fn();

const overwrite = (id: string, run: () => void = fn(), dismiss: () => void = fn()): FrameNotice => ({
  id,
  kind: 'overwrite',
  tone: 'warning',
  text: `Maria changed ${id}`,
  action: { label: 'Restore', run },
  dismiss,
});

/** A teammate replaced this person's value; they can put theirs back or dismiss the notice. */
export const OverwriteRestore: Story = {
  render: () => <FrameNoticeRow {...frameNotices([overwrite('Hero title', restoreSpy)])} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Maria changed Hero title');
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Restore' })).toHaveFocus();
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Dismiss' })).toHaveFocus();
    await userEvent.click(canvas.getByRole('button', { name: 'Restore' }));
    await expect(restoreSpy).toHaveBeenCalled();
  },
};

/** Several overwrites are one line; Review lists each with its own Restore. */
export const SeveralOverwritesOneLine: Story = {
  render: () => <FrameNoticeRow {...frameNotices([overwrite('Hero title'), overwrite('Body', bodyRestore)])} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('2 fields changed by teammates');
    await expect(canvas.queryByText('Maria changed Body')).toBeNull();
    await openReview(canvasElement);
    const body = (await page().findByText('Maria changed Body')).closest('[data-notice]');
    if (!(body instanceof HTMLElement)) throw new Error('the Body overwrite is not in the Review popover');
    await userEvent.click(within(body).getByRole('button', { name: 'Restore' }));
    await expect(bodyRestore).toHaveBeenCalled();
  },
};

/** Two overwrites, each removed from the row when restored. */
function TwoOverwrites() {
  const [open, setOpen] = useState(['Hero title', 'Body']);
  const settle = (id: string) => () => setOpen((ids) => ids.filter((other) => other !== id));
  return <FrameNoticeRow {...frameNotices(open.map((id) => overwrite(id, settle(id), settle(id))))} />;
}

/** Restoring one of two keeps Review open on the one left, so the next can be restored at once. */
export const OverwriteReviewStaysOpenAtOne: Story = {
  render: () => <TwoOverwrites />,
  play: async ({ canvasElement }) => {
    await openReview(canvasElement);
    const popover = await page().findByRole('dialog', { name: '2 fields changed by teammates' });
    const body = within(popover).getByText('Maria changed Body').closest('[data-notice]');
    if (!(body instanceof HTMLElement)) throw new Error('the Body overwrite is not in the Review popover');
    await userEvent.click(within(body).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(within(popover).queryByText('Maria changed Body')).toBeNull());
    await expect(popover).toBeVisible();
    await expect(within(popover).getByText('Maria changed Hero title')).toBeVisible();
    await expect(popover.contains(document.activeElement)).toBe(true);
  },
};

/** Held and unsaved stay on their own lines; only the unpinned rest folds into "n more". */
export const PinnedNeverFold: Story = {
  render: () => (
    <FrameNoticeRow
      {...frameNotices([
        { id: 'live-1', kind: 'live', tone: 'warning', text: 'Fix this page in the Source view.' },
        { id: 'cached', kind: 'cached', tone: 'neutral', text: 'Showing cached page versions.' },
        { id: 'held', kind: 'held', tone: 'warning', alert: true, text: 'Your changes are not being saved.' },
        { id: 'unsaved', kind: 'unsaved', tone: 'warning', alert: true, text: 'Not saved: Hero title.' },
      ])}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole('alert').map((alert) => alert.dataset.notice)).toEqual(['held', 'unsaved']);
    await expect(canvas.getByText('Showing cached page versions.')).toBeVisible();
    // Folded: not a line of the row, but still announced.
    await expect(canvasElement.querySelector('[data-notice="live-1"]')).toBeNull();
    await expect(canvasElement.querySelector('[aria-live="polite"].sr-only')).toHaveTextContent(
      'Fix this page in the Source view.',
    );
    await userEvent.click(canvas.getByRole('button', { name: '1 more' }));
    const folded = await page().findByRole('dialog', { name: 'More notices' });
    await expect(folded.querySelector('[data-notice="live-1"]')).not.toBeNull();
  },
};
