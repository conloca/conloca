import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { expectBusyIgnoresPresses } from '../../../.storybook/press-busy.js';
import { expectButtonsReachable, type SmallViewport, smallViewport } from '../../../.storybook/reachable.js';
import { createFakeDocChannel } from '../../../test/fake-doc-channel.js';
import type { EditorFlushResult } from '../../editor-flush.js';
import { contrast } from '../editor/wcag-contrast.js';
import '../../main.css';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { ErrorModal } from './ErrorModal.js';
import { UnsavedChangesDialog } from './UnsavedChangesDialog.js';

/**
 * The prompt an editor raises when the author leaves with unsaved edits. The
 * boundary covers its exit variant, pending controls, and three callbacks; what "save" and "discard" do belongs to
 * the editor that wires them. It renders in a portal, so the stories query `document.body`.
 */

const meta = {
  component: UnsavedChangesDialog,
  args: { onSave: fn(), onDiscard: fn(), onCancel: fn() },
} satisfies Meta<typeof UnsavedChangesDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SaveAndContinue: Story = {
  play: async ({ args }) => {
    const canvas = within(document.body);
    await expect(canvas.getByRole('heading', { name: 'Save changes?' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Save & Continue' }));
    await expect(args.onSave).toHaveBeenCalledTimes(1);
    await expect(args.onDiscard).not.toHaveBeenCalled();
  },
};

export const DiscardChanges: Story = {
  play: async ({ args }) => {
    await userEvent.click(within(document.body).getByRole('button', { name: 'Discard changes' }));
    await expect(args.onDiscard).toHaveBeenCalledTimes(1);
    await expect(args.onSave).not.toHaveBeenCalled();
  },
};

/**
 * Named by the page it would leave: Discard changes on the left, Cancel (with the focus) and Save & Continue on the right;
 * the only buttons besides the close icon.
 */
export const SaveChangesNamesThePage: Story = {
  args: { pageName: 'Pricing' },
  play: async () => {
    const body = within(document.body);
    const dialog = await body.findByRole('dialog', { name: 'Save changes to Pricing?' });
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(
      within(dialog)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['', 'Discard changes', 'Cancel', 'Save & Continue']);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    const discard = within(dialog).getByRole('button', { name: 'Discard changes' });
    await expect(discard).toHaveClass('mr-auto', 'text-danger');
    // Hovered, it still reads at 4.5:1 on its hover fill, in both themes. A script can't put the pointer's :hover on
    // it, so a probe paints the fill the button's own hover class names, with the button's text colour.
    const hoverFill = discard.className.split(' ').findLast((name) => /(^|:)hover:bg-/.test(name));
    await expect(hoverFill).toBeDefined();
    const probe = document.createElement('span');
    probe.className = `text-danger ${hoverFill?.replace(/^.*hover:/, '')}`;
    dialog.appendChild(probe);
    const hoverContrast = () => {
      const style = getComputedStyle(probe);
      return contrast(style.color, style.backgroundColor);
    };
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    try {
      root.classList.remove('dark');
      await expect(hoverContrast()).toBeGreaterThanOrEqual(4.5);
      root.classList.add('dark');
      await expect(hoverContrast()).toBeGreaterThanOrEqual(4.5);
    } finally {
      root.classList.toggle('dark', wasDark);
      probe.remove();
    }
  },
};

/** Both the Cancel button and the close icon keep the author where they are. */
export const StayOnThePage: Story = {
  play: async ({ args }) => {
    const canvas = within(document.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Close dialog' }));
    await expect(args.onCancel).toHaveBeenCalledTimes(2);
    await expect(args.onSave).not.toHaveBeenCalled();
    await expect(args.onDiscard).not.toHaveBeenCalled();
  },
};

export const BackNavigation: Story = {
  args: { backNavigation: true },
  play: async ({ args }) => {
    const canvas = within(document.body);
    await expect(canvas.getByRole('heading', { name: 'Save changes?' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Continue editing' })).toBeEnabled();
    await expect(canvas.getByRole('button', { name: 'Discard changes' })).toBeEnabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Save and go back' }));
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

export const PendingSave: Story = {
  args: { pending: true },
  play: async ({ args }) => {
    const canvas = within(document.body);
    await expectBusyIgnoresPresses(
      canvas.getByRole('button', { name: 'Save & Continue' }),
      () => args.onSave.mock.calls.length,
    );
    const discard = canvas.getByRole('button', { name: 'Discard changes' });
    await expect(discard).toBeDisabled();
    await userEvent.click(discard);
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Close dialog' }));
    await expect(args.onCancel).toHaveBeenCalledTimes(2);
    await expect(args.onSave).not.toHaveBeenCalled();
    await expect(args.onDiscard).not.toHaveBeenCalled();
  },
};

export const PendingBackNavigation: Story = {
  args: { pending: true, backNavigation: true },
  play: async ({ args }) => {
    const canvas = within(document.body);
    await expect(canvas.getByRole('heading', { name: 'Save changes?' })).toBeVisible();
    await expectBusyIgnoresPresses(
      canvas.getByRole('button', { name: 'Save and go back' }),
      () => args.onSave.mock.calls.length,
    );
    await expect(canvas.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Continue editing' }));
    await expect(args.onCancel).toHaveBeenCalledTimes(1);
    await expect(args.onSave).not.toHaveBeenCalled();
    await expect(args.onDiscard).not.toHaveBeenCalled();
  },
};

/** Live: edits the server has not acknowledged and this device could not keep. */
const unsynced = (flush: () => Promise<EditorFlushResult>) => () => {
  const previous = getUIConfig();
  const fake = createFakeDocChannel({}, { flush });
  fake.channel.receive('live.status', { connection: 'syncing', pending: true, persisted: false, readOnly: null });
  configureUI({ ...previous, docChannel: fake.channel });
  return () => configureUI(previous);
};

export const Unsynced: Story = {
  args: { live: true },
  beforeEach: unsynced(async () => ({ ok: true })),
  play: async ({ args }) => {
    const canvas = within(document.body);
    await expect(canvas.getByRole('heading', { name: 'Changes not synced yet' })).toBeVisible();
    await expect(
      canvas.getByText("Some edits haven't reached the server and can't be kept on this device."),
    ).toBeVisible();
    await expect(canvas.getAllByRole('button').map((button) => button.textContent)).toEqual([
      '',
      'Stay',
      'Leave anyway',
      'Sync and continue',
    ]);
    await userEvent.click(canvas.getByRole('button', { name: 'Sync and continue' }));
    await waitFor(() => expect(args.onDiscard).toHaveBeenCalledTimes(1));
    await expect(args.onSave).not.toHaveBeenCalled();
  },
};

export const UnsyncedStayAndLeave: Story = {
  args: { live: true },
  beforeEach: unsynced(async () => ({ ok: true })),
  play: async ({ args }) => {
    const canvas = within(document.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Stay' }));
    await expect(args.onCancel).toHaveBeenCalledTimes(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Leave anyway' }));
    await expect(args.onDiscard).toHaveBeenCalledTimes(1);
  },
};

export const UnsyncedFlushFails: Story = {
  args: { live: true },
  beforeEach: unsynced(async () => ({ ok: false, message: 'The connection dropped. Try again.' })),
  play: async ({ args }) => {
    const canvas = within(document.body);
    await userEvent.click(canvas.getByRole('button', { name: 'Sync and continue' }));
    await expect(await canvas.findByRole('alert')).toHaveTextContent('The connection dropped. Try again.');
    await expect(canvas.getByRole('heading', { name: 'Changes not synced yet' })).toBeVisible();
    await expect(args.onDiscard).not.toHaveBeenCalled();
  },
};

/** An editor saving with Save keeps Save inside a live frame: the channel's status is not its own. */
export const SaveEditorInsideALiveFrame: Story = {
  beforeEach: unsynced(async () => ({ ok: true })),
  play: async ({ args }) => {
    const canvas = within(document.body);
    await expect(canvas.getByRole('heading', { name: 'Save changes?' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Save & Continue' }));
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

/** The editor's leave guard: blocked state mounts the prompt, its answer unmounts it. No Dialog trigger. */
function Guarded(props: Parameters<typeof UnsavedChangesDialog>[0]) {
  const [blocked, setBlocked] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setBlocked(true)}>
        Go to Members
      </button>
      {blocked ? (
        <UnsavedChangesDialog
          {...props}
          onCancel={() => {
            props.onCancel();
            setBlocked(false);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Opened by the blocker, not a trigger, it is still a modal named by its title; focus starts on keeping the edits and
 * stays inside; Escape keeps editing; focus goes back to what had it. Copy as before.
 */
export const OpenedWithoutTriggerStaysAModal: Story = {
  render: (args) => <Guarded {...args} />,
  play: async ({ args }) => {
    const body = within(document.body);
    const opener = body.getByRole('button', { name: 'Go to Members' });
    await userEvent.click(opener);
    const dialog = await body.findByRole('dialog', { name: 'Save changes?' });
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toHaveTextContent('You have unsaved changes.');
    await expect(dialog).not.toHaveTextContent('What would you like to do?');
    await waitFor(() => expect(body.getByRole('button', { name: 'Cancel' })).toHaveFocus());
    for (let tab = 0; tab < 5; tab += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each Tab moves on from where the last one left focus.
      await userEvent.tab();
      // oxlint-disable-next-line no-await-in-loop -- checked after each Tab; a focus guard at the edge hands it back in.
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    }
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await expect(args.onCancel).toHaveBeenCalledTimes(1);
    await expect(args.onDiscard).not.toHaveBeenCalled();
    await expect(args.onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(opener).toHaveFocus());
  },
};

/** The editors' wiring: a refused save raises the error modal while the leave prompt stays open. */
function RefusedSave(props: Parameters<typeof UnsavedChangesDialog>[0]) {
  const [error, setError] = useState(false);
  return (
    <>
      <UnsavedChangesDialog {...props} onSave={() => setError(true)} />
      <ErrorModal
        isOpen={error}
        onClose={() => setError(false)}
        title="Save Failed"
        message="This page uses a component the site does not offer."
      />
    </>
  );
}

/** The error opened over the prompt is the top, focused, exposed dialog; closing it returns focus to the prompt. */
export const RefusedSaveErrorStacksOnTop: Story = {
  render: (args) => <RefusedSave {...args} />,
  play: async () => {
    const body = within(document.body);
    const prompt = await body.findByRole('dialog', { name: 'Save changes?' });
    const save = body.getByRole('button', { name: 'Save & Continue' });
    await userEvent.click(save);
    const error = await body.findByRole('dialog', { name: 'Save Failed' });
    await expect(error.closest('[aria-hidden="true"], [inert]')).toBeNull();
    await waitFor(() => expect(error.contains(document.activeElement)).toBe(true));
    const box = error.getBoundingClientRect();
    await expect(error.contains(document.elementFromPoint(box.x + box.width / 2, box.y + 8))).toBe(true);
    // Escape closes only the top dialog.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog', { name: 'Save Failed' })).toBeNull());
    await expect(body.getByRole('dialog', { name: 'Save changes?' })).toBe(prompt);
    await waitFor(() => expect(prompt.contains(document.activeElement)).toBe(true));
    await expect(prompt.closest('[aria-hidden="true"], [inert]')).toBeNull();
  },
};

const buttonsReachable = (value: SmallViewport): Story => ({
  ...smallViewport(value),
  args: { pageName: 'Pricing' },
  play: async () => {
    const dialog = await within(document.body).findByRole('dialog', { name: 'Save changes to Pricing?' });
    await expectButtonsReachable(dialog, ['Discard changes', 'Cancel', 'Save & Continue']);
  },
});

/** At 200 % zoom on a 320px and a 390px phone, every answer scrolls into view. */
export const ButtonsReachableAtDoubleZoom = buttonsReachable('zoom320');
export const ButtonsReachableAtDoubleZoom390 = buttonsReachable('zoom390');

/** The live-sync wording too: Leave anyway and Sync and continue scroll into view at 200 % zoom. */
export const UnsyncedButtonsReachableAtDoubleZoom: Story = {
  ...smallViewport('zoom320'),
  args: { live: true },
  beforeEach: unsynced(async () => ({ ok: true })),
  play: async () => {
    const dialog = await within(document.body).findByRole('dialog', { name: 'Changes not synced yet' });
    await expectButtonsReachable(dialog, ['Stay', 'Leave anyway', 'Sync and continue']);
  },
};
