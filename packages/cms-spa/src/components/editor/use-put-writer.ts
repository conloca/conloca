import {
  APIClientError,
  getContentAPIClient,
  isRetryableReadFailure,
  type LocalizedEntry,
  StaleWriteError,
  useUpdateLocalized,
} from '@conloca/content-api-client';
import type { Config, Data } from '@puckeditor/core';
import { useEffect, useRef, useState } from 'react';
import { CHANGED_ELSEWHERE_EVENT } from '../../editor-flush.js';
import { mergeDefaultProps } from '../../merge-default-props.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { ContentWriteRefusedError } from '../../write-access.js';
import { createPutWriter, type PageOnDisk, type PutWriter, type WriteAnswer } from './put-writer.js';

const SAVE_FAILED = 'The page could not be saved.';
/** How long a save waits for its answer before the author is told. */
const LATE_ANSWER_MS = 5_000;

function versionOf(entry: LocalizedEntry | null | undefined): PageOnDisk | undefined {
  const data: Data | undefined = entry?.localized.content.puckData;
  return entry && data ? { etag: entry.localized.etag, data } : undefined;
}

/** What a save that threw says: a newer version on disk, a refusal by the server, or no answer at all. */
function answerOf(error: Error): WriteAnswer {
  if (error instanceof StaleWriteError) return { kind: 'stale' };
  if (isRetryableReadFailure(error)) return { kind: 'failed' };
  const answered = error instanceof APIClientError;
  if (!answered && !(error instanceof ContentWriteRefusedError)) return { kind: 'failed' };
  const gone = answered && error.code === 'CONTENT_NOT_FOUND';
  return {
    kind: 'refused',
    message: contentFailureMessage({ error, ...(gone ? { reason: 'not_found' } : {}) }, SAVE_FAILED),
  };
}

/** Whether the writer reads the page right after this answer, to learn what became of the save. */
function isReadNext(answer: WriteAnswer): boolean {
  if (answer.kind === 'stale') return true;
  if (answer.kind !== 'landed') return false;
  return answer.merged || (answer.stored !== undefined && answer.stored.etag !== answer.etag);
}

/**
 * The writer that saves an opened visual page by itself: one per page and language, from the page as stored. Null until
 * there is an `entry`, and where pages are saved with Save. While the page is `closed`, nothing is sent. `answerLate`:
 * the last save was sent a while ago, and the server has not said yet what became of it.
 */
export function usePutWriter(entry: LocalizedEntry | null, config: Config, closed: boolean) {
  const { mutateAsync } = useUpdateLocalized({ networkMode: 'always' });
  const latest = useRef({ save: mutateAsync, config });
  latest.current = { save: mutateAsync, config };
  const made = useRef<PutWriter | null>(null);
  const [answerLate, setAnswerLate] = useState(false);
  const initial = versionOf(entry);
  if (!made.current && entry && initial) {
    const { id } = entry;
    const { locale } = entry.localized;
    let lateTimer: ReturnType<typeof setTimeout> | undefined;
    const answered = () => {
      clearTimeout(lateTimer);
      setAnswerLate(false);
    };
    const save = async (puckData: Data, etag: string): Promise<WriteAnswer> => {
      try {
        const result = await latest.current.save({ id, locale, data: { content: { puckData } }, etag });
        if (result.success && result.etag) {
          const stored = 'updatedContent' in result ? versionOf(result.updatedContent) : undefined;
          const landed = { kind: 'landed', etag: result.etag, merged: result.merged === true } as const;
          return stored ? { ...landed, stored } : landed;
        }
        if (result.reason === 'stale_write') return { kind: 'stale' };
        return { kind: 'refused', message: contentFailureMessage(result, SAVE_FAILED) };
      } catch (error) {
        return answerOf(error instanceof Error ? error : new Error(String(error)));
      }
    };
    made.current = createPutWriter({
      initial,
      prepare: (data) => mergeDefaultProps(data, latest.current.config),
      goneMessage: contentFailureMessage({ reason: 'not_found' }, SAVE_FAILED),
      async write(puckData, etag) {
        lateTimer = setTimeout(setAnswerLate, LATE_ANSWER_MS, true);
        const answer = await save(puckData, etag);
        if (!isReadNext(answer)) answered();
        return answer;
      },
      async read(ownWrite) {
        const reading = getContentAPIClient().getLocalized(id, locale, ownWrite ? { ownWrite } : {});
        const current = await reading.finally(answered);
        const version = versionOf(current);
        return version ? { ...version, lostWrite: current?.lostWrite !== undefined } : null;
      },
    });
  }
  const writer = made.current;

  // Not undone on unmount: the flush below must not send what a closed page held, be it discarded or someone else's.
  useEffect(() => writer?.hold(closed), [writer, closed]);

  const mounted = useRef(false);
  useEffect(() => {
    if (!writer) return undefined;
    mounted.current = true;
    // The guard asks the browser to hold the page; what it holds it for is sent meanwhile, but for a refused save.
    const onBeforeUnload = () => {
      const { pending, refusal } = writer.state();
      if (pending && refusal === null) void writer.flush();
    };
    // The writer merges the page's new version with what is not saved yet; loading the editor again would drop that.
    const onChangedElsewhere = (event: Event) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener(CHANGED_ELSEWHERE_EVENT, onChangedElsewhere);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener(CHANGED_ELSEWHERE_EVENT, onChangedElsewhere);
      void writer.flush().finally(() => {
        // React's strict mode mounts the page again at once, with the same writer.
        if (!mounted.current) writer.dispose();
      });
    };
  }, [writer]);
  return { writer, answerLate };
}
