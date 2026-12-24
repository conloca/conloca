import type { JsonObject } from '@conloca/content-api';
import { type ContentData, getContentAPIClient, keepRefusal, type LocalizedEntry } from '@conloca/content-api-client';
import { type UseQueryResult, useQueries } from '@tanstack/react-query';
import { useState } from 'react';
import { isJsonValue } from '../../live/messages.js';

/** How many row reads run at once; the rest wait, which leaves room for the editor's other requests. */
const ROW_READ_LANES = 8;
/** shortcut: cells re-read their entry on this interval, like the page notes; a change event could push them instead. */
const ROW_VALUES_REFRESH_MS = 15_000;

/**
 * Runs reads at most `lanes` at a time, first asked first run. A read whose row scrolled away while it waited (its
 * query was cancelled) is skipped when its turn comes, so the rows on screen are not kept waiting behind it.
 */
function readQueue(lanes: number) {
  let free = lanes;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else free++;
  };
  return async <T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      signal.throwIfAborted();
      return await read();
    } finally {
      release();
    }
  };
}

/** A row's field values, or where its read stands. */
export type RowValues = JsonObject | 'loading' | 'error';

/** Entry data arrives as parsed JSON; the client types its values loosely. */
function holdsOnlyJson(value: NonNullable<ContentData['data']>): value is JsonObject {
  return Object.values(value).every(isJsonValue);
}

/** A read's values; a failed refresh keeps the last ones, and an entry gone since the list was read has none. */
function rowValues({ data, isError }: UseQueryResult<LocalizedEntry | null>): RowValues {
  if (data === undefined) return isError ? 'error' : 'loading';
  const values = data?.localized.content.data ?? {};
  return holdsOnlyJson(values) ? values : 'error';
}

/**
 * Each row's field values in its locale, by entry id, re-read every 15 seconds, eight reads at a time. The reads
 * share their cache entry with `useLocalizedContent`, so an entry opened or saved in the editor shows the same values
 * in its row.
 *
 * Call it once per page with every row the page shows, and pass the values down to each table: the eight-read limit
 * holds per call, so one call per table would multiply it.
 */
export function useRowValues(rows: { id: string; locale: string }[]): Map<string, RowValues> {
  const client = getContentAPIClient();
  const [queue] = useState(() => readQueue(ROW_READ_LANES));
  const results = useQueries({
    queries: rows.map(({ id, locale }) => ({
      queryKey: ['content', id, locale],
      queryFn: keepRefusal(({ signal }) => queue(() => client.getLocalized(id, locale), signal)),
      refetchInterval: ROW_VALUES_REFRESH_MS,
    })),
  });
  return new Map(rows.map(({ id }, index) => [id, rowValues(results[index])]));
}
