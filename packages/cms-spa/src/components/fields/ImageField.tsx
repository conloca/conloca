import type { DraftRequest } from '@conloca/mdx';
import { FolderIcon } from '@conloca/ui';
import { useEffect, useRef, useState } from 'react';
import type { AssetEntry } from '../../hooks/index.js';
import { trackDraft } from '../../selected-block.js';
import { useUnsavedWork } from '../../unsaved-work.js';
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
 * - Uses local state, reported on blur and on Enter, to prevent Puck re-render focus loss; a save has the address
 *   written first (`trackDraft`)
 * - Text being typed stays when a new value arrives; a field with none shows that value at once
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
  const given = value || '';
  const [localValue, setLocalValue] = useState(given);
  useUnsavedWork(localValue !== given);

  // The value last dealt with, and the text the field took from it or reported over it: text that differs from that is
  // still being typed, so a new value waits for it. The field's own report can come back late, after more was typed.
  // Taken while rendering, since an effect runs after the value shows and would replace what was typed in between.
  const [taken, setTaken] = useState({ given, text: given });
  if (given !== taken.given && (localValue === taken.text || localValue === given || given === taken.text)) {
    setTaken({ given, text: given });
    if (localValue === taken.text) setLocalValue(given);
  }
  // Holds a report until the render after it, so that nothing is reported twice.
  const written = useRef(taken.text);
  written.current = taken.text;
  const report = (text: string) => {
    written.current = text;
    setTaken({ given, text });
    onChange(text);
  };

  const handleSelect = (asset: AssetEntry) => {
    const assetPath = assetRefOf(asset);
    report(assetPath);
    setLocalValue(assetPath);
    setModalOpen(false);
  };

  const commit = (request: DraftRequest) => {
    // Only update if value actually changed to avoid unnecessary re-renders
    if (localValue === written.current) return false;
    if (request !== 'check') report(localValue);
    return true;
  };
  const latestCommit = useRef(commit);
  latestCommit.current = commit;
  useEffect(() => trackDraft((request) => latestCommit.current(request)), []);

  return (
    <div>
      <div className="flex gap-2">
        <Input
          id={inputId}
          size="sm"
          type="text"
          value={localValue}
          onChange={(e) => setLocalValue(e.target.value)}
          onBlur={() => commit('write')}
          onKeyDown={(e) => {
            // Enter submits a form around the field while the field keeps its focus: report first, so the form has the text.
            if (e.key === 'Enter') commit('write');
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
