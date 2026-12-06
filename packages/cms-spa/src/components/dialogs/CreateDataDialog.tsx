import { useState } from 'react';
import { dataEditableFields } from '../../content-form-fields.js';
import * as Dialog from '../dialog.js';
import { SchemaForm } from '../forms/SchemaForm.js';
import { Banner, Button, Select } from '../ui/index.js';

interface CreateDataDialogProps {
  collections: string[];
  isPending: boolean;
  onClose: () => void;
  /** Rejects with why the entry cannot be created, which the dialog shows. */
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- SchemaForm's values: its fields' values, validated by the form.
  onCreate: (collection: string, values: Record<string, unknown>) => Promise<void>;
}

export function CreateDataDialog({ collections, isPending, onClose, onCreate }: CreateDataDialogProps) {
  const [selectedCollection, setSelectedCollection] = useState(collections[0] || '');
  const [formValues, setFormValues] = useState<Record<string, unknown>>({ title: '' });
  const [failure, setFailure] = useState<string | null>(null);

  const handleCreate = async () => {
    const title = ((formValues.title as string) || '').trim();
    if (!title || !selectedCollection) return;
    setFailure(null);
    try {
      await onCreate(selectedCollection, formValues);
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Failed to create data entry. Please try again.');
    }
  };

  const isValid = ((formValues.title as string) || '').trim() && selectedCollection;

  return (
    // The read of the collection's names shows its failure here, so the dialog stays until it answers.
    <Dialog.Root open onOpenChange={(open) => open || isPending || onClose()}>
      <Dialog.Content size="sm" data-testid="create-data-dialog">
        <Dialog.Header title="Create New Data Entry" closeDisabled={isPending} />
        <Dialog.Body className="flex flex-col gap-4">
          {/* A plain label: e2e drives the select by its `#data-collection` id, which Field would replace. */}
          <div className="flex flex-col gap-[6px]">
            <label htmlFor="data-collection" className="text-sm leading-5 font-medium text-foreground">
              Collection
            </label>
            <Select
              id="data-collection"
              value={selectedCollection}
              onChange={(e) => setSelectedCollection(e.target.value)}
            >
              {collections.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </Select>
          </div>
          <SchemaForm fields={dataEditableFields} values={formValues} onChange={setFormValues} />
          {failure && (
            <Banner variant="danger" layout="inline">
              {failure}
            </Banner>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button variant="ghost" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleCreate()}
            disabled={!isValid || isPending}
            focusableWhenDisabled={isPending}
            data-testid="create-data-submit"
          >
            {isPending ? 'Creating...' : 'Create'}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
