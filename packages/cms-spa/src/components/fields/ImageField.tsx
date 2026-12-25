import { FolderIcon } from '@conloca/ui';
import { useEffect, useState } from 'react';
import type { AssetEntry } from '../../hooks/index.js';
import { assetRefOf } from '../../utils/asset-url.js';
import { ImagePicker } from '../media/ImagePicker.js';
import { IconButton, Input } from '../ui/index.js';

interface ImageFieldRenderProps {
  inputId?: string;
  value: string;
  onChange: (value: string) => void;
  'aria-invalid'?: boolean;
  /** The id of a message about the value, which then describes the text field. */
  'aria-describedby'?: string;
}

/**
 * Puck custom field renderer for image URL input with media library integration.
 *
 * Features:
 * - URL text input with a Browse icon button beside it
 * - Clicking Browse opens ImagePicker for asset selection
 * - Uses local state, reported on blur and on Enter, to prevent Puck re-render focus loss
 * - No thumbnail preview (canvas already shows the image in the component)
 */
export function ImageFieldRender({
  value,
  onChange,
  inputId,
  'aria-invalid': invalid,
  'aria-describedby': describedBy,
}: ImageFieldRenderProps) {
  const [modalOpen, setModalOpen] = useState(false);

  // Local state for text input to prevent Puck re-render focus loss
  // Initialize from prop value, commit to Puck on blur or Enter
  const [localValue, setLocalValue] = useState(value || '');

  // Sync local state when prop value changes externally (e.g., picker selection)
  useEffect(() => {
    setLocalValue(value || '');
  }, [value]);

  const handleSelect = (asset: AssetEntry) => {
    const assetPath = assetRefOf(asset);
    onChange(assetPath);
    setLocalValue(assetPath);
    setModalOpen(false);
  };

  const report = () => {
    // Only update if value actually changed to avoid unnecessary re-renders
    if (localValue !== value) {
      onChange(localValue);
    }
  };

  return (
    <div>
      <div className="flex gap-2">
        <Input
          id={inputId}
          size="sm"
          type="text"
          value={localValue}
          onChange={(e) => setLocalValue(e.target.value)}
          onBlur={report}
          onKeyDown={(e) => {
            // Enter submits a form around the field while the field keeps its focus: report first, so the form has the text.
            if (e.key === 'Enter') report();
          }}
          placeholder="Image URL or path"
          className="flex-1"
          aria-invalid={invalid}
          aria-describedby={describedBy}
        />
        <IconButton
          icon={FolderIcon}
          label="Browse images"
          size="sm"
          variant="secondary"
          tooltipAlign="end"
          onClick={() => setModalOpen(true)}
        />
      </div>
      <ImagePicker isOpen={modalOpen} onSelect={handleSelect} onClose={() => setModalOpen(false)} />
    </div>
  );
}
