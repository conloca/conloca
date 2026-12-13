import { Banner, Button, DialogRoot, FolderIcon, IconButton, SheetContent, Upload01Icon, X01Icon } from '@conloca/ui';
import { useEffect, useState } from 'react';
import type { AssetEntry } from '../../hooks/index.js';
import { useBulkDeleteAssets, useMoveAssets } from '../../hooks/index.js';
import { getUIConfig } from '../../ui-config.js';
import { assetPath, buildAssetPath } from '../../utils/asset-url.js';
import { DeleteConfirmDialog, MoveFolderDialog } from '../dialogs/index.js';
import {
  AssetDetailSidebar,
  AssetUsageList,
  BulkActionBar,
  FolderNav,
  FolderTreeSidebar,
  MediaToolbar,
  UploadModal,
} from '../media/index.js';
import { MediaGrid } from '../media/MediaLibrary.js';
import type { FileTypeFilter, SortOption } from '../media/MediaToolbar.js';
import { type MediaFolder, useMediaFolder } from './useMediaFolder.js';

/**
 * Full-page media management: the folder tree on the left (from 1280px; below that a "Folders" button opens it as a
 * sheet), the asset grid, and an asset's details as a sheet over the grid.
 */
export function MediaPage() {
  const folder = useMediaFolder();
  return <MediaPageContent {...folder} />;
}

