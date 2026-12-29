import { useFragmentUsage } from '@conloca/content-api-client';
import { useEffect } from 'react';
import { UsageNotice, type UsageState } from '../dialogs/UsageNotice.js';
import { List, ListRow } from '../ui/index.js';

interface FragmentUsageListProps {
  id: string;
  /** Told whether the usage is known, so the caller can hold its confirm button until it is. */
  onSettled: (settled: boolean) => void;
}

/** The pages that show the fragment `id`, listed before it is deleted. Renders nothing once it knows none does. */
export function FragmentUsageList({ id, onSettled }: FragmentUsageListProps) {
  const { data, isError, refetch } = useFragmentUsage(id);
  // A failed ask says nothing, whatever an earlier one answered.
  const state: UsageState = isError ? 'error' : !data ? 'pending' : data.length > 0 ? 'used' : 'unused';
  const settled = state === 'used' || state === 'unused';
  useEffect(() => onSettled(settled), [settled, onSettled]);

  return (
    <div className="mt-4 text-sm">
      <UsageNotice
        noun="fragment"
        state={state}
        effect="Its text will disappear from them."
        onRetry={() => void refetch()}
      />
      {state === 'used' && (
        <List className="mt-2">
          {data?.map(({ page }) => (
            <ListRow key={page} title={page} />
          ))}
        </List>
      )}
    </div>
  );
}
