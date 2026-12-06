import { Skeleton, SkeletonGroup } from '@conloca/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAssetUsage } from '../../hooks/index.js';
import { Banner, Button, List, ListRow } from '../ui/index.js';

type UsageState = 'pending' | 'error' | 'unused' | 'used';

interface AssetUsageListProps {
  /** The images about to be moved or deleted, each by its path from the media root. */
  paths: string[];
  /** Told whether every image's usage is known, so the caller can hold its confirm button until it is. */
  onSettled: (settled: boolean) => void;
}

/**
 * The pages that link any of `paths`, shown before a move or delete: nothing rewrites those links, so the person
 * sees which pages will show a broken image. Renders nothing once it knows no page uses them.
 */
export function AssetUsageList({ paths, onSettled }: AssetUsageListProps) {
  const [states, setStates] = useState<Record<string, UsageState>>({});
  const [retry, setRetry] = useState(0);
  const report = useCallback((path: string, state: UsageState) => {
    setStates((previous) => (previous[path] === state ? previous : { ...previous, [path]: state }));
  }, []);
  const shown = paths.map((path) => states[path] ?? 'pending');
  const settled = shown.every((state) => state === 'used' || state === 'unused');
  useEffect(() => onSettled(settled), [settled, onSettled]);

  return (
    <div className="mb-4 text-sm">
      {shown.includes('pending') ? (
        <SkeletonGroup label="Checking which pages use this image" className="flex flex-col gap-2">
          {[0, 1, 2].map((line) => (
            <Skeleton key={line} />
          ))}
        </SkeletonGroup>
      ) : shown.includes('error') ? (
        <div className="flex items-center gap-2">
          <p className="text-red-04 dark:text-red-08">Could not check which pages use this image.</p>
          <Button variant="secondary" size="sm" onClick={() => setRetry((count) => count + 1)}>
            Try again
          </Button>
        </div>
      ) : shown.includes('used') ? (
        <Banner variant="warning" layout="inline">
          These pages use this image. Their links are not changed; they will show a broken image until you update them.
        </Banner>
      ) : null}
      <List className="mt-2">
        {paths.map((path) => (
          <UsageRows key={path} path={path} retry={retry} onState={report} />
        ))}
      </List>
    </div>
  );
}

function UsageRows({
  path,
  retry,
  onState,
}: {
  path: string;
  retry: number;
  onState: (path: string, state: UsageState) => void;
}) {
  const { data, isError, refetch } = useAssetUsage(path);
  const state: UsageState = data ? (data.length > 0 ? 'used' : 'unused') : isError ? 'error' : 'pending';
  useEffect(() => onState(path, state), [path, state, onState]);
  // Asked again once per Try again click, never on a re-render.
  const asked = useRef(retry);
  useEffect(() => {
    if (retry === asked.current) return;
    asked.current = retry;
    void refetch();
  }, [retry, refetch]);
  return (
    data?.map((usage) => <ListRow key={`${usage.page}-${usage.field}`} title={usage.page} meta={usage.field} />) ?? null
  );
}
