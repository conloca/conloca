/**
 * A save on local files that got no answer. Apart from `content-failure.ts`, which dialogs that open on demand share:
 * its import of `write-access.ts` there would give an app that embeds this one more file to load at start.
 */

import { APIClientError, isRetryableReadFailure } from '@conloca/content-api-client';
import { ContentWriteRefusedError } from '../write-access.js';

/** Why a save on local files failed when {@link isUnanswered} says so, in every editor. */
export const SERVER_NOT_ANSWERING = "the server isn't answering";
/** The whole message of an editor that saves with Save; a visual page sends the text again by itself. */
export const NOT_SAVED_UNANSWERED = `Not saved: ${SERVER_NOT_ANSWERING}. Press Save again once it's back.`;

/** Whether a write that threw got no answer from the local server, rather than a refusal by it or by the editor. */
export function isUnanswered(error: unknown): boolean {
  if (isRetryableReadFailure(error)) return true;
  return !(error instanceof APIClientError || error instanceof ContentWriteRefusedError);
}
