import { Upload01Icon } from '@conloca/ui';
import { useState } from 'react';
import type { AssetEntry } from '../../hooks/index.js';
import { getUIConfig } from '../../ui-config.js';
import * as Dialog from '../dialog.js';
import { Button } from '../ui/index.js';
import { FolderTreeSidebar } from './FolderTreeSidebar.js';
import { MediaLibrary } from './MediaLibrary.js';
import { UploadModal } from './UploadModal.js';

interface ImagePickerProps {
  isOpen: boolean;
  onSelect: (asset: AssetEntry) => void;
  onClose: () => void;
  /** Opened from the text editor: moving into the picker or its upload dialog is not leaving the text. */
  editorDialog?: boolean;
  /** Where focus goes as the picker closes; by default, back where it was when the picker opened. */
  finalFocus?: Dialog.ContentProps['finalFocus'];
}

/**
 * Generic image picker modal with folder tree, media grid, and upload.
 * Renders a 3-panel modal: folder tree sidebar, image grid, and header with Upload button.
 * Callers are responsible for path construction from the selected AssetEntry.
 */
export function ImagePicker({ isOpen, onSelect, onClose, editorDialog = false, finalFocus }: ImagePickerProps) {
  const [currentFolder, setCurrentFolder] = useState('/');
  const [showUpload, setShowUpload] = useState(false);
  // Host-injected serve base for thumbnails; undefined in astro-cms /
  // local dev so the grid's AssetCards keep their built-in default.
  const assetsBasePath = getUIConfig().assetsBasePath;

  // Handle asset selection - delegate to caller
  const handleAssetSelect = (asset: AssetEntry) => {
    onSelect(asset);
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => open || onClose()}>
      <Dialog.Content
        size="lg"
        className="h-[calc(var(--conloca-ds-visual-height,100dvh)-2rem)]"
        data-editor-dialog={editorDialog ? '' : undefined}
        finalFocus={finalFocus}
      >
        <Dialog.Header title="Select Image" />
        <div className="flex justify-end px-6 pt-4">
          <Button variant="primary" size="sm" onClick={() => setShowUpload(true)}>
            <Upload01Icon className="w-4 h-4" />
            Upload
          </Button>
        </div>

        {/* Content - two-panel layout */}
        <div className="flex flex-1 min-h-[4.5rem] mt-4 border-t border-line">
          {/* Left sidebar - folder tree */}
          <FolderTreeSidebar currentFolder={currentFolder} onFolderSelect={setCurrentFolder} />

          {/* Center - media grid */}
          <div className="flex-1 p-4 overflow-y-auto">
            <MediaLibrary
              folder={currentFolder}
              mode="picker"
              assetsBasePath={assetsBasePath}
              showToolbar={true}
              onSelect={handleAssetSelect}
            />
          </div>
        </div>

        {/* Upload Modal, nested: it stacks on top and returns focus here. */}
        <UploadModal
          isOpen={showUpload}
          editorDialog={editorDialog}
          folder={currentFolder}
          onClose={() => setShowUpload(false)}
          onUploadComplete={() => {
            setShowUpload(false);
            // MediaLibrary will auto-refresh via React Query invalidation
          }}
        />
      </Dialog.Content>
    </Dialog.Root>
  );
}
