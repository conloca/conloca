import { FrameNotices } from '../notices/FrameNoticeRow.js';

/** A failed refresh leaves the author's draft mounted and its original write version intact. */
export function PageBodyRetryNotice({ retry, isRetrying }: { retry: () => void; isRetrying: boolean }) {
  return (
    <FrameNotices
      notices={[
        {
          id: 'page-body-retry',
          kind: 'cached',
          tone: 'warning',
          text: 'Could not check for changes to this translation. Your edits are still here.',
          action: { label: isRetrying ? 'Trying again...' : 'Try again', run: retry, disabled: isRetrying },
        },
      ]}
    />
  );
}
