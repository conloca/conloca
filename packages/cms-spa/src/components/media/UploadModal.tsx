import { File01Icon, Upload01Icon } from '@conloca/ui';
import { useEffect } from 'react';
import { ACCEPTED_TYPES, uploadFailure, useUploadFlow } from '../../hooks/index.js';
import * as Dialog from '../dialog.js';
import { WindowRoot } from '../dialogs/WindowRoot.js';
import { AssetTile, Banner, Button, DropZone, Input, Progress, TabPanel, Tabs } from '../ui/index.js';

interface UploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  folder: string;
  onUploadComplete?: () => void;
  /** Opened from the text editor's picture picker: moving into it is not leaving the text. */
  editorDialog?: boolean;
}

export function UploadModal({ isOpen, onClose, folder, onUploadComplete, editorDialog = false }: UploadModalProps) {
  const {
    activeTab,
    setActiveTab,
    pendingFile,
    altText,
    setAltText,
    importUrl,
    setImportUrl,
    uploadProgress,
    previewUrl,
    isUploading,
    error,
    refused,
    uploadMutationIsPending,
    importMutationIsPending,
    handleFiles,
    handleUpload,
    handleImportUrl,
    handleCancel,
    reset,
  } = useUploadFlow({ folder, onUploadComplete, onSuccess: onClose });

  // Reset state when modal closes
  useEffect(() => {
    if (!isOpen) {
      reset();
    }
  }, [isOpen, reset]);

  return (
    // It stays until the answer arrives, which shows here and nowhere else.
    <WindowRoot open={isOpen} pending={isUploading} onClose={onClose}>
      {/* Its top edge is pinned (about where the centred first tab puts it) and only the bottom moves, so a tab, a
          picked file or an error never shifts the tabs under the pointer. */}
      <Dialog.Content
        size="md"
        data-editor-dialog={editorDialog ? '' : undefined}
        className="[--upload-top:max(1rem,calc(var(--conloca-ds-visual-height,100dvh)/2-11rem))] top-(--upload-top) translate-y-0 max-h-[calc(var(--conloca-ds-visual-height,100dvh)-var(--upload-top)-1rem)]"
      >
        <Dialog.Header title="Upload Assets" closeDisabled={isUploading} />
        <Dialog.Body>
          <Tabs
            value={activeTab}
            onValueChange={(tab) => setActiveTab(tab === 'url' ? 'url' : 'file')}
            tabs={[
              { value: 'file', label: 'Upload file' },
              { value: 'url', label: 'From URL' },
            ]}
          >
            <TabPanel value="file">
              {/* Multi-file upload progress */}
              {uploadProgress && (
                <div className="mb-4 p-3 rounded-md border border-line">
                  <p className="text-sm font-medium text-grey-01 dark:text-grey-12">
                    {uploadProgress.inProgress
                      ? `Uploading ${uploadProgress.total} files...`
                      : `Upload complete: ${uploadProgress.completed}/${uploadProgress.total} succeeded`}
                  </p>
                  {uploadProgress.failed.length > 0 && (
                    <div role="alert" className="text-sm text-warning mt-1">
                      {uploadProgress.failed.length} file(s) failed to upload
                      <ul className="mt-1 list-disc pl-5 wrap-anywhere">
                        {uploadProgress.failed.map((line, index) => (
                          // Two files may share a name and a reason.
                          // biome-ignore lint/suspicious/noArrayIndexKey: lines are only ever added at the end.
                          <li key={index}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="mt-2">
                    <Progress
                      label="Upload progress"
                      value={uploadProgress.completed + uploadProgress.failed.length}
                      max={uploadProgress.total}
                    />
                  </div>
                </div>
              )}

              {pendingFile ? (
                <div className="space-y-4">
                  {/* File preview */}
                  <div className="flex items-start gap-3">
                    <div className="w-24 shrink-0">
                      {/* A refused file may be no image the browser can show: its icon stands in. */}
                      <AssetTile src={refused ? null : previewUrl} name={pendingFile.name}>
                        {refused ? (
                          <File01Icon
                            aria-hidden="true"
                            className="pointer-events-none absolute top-0 left-0 aspect-square h-auto w-full p-[25%] text-muted"
                          />
                        ) : null}
                      </AssetTile>
                    </div>
                    <p className="text-xs leading-4 text-muted">{(pendingFile.size / 1024).toFixed(1)} KB</p>
                  </div>

                  {/* Alt text field */}
                  <div>
                    <label
                      htmlFor="alt-text"
                      className="block text-xs text-grey-04 dark:text-grey-07 uppercase tracking-wide mb-1"
                    >
                      Alt Text
                    </label>
                    <Input
                      size="sm"
                      id="alt-text"
                      type="text"
                      disabled={isUploading}
                      value={altText}
                      onChange={(e) => setAltText(e.target.value)}
                      placeholder="Describe the image for accessibility"
                    />
                  </div>
                </div>
              ) : (
                <fieldset disabled={isUploading} className="min-w-0 disabled:opacity-50">
                  <DropZone onFiles={handleFiles} accept={ACCEPTED_TYPES}>
                    <Upload01Icon className="mx-auto h-10 w-10 text-muted" />
                    <p className="mt-2 text-sm text-muted">Drag and drop images here, or click to browse</p>
                    <p className="mt-1 text-xs text-muted">
                      JPEG, PNG, GIF, WebP, SVG, AVIF, ICO - Multiple files supported
                    </p>
                  </DropZone>
                </fieldset>
              )}
            </TabPanel>

            <TabPanel value="url">
              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="import-url"
                    className="block text-xs text-grey-04 dark:text-grey-07 uppercase tracking-wide mb-1"
                  >
                    Image URL
                  </label>
                  <Input
                    size="sm"
                    id="import-url"
                    type="url"
                    disabled={isUploading}
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                    placeholder="https://example.com/image.jpg"
                  />
                </div>
                <div>
                  <label
                    htmlFor="url-alt-text"
                    className="block text-xs text-grey-04 dark:text-grey-07 uppercase tracking-wide mb-1"
                  >
                    Alt Text
                  </label>
                  <Input
                    size="sm"
                    id="url-alt-text"
                    type="text"
                    disabled={isUploading}
                    value={altText}
                    onChange={(e) => setAltText(e.target.value)}
                    placeholder="Describe the image for accessibility"
                  />
                </div>
              </div>
            </TabPanel>
          </Tabs>

          {error && (
            <Banner variant="danger" layout="inline" className="mt-4">
              {uploadFailure(error)}
            </Banner>
          )}
        </Dialog.Body>

        <Dialog.Footer>
          <Button variant="ghost" size="sm" onClick={pendingFile ? handleCancel : onClose} disabled={isUploading}>
            {pendingFile ? 'Clear' : 'Cancel'}
          </Button>
          {activeTab === 'file' ? (
            <Button
              variant="primary"
              size="sm"
              onClick={handleUpload}
              disabled={isUploading || !pendingFile || refused}
              focusableWhenDisabled={isUploading}
              className="flex items-center gap-2"
            >
              <Upload01Icon className="w-4 h-4" />
              {uploadMutationIsPending ? 'Uploading...' : 'Upload'}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={handleImportUrl}
              disabled={isUploading || !importUrl.trim()}
              className="flex items-center gap-2"
            >
              <Upload01Icon className="w-4 h-4" />
              {importMutationIsPending ? 'Importing...' : 'Import'}
            </Button>
          )}
        </Dialog.Footer>
      </Dialog.Content>
    </WindowRoot>
  );
}
