import { APIClientError, ErrorCodes, formatFileSize } from '@conloca/content-api-client';
import {
  DialogRoot,
  FolderDownloadIcon,
  SheetContent,
  Skeleton,
  SkeletonGroup,
  Trash01Icon,
  X01Icon,
} from '@conloca/ui';
import { type Dispatch, type SetStateAction, useEffect, useMemo, useState } from 'react';
import type { AssetEntry } from '../../hooks/index.js';
import { useAssetUsage, useDeleteAsset, useMoveAssets, useUpdateAssetMetadata } from '../../hooks/index.js';
import { AssetScopePill } from '../../media/AssetScopePill.js';
import { MediaIssueBadge } from '../../media/MediaIssueBadge.js';
import { useAssetScope } from '../../media/use-asset-scope.js';
import { useAssetServeSrc } from '../../media/use-asset-serve-src.js';
import { useMediaIssue } from '../../media/use-media-issue.js';
import { useUnsavedWork } from '../../unsaved-work.js';
import { buildAssetPath } from '../../utils/asset-url.js';
import { MoveFolderDialog } from '../dialogs/index.js';
import { Button, IconButton, Input } from '../ui/index.js';
import { AssetUsageList } from './AssetUsageList.js';

function formatDate(dateString: string): string {
  const date = new Date(dateString);
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** The tags in the field's comma-separated text. */
function parseTags(text: string): string[] {
  return text
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

/** The asset as it stands when a save was refused because someone else changed the field meanwhile, else null. */
function changedMeanwhile(error: Error): AssetEntry | null {
  if (!(error instanceof APIClientError) || error.code !== ErrorCodes.WRITE_ERROR) return null;
  // The refusal names the clashing `fields` and carries `current`, the asset entry it refused the save against; any
  // other write error is a failed save.
  const details: { fields?: string[]; current?: AssetEntry } | undefined = error.details;
  const current = details?.current;
  if (!Array.isArray(details?.fields) || typeof current !== 'object' || current === null) return null;
  return current;
}

type Metadata = { alt: string | null; tags: string[] | null };

type FieldValue = Metadata[keyof Metadata];

function fieldText(value: FieldValue): string {
  return Array.isArray(value) ? value.join(', ') : (value ?? '');
}

function sameValue(a: FieldValue, b: FieldValue): boolean {
  return (
    a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((tag, i) => tag === b[i]))
  );
}

/** One field per write. A listing reload may lag our save or contain somebody else's edit to the other field. */
function useMetadataField(
  field: keyof Metadata,
  path: string,
  stored: Metadata,
  setStored: Dispatch<SetStateAction<Metadata>>,
) {
  const [text, setText] = useState(() => fieldText(stored[field]));
  const { mutate, isPending, isPaused, error, reset } = useUpdateAssetMetadata();
  const conflict = error && changedMeanwhile(error);
  const value = useMemo(() => {
    // Commas in a stored tag are indistinguishable from separators in the input.
    if (text === fieldText(stored[field])) return stored[field];
    if (field === 'alt') return text || null;
    const tags = parseTags(text);
    return tags.length ? tags : null;
  }, [field, stored, text]);
  const changed = !sameValue(value, stored[field]);

  // A second blur or Escape can request another value before the first write finishes.
  // Only the last requested value follows it; typing alone must not submit another save.
  const [requested, setRequested] = useState<FieldValue>();
  useEffect(() => {
    if (requested === undefined || isPending) return;
    setRequested(undefined);
    if (sameValue(requested, stored[field])) return;
    mutate(
      { path, updates: { [field]: requested }, base: stored },
      {
        onSuccess: () => setStored((previous) => ({ ...previous, [field]: requested })),
        onError: (failure) => {
          setRequested(undefined);
          const current = changedMeanwhile(failure);
          if (current) setStored((previous) => ({ ...previous, [field]: current[field] ?? null }));
        },
      },
    );
  }, [requested, isPending, field, stored, path, mutate, setStored]);

  const save = () => {
    // A blur from closing must not retry a clash against the other author's new value.
    if (!conflict && (changed || isPending)) setRequested(value);
  };
  const change = (next: string) => {
    if (error) reset();
    setText(next);
  };
  let notice = null;
  if (changed && error) {
    const label = field === 'alt' ? 'Alt Text' : 'Tags';
    notice = conflict
      ? `Changed by someone else while you were editing. Check the new value and save again. ${label}: “${fieldText(conflict[field] ?? null)}”`
      : `Couldn't save what you typed. ${error.message}`;
  }
  return { text, change, save, changed, saving: isPending || requested !== undefined, isPaused, notice };
}

interface AssetDetailSidebarProps {
  /**
   * The asset's record as the folder listing currently holds it. The caller
   * keys the panel by the asset's path, so the fields below are seeded once
   * per asset and a reloaded record never overwrites what is being typed.
   */
  asset: AssetEntry;
  onClose: () => void;
  onAssetDeleted?: () => void;
  assetsBasePath?: string;
}

export function AssetDetailSidebar({
  asset,
  onClose,
  onAssetDeleted,
  assetsBasePath = '/__cms/api/assets/serve',
}: AssetDetailSidebarProps) {
  // Local form state
  const [stored, setStored] = useState<Metadata>(() => ({
    alt: asset.alt || null,
    tags: asset.tags?.length ? asset.tags : null,
  }));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [closing, setClosing] = useState(false);
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  // Whether the pages using this image are known, so a move or delete cannot be confirmed before they are shown.
  const [usageSettled, setUsageSettled] = useState(false);
  // Only with a host bridge: branch vs published scope. Returns null
  // when no host bridge is installed, so the pill is naturally hidden
  // in astro-cms / local dev.
  const scope = useAssetScope(asset.filename, asset.folder);
  // Only with a host bridge: host-reported media issue, if any.
  // Returns null when the host has no opinion or the asset is
  // healthy; the badge collapses to nothing in either case.
  const issue = useMediaIssue(asset.filename, asset.folder);
  const src = useAssetServeSrc(assetsBasePath, asset);
  // Folder + filename is the asset identity used by metadata, usage and delete routes.
  const path = useMemo(() => buildAssetPath(asset.folder, asset.filename), [asset.folder, asset.filename]);

  const alt = useMetadataField('alt', path, stored, setStored);
  const tags = useMetadataField('tags', path, stored, setStored);
  const typed = alt.changed || tags.changed;
  const saving = alt.saving || tags.saving;
  const notice =
    alt.isPaused || tags.isPaused ? "You're offline. Reconnect to save what you typed." : (alt.notice ?? tags.notice);
  useUnsavedWork(typed || saving, true);
  const deleteAsset = useDeleteAsset();
  const moveAssets = useMoveAssets();
  const { data: usageData, isLoading: isLoadingUsage } = useAssetUsage(path);

  // Derive folder from asset: use asset.folder if present, otherwise extract from filename path, default to '/'
  const assetFolder = useMemo(() => {
    if (asset.folder) return asset.folder;
    // If folder field missing, derive from filename (e.g., "images/photo.jpg" -> "/images")
    const lastSlash = asset.filename.lastIndexOf('/');
    if (lastSlash > 0) {
      return `/${asset.filename.substring(0, lastSlash)}`;
    }
    return '/'; // Root folder
  }, [asset.folder, asset.filename]);

  // Handle move to folder
  const handleMove = async (targetFolder: string) => {
    if (typed) throw new Error(notice ?? 'Save what you typed before moving this picture.');
    const result = await moveAssets.mutateAsync({
      filenames: [asset.filename],
      sourceFolder: assetFolder,
      targetFolder,
    });
    if (!result.success) throw new Error(result.error ?? 'Could not move the asset.');
    setShowMoveDialog(false);
    // The asset has left the folder this panel belongs to, so the panel closes with it.
    onClose();
  };

  // Escape need not blur a field. A click may already have sent it: wait for that same write.
  const close = () => {
    if (!typed && !saving) return onClose();
    setClosing(true);
    alt.save();
    tags.save();
  };
  useEffect(() => {
    if (!closing || saving) return;
    setClosing(false);
    if (!typed) onClose();
  }, [closing, saving, typed, onClose]);

  // Delete asset
  const handleDelete = () => {
    if (confirmDelete) {
      deleteAsset.mutate(path, {
        onSuccess: () => {
          onAssetDeleted?.();
          onClose();
        },
      });
    } else {
      setConfirmDelete(true);
    }
  };

  const dimensions = asset.width && asset.height ? `${asset.width} x ${asset.height}` : null;

  const panel = (
    <>
      {/* Header */}
      <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-line">
        {/* items-start: each badge as wide as its words, not the panel */}
        <div className="flex-1 min-w-0 flex flex-col items-start gap-1">
          <h3 className="max-w-full font-semibold text-grey-01 dark:text-grey-12 truncate" title={asset.filename}>
            {asset.filename}
          </h3>
          {/* Scope pill below the filename, so the branch context is visible at a glance without competing with the
                asset name. Renders nothing when no host bridge is installed. */}
          {scope ? <AssetScopePill scope={scope} /> : null}
          {/* Issue badge — `md` paints the host's full reason /
                oversized delta so the sidebar explains itself
                without forcing the user back to a separate diagnostics
                surface. Stacks beneath the scope pill. */}
          {issue ? <MediaIssueBadge issue={issue} size="md" /> : null}
        </div>
        <IconButton tooltipSide="bottom" icon={X01Icon} label="Close" onClick={close} variant="ghost" size="sm" />
      </div>

      <div className="flex-1 overflow-y-auto">
        {/* Thumbnail preview */}
        <div className="aspect-square bg-subtle flex items-center justify-center overflow-hidden border-b border-line">
          {src ? (
            // A vector has no pixels to blur, so it scales up to the box; a photo stops at its own size.
            <img
              src={src}
              alt={asset.alt || asset.originalName}
              className={
                asset.mimeType === 'image/svg+xml'
                  ? 'h-full w-full object-contain'
                  : 'max-w-full max-h-full object-contain'
              }
            />
          ) : null}
        </div>

        {/* File info (read-only) */}
        <div className="p-4 space-y-3 border-b border-line">
          <div>
            <dt className="font-mono text-xs leading-4 uppercase text-muted">Filename</dt>
            <dd className="text-sm leading-5 text-foreground break-all">{asset.filename}</dd>
          </div>
          {(asset.size > 0 || dimensions) && (
            <div className="grid grid-cols-2 gap-3">
              {asset.size > 0 && (
                <div>
                  <dt className="font-mono text-xs leading-4 uppercase text-muted">Size</dt>
                  <dd className="text-sm leading-5 text-foreground">{formatFileSize(asset.size)}</dd>
                </div>
              )}
              {dimensions && (
                <div>
                  <dt className="font-mono text-xs leading-4 uppercase text-muted">Dimensions</dt>
                  <dd className="text-sm leading-5 text-foreground">{dimensions}</dd>
                </div>
              )}
            </div>
          )}
          {asset.uploadedAt && (
            <div>
              <dt className="font-mono text-xs leading-4 uppercase text-muted">Uploaded</dt>
              <dd className="text-sm leading-5 text-foreground">{formatDate(asset.uploadedAt)}</dd>
            </div>
          )}
          {asset.mimeType && (
            <div>
              <dt className="font-mono text-xs leading-4 uppercase text-muted">Type</dt>
              <dd className="text-sm leading-5 text-foreground">{asset.mimeType}</dd>
            </div>
          )}
        </div>

        {/* Editable fields */}
        <div className="p-4 space-y-4 border-b border-line">
          <div>
            <label htmlFor="alt-text" className="block font-mono text-xs leading-4 uppercase text-muted mb-1">
              Alt Text
            </label>
            <Input
              size="sm"
              id="alt-text"
              type="text"
              value={alt.text}
              onChange={(e) => alt.change(e.target.value)}
              onBlur={alt.save}
              placeholder="Describe this image for accessibility"
            />
          </div>
          <div>
            <label htmlFor="tags" className="block font-mono text-xs leading-4 uppercase text-muted mb-1">
              Tags
            </label>
            <Input
              size="sm"
              id="tags"
              type="text"
              value={tags.text}
              onChange={(e) => tags.change(e.target.value)}
              onBlur={tags.save}
              placeholder="Comma-separated tags"
            />
            <p className="mt-1 text-xs text-grey-04 dark:text-grey-07">Separate tags with commas</p>
          </div>
          {notice && (
            <p role="alert" className="text-xs text-danger">
              {notice}
            </p>
          )}
        </div>

        {/* Usage section */}
        <div className="p-4 border-b border-line">
          <h4 className="font-mono text-xs leading-4 uppercase text-muted mb-2">Used In</h4>
          {isLoadingUsage ? (
            <SkeletonGroup label="Loading usage" className="flex flex-col gap-2">
              {[0, 1, 2].map((line) => (
                <Skeleton key={line} />
              ))}
            </SkeletonGroup>
          ) : usageData && usageData.length > 0 ? (
            <ul className="space-y-1">
              {usageData.map((usage) => (
                <li key={`${usage.page}-${usage.field}`} className="text-sm text-grey-01 dark:text-grey-12">
                  <span className="font-medium">{usage.page}</span>
                  <span className="text-grey-04 dark:text-grey-07"> - {usage.field}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-grey-04 dark:text-grey-07">Not used in any pages</p>
          )}
        </div>

        {/* Move section */}
        <div className="p-4 border-b border-line">
          <button
            type="button"
            onClick={() => setShowMoveDialog(true)}
            className="flex items-center gap-2 px-3 py-2 text-grey-04 dark:text-grey-07 hover:text-grey-01 dark:hover:text-grey-12 text-sm transition-colors"
          >
            <FolderDownloadIcon className="w-4 h-4" />
            <span>Move to Folder</span>
          </button>
        </div>

        {/* Delete section */}
        <div className="p-4">
          {confirmDelete ? (
            <div className="space-y-2" data-testid="asset-delete-confirm">
              <p className="text-sm text-danger">Delete this asset permanently?</p>
              <AssetUsageList paths={[path]} onSettled={setUsageSettled} />
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  size="sm"
                  onClick={handleDelete}
                  disabled={deleteAsset.isPending || !usageSettled}
                  className="flex-1"
                >
                  {deleteAsset.isPending ? 'Deleting...' : 'Yes, Delete'}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)} className="flex-1">
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleDelete}
              className="flex items-center gap-2 px-3 py-2 text-danger hover:text-red-03 dark:hover:text-red-09 text-sm transition-colors"
            >
              <Trash01Icon className="w-4 h-4" />
              <span>Delete Asset</span>
            </button>
          )}
        </div>
      </div>

      {/* Move folder dialog */}
      <MoveFolderDialog
        isOpen={showMoveDialog}
        assetCount={1}
        currentFolder={assetFolder}
        onMove={handleMove}
        onCancel={() => setShowMoveDialog(false)}
        isMoving={moveAssets.isPending}
        confirmDisabled={!usageSettled || saving}
      >
        <AssetUsageList paths={[path]} onSettled={setUsageSettled} />
      </MoveFolderDialog>
    </>
  );

  return (
    // Over the grid at every width, so the grid keeps its columns; full screen on a phone.
    <DialogRoot
      open
      onOpenChange={(open, details) => {
        if (open) return;
        details.cancel();
        close();
      }}
    >
      <SheetContent side="right" className="overflow-hidden max-md:w-full" aria-label={asset.filename}>
        {panel}
      </SheetContent>
    </DialogRoot>
  );
}
