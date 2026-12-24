import { FrameNotices } from '../notices/FrameNoticeRow.js';

/** A failed refresh leaves the author's draft mounted and its original write version intact. */
export function PageBodyRetryNotice({
  retry,
  isRetrying,
  unchecked = 'this translation',
}: {
  retry: () => void;
  isRetrying: boolean;
  /** What the failed read was for, as the notice names it. */
  unchecked?: string;
}) {
  return (
    <FrameNotices
      notices={[
        {
          id: 'page-body-retry',
          kind: 'cached',
          tone: 'warning',
          text: `Could not check for changes to ${unchecked}. Your edits are still here.`,
          action: { label: isRetrying ? 'Trying again...' : 'Try again', run: retry, disabled: isRetrying },
        },
      ]}
    />
  );
}
