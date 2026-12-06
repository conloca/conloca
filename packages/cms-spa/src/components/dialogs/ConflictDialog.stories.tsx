import type { UpdateResult } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { expectButtonsReachable, type SmallViewport, smallViewport } from '../../../.storybook/reachable.js';
import '../../main.css';
import { ConflictDialog } from './ConflictDialog.js';

/**
 * The stale-write dialog an editor opens when its save lost an etag race. The
 * boundary is the `UpdateResult` the content API returned and the callbacks the
 * editor wires: discard mine and reload, overwrite theirs with the server's
 * current etag, download my version, or cancel back to editing.
 *
 * Recorded, not invented: the dialog is a labelled modal, but it does not move
 * focus into itself or trap it, so these stories check its name, its keyboard
 * dismissal and its actions — not focus management it does not have.
 */

const UNNAMED_TITLE = 'This page changed while you were editing';

const CONTENT_CHANGED: UpdateResult = {
  success: false,
  reason: 'stale_write',
  currentEtag: 'etag-server-2',
  conflictDetails: { metaChanged: false, contentChanged: true },
};

const WITH_DIFF: UpdateResult = {
  success: false,
  reason: 'stale_write',
  currentEtag: 'etag-server-4',
  conflictDetails: {
    metaChanged: false,
    contentChanged: true,
    changedBy: 'Ada Lovelace',
    conflicts: [
      { anchor: 'title', base: 'Pricing', ours: 'Pricing for you', theirs: 'Pricing for teams' },
      { anchor: 'tags', base: [], ours: ['a'], theirs: ['b', 'c'] },
    ],
  },
};

const meta = {
  component: ConflictDialog,
  parameters: { layout: 'fullscreen' },
  args: {
    conflict: CONTENT_CHANGED,
    onReload: fn(),
    onForceSave: fn(),
    onCancel: fn(),
    onDownload: fn(),
  },
} satisfies Meta<typeof ConflictDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = (canvasElement: HTMLElement) => within(canvasElement.ownerDocument.body);

/** Overwrite theirs writes with the etag the server reported; Escape cancels. */
export const ContentChangedElsewhere: Story = {
  play: async ({ args, canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', { name: UNNAMED_TITLE });
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(within(dialog).getByTestId('conflict-details')).toHaveTextContent('Only content has changed.');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await expect(args.onForceSave).toHaveBeenCalledWith('etag-server-2');

    await userEvent.keyboard('{Escape}');
    await expect(args.onCancel).toHaveBeenCalledTimes(1);
    await expect(args.onReload).not.toHaveBeenCalled();
  },
};

/** The backend's display name of who changed the page heads the dialog. */
export const NamesWhoChangedThePage: Story = {
  args: { conflict: WITH_DIFF },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', {
      name: 'Ada Lovelace changed this page while you were editing',
    });
    await expect(within(dialog).getByTestId('conflict-main-message')).toHaveTextContent('2 fields differ.');
  },
};

/** Without a name the title says only what is known. */
export const NoChangedByTitleIsTrue: Story = {
  play: async ({ canvasElement }) => {
    await expect(await body(canvasElement).findByRole('dialog', { name: UNNAMED_TITLE })).toBeVisible();
  },
};

