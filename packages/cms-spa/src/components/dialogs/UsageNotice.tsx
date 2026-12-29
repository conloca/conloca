import { Skeleton, SkeletonGroup } from '@conloca/ui';
import { Banner, Button } from '../ui/index.js';

export type UsageState = 'pending' | 'error' | 'unused' | 'used';

interface UsageNoticeProps {
  /** What is about to go, e.g. `image`. */
  noun: string;
  state: UsageState;
  /** What becomes of the pages using it, said after "These pages use this …". */
  effect: string;
  onRetry: () => void;
}

/** Heads the pages that use something about to go: that they are being looked up, could not be, or what they lose. */
export function UsageNotice({ noun, state, effect, onRetry }: UsageNoticeProps) {
  switch (state) {
    case 'pending':
      return (
        <SkeletonGroup label={`Checking which pages use this ${noun}`} className="flex flex-col gap-2">
          {[0, 1, 2].map((line) => (
            <Skeleton key={line} />
          ))}
        </SkeletonGroup>
      );
    case 'error':
      return (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-red-04 dark:text-red-08">
            Could not check which pages use this {noun}.
          </p>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      );
    case 'used':
      return (
        <Banner variant="warning" layout="inline">
          These pages use this {noun}. {effect}
        </Banner>
      );
    default:
      return null;
  }
}
