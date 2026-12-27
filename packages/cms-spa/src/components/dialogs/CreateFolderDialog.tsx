import { useEffect, useRef, useState } from 'react';
import { useUnsavedWork } from '../../unsaved-work.js';
import * as Dialog from '../dialog.js';
import { Button, Field, Input } from '../ui/index.js';
import { WindowRoot } from './WindowRoot.js';

interface CreateFolderDialogProps {
  open: boolean;
  isPending?: boolean;
  /** Why the server refused the last name, shown under the field */
  error?: string;
  onClose: () => void;
  onCreate: (folderName: string) => void;
}

export function CreateFolderDialog({ open, isPending, error, onClose, onCreate }: CreateFolderDialogProps) {
  const [folderName, setFolderName] = useState('');
  useUnsavedWork(open && folderName !== '', true);
  // The name last sent to onCreate, so a refusal is shown only while the field still holds that name
  const [submittedName, setSubmittedName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) setFolderName('');
  }, [open]);

  const handleCreate = () => {
    const name = folderName.trim();
    // Enter bypasses the disabled button; a second request would detach the first one's callbacks.
    if (!name || isPending) return;
    setSubmittedName(name);
    onCreate(name);
  };

  const isValid = folderName.trim().length > 0;
  const shownError = folderName.trim() === submittedName ? error : undefined;

  return (
    <WindowRoot open={open} onClose={onClose}>
      <Dialog.Content size="sm" initialFocus={inputRef} data-testid="create-folder-dialog">
        <Dialog.Header title="Create New Folder" />
        <Dialog.Body>
          <Field label="Folder Name" error={shownError}>
            <Input
              ref={inputRef}
              type="text"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreate();
              }}
              placeholder="Enter folder name"
              data-testid="folder-name-input"
            />
          </Field>
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleCreate}
            disabled={!isValid || isPending}
            focusableWhenDisabled={isPending}
            data-testid="create-folder-submit"
          >
            {isPending ? 'Creating...' : 'Create'}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </WindowRoot>
  );
}
