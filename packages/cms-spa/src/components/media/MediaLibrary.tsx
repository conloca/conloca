import type { FolderListing } from '@conloca/content-api-client';
import { Alert01Icon } from '@conloca/ui';
import type { UseQueryResult } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { type AssetEntry, useAssetFolders } from '../../hooks/index.js';
import { Button, Skeleton, SkeletonGroup } from '../ui/index.js';
import { AssetCard } from './AssetCard.js';
import type { FileTypeFilter, SortOption } from './MediaToolbar.js';
import { MediaToolbar } from './MediaToolbar.js';

// Medium thumbnails, at least 140px, sharing out the whole width. auto-fill keeps the tracks the same however many
// tiles fill them, so the loading tiles and the loaded thumbnails share one set of columns.
const ASSET_GRID = 'grid gap-4 grid-cols-[repeat(auto-fill,minmax(140px,1fr))]';

interface MediaLibraryProps {
  /** Initial folder path */
  folder?: string;
  /** Show toolbar with search, filter, sort */
  showToolbar?: boolean;
  /** Mode: 'page' for standalone page, 'picker' for modal selection */
  mode?: 'page' | 'picker';
  /** Base path for asset URLs */
  assetsBasePath?: string;
  /** Selected asset filenames; given only in select mode, where tiles become toggle buttons. */
  selectedAssets?: Set<string>;
  /** Called when asset is single-clicked (receives full asset for view mode detail) */
  onAssetClick?: (asset: AssetEntry) => void;
  /** Called when asset is double-clicked (for detail view) */
  onAssetDoubleClick?: (asset: AssetEntry) => void;
  /** For picker mode: called when user selects an asset */
  onSelect?: (asset: AssetEntry) => void;
  /** External search value (when toolbar is external) */
  search?: string;
  /** External file type filter (when toolbar is external) */
  fileType?: FileTypeFilter;
  /** External sort option (when toolbar is external) */
  sort?: SortOption;
}

export function MediaLibrary(props: MediaLibraryProps) {
  const listing = useAssetFolders(props.folder ?? '/');
  return <MediaGrid {...props} listing={listing} />;
}

export function MediaGrid({
  listing: { data, isLoading, error, isPaused, refetch },
  folder: initialFolder = '/',
  showToolbar = true,
  mode = 'page',
  assetsBasePath,
  selectedAssets,
  onAssetClick,
  onAssetDoubleClick,
  onSelect,
  search: externalSearch,
  fileType: externalFileType,
  sort: externalSort,
}: MediaLibraryProps & { listing: UseQueryResult<FolderListing> }) {
  // Internal toolbar state (used when showToolbar=true and no external values)
  const [internalSearch, setInternalSearch] = useState('');
  const [internalFileType, setInternalFileType] = useState<FileTypeFilter>('all');
  const [internalSort, setInternalSort] = useState<SortOption>('date-newest');

  // Use external values when provided, otherwise use internal state
  const search = externalSearch ?? internalSearch;
  const fileType = externalFileType ?? internalFileType;
  const sort = externalSort ?? internalSort;

  // Offline before the first answer the listing waits paused, neither loading nor failed: it is no empty folder. A
  // failed refresh keeps the media already shown.
  const failure = data ? null : (error?.message ?? (isPaused ? 'You are offline. Reconnect to load the media.' : null));

  const assets = data?.assets ?? [];

  // Filter assets by search and file type
  const filteredAssets = useMemo(() => {
    let result = assets;

    // Search filter
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(
        (a) =>
          a.originalName.toLowerCase().includes(q) ||
          a.filename.toLowerCase().includes(q) ||
          a.alt?.toLowerCase().includes(q),
      );
    }

    // File type filter
    if (fileType !== 'all') {
      result = result.filter((a) => {
        if (fileType === 'images') {
          return a.mimeType.startsWith('image/') && a.mimeType !== 'image/svg+xml';
        }
        if (fileType === 'svg') {
          return a.mimeType === 'image/svg+xml';
        }
        return true;
      });
    }

    return result;
  }, [assets, search, fileType]);

  // Sort assets
  const sortedAssets = useMemo(() => {
    const sorted = [...filteredAssets];
    // An image with no known upload date sorts as the oldest.
    const time = (asset: AssetEntry) => Date.parse(asset.uploadedAt) || 0;

    switch (sort) {
      case 'date-newest':
        sorted.sort((a, b) => time(b) - time(a));
        break;
      case 'date-oldest':
        sorted.sort((a, b) => time(a) - time(b));
        break;
      case 'name-asc':
        sorted.sort((a, b) => a.filename.localeCompare(b.filename));
        break;
      case 'name-desc':
        sorted.sort((a, b) => b.filename.localeCompare(a.filename));
        break;
      case 'size-largest':
        sorted.sort((a, b) => b.size - a.size);
        break;
      case 'size-smallest':
        sorted.sort((a, b) => a.size - b.size);
        break;
    }

    return sorted;
  }, [filteredAssets, sort]);

  // Handle click on asset
  const handleAssetClick = (asset: AssetEntry) => {
    if (mode === 'picker') {
      // Picker mode: single select
      onSelect?.(asset);
    } else {
      // Page mode: call the asset click handler with full asset
      // Parent decides whether to toggle selection or open detail
      onAssetClick?.(asset);
    }
  };

  // Handle double-click on asset
  const handleAssetDoubleClick = (asset: AssetEntry) => {
    onAssetDoubleClick?.(asset);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Toolbar (only when using internal state) */}
      {showToolbar && externalSearch === undefined && (
        <MediaToolbar
          search={internalSearch}
          onSearchChange={setInternalSearch}
          fileType={internalFileType}
          onFileTypeChange={setInternalFileType}
          sort={internalSort}
          onSortChange={setInternalSort}
        />
      )}

      {failure ? (
        <div className="flex min-h-[400px] items-center justify-center">
          <div className="max-w-md text-center">
            <Alert01Icon className="mx-auto mb-4 h-12 w-12 text-red-04 dark:text-red-08" />
            <h2 className="mb-2 text-xl font-semibold text-grey-01 dark:text-grey-12">Failed to load media</h2>
            <p className="mb-4 text-grey-04 dark:text-grey-07">{failure}</p>
            <Button onClick={() => refetch()}>Try again</Button>
          </div>
        </div>
      ) : isLoading ? (
        <SkeletonGroup label="Loading media" className={ASSET_GRID}>
          {/* Each placeholder mirrors an AssetTile column (square, gap-1, 16px name line), so later rows land in place too. */}
          {[...Array(12).keys()].map((tile) => (
            <div key={tile} className="flex flex-col gap-1">
              <Skeleton shape="tile" className="rounded-[12px]" />
              <Skeleton />
            </div>
          ))}
        </SkeletonGroup>
      ) : (
        <>
          {sortedAssets.length === 0 ? (
            <div className="text-center py-12 text-grey-04 dark:text-grey-07">
              {assets.length > 0
                ? 'No assets match your filter.'
                : data?.folders.length
                  ? 'No files directly in this folder. Open one of its subfolders.'
                  : initialFolder === '/'
                    ? 'No assets yet. Click Upload to add your first image.'
                    : 'This folder is empty.'}
            </div>
          ) : (
            <div className={ASSET_GRID}>
              {sortedAssets.map((asset) => (
                <AssetCard
                  key={asset.filename}
                  asset={asset}
                  isSelected={selectedAssets?.has(asset.filename)}
                  onClick={() => handleAssetClick(asset)}
                  onDoubleClick={() => handleAssetDoubleClick(asset)}
                  assetsBasePath={assetsBasePath}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
