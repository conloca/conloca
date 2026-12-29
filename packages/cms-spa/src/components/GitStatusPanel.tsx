import { useCommitChanges, useGitStatus, usePullChanges, usePushChanges } from '@conloca/content-api-client';
import {
  Alert01Icon,
  Button,
  Check01Icon,
  Count,
  Download01Icon,
  GitBranchIcon,
  Spinner,
  Upload01Icon,
} from '@conloca/ui';
import { ErrorModal } from './dialogs/ErrorModal.js';

/**
 * Standalone-only git status surface.
 *
 * This panel surfaces filesystem-backed git operations (pull /
 * commit / push) against the content-api git endpoints
 * (`/__conloca/api/git/*`). It is rendered ONLY when
 * `configureUI({ hosted: false })` — see `Sidebar.tsx`, which
 * gates the mount on `getUIConfig.hosted !== true`.
 *
 * When `hosted` is set, the host app owns the equivalent surface
 * and drives it from its own status source rather than the
 * content-api git endpoints. This panel assumes the caller IS the
 * git user with direct filesystem access.
 *
 * Do not extend this component for host apps — the `hosted` seam
 * at `Sidebar.tsx` is intentional. If cms-spa ever needs to
 * surface a host app's status, add a new component; don't extend
 * this one.
 */

export function GitStatusPanel() {
  const { data: status, isLoading, error } = useGitStatus();
  const commitMutation = useCommitChanges();
  const pullMutation = usePullChanges();
  const pushMutation = usePushChanges();

  // Handle commit click
  const handleCommit = () => {
    if (status?.hasChanges) {
      commitMutation.mutate(undefined);
    }
  };

  // Handle push click
  const handlePush = () => {
    if (status && status.ahead > 0) {
      pushMutation.mutate();
    }
  };

  // Handle pull click
  const handlePull = () => {
    if (status?.isRepo) {
      pullMutation.mutate();
    }
  };

  // First in both returns below, so a status read that fails meanwhile does not close it unread.
  const failed = [
    { title: 'Commit failed', mutation: commitMutation },
    { title: 'Push failed', mutation: pushMutation },
    { title: 'Pull failed', mutation: pullMutation },
  ].find(({ mutation }) => mutation.isError);
  const failureDialog = (
    <ErrorModal
      isOpen={failed !== undefined}
      onClose={() => failed?.mutation.reset()}
      title={failed?.title}
      message={failed?.mutation.error?.message ?? ''}
    />
  );

  // Not a repo state
  if (status && !status.isRepo) {
    return (
      <div className="flex items-center gap-2 text-grey-06 dark:text-grey-05 text-sm">
        <GitBranchIcon className="h-4 w-4" />
        <span>Not a git repo</span>
      </div>
    );
  }

  // Loading state
  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-grey-06 dark:text-grey-05">
        <Spinner />
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <>
        {failureDialog}
        <div className="flex items-center gap-2 text-red-04 dark:text-red-08 text-sm">
          <Alert01Icon className="h-4 w-4" />
          <span>Git error</span>
        </div>
      </>
    );
  }

  // Only the next step of the git workflow (pull, then commit, then push) is primary; the rest stay quiet.
  const next =
    status?.isRepo && status.behind > 0
      ? 'pull'
      : status?.hasChanges
        ? 'commit'
        : status && status.ahead > 0
          ? 'push'
          : undefined;
  const variant = (step: typeof next) => (next === step ? 'primary' : 'secondary');

  return (
    <>
      {failureDialog}
      <div className="space-y-2">
        {/* Branch name */}
        <div className="flex items-center gap-1.5 text-muted text-xs min-w-0">
          <GitBranchIcon className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="truncate font-mono flex-1 min-w-0" title={status?.branch || 'unknown'}>
            {status?.branch || 'unknown'}
          </span>
          {status && status.behind > 0 ? (
            <span className="text-yellow-05 dark:text-yellow-08 flex-shrink-0">↓ {status.behind}</span>
          ) : null}
        </div>

        {/* 2-row grid in sidebar: Pull/Commit on row 1, Push spans row 2 (matches git workflow) */}
        <div className="grid grid-cols-2 gap-1">
          <Button
            size="sm"
            variant={variant('pull')}
            onClick={handlePull}
            disabled={!status?.isRepo || pullMutation.isPending}
            title="Pull from remote"
          >
            {pullMutation.isPending ? <Spinner decorative /> : <Download01Icon />}
            <span>Pull</span>
          </Button>

          <Button
            size="sm"
            variant={variant('commit')}
            onClick={handleCommit}
            disabled={!status?.hasChanges || commitMutation.isPending}
            title="Commit local changes"
          >
            {commitMutation.isPending ? <Spinner decorative /> : <Check01Icon />}
            <span>Commit</span>
            {status?.changedFiles ? (
              <Count value={status.changedFiles} inverted={variant('commit') === 'primary'} />
            ) : null}
          </Button>

          <Button
            size="sm"
            variant={variant('push')}
            onClick={handlePush}
            disabled={!status || status.ahead === 0 || pushMutation.isPending}
            title="Push to remote"
            className="col-span-2"
          >
            {pushMutation.isPending ? <Spinner decorative /> : <Upload01Icon />}
            <span>Push</span>
            {status && status.ahead > 0 ? (
              <Count value={status.ahead} inverted={variant('push') === 'primary'} />
            ) : null}
          </Button>
        </div>
      </div>
    </>
  );
}
