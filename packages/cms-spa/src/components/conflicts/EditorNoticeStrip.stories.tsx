import { serializeDoc } from '@conloca/content-api/ydoc';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import {
  clash,
  config,
  data,
  fake,
  fakeTools,
  PAGE,
  setUp,
  tools,
  WithQueries,
} from '../../../test/draft-page-stories.js';
import { createFakeDocChannel, type FakeDocChannel } from '../../../test/fake-doc-channel.js';
import type { FrameLiveDoc } from '../../live/doc-channel.js';
import { applyDocEdits } from '../../live/use-live.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import '../../main.css';
import { EditorNoticeStrip } from './EditorNoticeStrip.js';

/** A page's stored clashes as a frame notice, settled behind Review; live messages refresh it. */
const meta = {
  component: EditorNoticeStrip,
  args: { page: PAGE, data, config },
  render: (args) => (
    <WithQueries>
      <EditorNoticeStrip {...args} />
    </WithQueries>
  ),
} satisfies Meta<typeof EditorNoticeStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Popovers and dialogs render outside the story's canvas. */
const page = () => within(document.body);

const openReview = async (canvasElement: HTMLElement) =>
  userEvent.click(await within(canvasElement).findByRole('button', { name: 'Review' }));

/** Picks a side in the open Review and saves it. */
async function choose(side: string) {
  await userEvent.click(await page().findByRole('radio', { name: side }));
  await userEvent.click(page().getByRole('button', { name: 'Save choice' }));
}

export const GitHubClashKeepsMine: Story = {
  beforeEach: setUp(fakeTools([[clash()], []])),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('1 field needs a decision')).toBeVisible();
    await openReview(canvasElement);
    const picker = await page().findByRole('group', { name: /from GitHub/ });
    await expect(picker).toHaveTextContent('2 days ago');
    // The row says the count; Review does not repeat it.
    await expect(page().getAllByText(/fields? needs? a decision/)).toHaveLength(1);
    await choose('Yours');
    await expect(tools.resolveConflict).toHaveBeenCalledWith(
      expect.objectContaining({ ...PAGE, choice: 'mine', expectedCurrent: 'Spring sale', valueId: 'v1' }),
    );
    await waitFor(() => expect(page().queryByRole('group')).toBeNull());
    await expect(canvas.getByRole('status')).toHaveTextContent('No fields need a decision');
  },
};

export const ReviewClashLabel: Story = {
  beforeEach: setUp(fakeTools([[clash({ source: 'review', authorLabel: 'Ana' })]])),
  play: async ({ canvasElement }) => {
    await openReview(canvasElement);
    await expect(await page().findByRole('group', { name: /from a review by Ana/ })).toBeVisible();
    await expect(page().getByRole('radio', { name: 'A review by Ana' })).toBeVisible();
  },
};

export const ChangedJustNow: Story = {
  beforeEach: setUp(fakeTools([[clash()], [clash({ ours: 'Spring sale!' })]], [{ ok: false, reason: 'changed' }])),
  play: async ({ canvasElement }) => {
    await openReview(canvasElement);
    await choose('GitHub');
    await expect(await page().findByRole('alert')).toHaveTextContent('Changed just now. Check the values again.');
    await waitFor(() => expect(tools.listConflicts).toHaveBeenCalledTimes(2));
    await expect(await page().findByText('Spring sale!')).toBeVisible();
  },
};

export const EditSubmitsValue: Story = {
  beforeEach: setUp(fakeTools([[clash()]])),
  play: async ({ canvasElement }) => {
    await openReview(canvasElement);
    await userEvent.click(await page().findByRole('button', { name: 'Edit' }));
    const box = page().getByRole('textbox', { name: 'New value for Hero title' });
    await expect(box).toHaveValue('Summer sale');
    await userEvent.clear(box);
    await userEvent.type(box, 'Autumn sale');
    await expect(tools.resolveConflict).not.toHaveBeenCalled();
    await userEvent.click(page().getByRole('button', { name: 'Save value' }));
    await expect(tools.resolveConflict).toHaveBeenCalledWith(
      expect.objectContaining({ choice: 'value', value: 'Autumn sale', expectedCurrent: 'Spring sale' }),
    );
  },
};

export const RefreshOnConflictMessage: Story = {
  beforeEach: setUp(fakeTools([[clash()]])),
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole('button', { name: 'Review' });
    await expect(tools.listConflicts).toHaveBeenCalledTimes(1);
    fake.emit({ type: 'conloca:conflict', ...PAGE, id: 'other', open: true, anchors: [] });
    fake.emit({ type: 'conloca:conflict', ...PAGE, open: true, anchors: ['content[id=hero-1].props.title'] });
    await waitFor(() => expect(tools.listConflicts).toHaveBeenCalledTimes(2));
    await expect(tools.listConflicts).toHaveBeenLastCalledWith(PAGE);
  },
};

export const AnchorGone: Story = {
  beforeEach: setUp(fakeTools([[clash()]], [{ ok: false, reason: 'anchor-gone' }])),
  play: async ({ canvasElement }) => {
    await openReview(canvasElement);
    await choose('GitHub');
    await expect(await page().findByRole('alert')).toHaveTextContent(
      'This block was removed. Choose Yours, then Save choice to settle it.',
    );
    await waitFor(() => expect(page().getByRole('radio', { name: 'GitHub' })).toHaveAttribute('data-disabled'));
    await expect(page().getByRole('button', { name: 'Save choice' })).toBeDisabled();
    await expect(page().getByRole('button', { name: 'Edit' })).toBeDisabled();
    await expect(page().getByRole('radio', { name: 'Yours' })).not.toHaveAttribute('data-disabled');
  },
};

