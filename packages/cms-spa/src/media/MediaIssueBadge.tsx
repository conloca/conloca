import { Badge } from '@conloca/ui';
import { cn } from '../utils/cn.js';
import type { MediaIssue } from './types.js';

interface MediaIssueBadgeProps {
  issue: MediaIssue | null;
  /**
   * Visual size variant. `sm` is the AssetCard corner badge;
   * `md` is the AssetDetailSidebar inline block (with full reason
   * text). Defaults to `sm`.
   */
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Format an oversized issue's size delta into user-facing copy
 * for the `md` variant. `sm` only uses the short label so the corner
 * badge stays scannable; this helper kicks in for the sidebar block.
 *
 * Rounds to one decimal MB for readability — promoting "5.4 MB"
 * over "5,400,000 bytes" matches the rest of cms-spa's file-size
 * vocabulary (`formatFileSize`).
 */
function formatOversizedDetail(sizeBytes: number, limitBytes: number): string {
  const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1).replace(/\.0$/, '')} MB`;
  return `${mb(sizeBytes)} is over the ${mb(limitBytes)} size limit.`;
}

/**
 * Badge rendering a host-supplied `MediaIssue` ("Oversized" /
 * "Blocked"). When `issue` is `null`, renders nothing — callers
 * can mount this unconditionally and let it disappear when the
 * host has no bridge or the asset is healthy.
 *
 * Colour vocabulary:
 *
 * - `blocked` → danger ("this cannot ship").
 * - `oversized` → warning (not blocked, but over the host's size limit).
 *
 * `sm` paints a compact one-word badge for the AssetCard corner
 * (sits below the scope pill so the two stack cleanly). `md` paints
 * a wider block with the full reason / size detail for the
 * AssetDetailSidebar header.
 */
export function MediaIssueBadge({ issue, size = 'sm', className }: MediaIssueBadgeProps) {
  if (!issue) return null;

  const shortLabel = issue.kind === 'blocked' ? 'Blocked' : 'Oversized';

  // `md` paints the full reason / size delta so the sidebar
  // surface reads as a self-contained explanation, not just a
  // label. `sm` stays at the short label so the AssetCard corner
  // doesn't get crowded.
  const detail =
    size === 'md'
      ? issue.kind === 'blocked'
        ? issue.reason
        : formatOversizedDetail(issue.sizeBytes, issue.limitBytes)
      : null;

  return (
    <Badge
      role="status"
      aria-label={`Media issue: ${shortLabel}${detail ? ` — ${detail}` : ''}`}
      tone={issue.kind === 'blocked' ? 'danger' : 'warning'}
      // The sidebar's detail is a sentence; it wraps instead of running out of the badge.
      className={cn(detail && 'h-auto whitespace-normal py-[2px]', className)}
    >
      <span className={detail ? 'font-semibold' : undefined}>{shortLabel}</span>
      {detail ? <span className="font-normal">{detail}</span> : null}
    </Badge>
  );
}
