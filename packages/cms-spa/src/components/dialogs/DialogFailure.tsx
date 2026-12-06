import { StaleWriteError } from '@conloca/content-api-client';
import { contentFailureMessage, isStaleWrite } from '../../utils/content-failure.js';
import { Banner, Button } from '../ui/index.js';

/** Why an action taken in a dialog failed; `reload` when only reading the item again can resolve it. */
export interface DialogFailure {
  message: string;
  reload?: boolean;
}

/** A write refused because someone else changed the item since this page read it: retrying cannot work. */
export const staleWriteFailure: DialogFailure = {
  message: 'This entry has been modified by someone else. Would you like to reload and try again?',
  reload: true,
};

/** The failure of a write whose result refused it. */
export function resultFailure(result: { reason?: string; error?: unknown }, fallback: string): DialogFailure {
  return isStaleWrite(result) ? staleWriteFailure : { message: contentFailureMessage(result, fallback) };
}

/** The failure of a write that threw: the API throws a stale write (409/412) as a `StaleWriteError`. */
export function thrownFailure(error: unknown, message: string): DialogFailure {
  return error instanceof StaleWriteError ? staleWriteFailure : { message };
}

/** The failure inside the dialog whose action failed, which stays open for a retry or Cancel. */
export function DialogFailureBanner({ failure, className }: { failure: DialogFailure; className?: string }) {
  return (
    <Banner
      variant="danger"
      layout="inline"
      className={className}
      actions={
        failure.reload ? (
          <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        ) : undefined
      }
    >
      {failure.message}
    </Banner>
  );
}
