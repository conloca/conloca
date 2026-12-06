import { Badge } from '@conloca/ui';
import { pageStatusLabel } from '../ui-config.js';
import type { AssetScope } from './types.js';

interface AssetScopePillProps {
  scope: AssetScope | null;
  className?: string;
}

/**
 * Pill rendering a host-supplied `AssetScope` ("Branch only" /
 * "Published"). When `scope` is `null`, renders nothing — callers
 * can safely render this unconditionally and let it disappear when
 * no bridge is installed (the local-Astro case).
 *
 * - `published` → success (what the site is serving).
 * - `branch` → warning (work in flight: yours alone until published).
 *
 * The pill itself is purely presentational; the bridge wiring and
 * the publishing rules live in the host app.
 */
export function AssetScopePill({ scope, className }: AssetScopePillProps) {
  if (!scope) return null;
  const label = scope === 'branch' ? 'Branch only' : pageStatusLabel('published', 'Published');
  return (
    <Badge
      role="status"
      aria-label={`Asset scope: ${label}`}
      tone={scope === 'branch' ? 'warning' : 'success'}
      className={className}
    >
      {label}
    </Badge>
  );
}
