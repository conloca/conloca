// IMPORTANT: Import gurx hooks from @mdxeditor/editor, NOT from @mdxeditor/gurx directly.
// @mdxeditor/editor re-exports gurx, and using that ensures we get the same module instance
// as the editor internals, avoiding React context isolation issues.
import {
  activeEditor$,
  closeImageDialog$,
  imageDialogState$,
  insertImage$,
  useCellValue,
  usePublisher,
} from '@mdxeditor/editor';
import type { AssetEntry } from '../../hooks/index.js';
import { assetRefOf } from '../../utils/asset-url.js';
import { ImagePicker } from '../media/ImagePicker.js';

/**
 * MDX-specific thin wrapper around ImagePicker.
 * Bridges MDXEditor gurx signals to the generic ImagePicker component.
 */
export function ImagePickerDialog() {
  const state = useCellValue(imageDialogState$);
  const insertImage = usePublisher(insertImage$);
  const closeDialog = usePublisher(closeImageDialog$);
  // The text the picture is for, where typing goes on: not the menu or button that opened the picker.
  const editor = useCellValue(activeEditor$);

  const handleSelect = (asset: AssetEntry) => {
    // Insert image at cursor - no alt text per CONTEXT.md
    insertImage({ src: assetRefOf(asset) });
    closeDialog();
  };

  return (
    <ImagePicker
      isOpen={state.type !== 'inactive'}
      onSelect={handleSelect}
      onClose={() => closeDialog()}
      editorDialog
      finalFocus={() => editor?.getRootElement() ?? true}
    />
  );
}
