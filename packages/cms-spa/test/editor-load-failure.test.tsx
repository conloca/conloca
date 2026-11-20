/// <reference lib="dom" />
/**
 * Load-failure handling in the content editors.
 *
 * When the content fetch fails (entry missing, blob unavailable,
 * locale variant doesn't exist) the editors used to render their
 * loading splash forever — the error branches existed but sat
 * BELOW the loading guard, which keeps winning because failed loads
 * never produce content. The user gets a spinner with no error, no
 * retry, and no way back.
 */
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { APIClientError, type ContentEntry, ErrorCodes, getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { FragmentEditor } from '../src/components/editor/FragmentEditor.js';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { API_ROUTES, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  testApi?.clear();
});

// Same wrapper shape as fragment-creation-flow's renderInRouter: route-param
// rendering with retries off so a failed fetch settles immediately.
function renderInRouter(ui: ReactNode, initialEntries: string[], routePath: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={initialEntries}>
          <Routes>
            <Route path={routePath} element={ui} />
            <Route path="/pages" element={<div data-testid="dest-pages-list" />} />
            <Route path="/fragments" element={<div data-testid="dest-fragments" />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

describe('FragmentEditor load failure', () => {
  test('shows the failure screen with a way back instead of spinning forever when the fragment does not exist', async () => {
    // FragmentEditor uses useBlocker, which needs a Data Router.
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const router = createMemoryRouter(
      [
        { path: '/fragments/:id', element: <FragmentEditor /> },
        { path: '/fragments', element: <div data-testid="dest-fragments" /> },
      ],
      { initialEntries: ['/fragments/vx-does-not-exist'] },
    );
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    const failure = await screen.findByText(/Failed to load fragment/);
    expect(failure).toBeTruthy();

    fireEvent.click(screen.getByText('Back to Fragments'));
    expect(await screen.findByTestId('dest-fragments')).toBeTruthy();
  });
});

describe('PageEditorWrapper load failure', () => {
  test('shows the failure screen with a way back when the page does not exist', async () => {
    renderInRouter(<PageEditorWrapper puckConfig={{ components: {} }} />, ['/pages/vx-does-not-exist'], '/pages/:id');

    const failure = await screen.findByText(/Failed to load page/);
    expect(failure).toBeTruthy();

    fireEvent.click(screen.getByText('Back to Pages'));
    expect(await screen.findByTestId('dest-pages-list')).toBeTruthy();
  });

  test('says why the page cannot open when the data its blocks bind fails to load, rather than showing it without', async () => {
    // Resolving the blocks without their bound page feed would show a page
    // that differs from the published one, with nothing saying so.
    const created = await testApi.createContent({
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type: 'puck',
      meta: { title: 'Blog' },
      locales: {
        en: {
          pathname: '/blog',
          meta: { title: 'Blog' },
          content: { puckData: { content: [], root: { props: {} }, zones: {} } },
        },
      },
    });
    window.__UI_CONFIG__ = {
      ...window.__UI_CONFIG__,
      dataBindings: { siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/blog/' } } } },
    };
    mockAPIError(API_ROUTES.ALL_CONTENT, 500, 'INTERNAL_ERROR', 'The content listing is unavailable');

    renderInRouter(<PageEditorWrapper puckConfig={{ components: {} }} />, [`/pages/${created.id!}`], '/pages/:id');

    expect(await screen.findByText(/Failed to load page: The content listing is unavailable/)).toBeTruthy();
  });
});

/** Let query notifications and rejected reads reach the screen under fake timers, one tick per step. */
async function settle(ticks = 5): Promise<void> {
  if (ticks === 0) return;
  await act(async () => jest.advanceTimersByTime(0));
  await settle(ticks - 1);
}

/**
 * Entry re-reads even a cached page so its language list is current. A read with no answer
 * used to leave the route on "Loading..." with no Back and no Try again.
 */
describe('PageEditorWrapper entry deadline', () => {
  type Reply = 'never' | 'network-error' | 'held' | 'answer';
  let releaseHeld: (() => void) | undefined;
  let reads = 0;
  let restoreRead: (() => void) | undefined;

  afterEach(() => {
    jest.useRealTimers();
    releaseHeld?.();
    restoreRead?.();
  });

  /** Open the editor on a page whose page reads answer as `replies` says, one per read. */
  async function openPage({ cached, replies }: { cached: boolean; replies: Reply[] }) {
    const created = await testApi.createContent({
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type: 'puck',
      meta: { title: 'About' },
      locales: {
        en: {
          pathname: '/about',
          meta: { title: 'About' },
          content: { puckData: { content: [], root: { props: {} }, zones: {} } },
        },
      },
    });
    // oxlint-disable-next-line no-underscore-dangle -- the browser global the editor reads its data bindings from.
    window.__UI_CONFIG__ = {
      // oxlint-disable-next-line no-underscore-dangle -- same global.
      ...window.__UI_CONFIG__,
      dataBindings: { siteName: 'default', locale: 'en', routes: { pages: {} } },
    };
    const client = getContentAPIClient();
    const id = created.id;
    if (!id) throw new Error('the created page has no id');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    if (cached) queryClient.setQueryData(['content', id], await client.getContent(id));
    const answer = client.getContent.bind(client);
    const held = Promise.withResolvers<void>();
    releaseHeld = () => held.resolve();
    reads = 0;
    const read = spyOn(client, 'getContent').mockImplementation(async (entryId) => {
      const reply = replies[reads] ?? 'answer';
      reads += 1;
      if (reply === 'never') return new Promise<ContentEntry | null>(() => {});
      if (reply === 'network-error')
        throw new APIClientError('The network is down', ErrorCodes.FETCH_ERROR, { kind: 'network' });
      if (reply === 'held') await held.promise;
      return answer(entryId);
    });
    restoreRead = () => read.mockRestore();
    const router = createMemoryRouter(
      [
        { path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> },
        { path: '/pages', element: <div data-testid="dest-pages-list" /> },
      ],
      { initialEntries: [`/pages/${id}`] },
    );
    jest.useFakeTimers();
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await settle();
  }

  for (const cached of [true, false]) {
    test(`offers Back and a working Try again when the read never answers (${cached ? 'cached' : 'uncached'} page)`, async () => {
      await openPage({ cached, replies: ['never', 'answer'] });
      expect(reads).toBe(1);
      expect(screen.getByText('Loading...')).toBeTruthy();

      await act(async () => jest.advanceTimersByTime(30_001));
      expect(screen.getByText('Failed to load page: The page took too long to load.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Back to Pages' })).toBeTruthy();

      jest.useRealTimers();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('mock-puck-editor')).toBeTruthy();
      expect(reads).toBe(2);
      expect(screen.queryByText(/Failed to load page/)).toBeNull();
    });
  }

  test('time spent on a failure screen does not count against the next read', async () => {
    await openPage({ cached: false, replies: ['network-error', 'held'] });
    expect(screen.getByText('Failed to load page: The network is down')).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(30_001));

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(reads).toBe(2);
    expect(screen.getByText('Loading...')).toBeTruthy();
    expect(screen.queryByText(/took too long/)).toBeNull();

    jest.useRealTimers();
    releaseHeld?.();
    expect(await screen.findByTestId('mock-puck-editor')).toBeTruthy();
  });
});