/** Review changes shows one row per clashing field: its name, their value and mine. */
export const ReviewChangesComparesTheirsAndYours: Story = {
  args: { conflict: WITH_DIFF },
  play: async ({ args, canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Review changes' }));
    const table = within(dialog).getByRole('table');
    await expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Field', 'Theirs', 'Yours']);
    await expect(within(table).getAllByRole('row')).toHaveLength(3);
    await expect(
      within(table)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['title', 'Pricing for teams', 'Pricing for you', 'tags', '[\n  "b",\n  "c"\n]', '[\n  "a"\n]']);
    // A tall value keeps its field name beside its top, and scrolls inside its cell rather than burying the rest.
    await expect(
      within(table)
        .getAllByRole('cell')
        .filter((cell) => !cell.classList.contains('align-top')),
    ).toEqual([]);
    await expect(within(table).getAllByText(/"b"/)[0]?.closest('pre')?.className).toContain('overflow-auto');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard mine and reload' }));
    await expect(within(dialog).getByTestId('conflict-discard-warning')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Yes, discard mine' }));
    await expect(args.onReload).toHaveBeenCalledTimes(1);
    await expect(args.onForceSave).not.toHaveBeenCalled();
  },
};

/** Overwriting someone's work is the danger action, never the primary one. */
export const OverwriteIsDangerNotPrimary: Story = {
  args: { conflict: WITH_DIFF },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    const overwrite = within(dialog).getByRole('button', { name: 'Overwrite theirs' });
    await expect(overwrite.className).toContain('bg-danger');
    await expect(overwrite.className).not.toContain('bg-primary');
    await expect(within(dialog).getByRole('button', { name: 'Review changes' }).className).toContain('bg-primary');
  },
};

/** Without the server's etag there is nothing to overwrite against: the editor's version can be downloaded instead. */
export const NoEtagOffersDownloadNotOverwrite: Story = {
  args: { conflict: { success: false, reason: 'stale_write' } },
  play: async ({ args, canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', { name: UNNAMED_TITLE });
    await expect(within(dialog).queryByRole('button', { name: 'Overwrite theirs' })).toBeNull();
    await expect(within(dialog).queryByText('Changes detected:')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Download my version' }));
    await expect(args.onDownload).toHaveBeenCalledTimes(1);
  },
};

/** The usual refusal carries only the etag: overwrite, or discard mine and reload after a confirm. */
export const NoDiffFallsBackToDiscardMineAndReload: Story = {
  args: { conflict: { success: false, reason: 'stale_write', currentEtag: 'etag-server-5' } },
  play: async ({ args, canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', { name: UNNAMED_TITLE });
    await expect(within(dialog).queryByRole('button', { name: 'Review changes' })).toBeNull();
    await expect(within(dialog).getByRole('button', { name: 'Overwrite theirs' })).toBeVisible();
    await expect(dialog).toHaveTextContent('Overwrite theirs replaces their changes with yours.');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard mine and reload' }));
    await expect(within(dialog).getByTestId('conflict-discard-warning')).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(args.onReload).not.toHaveBeenCalled();
    await expect(args.onCancel).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard mine and reload' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Yes, discard mine' }));
    await expect(args.onReload).toHaveBeenCalledTimes(1);
  },
};

let overwriteResult = Promise.withResolvers<'error'>();

/** An overwrite in flight cannot be fired again; when it fails the reason stays in the dialog. */
export const OverwriteRunsOnceAndShowsItsFailure: Story = {
  args: { onForceSave: fn(() => overwriteResult.promise) },
  beforeEach: () => {
    overwriteResult = Promise.withResolvers<'error'>();
  },
  play: async ({ args, canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', { name: UNNAMED_TITLE });
    const overwrite = within(dialog).getByRole('button', { name: 'Overwrite theirs' });
    // Two clicks in one task, before React re-renders: the second must not start another overwrite.
    overwrite.click();
    overwrite.click();
    await waitFor(() => expect(overwrite).toHaveAttribute('aria-disabled', 'true'));
    await userEvent.click(overwrite);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Discard mine and reload' }));
    await expect(args.onForceSave).toHaveBeenCalledTimes(1);
    await expect(within(dialog).queryByTestId('conflict-discard-warning')).toBeNull();

    overwriteResult.resolve('error');
    await expect(await within(dialog).findByRole('alert')).toHaveTextContent('Your version was not saved.');
    await waitFor(() => expect(overwrite).not.toHaveAttribute('aria-disabled'));
  },
};

let cancelProbeResult = Promise.withResolvers<'saved'>();

/** While an overwrite runs, nothing hands the editor back: Cancel by click or Enter and Escape do nothing. */
export const CancelIsInertWhileOverwriteRuns: Story = {
  args: { onForceSave: fn(() => cancelProbeResult.promise) },
  beforeEach: () => {
    cancelProbeResult = Promise.withResolvers<'saved'>();
  },
  play: async ({ args, canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', { name: UNNAMED_TITLE });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toHaveAttribute('aria-disabled', 'true'));
    await userEvent.click(cancel);
    cancel.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Escape}');
    await expect(args.onCancel).not.toHaveBeenCalled();
    await expect(body(canvasElement).getByRole('dialog', { name: UNNAMED_TITLE })).toBe(dialog);

    cancelProbeResult.resolve('saved');
    await waitFor(() => expect(cancel).not.toHaveAttribute('aria-disabled'));
    await userEvent.click(cancel);
    await expect(args.onCancel).toHaveBeenCalledTimes(1);
  },
};

/** An overwrite refused by a still newer change says so, and nothing was written. */
export const OverwriteRefusedAgainSaysNothingWasOverwritten: Story = {
  args: { onForceSave: fn(async () => 'conflict' as const) },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog', { name: UNNAMED_TITLE });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    await expect(
      await within(dialog).findByText('Someone saved again before your overwrite landed; nothing was overwritten.'),
    ).toBeVisible();
    await expect(within(dialog).queryByRole('alert')).toBeNull();
  },
};

/** Any outcome other than a stale write is not a conflict: nothing renders. */
export const NotAConflict: Story = {
  args: { conflict: { success: false, reason: 'write_error' } },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement.ownerDocument.body).queryByRole('dialog')).toBeNull();
  },
};

const buttonsReachable = (value: SmallViewport): Story => ({
  ...smallViewport(value),
  args: { conflict: WITH_DIFF },
  play: async ({ canvasElement }) => {
    const dialog = await body(canvasElement).findByRole('dialog');
    await expectButtonsReachable(dialog, ['Cancel', 'Overwrite theirs', 'Review changes']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Review changes' }));
    await expectButtonsReachable(dialog, ['Back', 'Discard mine and reload', 'Overwrite theirs']);
  },
});

/** At 200 % zoom on a 320px and a 390px phone, every answer scrolls into view, before and after the review. */
export const ButtonsReachableAtDoubleZoom = buttonsReachable('zoom320');
export const ButtonsReachableAtDoubleZoom390 = buttonsReachable('zoom390');