export const RefusedResolve: Story = {
  beforeEach: setUp(fakeTools([[clash()]], [{ ok: false, reason: 'refused', message: 'Billing is paused.' }])),
  play: async ({ canvasElement }) => {
    await openReview(canvasElement);
    await choose('Yours');
    await expect(await page().findByRole('alert')).toHaveTextContent('Billing is paused.');
    await expect(page().getByRole('group', { name: /from GitHub/ })).toBeVisible();
    await expect(tools.listConflicts).toHaveBeenCalledTimes(1);
  },
};

/** Past three fields Review opens a large dialog instead of a popover. */
export const ReviewPastThreeOpensDialog: Story = {
  beforeEach: setUp(
    fakeTools([['a', 'b', 'c', 'd'].map((id) => clash({ anchor: `content[id=hero-1].props.${id}`, valueId: id }))]),
  ),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('4 fields need a decision')).toBeVisible();
    await openReview(canvasElement);
    const dialog = await page().findByRole('dialog', { name: '4 fields need a decision' });
    await expect(within(dialog).getAllByRole('group')).toHaveLength(4);
  },
};

/** Settling one of four keeps the dialog it opened in, with focus inside, though three would fit a popover. */
export const ReviewDialogStaysOpenAsCountDrops: Story = {
  beforeEach: setUp(
    fakeTools([
      ['a', 'b', 'c', 'd'].map((id) => clash({ anchor: `content[id=hero-1].props.${id}`, valueId: id })),
      ['b', 'c', 'd'].map((id) => clash({ anchor: `content[id=hero-1].props.${id}`, valueId: id })),
    ]),
  ),
  play: async ({ canvasElement }) => {
    await openReview(canvasElement);
    const dialog = await page().findByRole('dialog', { name: '4 fields need a decision' });
    const [first] = within(dialog).getAllByRole('group');
    if (!first) throw new Error('no picker in the dialog');
    await userEvent.click(within(first).getByRole('radio', { name: 'Yours' }));
    await userEvent.click(within(first).getByRole('button', { name: 'Save choice' }));
    await waitFor(() => expect(within(dialog).getAllByRole('group')).toHaveLength(3));
    await expect(dialog).toBeVisible();
    await expect(dialog.contains(document.activeElement)).toBe(true);
  },
};

export const OverwriteRichText: Story = {
  beforeEach: setUp(fakeTools([[]])),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    fake.emit({
      type: 'conloca:overwritten',
      ...PAGE,
      anchor: 'content[id=hero-1].props.body',
      value: { value: '<p>Mine</p>' },
      byUserId: 'u_maria',
      byName: 'Maria',
    });
    const notice = await canvas.findByText('Maria changed Body');
    await expect(notice.closest('[data-field-anchor]')).toHaveAttribute(
      'data-field-anchor',
      'content[id=hero-1].props.body.value',
    );
  },
};

let channel: FakeDocChannel;
let opened: FrameLiveDoc | undefined;

/** The notices on a live page, bound to its doc so `Restore` writes into it. */
function LiveStrip() {
  const [client] = useState(() => new QueryClient());
  const [live, setLive] = useState<FrameLiveDoc>();
  useEffect(() => {
    const previous = getUIConfig();
    channel = createFakeDocChannel({ puckData: data });
    configureUI({ ...previous, docChannel: channel.channel });
    void channel.channel.open({ kind: 'puck', id: PAGE.id, locale: PAGE.locale }).then((doc) => {
      opened = doc;
      setLive(doc);
    });
    return () => configureUI(previous);
  }, []);
  if (!live) return null;
  return (
    <QueryClientProvider client={client}>
      <EditorNoticeStrip page={PAGE} data={data} config={config} docKey={live.docKey} />
    </QueryClientProvider>
  );
}

const overwritten = (anchor: string) =>
  ({
    type: 'conloca:overwritten',
    ...PAGE,
    anchor,
    value: 'Summer sale',
    byUserId: 'u_maria',
    byName: 'Maria',
  }) as const;

export const StripShowsOverwrite: Story = {
  render: () => <LiveStrip />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(opened).toBeDefined());
    channel.emit(overwritten('content[id=hero-1].props.title'));
    await expect(await canvas.findByText('Maria changed Hero title')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(canvas.queryByText('Maria changed Hero title')).toBeNull());
    const doc = opened ? serializeDoc(opened.doc).puckData : undefined;
    await expect(doc?.content[0]?.props.title).toBe('Summer sale');
  },
};

/** The field changed again after the notice: Restore writes nothing and says so. */
export const RestoreRefusedAfterNewerChange: Story = {
  render: () => <LiveStrip />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(opened).toBeDefined());
    const anchor = 'content[id=hero-1].props.title';
    channel.emit(overwritten(anchor));
    await expect(await canvas.findByText('Maria changed Hero title')).toBeVisible();
    // A third teammate's later value arrives in the doc.
    await expect(applyDocEdits(opened, [{ anchor, value: 'Autumn sale' }])).toEqual({ ok: true });
    await userEvent.click(canvas.getByRole('button', { name: 'Restore' }));
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Changed again since. Check the field.');
    const doc = opened ? serializeDoc(opened.doc).puckData : undefined;
    await expect(doc?.content[0]?.props.title).toBe('Autumn sale');
  },
};

export const MdxBodyNeverNotified: Story = {
  render: () => <LiveStrip />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(opened).toBeDefined());
    channel.emit(overwritten('body#3'));
    // A later notice for a field shows: the prose one before it was dropped, not still on its way.
    channel.emit(overwritten('content[id=hero-1].props.title'));
    await expect(await canvas.findByText('Maria changed Hero title')).toBeVisible();
    await expect(canvas.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(1);
  },
};
