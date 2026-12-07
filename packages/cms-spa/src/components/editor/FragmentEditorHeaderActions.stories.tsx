import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import '../../main.css';
import {
  FRAGMENT_STATUS_ID,
  FragmentEditorHeaderActions,
  FragmentSaveStatus,
  fragmentStatusText,
} from './FragmentEditorHeaderActions.js';

/**
 * The fragment editor's save badge, Save and status line in every save state.
 * The real FragmentEditor stories cover the back arrow, its destinations, and all dirty-exit choices.
 * Embedding does not imply an external publication action.
 */

const meta = {
  component: FragmentEditorHeaderActions,
  args: {
    saveState: 'idle',
    isDirty: false,
    saveHidden: false,
    savedSinceOpen: false,
    onSave: fn(),
  },
  render: (args) => (
    <div className="flex items-center gap-4 p-4 bg-overlay">
      <p id={FRAGMENT_STATUS_ID} role="status" className="text-xs text-muted" data-testid="fragment-editor-status">
        {fragmentStatusText(args)}
      </p>
      <div className="flex items-center gap-2">
        {args.saveHidden ? null : <FragmentSaveStatus {...args} />}
        <FragmentEditorHeaderActions {...args} />
      </div>
    </div>
  ),
} satisfies Meta<ComponentProps<typeof FragmentEditorHeaderActions> & { savedSinceOpen: boolean }>;

export default meta;
type Story = StoryObj<typeof meta>;

const saveButton = (canvasElement: HTMLElement) => within(canvasElement).getByRole('button', { name: 'Save edits' });
const statusLine = (canvasElement: HTMLElement) => within(canvasElement).getByTestId('fragment-editor-status');
const badge = (canvasElement: HTMLElement) => within(canvasElement).getByRole('status', { name: 'Save status' });

/** Opened and untouched: nothing to save, so Save is disabled, no badge shows, and the status line says why. */
export const NothingToSave: Story = {
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const save = saveButton(canvasElement);
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(save).toHaveAccessibleDescription('No unsaved changes.');
    await expect(badge(canvasElement)).toBeEmptyDOMElement();
    await userEvent.click(save);
    await expect(args.onSave).not.toHaveBeenCalled();
    await expect(canvas.queryByRole('button', { name: /^(Done|Cancel)$/ })).toBeNull();
  },
};

/** Unsaved edits enable Save and explain the local save state. */
export const UnsavedEdits: Story = {
  args: { isDirty: true },
  play: async ({ args, canvasElement }) => {
    const save = saveButton(canvasElement);
    await expect(save).toHaveAttribute('aria-disabled', 'false');
    await expect(save).toHaveAccessibleDescription('Unsaved changes.');
    await userEvent.click(save);
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

/** An in-flight save cannot be submitted twice; the badge and the status line say Saving…. */
export const Saving: Story = {
  args: { isDirty: true, saveState: 'saving' },
  play: async ({ canvasElement }) => {
    await expect(saveButton(canvasElement)).toHaveAttribute('aria-disabled', 'true');
    await expect(badge(canvasElement)).toHaveTextContent('Saving…');
    await expect(statusLine(canvasElement)).toHaveTextContent('Saving…');
  },
};

/** Just saved: the badge says Saved and Save is disabled, so a click cannot re-send identical content. */
export const JustSaved: Story = {
  args: { saveState: 'saved', savedSinceOpen: true },
  play: async ({ args, canvasElement }) => {
    const save = saveButton(canvasElement);
    await expect(badge(canvasElement)).toHaveTextContent('Saved');
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(save);
    await expect(args.onSave).not.toHaveBeenCalled();
    await expect(statusLine(canvasElement)).toHaveTextContent('All changes saved.');
  },
};

/** The status remains saved after the badge's feedback ends. */
export const SavedAndClean: Story = {
  args: { savedSinceOpen: true },
  play: async ({ canvasElement }) => {
    await expect(saveButton(canvasElement)).toHaveAttribute('aria-disabled', 'true');
    await expect(badge(canvasElement)).toBeEmptyDOMElement();
    await expect(statusLine(canvasElement)).toHaveTextContent('All changes saved.');
  },
};

/** Typing after a save drops the Saved badge and arms Save again. */
export const EditsDuringSavedWindow: Story = {
  args: { saveState: 'saved', savedSinceOpen: true, isDirty: true },
  play: async ({ args, canvasElement }) => {
    const save = saveButton(canvasElement);
    await expect(save).toHaveAttribute('aria-disabled', 'false');
    await expect(badge(canvasElement)).toBeEmptyDOMElement();
    await userEvent.click(save);
    await expect(args.onSave).toHaveBeenCalledTimes(1);
    await expect(statusLine(canvasElement)).toHaveTextContent('Unsaved changes.');
  },
};

/** A failed save keeps the edits, says Not saved, and Save stays clickable so the same content can be retried. */
export const RetryableSaveError: Story = {
  args: { isDirty: true, saveState: 'error' },
  play: async ({ args, canvasElement }) => {
    const retry = saveButton(canvasElement);
    await expect(retry).toHaveAttribute('aria-disabled', 'false');
    await expect(badge(canvasElement)).toHaveTextContent('Not saved');
    await expect(statusLine(canvasElement)).toHaveTextContent('Save failed. Your changes are still here.');
    await userEvent.click(retry);
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

/** A save refused as stale says Conflict and nothing was saved. */
export const SaveConflict: Story = {
  args: { isDirty: true, saveState: 'conflict' },
  play: async ({ args, canvasElement }) => {
    const save = saveButton(canvasElement);
    await expect(save).toHaveAttribute('aria-disabled', 'false');
    await expect(badge(canvasElement)).toHaveTextContent('Conflict');
    await expect(statusLine(canvasElement)).toHaveTextContent(
      'Someone else changed this fragment. Your changes are not saved.',
    );
    await userEvent.click(save);
    await expect(args.onSave).toHaveBeenCalledTimes(1);
  },
};

/** Standalone editors use Save without offering a separate Publish action. */
export const StandaloneHasNoPublishStep: Story = {
  args: { isDirty: true, savedSinceOpen: true },
  play: async ({ canvasElement }) => {
    await expect(saveButton(canvasElement)).toHaveAttribute('data-testid', 'fragment-editor-save');
    await expect(statusLine(canvasElement)).toHaveTextContent('Unsaved changes.');
    await expect(canvasElement).not.toHaveTextContent('Publish');
  },
};

/** A host whose chrome owns saving hides the local action and its badge while the status remains readable. */
export const SaveHiddenByHost: Story = {
  args: { saveHidden: true, isDirty: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('button', { name: /^Save/ })).toBeNull();
    await expect(canvas.queryAllByRole('button')).toHaveLength(0);
    await expect(canvas.queryByRole('status', { name: 'Save status' })).toBeNull();
    await expect(statusLine(canvasElement)).toHaveTextContent('Unsaved changes.');
  },
};

/** A clean buffer has no failed edits to retry. */
export const CleanAfterFailure: Story = {
  args: { isDirty: false, saveState: 'error' },
  play: async ({ canvasElement }) => {
    await expect(saveButton(canvasElement)).toHaveAttribute('aria-disabled', 'true');
    await expect(badge(canvasElement)).toBeEmptyDOMElement();
    await expect(statusLine(canvasElement)).toHaveTextContent('No unsaved changes.');
  },
};

/** A clean buffer does not claim unsaved conflicting changes. */
export const CleanAfterConflict: Story = {
  ...CleanAfterFailure,
  args: { isDirty: false, saveState: 'conflict' },
};
