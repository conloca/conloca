import type { SaveState } from '../../types.js';
import { SaveButton, SaveStatusSlot } from './EditorHeader.js';

/** Save persists this fragment; the editor's back arrow owns navigation. */
interface FragmentStatusFacts {
  saveState: SaveState;
  isDirty: boolean;
  /** A save has succeeded since this fragment and locale were opened. */
  savedSinceOpen: boolean;
}

/** Fresh edits can be saved immediately; a clean buffer no longer carries an old failure. */
function visibleSaveState(saveState: SaveState, isDirty: boolean): SaveState {
  if (isDirty && saveState === 'saved') return 'idle';
  return !isDirty && (saveState === 'error' || saveState === 'conflict') ? 'idle' : saveState;
}

/** The fragment's save state does not assume which actions an embedding application supplies. */
export function fragmentStatusText({ saveState, isDirty, savedSinceOpen }: FragmentStatusFacts): string {
  const displayState = visibleSaveState(saveState, isDirty);
  if (displayState === 'saving') return 'Saving…';
  if (displayState === 'conflict') return 'Someone else changed this fragment. Your changes are not saved.';
  if (displayState === 'error') return 'Save failed. Your changes are still here.';
  if (isDirty) return 'Unsaved changes.';
  if (savedSinceOpen) return 'All changes saved.';
  return 'No unsaved changes.';
}

interface FragmentEditorHeaderActionsProps extends Pick<FragmentStatusFacts, 'saveState' | 'isDirty'> {
  /** The host's chrome is the only save affordance. */
  saveHidden: boolean;
  onSave: () => void;
}

/** Id of the status line, so the control can point at the reason it is disabled. */
export const FRAGMENT_STATUS_ID = 'fragment-editor-status';

/** The page editors' save badge, fed the fragment's own reading of its save state; EditorHeader's `saveStatus`. */
export function FragmentSaveStatus({ saveState, isDirty }: Pick<FragmentStatusFacts, 'saveState' | 'isDirty'>) {
  return <SaveStatusSlot saveState={visibleSaveState(saveState, isDirty)} />;
}

/** The page editors' Save, labelled Save edits and fed the fragment's own reading of its save state. */
export function FragmentEditorHeaderActions({
  saveState,
  isDirty,
  saveHidden,
  onSave,
}: FragmentEditorHeaderActionsProps) {
  if (saveHidden) return null;
  return (
    <SaveButton
      saveState={visibleSaveState(saveState, isDirty)}
      isDirty={isDirty}
      onSave={onSave}
      describedBy={FRAGMENT_STATUS_ID}
      testId="fragment-editor-save"
      label="Save edits"
    />
  );
}