export function MediaPageContent({ currentFolder, setCurrentFolder, folderListing }: MediaFolder) {
  // Host-injected serve base for thumbnails; undefined in astro-cms /
  // local dev so AssetCard / AssetDetailSidebar keep their built-in default.
  const assetsBasePath = getUIConfig().assetsBasePath;

  // Selection mode state
  const [isSelectMode, setIsSelectMode] = useState(false);

  // Selection state
  const [selectedAssets, setSelectedAssets] = useState<Set<string>>(new Set());
  // The picture whose details are open, by its folder and name: a namesake in another folder is another picture
  const [detailPath, setDetailPath] = useState<string | null>(null);

  // Toolbar state (lifted from MediaLibrary for direct control)
  const [search, setSearch] = useState('');
  const [fileType, setFileType] = useState<FileTypeFilter>('all');
  const [sort, setSort] = useState<SortOption>('date-newest');

  // Dialog state
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showUploadModal, setShowUploadModal] = useState(false);
  // Whether the pages using the selected images are known: a bulk move or delete waits until they are shown.
  const [usageSettled, setUsageSettled] = useState(false);

  // Bulk delete state: how many went, and the paths that did not
  const [bulkDeleteResult, setBulkDeleteResult] = useState<{ success: number; failed: string[] } | null>(null);
  const [showFailed, setShowFailed] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);

  // Queries and mutations
  // Selected in the folder on screen; a name alone could match a file in another folder
  const selectedPaths = Array.from(selectedAssets, (filename) => assetPath(currentFolder, filename));
  const moveAssets = useMoveAssets();
  const bulkDelete = useBulkDeleteAssets();

  // Read from the listing the grid shows, so the details follow each save
  const listing = folderListing.data;
  const selectedAsset = listing?.assets.find((asset) => assetPath(asset.folder, asset.filename) === detailPath);

  // Reconcile against the full folder, not the filtered grid, before a bulk action can use the new listing.
  const assets = listing?.assets;
  const [previousAssets, setPreviousAssets] = useState(assets);
  if (assets !== previousAssets) {
    setPreviousAssets(assets);
    if (assets && selectedAssets.size) {
      const remaining = new Set<string>();
      for (const { filename } of assets) {
        if (selectedAssets.has(filename)) remaining.add(filename);
      }
      if (remaining.size !== selectedAssets.size) setSelectedAssets(remaining);
      if (!remaining.size) {
        setShowMoveDialog(false);
        setShowDeleteConfirm(false);
      }
    }
  }

  // A picture gone from the listing closes its details for good, so a new picture that takes its
  // name does not open them by itself
  useEffect(() => {
    if (listing && detailPath && !selectedAsset) setDetailPath(null);
  }, [listing, detailPath, selectedAsset]);

  // Toggle asset in selection set
  const handleToggleSelect = (filename: string) => {
    setSelectedAssets((prev) => {
      const next = new Set(prev);
      if (next.has(filename)) {
        next.delete(filename);
      } else {
        next.add(filename);
      }
      return next;
    });
  };

  // A selection and the open details belong to the folder on screen: bulk move and delete act on that folder
  const handleFolderChange = (folder: string) => {
    setFoldersOpen(false);
    if (folder === currentFolder) return;
    setCurrentFolder(folder);
    setSelectedAssets(new Set());
    setDetailPath(null);
  };

  // Click handler with mode awareness
  const handleAssetClick = (asset: AssetEntry) => {
    if (isSelectMode) {
      handleToggleSelect(asset.filename);
    } else {
      setDetailPath(assetPath(asset.folder, asset.filename)); // Open detail sidebar
    }
  };

  // Enter select mode
  const handleEnterSelectMode = () => {
    setIsSelectMode(true);
    setDetailPath(null); // Close detail sidebar when entering select mode
  };

  // Exit select mode and clear selection
  const handleExitSelectMode = () => {
    setSelectedAssets(new Set());
    setIsSelectMode(false);
  };

  // Bulk delete selected assets
  const handleBulkDelete = async () => {
    setBulkDeleteResult(null);
    setShowFailed(false);

    const result = await bulkDelete.mutateAsync(selectedPaths);
    setBulkDeleteResult({ success: result.successCount, failed: result.failed });

    if (result.successCount > 0) {
      setSelectedAssets(new Set());
    }
    setShowDeleteConfirm(false);
  };

  // Bulk move selected assets
  const handleBulkMove = async (targetFolder: string) => {
    const filenames = Array.from(selectedAssets);
    const result = await moveAssets.mutateAsync({ filenames, sourceFolder: currentFolder, targetFolder });
    // Some content clients answer a refused move with a result instead of an error,
    // possibly after moving part of the batch.
    if (!result.success) {
      if (result.moved) {
        // The assets that did move have left this folder; keep the rest selected for a retry.
        await folderListing.refetch();
      }
      const partly = result.moved
        ? `Moved ${result.moved} of ${filenames.length} assets; the rest could not be moved.`
        : '';
      throw new Error(result.error ?? partly);
    }
    setSelectedAssets(new Set());
    setShowMoveDialog(false);
  };

  // Clear selection and exit select mode
  const handleClearSelection = () => {
    setSelectedAssets(new Set());
    setIsSelectMode(false);
  };

  // Close detail sidebar
  const handleCloseDetail = () => {
    setDetailPath(null);
  };

  // A full success goes away by itself after 5 seconds; a partial failure stays until dismissed.
  useEffect(() => {
    if (!bulkDeleteResult || bulkDeleteResult.failed.length > 0) return;
    const timer = setTimeout(() => setBulkDeleteResult(null), 5000);
    return () => clearTimeout(timer);
  }, [bulkDeleteResult]);

  return (
    <div className="flex h-full">
      {/* Left: Folder tree sidebar, from 1280px; `max-[1280px]` is width < 1280px, the exact complement of the
          Folders button's `min-[1280px]`, so one of the two always shows */}
      <div className="h-full max-[1280px]:hidden">
        <FolderTreeSidebar currentFolder={currentFolder} onFolderSelect={handleFolderChange} />
      </div>
      <DialogRoot open={foldersOpen} onOpenChange={setFoldersOpen}>
        <SheetContent side="left" width="nav" aria-label="Folders">
          <FolderTreeSidebar
            fill
            currentFolder={currentFolder}
            onFolderSelect={handleFolderChange}
            onClose={() => setFoldersOpen(false)}
          />
        </SheetContent>
      </DialogRoot>

      {/* Center: Main content area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="p-6 pb-0">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl leading-8 font-semibold text-foreground">Media</h1>
            <Button size="sm" variant="secondary" className="min-[1280px]:hidden" onClick={() => setFoldersOpen(true)}>
              <FolderIcon />
              Folders
            </Button>
            <span className="flex-1" />
            <Button size="md" onClick={() => setShowUploadModal(true)}>
              <Upload01Icon />
              Upload
            </Button>
          </div>

          {/* Below 1280px the tree is behind the Folders button: the path says which folder the grid shows. */}
          <div className="mb-4 min-[1280px]:hidden" data-testid="current-folder">
            <FolderNav currentFolder={currentFolder} onNavigate={handleFolderChange} />
          </div>

          {/* Toolbar with Select/Done toggle */}
          <MediaToolbar
            search={search}
            onSearchChange={setSearch}
            fileType={fileType}
            onFileTypeChange={setFileType}
            sort={sort}
            onSortChange={setSort}
            isSelectMode={isSelectMode}
            onEnterSelectMode={handleEnterSelectMode}
            onExitSelectMode={handleExitSelectMode}
          />
        </div>

        {/* Bulk delete result banner */}
        {bulkDeleteResult && (
          <Banner
            variant={bulkDeleteResult.failed.length > 0 ? 'warning' : 'success'}
            layout="inline"
            className="mx-6 mt-2"
            actions={
              <>
                {bulkDeleteResult.failed.length > 0 ? (
                  <Button size="sm" variant="secondary" onClick={() => setShowFailed((shown) => !shown)}>
                    {showFailed ? 'Hide failed' : 'Show failed'}
                  </Button>
                ) : null}
                <IconButton
                  icon={X01Icon}
                  label="Dismiss"
                  size="sm"
                  tooltipAlign="end"
                  onClick={() => setBulkDeleteResult(null)}
                />
              </>
            }
          >
            {bulkDeleteResult.success} deleted
            {bulkDeleteResult.failed.length > 0 ? `, ${bulkDeleteResult.failed.length} failed` : ''}
            {showFailed ? (
              <ul className="mt-1">
                {bulkDeleteResult.failed.map((path) => (
                  <li key={path}>{path.slice(path.lastIndexOf('/') + 1)}</li>
                ))}
              </ul>
            ) : null}
          </Banner>
        )}

        {/* Media Library (grid) - flex-1 to fill space */}
        <div className="flex-1 overflow-auto px-6 pt-4 pb-6">
          <MediaGrid
            folder={currentFolder}
            listing={folderListing}
            assetsBasePath={assetsBasePath}
            selectedAssets={isSelectMode ? selectedAssets : undefined}
            onAssetClick={handleAssetClick}
            showToolbar={false}
            search={search}
            fileType={fileType}
            sort={sort}
          />
        </div>

        {/* Bulk action bar (select mode with selection) */}
        {isSelectMode && selectedAssets.size > 0 && (
          <BulkActionBar
            count={selectedAssets.size}
            onDelete={() => setShowDeleteConfirm(true)}
            onMove={() => setShowMoveDialog(true)}
            onClear={handleClearSelection}
          />
        )}
      </div>

      {/* Right: Asset detail sidebar (only in view mode with selection). Keyed by
          the asset's path: another asset gets a fresh panel whose fields start
          from its record, while a reload of the same asset keeps what is typed. */}
      {!isSelectMode && selectedAsset && (
        <AssetDetailSidebar
          key={buildAssetPath(selectedAsset.folder, selectedAsset.filename)}
          asset={selectedAsset}
          assetsBasePath={assetsBasePath}
          onClose={handleCloseDetail}
          onAssetDeleted={handleCloseDetail}
        />
      )}

      {/* Move dialog */}
      <MoveFolderDialog
        isOpen={showMoveDialog}
        assetCount={selectedAssets.size}
        currentFolder={currentFolder}
        onMove={handleBulkMove}
        onCancel={() => setShowMoveDialog(false)}
        isMoving={moveAssets.isPending}
        confirmDisabled={!usageSettled}
      >
        <AssetUsageList paths={selectedPaths} onSettled={setUsageSettled} />
      </MoveFolderDialog>

      {/* Delete confirmation dialog */}
      <DeleteConfirmDialog
        isOpen={showDeleteConfirm}
        title="Delete Assets"
        message={`Are you sure you want to delete ${selectedAssets.size} selected asset${selectedAssets.size !== 1 ? 's' : ''}?`}
        onConfirm={handleBulkDelete}
        onCancel={() => setShowDeleteConfirm(false)}
        isDeleting={bulkDelete.isPending}
        confirmDisabled={!usageSettled}
      >
        <AssetUsageList paths={selectedPaths} onSettled={setUsageSettled} />
      </DeleteConfirmDialog>

      {/* Upload modal */}
      <UploadModal isOpen={showUploadModal} onClose={() => setShowUploadModal(false)} folder={currentFolder} />
    </div>
  );
}
