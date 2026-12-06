import type { DataEditable } from '@conloca/content-api-client';
import { useEffect, useMemo, useState } from 'react';
import { dataEditableFields } from '../../content-form-fields.js';
import { ApplyClashError, withTheirs } from '../../utils/apply-clash.js';
import * as Dialog from '../dialog.js';
import { SchemaForm } from '../forms/SchemaForm.js';
import { Button } from '../ui/index.js';
import { type DialogFailure, DialogFailureBanner } from './DialogFailure.js';

interface DataPropertiesDialogProps {
  initialMeta: DataEditable;
  isPending: boolean;
  onClose: () => void;
  /**
   * Resolves with the failure when nothing was saved, which the dialog shows. Rejects with an
   * {@link ApplyClashError} when the same fields changed meanwhile; the dialog loads theirs.
   */
  onSave: (meta: DataEditable) => Promise<DialogFailure | undefined>;
}

export function DataPropertiesDialog({ initialMeta, isPending, onClose, onSave }: DataPropertiesDialogProps) {
  // Convert DataMeta to form values
  const initialValues = useMemo(
    () => ({
      title: initialMeta.title || '',
      description: initialMeta.description || '',
      category: initialMeta.category || '',
      tags: initialMeta.tags || [],
    }),
    [initialMeta],
  );

  const [formValues, setFormValues] = useState<Record<string, unknown>>(initialValues);
  const [saveError, setSaveError] = useState<DialogFailure | null>(null);

  // Reset form when initialMeta changes (e.g., different entry selected)
  useEffect(() => {
    setFormValues(initialValues);
  }, [initialValues]);

  const handleSave = async () => {
    // SchemaForm returns tags as array directly
    const tags = (formValues.tags as string[]) || [];
    const filteredTags = tags.filter((tag) => tag.trim().length > 0);

    const meta: DataEditable = {
      title: ((formValues.title as string) || '').trim(),
      description: ((formValues.description as string) || '').trim() || undefined,
      category: ((formValues.category as string) || '').trim() || undefined,
      tags: filteredTags.length > 0 ? filteredTags : undefined,
    };

    setSaveError(null);
    try {
      setSaveError((await onSave(meta)) ?? null);
    } catch (error) {
      // A clash loads the other value of each clashing field, so the next Save starts from it.
      if (error instanceof ApplyClashError) {
        setFormValues((values) => withTheirs(values, error.fields));
      }
      setSaveError({ message: error instanceof Error ? error.message : 'Saving failed. Try again.' });
    }
  };

  const canSave = typeof formValues.title === 'string' && formValues.title.trim().length > 0;

  return (
    <Dialog.Root open={true} onOpenChange={(open) => open || isPending || onClose()}>
      <Dialog.Content size="sm" data-testid="properties-dialog">
        <Dialog.Header title="Edit Data Properties" closeDisabled={isPending} />
        <Dialog.Body className="flex flex-col gap-4">
          <SchemaForm fields={dataEditableFields} values={formValues} onChange={setFormValues} />
          {saveError && <DialogFailureBanner failure={saveError} />}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave()}
            disabled={!canSave || isPending}
            focusableWhenDisabled={isPending}
            data-testid="save-properties-submit"
          >
            {isPending ? 'Saving...' : 'Save'}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
