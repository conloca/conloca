import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { useRowValues } from '../src/components/data/use-row-values.js';

const rows = Array.from({ length: 20 }, (_, index) => ({ id: `person-${index}`, locale: 'en' }));

/** Entry reads the fake server is answering right now, the most it ever answered at once, and all it was sent. */
let inFlight = 0;
let mostInFlight = 0;
let sent = 0;
/** Entries whose read the fake server refuses. */
let failing = new Set<string>();

/** Answers each entry read a moment later, with the entry's id as its `name` value. */
const serve = async (input: RequestInfo | URL) => {
  const id = new URL(input instanceof Request ? input.url : input, 'http://localhost').pathname.split('/').at(-2) ?? '';
  sent++;
  inFlight++;
  mostInFlight = Math.max(mostInFlight, inFlight);
  await Bun.sleep(5);
  inFlight--;
  if (failing.has(id)) return new Response('broken', { status: 500 });
  return Response.json({ id, kind: 'data', type: 'data', localized: { content: { data: { name: id } } } });
};

function renderRowValues(queryClient: QueryClient) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  return renderHook((shown: typeof rows) => useRowValues(shown), { wrapper, initialProps: rows });
}

describe('useRowValues', () => {
  beforeEach(() => {
    inFlight = 0;
    mostInFlight = 0;
    sent = 0;
    failing = new Set();
    setContentAPIClient(
      new ContentAPIClient({ baseUrl: '/__cms/api', fetch: Object.assign(serve, { preconnect: fetch.preconnect }) }),
    );
  });

  afterEach(() => {
    setContentAPIClient(new ContentAPIClient());
  });

  test('reads twenty rows eight at a time and fills in each row by id', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderRowValues(queryClient);

    expect(result.current.get('person-0')).toBe('loading');
    await waitFor(() => expect([...result.current.values()].every((values) => values !== 'loading')).toBe(true));

    expect(mostInFlight).toBe(8);
    expect([...result.current]).toEqual(rows.map(({ id }) => [id, { name: id }]));
    // The entry panel reads the same cache entry, so an edit there updates the cell.
    expect(queryClient.getQueryData(['content', 'person-3', 'en'])).toMatchObject({ id: 'person-3' });
  });

  test('marks only the row whose read failed', async () => {
    failing = new Set(['person-7']);
    const { result } = renderRowValues(new QueryClient({ defaultOptions: { queries: { retry: false } } }));

    await waitFor(() => expect(result.current.get('person-7')).toBe('error'));
    await waitFor(() => expect([...result.current.values()].filter((values) => values === 'loading')).toEqual([]));

    expect([...result.current.values()].filter((values) => values === 'error')).toEqual(['error']);
    expect(result.current.get('person-8')).toEqual({ name: 'person-8' });
  });

  test('skips the waiting reads of rows no longer shown', async () => {
    const { result, rerender } = renderRowValues(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    rerender(rows.slice(0, 2));

    await waitFor(() => expect(result.current.get('person-1')).toEqual({ name: 'person-1' }));
    await Bun.sleep(20);

    expect(sent).toBe(8);
  });
});
