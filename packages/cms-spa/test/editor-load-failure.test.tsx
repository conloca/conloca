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
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { FragmentEditor } from '../src/components/editor/FragmentEditor.js';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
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

/** For a wait that ends once its screen shows: only an editor that never shows it runs this out, not a busy machine. */
const UNTIL_SHOWN = { timeout: 30_000 };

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

    const failure = await screen.findByRole('heading', { name: "This fragment didn't load" }, UNTIL_SHOWN);
    expect(failure).toBeTruthy();

    fireEvent.click(screen.getByText('Back to fragments'));
    expect(await screen.findByTestId('dest-fragments', {}, UNTIL_SHOWN)).toBeTruthy();
  });
});

describe('PageEditorWrapper load failure', () => {
  test('shows the failure screen with a way back when the page does not exist', async () => {
    renderInRouter(<PageEditorWrapper puckConfig={{ components: {} }} />, ['/pages/vx-does-not-exist'], '/pages/:id');

    const failure = await screen.findByRole('heading', { name: "This page didn't load" });
    expect(failure).toBeTruthy();

    fireEvent.click(screen.getByText('Back to pages'));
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

    expect(await screen.findByRole('heading', { name: "This page didn't load" })).toBeTruthy();
    expect(screen.getByText('The content listing is unavailable')).toBeTruthy();
  });
});

describe.each(['puck', 'mdx'] as const)('a live %s page whose open fails', (type) => {
  afterEach(() => configureUI({ docChannel: undefined }));

  // The servers did not answer: the screen names why and Try again opens the page again, as on a fragment.
  test('names why the page did not open and offers Try again, which opens it again', async () => {
    const content =
      type === 'puck' ? { puckData: { content: [], root: { props: {} }, zones: {} } } : { mdx: 'Hello\n' };
    const created = await testApi.createContent({
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type,
      meta: { title: 'About' },
      locales: { en: { pathname: '/about', meta: { title: 'About' }, content } },
    });
    const id = created.id ?? '';
    const fake = createFakeDocChannel(content);
    configureUI({ docChannel: fake.channel });
    const reason = "Can't reach the servers right now.";
    const open = spyOn(fake.channel, 'open').mockImplementationOnce(() => Promise.reject(new Error(reason)));
    const router = createMemoryRouter(
      [
        { path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> },
        { path: '/pages', element: <div data-testid="dest-pages-list" /> },
      ],
      { initialEntries: [`/pages/${id}`] },
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: "This page didn't load" })).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: "This page didn't load" })).toBeNull());
    expect(open.mock.calls.filter(([req]) => req.id === id)).toHaveLength(2);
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
  async function openPage({
    cached,
    replies,
    type = 'puck',
  }: {
    cached: boolean;
    replies: Reply[];
    type?: 'puck' | 'mdx';
  }) {
    const created = await testApi.createContent({
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type,
      meta: { title: 'About' },
      locales: {
        en: {
          pathname: '/about',
          meta: { title: 'About' },
          content: type === 'mdx' ? { mdx: '# About' } : { puckData: { content: [], root: { props: {} }, zones: {} } },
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
      expect(screen.getByText('Loading page')).toBeTruthy();

      await act(async () => jest.advanceTimersByTime(30_001));
      expect(screen.getByRole('heading', { name: "This page didn't load" })).toBeTruthy();
      expect(screen.getByText('The page took too long to load.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Back to pages' })).toBeTruthy();

      jest.useRealTimers();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('mock-puck-editor')).toBeTruthy();
      expect(reads).toBe(2);
      expect(screen.queryByRole('heading', { name: "This page didn't load" })).toBeNull();
    });
  }

  test.each(['puck', 'mdx'] as const)(
    'bounds a stalled %s localized read and retries that body without another manifest read',
    async (type) => {
      const client = getContentAPIClient();
      const body = spyOn(client, 'getLocalizedWithManifest').mockImplementationOnce(() => new Promise(() => {}));
      try {
        await openPage({ cached: false, replies: ['answer'], type });
        expect(body).toHaveBeenCalledTimes(1);
        await act(async () => jest.advanceTimersByTime(30_001));
        expect(screen.getByText('The page took too long to load.')).toBeTruthy();
        jest.useRealTimers();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId(type === 'mdx' ? 'mdx-page-settings' : 'mock-puck-editor')).toBeTruthy();
        expect(body).toHaveBeenCalledTimes(2);
        expect(reads).toBe(1);
      } finally {
        body.mockRestore();
      }
    },
  );

  test('time spent on a failure screen does not count against the next read', async () => {
    await openPage({ cached: false, replies: ['network-error', 'held'] });
    expect(screen.getByRole('heading', { name: "This page didn't load" })).toBeTruthy();
    expect(screen.getByText('The network is down')).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(30_001));

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(reads).toBe(2);
    expect(screen.getByText('Loading page')).toBeTruthy();
    expect(screen.queryByText(/took too long/)).toBeNull();

    jest.useRealTimers();
    releaseHeld?.();
    expect(await screen.findByTestId('mock-puck-editor')).toBeTruthy();
  });
});
