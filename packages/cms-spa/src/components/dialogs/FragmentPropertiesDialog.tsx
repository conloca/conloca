import type { FragmentEditable } from '@conloca/content-api-client';
import { useEffect, useMemo, useState } from 'react';
import { fragmentEditableFields } from '../../content-form-fields.js';
import { useUnsavedWork } from '../../unsaved-work.js';
import { ApplyClashError, withTheirs } from '../../utils/apply-clash.js';
import * as Dialog from '../dialog.js';
import { useHoldsDrafts } from '../editor/use-page-body.js';
import { SchemaForm } from '../forms/SchemaForm.js';
import { Button } from '../ui/index.js';
import { type DialogFailure, DialogFailureBanner } from './DialogFailure.js';

interface FragmentPropertiesDialogProps {
  isOpen: boolean;
  fragmentTitle: string;
  currentMeta: FragmentEditable;
  /**
   * Resolves with the failure when nothing was saved, which the dialog shows. Rejects with an
   * {@link ApplyClashError} when the same fields changed meanwhile; the dialog loads theirs.
   */
  onSave: (meta: FragmentEditable) => Promise<DialogFailure | undefined>;
  onCancel: () => void;
  isSaving?: boolean;
}

export function FragmentPropertiesDialog({
  isOpen,
  fragmentTitle,
  currentMeta,
  onSave,
  onCancel,
  isSaving,
}: FragmentPropertiesDialogProps) {
  // Convert FragmentMeta to form values
  const initialValues = useMemo(
    () => ({
      title: currentMeta.title || fragmentTitle,
      description: currentMeta.description || '',
      category: currentMeta.category || '',
      tags: currentMeta.tags || [],
    }),
    [currentMeta, fragmentTitle],
  );

  const [formValues, setFormValues] = useState<Record<string, unknown>>(initialValues);
  const drafts = useHoldsDrafts();
  useUnsavedWork(isOpen && (drafts || JSON.stringify(formValues) !== JSON.stringify(initialValues)), true);
  const [saveError, setSaveError] = useState<DialogFailure | null>(null);

  // Reset form when dialog opens with new data
  useEffect(() => {
    if (isOpen) {
      setFormValues(initialValues);
      setSaveError(null);
    }
  }, [isOpen, initialValues]);

  const handleSave = async () => {
    // SchemaForm returns tags as array directly
    const tags = (formValues.tags as string[]) || [];
    const filteredTags = tags.filter((tag) => tag.trim().length > 0);

    const meta: FragmentEditable = {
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
    <Dialog.Root open={isOpen} onOpenChange={(open) => open || isSaving || onCancel()}>
      <Dialog.Content size="sm" data-testid="properties-dialog">
        <Dialog.Header title="Edit Fragment Properties" closeDisabled={isSaving} />
        <Dialog.Body className="flex flex-col gap-4">
          <SchemaForm fields={fragmentEditableFields} values={formValues} onChange={setFormValues} />
          {saveError && <DialogFailureBanner failure={saveError} />}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onCancel} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave()}
            disabled={!canSave || isSaving}
            data-testid="save-properties-submit"
          >
            {isSaving ? 'Saving...' : 'Save'}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
