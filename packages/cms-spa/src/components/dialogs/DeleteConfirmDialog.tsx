import type { ReactNode } from 'react';
import * as Dialog from '../dialog.js';
import { Button, Spinner } from '../ui/index.js';
import { type DialogFailure, DialogFailureBanner } from './DialogFailure.js';

interface DeleteConfirmDialogProps {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  title: string;
  message?: string;
  itemName?: string;
  isDeleting?: boolean;
  /** Shown above the warning, e.g. the pages that use what is about to go. */
  children?: ReactNode;
  /** Holds the confirm button until the caller is ready, e.g. until those pages are known. */
  confirmDisabled?: boolean;
  /** Why the last confirm did not delete; the dialog stays open for another try or Cancel. */
  failure?: DialogFailure;
}

export function DeleteConfirmDialog({
  isOpen,
  onConfirm,
  onCancel,
  title,
  message,
  itemName,
  isDeleting = false,
  children,
  confirmDisabled = false,
  failure,
}: DeleteConfirmDialogProps) {
  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => open || isDeleting || onCancel()}>
      <Dialog.Content size="sm">
        <Dialog.Header title={title} closeDisabled={isDeleting} />
        <Dialog.Body className="text-sm leading-5">
          <p className="text-muted mb-2" data-testid="delete-confirm-message">
            {message || 'Are you sure you want to delete this item?'}
          </p>
          {itemName && (
            <p className="font-medium text-foreground mt-2" data-testid="delete-item-name">
              "{itemName}"
            </p>
          )}
          {children}
          <p className="text-danger mt-3" data-testid="delete-warning-message">
            This action cannot be undone.
          </p>
          {failure && <DialogFailureBanner failure={failure} className="mt-3" />}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onCancel} disabled={isDeleting}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={isDeleting || confirmDisabled}>
            {isDeleting ? (
              <>
                <Spinner decorative />
                Deleting...
              </>
            ) : (
              'Confirm Delete'
            )}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
