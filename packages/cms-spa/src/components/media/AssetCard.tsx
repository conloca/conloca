import type { AssetEntry } from '../../hooks/index.js';
import { AssetScopePill } from '../../media/AssetScopePill.js';
import { MediaIssueBadge } from '../../media/MediaIssueBadge.js';
import { useAssetScope } from '../../media/use-asset-scope.js';
import { useAssetServeSrc } from '../../media/use-asset-serve-src.js';
import { useMediaIssue } from '../../media/use-media-issue.js';
import { useNearViewport } from '../../media/use-near-viewport.js';
import { AssetTile } from '../ui/index.js';

export const CARD_THUMBNAIL_WIDTH = 320;

interface AssetCardProps {
  asset: AssetEntry;
  /** Whether this card is selected (multi-select) */
  isSelected?: boolean;
  /** Called when card is clicked (for toggle selection) */
  onClick?: () => void;
  /** Called when card is double-clicked (for detail view) */
  onDoubleClick?: () => void;
  assetsBasePath?: string;
}

export function AssetCard({
  asset,
  isSelected,
  onClick,
  onDoubleClick,
  assetsBasePath = '/__cms/api/assets/serve',
}: AssetCardProps) {
  // Only with a host bridge: ask the host app whether this asset is
  // branch-only or published. Returns null when no `mediaBridge` is
  // installed — the AssetScopePill skips rendering, so astro-cms /
  // local dev see the card unchanged.
  const scope = useAssetScope(asset.filename, asset.folder);
  // Only with a host bridge: oversized / blocked status the host
  // reports. Returns null when the host has no opinion — surfaces
  // degrade exactly like the scope pill in standalone mounts.
  const issue = useMediaIssue(asset.filename, asset.folder);
  const { ref, near } = useNearViewport<HTMLSpanElement>();
  const src = useAssetServeSrc(assetsBasePath, asset, { width: CARD_THUMBNAIL_WIDTH, load: near });

  return (
    <AssetTile
      frameRef={ref}
      src={src}
      alt={asset.alt || asset.originalName}
      name={asset.filename}
      selected={isSelected}
      onSelect={onClick}
      onOpen={onDoubleClick}
      checkboxLabel={`Select ${asset.filename}`}
    >
      {/* Scope left ("where it lives"), health right, so the two never collide. Each renders only when a host
          bridge supplied a value. */}
      {scope ? <AssetScopePill scope={scope} className="absolute top-1.5 left-1.5" /> : null}
      {issue ? <MediaIssueBadge issue={issue} size="sm" className="absolute top-1.5 right-1.5" /> : null}
    </AssetTile>
  );
}
