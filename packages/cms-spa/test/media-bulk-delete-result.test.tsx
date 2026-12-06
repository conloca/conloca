/// <reference lib="dom" />
/**
 * After a bulk delete the media page says how it went: a full success goes away by itself after 5 seconds, a delete
 * that left some files behind stays until dismissed, so the person sees what is still there.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { AssetEntry } from '@conloca/content-api-client';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { MediaPage } from '../src/components/pages/MediaPage.js';
import { renderWithProviders } from './test-utils.js';

const BASE_URL = '/__cms/api';

const team: AssetEntry = {
  filename: 'team.png',
  originalName: 'team.png',
  mimeType: 'image/png',
  size: 1,
  uploadedAt: '2026-01-01T00:00:00.000Z',
  folder: '/',
};
const logo: AssetEntry = { ...team, filename: 'logo.png', originalName: 'logo.png' };

/** The file names whose delete the fake content API refuses. */
let refused = new Set<string>();

async function serve(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    'http://localhost',
  );
  const route = url.pathname.slice(BASE_URL.length);
  const method = init?.method ?? 'GET';
  if (method === 'DELETE') {
    const name = decodeURIComponent(route.slice(route.lastIndexOf('/') + 1));
    return refused.has(name) ? Response.json({ error: 'locked' }, { status: 500 }) : Response.json({ success: true });
  }
  if (route.startsWith('/assets/usage/')) return Response.json({ usage: [] });
  if (route === '/assets/folders') return Response.json({ assets: [team, logo], folders: [] });
  if (route === '/assets/folder-tree') return Response.json({ tree: [] });
  return new Response('Not found', { status: 404 });
}

let previousClient: ContentAPIClient;

beforeEach(() => {
  previousClient = getContentAPIClient();
  // Bun's `typeof fetch` also carries `preconnect`, which the client never calls.
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: BASE_URL, fetch: Object.assign(serve, { preconnect: () => {} }) }),
  );
  refused = new Set();
});

afterEach(() => {
  jest.useRealTimers();
  cleanup();
  setContentAPIClient(previousClient);
});

/** Selects both files and confirms their delete; timers are fake from the confirm on, so no dismiss timer escapes. */
async function deleteBoth() {
  renderWithProviders(<MediaPage />, undefined, false);
  fireEvent.click(screen.getByRole('button', { name: 'Select' }));
  fireEvent.click(await screen.findByTitle('team.png'));
  fireEvent.click(screen.getByTitle('logo.png'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const confirm = await screen.findByRole('button', { name: 'Confirm Delete' });
  await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false));
  jest.useFakeTimers();
  fireEvent.click(confirm);
  // The fake deletes answer at once; flushing their promises shows the result.
  await act(async () => {
    await Promise.resolve();
  });
}

describe('the bulk delete result', () => {
  test('a full success goes away after 5 seconds', async () => {
    await deleteBoth();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/2 deleted/)).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.queryByText(/2 deleted/)).toBeNull();
  });

  test('a partial failure stays past 5 seconds and names the file left behind', async () => {
    refused = new Set(['logo.png']);
    await deleteBoth();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/1 deleted, 1 failed/)).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(screen.getByText(/1 deleted, 1 failed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show failed' }));
    expect(screen.getByText('logo.png', { selector: 'li' })).toBeTruthy();
  });
});
