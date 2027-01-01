/// <reference lib="dom" />

import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AssetEntry,
  ContentData,
  ContentListResult,
  ContentManifest,
  CreateContentInput,
  FolderTreeNode,
  LocaleUpdateData,
  LocaleVersion,
  LocalizedEntry,
  PageReference,
} from '@conloca/content-api';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { APIClientError, ContentAPIClient } from '../src/client.js';
import {
  setContentAPIClient,
  useAddLocale,
  useBatchUpdate,
  useBulkDeleteAssets,
  useContentManifest,
  useCreateContent,
  useCreateFolder,
  useData,
  useDataByName,
  useDataCollections,
  useDataContext,
  useDataNameAvailability,
  useDeleteAsset,
  useDeleteContent,
  useFolderTree,
  useImportAssetUrl,
  useLocalizedContent,
  usePathnameAvailability,
  useSitePages,
  useUpdateLocalized,
  useUploadAsset,
} from '../src/hooks.js';
import { pageStatusOf } from '../src/page-status.js';
import { jsonResponse, mockContentManifest, mockLocalizedEntry } from '../src/test-helpers.js';

/** The `unpublished` marker on the first listed page's English version. */
function unpublishedOfFresh(data: ContentListResult | undefined) {
  return data?.items[0]?.locales.en?.unpublished;
}

/** A list read that failed with HTTP `status`. */
const failed = (status: number) => new APIClientError(`list ${status}`, 'FETCH_ERROR', { status });
/** What a page list shows, read while rendering: a query re-renders its hook only for what that render used. */
const shown = ({ data, isError, isFetching, refetch }: ReturnType<typeof useSitePages>) => ({
  data,
  isError,
  isFetching,
  refetch,
});
/** A good list read. */
const answered = async (): Promise<ContentListResult> => ({ items: [], total: 0 });

// Cleanup after each test
afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
});

describe('Content API Hooks', () => {
  let mockClient: ContentAPIClient;
  let queryClient: QueryClient;
  let wrapper: ({ children }: { children: ReactNode }) => ReactNode;

  beforeEach(() => {
    // Create a new QueryClient for each test
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    // Create wrapper component
    wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    // SAFETY: a partial mock client; the hooks under test call only the methods listed here.
    /* oxlint-disable typescript/no-unsafe-type-assertion -- see the SAFETY note. */
    mockClient = {
      getContent: mock(() => Promise.resolve(null)),
      getLocalized: mock(() => Promise.resolve(null)),
      createContent: mock(() => Promise.resolve({ success: true, id: 'new-id', etag: 'metaHash.contentHash' })),
      updateLocalized: mock(() =>
        Promise.resolve({ success: true, etag: 'updatedMeta.updatedContent', modified: new Date() }),
      ),
      deleteContent: mock(() => Promise.resolve({ success: true })),
      getSitePages: mock(() => Promise.resolve({ items: [], total: 0 })),
      getPageByPathname: mock(() => Promise.resolve(null)),
      isPathnameAvailable: mock(() => Promise.resolve(true)),
      movePage: mock(() => Promise.resolve({ moved: true })),
      getFragments: mock(() => Promise.resolve({ items: [], total: 0 })),
      getFragmentByName: mock(() => Promise.resolve(null)),
      getData: mock(() => Promise.resolve({ items: [], total: 0 })),
      getDataByName: mock(() => Promise.resolve(null)),
      isDataNameAvailable: mock(() => Promise.resolve(true)),
      getDataCollections: mock(() => Promise.resolve([])),
      listAllContent: mock(() => Promise.resolve({ items: [], total: 0 })),
      findUntranslatedContent: mock(() => Promise.resolve({ items: [], total: 0 })),
      getSitesConfig: mock(() => Promise.resolve({ sites: {} })),
      batchUpdate: mock(() => Promise.resolve({ success: true, updated: 0, failed: 0, operations: [] })),
    } as any;
    /* oxlint-enable typescript/no-unsafe-type-assertion */

    setContentAPIClient(mockClient);
  });

  it('reads the manifest once under the content key', async () => {
    const manifest = mockContentManifest();
    const readManifest = mock(async () => manifest);
    mockClient.getContentManifest = readManifest;
    const { result } = renderHook(() => useContentManifest(manifest.id), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData<ContentManifest>(['content', manifest.id])).toEqual(manifest);
    expect(readManifest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['network', 401],
    ['network', 403],
    ['HTTP 503', 403],
  ])('keeps an entry refused after a %s failure of the retry of a %s, until a good read', async (kind, status) => {
    const refused = new APIClientError('No access', 'FETCH_ERROR', { status });
    const unanswered = new APIClientError('No answer', 'FETCH_ERROR', kind === 'network' ? { kind } : { status: 503 });
    const body = mockLocalizedEntry();
    const read = mock(async () => body);
    mockClient.getLocalized = read;
    queryClient.setDefaultOptions({ queries: { retry: 1, retryDelay: 1 } });
    const { result } = renderHook(() => useLocalizedContent(body.id, 'en'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    read.mockRejectedValueOnce(refused).mockRejectedValueOnce(unanswered);
    expect((await act(() => result.current.refetch())).error).toBe(refused);
    read.mockRejectedValueOnce(unanswered).mockRejectedValueOnce(unanswered);
    expect((await act(() => result.current.refetch())).error).toBe(refused);
    expect((await act(() => result.current.refetch())).isSuccess).toBe(true);
    read.mockRejectedValueOnce(unanswered).mockRejectedValueOnce(unanswered);
    expect((await act(() => result.current.refetch())).error).toBe(unanswered);
  });

  it('reads the body from a supplied manifest without another manifest read', async () => {
    const manifest = mockContentManifest();
    const body = mockLocalizedEntry();
    const readManifest = mock(async () => manifest);
    const readWithManifest = mock<ContentAPIClient['getLocalizedWithManifest']>(async () => body);
    const readById = mock(async () => body);
    mockClient.getContentManifest = readManifest;
    mockClient.getLocalizedWithManifest = readWithManifest;
    mockClient.getLocalized = readById;
    const { result } = renderHook(() => useLocalizedContent(manifest.id, 'en', manifest), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(body));
    expect(readWithManifest).toHaveBeenCalledWith(manifest, 'en');
    expect(readManifest).not.toHaveBeenCalled();
    expect(readById).not.toHaveBeenCalled();
  });
  describe('useLocalizedContent', () => {
    it('can reuse a cached body on mount without skipping the first read on a miss', async () => {
      const cached = mockLocalizedEntry({ id: 'cached' });
      const fresh = mockLocalizedEntry({ id: 'missing' });
      queryClient.setQueryData(['content', cached.id, 'en'], cached);
      const readById = mock<ContentAPIClient['getLocalized']>(async () => fresh);
      mockClient.getLocalized = readById;
      const { result, rerender } = renderHook(({ id }) => useLocalizedContent(id, 'en', undefined, false), {
        wrapper,
        initialProps: { id: cached.id },
      });
      expect(result.current.data).toEqual(cached);
      expect(readById).not.toHaveBeenCalled();
      rerender({ id: fresh.id });
      await waitFor(() => expect(result.current.data).toEqual(fresh));
      expect(readById).toHaveBeenCalledWith(fresh.id, 'en');
    });

    it('reads the requested entry when the manifest hint belongs to another entry', async () => {
      const stale = mockContentManifest({ id: 'previous' });
      const current = mockLocalizedEntry({ id: 'current' });
      mockClient.getLocalized = mock(async () => current);
      const readWithManifest = mock(async () => mockLocalizedEntry({ id: stale.id }));
      mockClient.getLocalizedWithManifest = readWithManifest;
      const { result } = renderHook(() => useLocalizedContent(current.id, 'en', stale), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(result.current.data?.id).toBe(current.id);
      expect(readWithManifest).not.toHaveBeenCalled();
    });

    it('should fetch localized content', async () => {
      const mockContent: LocalizedEntry = {
        id: 'test-id',
        kind: 'page',
        type: 'puck',
        site: 'test-site',
        collection: 'pages',
        localized: {
          locale: 'en',
          content: { puckData: {} },
          meta: {
            title: 'Test',
          },
          etag: '"123"',
          modified: new Date().toISOString(),
          created: new Date().toISOString(),
          pathname: '/test',
        },
      };

      mockClient.getLocalized = mock(() => Promise.resolve(mockContent));

      const { result } = renderHook(() => useLocalizedContent('test-id', 'en'), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.getLocalized).toHaveBeenCalledWith('test-id', 'en');
      expect(result.current.data).toEqual(mockContent);
    });
  });

  describe('useCreateContent', () => {
    it('creates without reading the entry back', async () => {
      const readBack = mock(async () => null);
      mockClient.getContent = readBack;
      const createData = {
        kind: 'page' as const,
        site: 'test-site',
        collection: 'content',
        type: 'puck' as const,
        locales: {
          en: {
            pathname: '/new',
            meta: {
              title: 'New Page',
            },
            content: { puckData: {} },
          },
        },
      };

      const { result } = renderHook(() => useCreateContent(), { wrapper });

      expect(result.current.isPending).toBe(false);

      result.current.mutate(createData);

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.createContent).toHaveBeenCalledWith(createData);
      expect(readBack).not.toHaveBeenCalled();
      expect(result.current.data).toMatchObject({ success: true, id: 'new-id', etag: 'metaHash.contentHash' });
    });

    it('should handle errors', async () => {
      const error = new Error('Create failed');
      mockClient.createContent = mock(() => Promise.reject(error));

      const { result } = renderHook(() => useCreateContent(), { wrapper });

      result.current.mutate({} as any);

      await waitFor(() => {
        expect(result.current.isError).toBe(true);
      });

      expect(result.current.error).toEqual(error);
    });

    describe('a data entry', () => {
      const meta = { title: 'Ann' };
      const ann: CreateContentInput = {
        kind: 'data',
        collection: 'authors',
        type: 'json',
        name: 'ann',
        locales: { en: { meta, content: { data: {} } } },
      };
      const createContent = mock(async () => ({ success: true, id: 'vx-ann' }));
      beforeEach(() => {
        createContent.mockClear();
        mockClient.createContent = createContent;
      });

      /** Presses Create offline while the list is being read, lets that read end in `answer`, and reconnects. */
      async function createWhileReading(answer: () => Promise<ContentListResult>) {
        const { result } = renderHook(() => ({ list: useData(), create: useCreateContent() }), { wrapper });
        await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
        const held = Promise.withResolvers<void>();
        mockClient.getData = mock(() => held.promise.then(answer));
        const reading = result.current.list.refetch();
        act(() => {
          onlineManager.setOnline(false);
          result.current.create.mutate(ann);
        });
        await waitFor(() => expect(result.current.create.isPaused).toBe(true));
        held.resolve();
        await act(() => reading);
        act(() => onlineManager.setOnline(true));
        await waitFor(() => expect(result.current.create.isPending).toBe(false));
        return result;
      }

      it.each([401, 403])(
        'is not sent once its list was refused with %s, until the list is read again',
        async (status) => {
          const result = await createWhileReading(() => Promise.reject(failed(status)));
          expect(result.current.create.error?.message).toBe(`list ${status}`);

          mockClient.getData = mock(() => Promise.reject(failed(503)));
          await act(() => result.current.list.refetch());
          await expect(result.current.create.mutateAsync(ann)).rejects.toThrow(`list ${status}`);
          expect(createContent).not.toHaveBeenCalled();

          mockClient.getData = mock(answered);
          await act(() => result.current.list.refetch());
          await act(() => result.current.create.mutateAsync(ann));
          expect(createContent).toHaveBeenCalledTimes(1);
        },
      );

      it.each([
        ['answers 503', () => Promise.reject(failed(503))],
        ['is dropped', () => Promise.reject(new TypeError('Failed to fetch'))],
        ['is good', answered],
      ])('is sent once when its list read %s', async (_answer, answer) => {
        const result = await createWhileReading(answer);
        expect(result.current.create.isSuccess).toBe(true);
        expect(createContent).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['is refused', () => Promise.reject(failed(403)), 'a good', answered, 0],
        ['is good', answered, 'a refused', () => Promise.reject(failed(403)), 1],
      ])('goes by the latest list read, which %s, not by %s one it replaced', async (_l, latest, _r, late, sent) => {
        const { result } = renderHook(() => ({ list: useData(), create: useCreateContent() }), { wrapper });
        await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
        const held = Promise.withResolvers<void>();
        const replaced = held.promise.then(late);
        mockClient.getData = mock(latest).mockImplementationOnce(() => replaced);
        void result.current.list.refetch();
        await act(() => result.current.list.refetch());
        held.resolve();
        await replaced.catch(() => undefined);

        await act(() => result.current.create.mutateAsync(ann).catch(() => undefined));
        expect(createContent).toHaveBeenCalledTimes(sent);
      });

      it.each([
        ['its collection', ['authors']],
        ['its collection in its language', ['authors', 'en']],
        ['another collection', ['tags']],
      ])('is sent when the list of everything is good and only that of %s is refused', async (_list, narrower) => {
        mockClient.getData = mock((asked?: string) => (asked ? Promise.reject(failed(403)) : answered()));
        const { result } = renderHook(
          () => ({ all: useData(), list: useData(...narrower), create: useCreateContent() }),
          { wrapper },
        );
        await waitFor(() => expect(result.current.all.isSuccess && result.current.list.isError).toBe(true));
        await act(() => result.current.create.mutateAsync(ann));
        expect(createContent).toHaveBeenCalledTimes(1);
      });

      it('is sent when the refused list is no longer on screen and its own list is good', async () => {
        mockClient.getData = mock((asked?: string) => (asked ? answered() : Promise.reject(failed(403))));
        const left = renderHook(() => useData(), { wrapper });
        await waitFor(() => expect(left.result.current.isError).toBe(true));
        left.unmount();
        const { result } = renderHook(() => ({ list: useData('authors'), create: useCreateContent() }), { wrapper });
        await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
        await act(() => result.current.create.mutateAsync(ann));
        expect(createContent).toHaveBeenCalledTimes(1);
      });

      it('has a refused list that stops no page or fragment', async () => {
        mockClient.getData = mock(() => Promise.reject(failed(403)));
        const { result } = renderHook(() => ({ list: useData(), create: useCreateContent() }), { wrapper });
        await waitFor(() => expect(result.current.list.isError).toBe(true));
        const page = { site: 'test-site', collection: 'pages', type: 'puck' } as const;
        const content = { puckData: {} };
        await act(() =>
          result.current.create.mutateAsync({
            kind: 'page',
            ...page,
            locales: { en: { pathname: '/a', meta, content } },
          }),
        );
        await act(() =>
          result.current.create.mutateAsync({
            kind: 'fragment',
            collection: 'authors',
            type: 'puck',
            name: 'ann',
            locales: { en: { meta, content } },
          }),
        );
        expect(createContent).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('useDeleteContent', () => {
    it.each([
      ['a whole entry', { id: 'vx-ann', etag: 'one' }],
      ['one language', { id: 'vx-ann', etag: 'one', locale: 'en' }],
    ])('fails at once offline for %s, and is not sent after the reconnect', async (_what, asked) => {
      const lost = mock(() => Promise.reject(new TypeError('Failed to fetch')));
      mockClient.deleteContent = lost;
      mockClient.deleteLocalized = lost;
      const { result } = renderHook(() => useDeleteContent(), { wrapper });
      act(() => onlineManager.setOnline(false));
      act(() => result.current.mutate(asked));
      await waitFor(() => expect(result.current.isError).toBe(true));
      act(() => onlineManager.setOnline(true));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(lost).toHaveBeenCalledTimes(1);
      expect(result.current.isError).toBe(true);
    });
  });

  describe('useUpdateLocalized', () => {
    it('should update content', async () => {
      const updateArgs = {
        id: 'test-id',
        data: {
          meta: { title: 'Updated' },
        },
        locale: 'en',
        etag: 'oldMetaHash.oldContentHash',
      };

      // Mock the getLocalized call that happens after update
      const updatedContent: LocalizedEntry = {
        id: 'test-id',
        type: 'puck',
        kind: 'page',
        site: 'test-site',
        collection: 'content',
        localized: {
          locale: 'en',
          etag: 'updatedMeta.updatedContent',
          created: new Date().toISOString(),
          modified: new Date().toISOString(),
          pathname: '/test',
          meta: { title: 'Updated' },
          content: { puckData: {} },
        },
      };
      mockClient.getLocalized = mock(() => Promise.resolve(updatedContent));

      const { result } = renderHook(() => useUpdateLocalized(), { wrapper });

      result.current.mutate(updateArgs);

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.updateLocalized).toHaveBeenCalledWith(updateArgs);
      expect(mockClient.getLocalized).toHaveBeenCalledWith('test-id', 'en');
      expect(result.current.data?.success).toBe(true);
    });
  });

  describe('useUpdateLocalized when the read after an accepted write fails', () => {
    const SETTINGS = {
      title: 'Old title',
      description: 'Old description',
      seo: { image: { src: '/a.png', sizes: [1, 2] }, noindex: true },
    };
    const PUCK = {
      content: [{ type: 'Hero', props: { id: 'a', heading: 'Old', links: [{ label: 'One' }] } }],
      root: { props: {} },
      zones: {},
    };
    const NEW_PUCK = {
      ...PUCK,
      content: [{ type: 'Hero', props: { id: 'a', heading: '', links: [{ label: null }] } }],
    };
    /** Each kind of entry: how it is created, and the content a save sends. */
    const KINDS = {
      'a data entry': {
        create: { kind: 'data', collection: 'people', type: 'json', name: 'anna' },
        at: {},
        content: { data: { name: 'Anna', links: { site: 'old' } } },
        saved: { data: { name: '', links: { list: [{ url: null }] } } },
      },
      'a fragment': {
        create: { kind: 'fragment', collection: 'general', type: 'mdx', name: 'footer' },
        at: {},
        content: { mdx: 'Old\n\nBody\n' },
        saved: { mdx: '# New\n\nBody\n' },
      },
      'an MDX page': {
        create: { kind: 'page', site: 'default', collection: 'pages', type: 'mdx' },
        at: { pathname: '/guide' },
        content: { mdx: 'Old\n\nBody\n' },
        saved: { mdx: '# New\n\nBody\n' },
      },
      'a block page': {
        create: { kind: 'page', site: 'default', collection: 'pages', type: 'puck' },
        at: { pathname: '/home' },
        content: { puckData: PUCK },
        saved: { puckData: NEW_PUCK },
      },
    } as const;

    let dir: string;
    let server: FileSystemContentAPI;
    let routes: ReturnType<typeof createContentAPIRouter>;
    let client: ContentAPIClient;
    /** What a read of `url` meets. */
    let readsOf: (url: string) => 'answer' | 'fail' | 'hang';
    /** Resolves once a read that never answers has started. */
    let hanging = Promise.withResolvers<void>();
    /** Stops the clock once the next write landed: before that the server's file locks wait on it. */
    let stopClock: boolean;
    let writes: number[];

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'saved-read-failed-'));
      await mkdir(join(dir, 'locks'));
      await mkdir(join(dir, 'content'));
      await writeFile(
        join(dir, 'content', 'sites.json'),
        JSON.stringify({ sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
      );
      await serveFiles();
      readsOf = () => 'answer';
      hanging = Promise.withResolvers();
      stopClock = false;
      writes = [];
      const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
        const write = init?.method === 'PUT' || init?.method === 'POST';
        const met = write ? 'answer' : readsOf(new Request(input).url);
        if (met === 'fail') return jsonResponse({}, { status: 503 });
        if (met === 'hang') {
          hanging.resolve();
          return new Promise<Response>(() => {});
        }
        const response = await routes.request(input, init);
        if (write) writes.push(response.status);
        if (write && stopClock) jest.useFakeTimers();
        return response;
      };
      client = new ContentAPIClient({
        baseUrl: 'http://localhost',
        fetch: Object.assign(transport, { preconnect() {} }),
      });
      setContentAPIClient(client);
    });

    afterEach(async () => {
      FileSystemContentAPI.clearCaches();
      await rm(dir, { recursive: true, force: true });
    });

    /** Starts the server on the files stored so far. */
    async function serveFiles() {
      FileSystemContentAPI.clearCaches();
      server = await FileSystemContentAPI.create({
        contentRoot: join(dir, 'content'),
        lockDir: join(dir, 'locks'),
        validateDocumentMdx: async () => undefined,
      });
      routes = createContentAPIRouter(server);
    }

    /** Stores an entry of `kind`, and holds it as an editor opened later does. */
    async function openEntry(kind: keyof typeof KINDS, content: ContentData = KINDS[kind].content) {
      const { create, at } = KINDS[kind];
      const version = { ...at, publishAt: '2026-01-01T00:00:00.000Z', meta: SETTINGS, content };
      const { id } = await server.createContent({ ...create, locales: { en: version } });
      await serveFiles();
      const held = id ? await client.getLocalized(id, 'en') : null;
      if (!held) throw new Error('The entry was not created');
      queryClient.setQueryData(['content', held.id, 'en'], held);
      return held;
    }

    /** Runs `save` and, once a read that never answers started and `other` answered, lets the wait for it run out. */
    async function waitingOut<T>(save: () => Promise<T>, other?: () => Promise<LocalizedEntry | null>) {
      stopClock = true;
      const saving = save();
      try {
        await Promise.race([saving, hanging.promise]);
        await other?.();
        jest.advanceTimersByTime(5000);
      } finally {
        stopClock = false;
        jest.runOnlyPendingTimers();
        jest.useRealTimers();
      }
      const { promise: stuck, reject } = Promise.withResolvers<never>();
      const timer = setTimeout(() => reject(new Error('The save still waits')), 1000);
      return Promise.race([saving, stuck]).finally(() => clearTimeout(timer));
    }

    /** Saves `data` over `held` while every read fails, or never answers. */
    async function saveUnread(held: LocalizedEntry, data: LocaleUpdateData, met: 'fail' | 'hang' = 'fail') {
      const { result } = renderHook(() => useUpdateLocalized(), { wrapper });
      readsOf = () => met;
      const save = () =>
        result.current
          .mutateAsync({ id: held.id, locale: 'en', data, etag: held.localized.etag })
          .then((answer) => ('updatedContent' in answer ? answer.updatedContent : undefined))
          .catch((error: Error) => error);
      const saved = await act(() => (met === 'hang' ? waitingOut(save) : save()));
      readsOf = () => 'answer';
      return saved;
    }

    const changes = Object.entries({
      content: (kind: keyof typeof KINDS): LocaleUpdateData => ({ content: KINDS[kind].saved }),
      settings: (): LocaleUpdateData => ({
        meta: { title: 'New title', description: null, robots: undefined, seo: { image: { src: '/b.png' } } },
        publishAt: null,
        unpublishAt: '2030-01-01T00:00:00.000Z',
      }),
    });
    for (const kind of ['a data entry', 'a fragment', 'an MDX page', 'a block page'] as const) {
      for (const [part, change] of changes) {
        it(`keeps the saved ${part} of ${kind} exactly as a read gives it`, async () => {
          const held = await openEntry(kind);

          const saved = await saveUnread(held, change(kind));

          expect(writes).toEqual([200]);
          expect(saved).toEqual(await client.getLocalized(held.id, 'en'));
          expect(saved).toEqual(queryClient.getQueryData<LocalizedEntry>(['content', held.id, 'en']));
        });
      }
    }

    it('stops waiting for a read that never answers, and keeps what was saved', async () => {
      const held = await openEntry('an MDX page');

      const saved = await saveUnread(held, { content: KINDS['an MDX page'].saved }, 'hang');

      expect(writes).toEqual([200]);
      expect(saved).toEqual(await client.getLocalized(held.id, 'en'));
      expect(saved).toEqual(queryClient.getQueryData<LocalizedEntry>(['content', held.id, 'en']));
    });

    describe.each(['fail', 'hang'] as const)('of an entry never loaded here (reads %s)', (met) => {
      it('is saved, and a first read sent before the save never brings the old text back', async () => {
        const kind = KINDS['a data entry'];
        const old = await openEntry('a data entry');
        const key = ['content', old.id, 'en'];
        queryClient.removeQueries({ queryKey: key });
        queryClient.setQueryData(['content', old.id], await client.getContentManifest(old.id));
        const first = Promise.withResolvers<LocalizedEntry>();
        const read = spyOn(client, 'getLocalized').mockImplementationOnce(() => first.promise);
        const { result } = renderHook(
          () => ({ entry: useLocalizedContent(old.id, 'en'), list: useData(), save: useUpdateLocalized() }),
          { wrapper },
        );
        await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
        expect(read).toHaveBeenCalledTimes(1);

        readsOf = (url) => (url.endsWith('/en') ? met : 'answer');
        const save = () =>
          result.current.save.mutateAsync({
            id: old.id,
            locale: 'en',
            data: { content: kind.saved, meta: { title: 'New title' } },
            etag: old.localized.etag,
          });
        const saved = await act(() => (met === 'hang' ? waitingOut(save) : save()));
        expect(saved.success).toBe(true);
        expect(writes).toEqual([200]);
        await act(async () => first.resolve(old));
        expect(result.current.entry.data).toBeUndefined();

        readsOf = () => 'answer';
        const stored = await client.getLocalized(old.id, 'en');
        expect(stored?.localized).toMatchObject({ etag: saved.etag, content: kind.saved });
        await waitFor(() => expect(result.current.list.data?.items[0]?.locales.en?.etag).toBe(saved.etag));
        expect(queryClient.getQueryState(['content', old.id])?.isInvalidated).toBe(true);
        const next = await act(() =>
          result.current.save.mutateAsync({
            id: old.id,
            locale: 'en',
            data: { content: { data: { name: 'Next' } } },
            etag: saved.etag ?? '',
          }),
        );
        expect(next).toMatchObject({ success: true });
        expect(next).not.toHaveProperty('merged');
        expect((await client.getLocalized(old.id, 'en'))?.localized.content.data).toMatchObject({ name: 'Next' });
      });

      it("still reports a save merged with a teammate's change", async () => {
        const held = await openEntry('a block page');
        queryClient.removeQueries({ queryKey: ['content', held.id, 'en'] });
        const theirs = { id: held.id, locale: 'en', etag: held.localized.etag, data: { meta: { title: 'Theirs' } } };
        expect((await server.updateLocalized(theirs)).success).toBe(true);

        expect(await saveUnread(held, { content: { puckData: NEW_PUCK } }, met)).toBeInstanceOf(APIClientError);

        expect(writes).toEqual([200]);
      });
    });

    it('keeps a batch the server took when one read after it fails and another never answers', async () => {
      const failing = await openEntry('a data entry');
      const silent = await openEntry('a fragment');
      const read = await openEntry('an MDX page');
      const batch = [failing, silent, read].map(({ id, localized: { etag } }) => ({
        id,
        locale: 'en',
        etag,
        data: { meta: { title: `New ${id}` } },
      }));
      const { result } = renderHook(
        () => ({ list: useData(), entry: useLocalizedContent(failing.id, 'en'), batch: useBatchUpdate() }),
        { wrapper },
      );
      await waitFor(() => expect(result.current.list.isSuccess && !result.current.entry.isFetching).toBe(true));
      let failures = 1;
      readsOf = (url) => {
        if (url.includes(silent.id)) return 'hang';
        return url.includes(failing.id) && failures-- > 0 ? 'fail' : 'answer';
      };

      const getLocalized = client.getLocalized.bind(client);
      let readBack: Promise<LocalizedEntry | null> = Promise.resolve(null);
      spyOn(client, 'getLocalized').mockImplementation((id, locale) => {
        const reading = getLocalized(id, locale);
        if (id === read.id) readBack = reading;
        return reading;
      });
      const saved = await act(() =>
        waitingOut(
          () => result.current.batch.mutateAsync(batch),
          () => readBack,
        ),
      );

      const updatedContents = [{ index: 2, content: { id: read.id, localized: batch[2].data } }];
      expect(saved).toMatchObject({ success: true, updated: 3, failed: 0, updatedContents });
      readsOf = () => 'answer';
      const stored = await Promise.all(batch.map(({ id }) => client.getLocalized(id, 'en')));
      expect(stored.map((entry) => entry?.localized.meta.title)).toEqual(batch.map(({ data }) => data.meta.title));
      const title = `New ${failing.id}`;
      await waitFor(() => expect(result.current.entry.data?.localized.meta.title).toBe(title));
      await waitFor(() => expect(result.current.list.data?.items[0]?.locales.en?.meta.title).toBe(title));
      expect(queryClient.getQueryState(['content', silent.id, 'en'])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(['content', read.id, 'en'])?.isInvalidated).toBe(false);
    });

    it('keeps a save made while the data list is refused, and still sends no new entry until the list is read', async () => {
      const held = await openEntry('a data entry');
      const { result } = renderHook(() => ({ list: useData(), create: useCreateContent() }), { wrapper });
      await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
      const createContent = spyOn(client, 'createContent');
      const getData = spyOn(client, 'getData').mockRejectedValue(failed(403));
      await act(() => result.current.list.refetch());
      const { create, content, saved } = KINDS['a data entry'];
      const bea = { ...create, name: 'bea', locales: { en: { meta: { title: 'Bea' }, content } } };

      const kept = await saveUnread(held, { content: saved });

      expect(writes).toEqual([200]);
      expect(kept).toEqual(await client.getLocalized(held.id, 'en'));
      await expect(result.current.create.mutateAsync(bea)).rejects.toThrow('list 403');

      // Reading the list again lifts nothing while it runs, nor when it ends without an answer about access.
      const unanswered = Promise.withResolvers<ContentListResult>();
      getData.mockReturnValue(unanswered.promise);
      const reading = result.current.list.refetch();
      await Promise.resolve(expect(result.current.create.mutateAsync(bea)).rejects.toThrow('list 403'));
      unanswered.reject(failed(503));
      await act(() => reading);
      await Promise.resolve(expect(result.current.create.mutateAsync(bea)).rejects.toThrow('list 403'));
      expect(createContent).not.toHaveBeenCalled();

      getData.mockRestore();
      await act(() => result.current.list.refetch());
      const { id = '' } = await act(() => result.current.create.mutateAsync(bea));
      expect(createContent).toHaveBeenCalledTimes(1);
      expect((await server.getLocalized(id, 'en'))?.localized.content).toEqual(content);
    });

    /** Opens a block page a teammate then changes; saving `data` over it merges the two. */
    async function openMerged() {
      const held = await openEntry('a block page');
      const theirs = { id: held.id, locale: 'en', etag: held.localized.etag, data: { meta: { title: 'Theirs' } } };
      expect((await server.updateLocalized(theirs)).success).toBe(true);
      return { held, data: { content: { puckData: NEW_PUCK } } };
    }

    /** Saves whose stored result only the server knows. */
    const unknown = Object.entries({
      "merged with a teammate's change": openMerged,
      'that moved the page': async () => ({ held: await openEntry('a block page'), data: { pathname: '/moved' } }),
      'that renamed the entry': async () => ({ held: await openEntry('a fragment'), data: { name: 'header' } }),
      'made from another version than the one held': async () => {
        const held = await openEntry('a data entry');
        const newer = { ...held, localized: { ...held.localized, etag: 'newer' } };
        queryClient.setQueryData(['content', held.id, 'en'], newer);
        return { held, data: { content: KINDS['a data entry'].saved } };
      },
      'of a body with CRLF line ends': async () => ({
        held: await openEntry('a fragment', { mdx: 'Old\r\n\r\nBody\r\n' }),
        data: { content: { mdx: 'New\n\nBody\n' } },
      }),
      'of a body that opens with front matter': async () => ({
        held: await openEntry('a fragment'),
        data: { content: { mdx: '---\ntitle: Pasted\n---\n\nBody\n' } },
      }),
    });
    for (const [save, open] of unknown) {
      it(`still reports the failed read after a save ${save}`, async () => {
        const { held, data } = await open();
        const before = queryClient.getQueryData(['content', held.id, 'en']);

        expect(await saveUnread(held, data)).toBeInstanceOf(APIClientError);

        expect(writes).toEqual([200]);
        expect(before).toBe(queryClient.getQueryData(['content', held.id, 'en']));
      });
    }

    it("stops waiting for a read that never answers after a save merged with a teammate's change", async () => {
      const { held, data } = await openMerged();

      expect(await saveUnread(held, data, 'hang')).toBeInstanceOf(APIClientError);

      expect(writes).toEqual([200]);
    });
  });

  describe('useAddLocale', () => {
    it('reads the entry and the data lists again once the language is added', async () => {
      mockClient.addLocale = mock(() => Promise.resolve({ success: true, id: 'test-id', etag: 'e2' }));
      queryClient.setQueryData(['content', 'test-id'], {});
      queryClient.setQueryData(['content', 'test-id', 'en'], {});
      queryClient.setQueryData(['data', 'people', 'en'], { items: [], total: 0 });
      queryClient.setQueryData(['fragments', 'general', 'en'], { items: [], total: 0 });
      queryClient.setQueryData(['content', 'other-id'], {});
      const { result } = renderHook(() => useAddLocale(), { wrapper });

      result.current.mutate({ id: 'test-id', locale: 'ka', meta: { title: 'X' }, content: { data: {} } });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const invalidated = (key: unknown[]) => queryClient.getQueryState(key)?.isInvalidated;
      expect(invalidated(['content', 'test-id'])).toBe(true);
      expect(invalidated(['content', 'test-id', 'en'])).toBe(true);
      expect(invalidated(['data', 'people', 'en'])).toBe(true);
      expect(invalidated(['fragments', 'general', 'en'])).toBe(false);
      expect(invalidated(['content', 'other-id'])).toBe(false);
    });
  });

  describe('useSitePages', () => {
    it('should fetch site pages', async () => {
      const mockPages = {
        items: [
          {
            id: 'page1',
            site: 'test-site',
            kind: 'page' as const,
            type: 'puck' as const,
            collection: 'pages',
            locales: {
              en: {
                locale: 'en',
                pathname: '/page1',
                etag: 'etag-1',
                created: new Date().toISOString(),
                modified: new Date().toISOString(),
                meta: { title: 'Page 1' },
              },
            },
          },
          {
            id: 'page2',
            site: 'test-site',
            kind: 'page' as const,
            type: 'puck' as const,
            collection: 'pages',
            locales: {
              en: {
                locale: 'en',
                pathname: '/page2',
                etag: 'etag-2',
                created: new Date().toISOString(),
                modified: new Date().toISOString(),
                meta: { title: 'Page 2' },
              },
            },
          },
        ],
        total: 2,
      };

      mockClient.getSitePages = mock(() => Promise.resolve(mockPages));

      const { result } = renderHook(() => useSitePages('test-site', 'en'), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.getSitePages).toHaveBeenCalledWith('test-site', 'en');
      expect(result.current.data).toEqual(mockPages);
    });
  });

  describe('usePathnameAvailability', () => {
    it('should check pathname availability', async () => {
      const { result } = renderHook(() => usePathnameAvailability('test-site', '/new-path', 'exclude-id'), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.isPathnameAvailable).toHaveBeenCalledWith('test-site', '/new-path', 'exclude-id', undefined);
      expect(result.current.data).toEqual({ available: true });
    });

    it('should check pathname availability in the given locale', async () => {
      const { result } = renderHook(() => usePathnameAvailability('test-site', '/kontakt', undefined, 'de'), {
        wrapper,
      });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.isPathnameAvailable).toHaveBeenCalledWith('test-site', '/kontakt', undefined, 'de');
    });

    it('should re-check when only the locale changes', async () => {
      mockClient.isPathnameAvailable = mock((_site: string, _pathname: string, _excludeId?: string, locale?: string) =>
        Promise.resolve(locale !== 'de'),
      );
      const { result, rerender } = renderHook(
        ({ locale }: { locale: string }) => usePathnameAvailability('test-site', '/kontakt', undefined, locale),
        { wrapper, initialProps: { locale: 'en' } },
      );

      await waitFor(() => {
        expect(result.current.data).toEqual({ available: true });
      });

      rerender({ locale: 'de' });

      await waitFor(() => {
        expect(result.current.data).toEqual({ available: false });
      });
    });

    it('should not query if site or pathname is empty', () => {
      const { result } = renderHook(() => usePathnameAvailability('', '/path'), { wrapper });

      expect(result.current.isLoading).toBe(false);
      expect(mockClient.isPathnameAvailable).not.toHaveBeenCalled();
      expect(result.current.data).toBeUndefined();
    });
  });

  describe('useData', () => {
    it('should fetch data entries', async () => {
      const mockData = {
        items: [
          {
            id: 'vx-data1',
            kind: 'data' as const,
            type: 'json' as const,
            collection: 'authors',
            locales: {
              en: {
                locale: 'en',
                etag: 'meta.content',
                created: '2024-01-01T00:00:00Z',
                modified: '2024-01-01T00:00:00Z',
                name: 'john-doe',
                meta: { title: 'John Doe' },
              },
            },
          },
        ],
        total: 1,
      };

      mockClient.getData = mock(() => Promise.resolve(mockData));

      const { result } = renderHook(() => useData('authors', 'en'), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.getData).toHaveBeenCalledWith('authors', 'en');
      expect(result.current.data).toEqual(mockData);
    });

    it('should fetch all data when no filters', async () => {
      const mockData = { items: [], total: 0 };

      mockClient.getData = mock(() => Promise.resolve(mockData));

      const { result } = renderHook(() => useData(), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.getData).toHaveBeenCalledWith(undefined, undefined);
    });
  });

  describe('useDataByName', () => {
    it('should fetch data entry by name', async () => {
      const mockEntry = {
        id: 'vx-data1',
        kind: 'data' as const,
        type: 'json' as const,
        collection: 'authors',
        locales: {
          en: {
            locale: 'en',
            etag: 'meta.content',
            created: '2024-01-01T00:00:00Z',
            modified: '2024-01-01T00:00:00Z',
            name: 'john-doe',
            meta: { title: 'John Doe' },
          },
        },
      };

      mockClient.getDataByName = mock(() => Promise.resolve(mockEntry));

      const { result } = renderHook(() => useDataByName('john-doe', 'authors', 'en'), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.getDataByName).toHaveBeenCalledWith('john-doe', 'authors', 'en');
      expect(result.current.data).toEqual(mockEntry);
    });

    it('should not query if name is empty', () => {
      const { result } = renderHook(() => useDataByName('', 'authors'), { wrapper });

      expect(result.current.isLoading).toBe(false);
      expect(mockClient.getDataByName).not.toHaveBeenCalled();
    });

    it('should not query if collection is empty', () => {
      const { result } = renderHook(() => useDataByName('john-doe', ''), { wrapper });

      expect(result.current.isLoading).toBe(false);
      expect(mockClient.getDataByName).not.toHaveBeenCalled();
    });
  });

  describe('useDataNameAvailability', () => {
    it('should check data name availability', async () => {
      mockClient.isDataNameAvailable = mock(() => Promise.resolve(true));

      const { result } = renderHook(() => useDataNameAvailability('new-name', 'authors', 'exclude-id'), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.isDataNameAvailable).toHaveBeenCalledWith('new-name', 'authors', 'exclude-id');
      expect(result.current.data).toEqual({ available: true });
    });

    it('should return available: false for taken name', async () => {
      mockClient.isDataNameAvailable = mock(() => Promise.resolve(false));

      const { result } = renderHook(() => useDataNameAvailability('taken-name', 'authors'), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(result.current.data).toEqual({ available: false });
    });

    it('should not query if name is empty', () => {
      const { result } = renderHook(() => useDataNameAvailability('', 'authors'), { wrapper });

      expect(result.current.isLoading).toBe(false);
      expect(mockClient.isDataNameAvailable).not.toHaveBeenCalled();
    });

    it('should not query if collection is empty', () => {
      const { result } = renderHook(() => useDataNameAvailability('some-name', ''), { wrapper });

      expect(result.current.isLoading).toBe(false);
      expect(mockClient.isDataNameAvailable).not.toHaveBeenCalled();
    });
  });

  describe('useDataCollections', () => {
    it('should fetch data collections', async () => {
      const mockCollections = ['authors', 'testimonials', 'settings'];

      mockClient.getDataCollections = mock(() => Promise.resolve(mockCollections));

      const { result } = renderHook(() => useDataCollections(), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockClient.getDataCollections).toHaveBeenCalled();
      expect(result.current.data).toEqual(mockCollections);
    });
  });

  describe('useDataContext', () => {
    const blogFeed = { siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/blog/' } } } };
    /** The page open in the editor, as the editor hands it over. */
    const openPage: PageReference = {
      id: 'vx-open',
      pathname: '/blog/open',
      title: 'Open post',
      collection: 'pages',
      meta: { title: 'Open post', author: 'Ada' },
    };
    const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();
    const yesterday = () => new Date(Date.now() - 86_400_000).toISOString();

    /** One English version of a piece of content, scheduled as given. */
    function manifest(
      id: string,
      kind: ContentManifest['kind'],
      version: { pathname?: string; name?: string; title: string; publishAt?: string; unpublishAt?: string },
    ): ContentManifest {
      const { title, ...fields } = version;
      return {
        id,
        kind,
        type: kind === 'data' ? 'json' : 'puck',
        collection: kind === 'data' ? 'team' : 'pages',
        ...(kind === 'page' ? { site: 'default' } : {}),
        locales: {
          en: {
            locale: 'en',
            etag: 'meta.content',
            created: '2026-09-01T00:00:00.000Z',
            modified: '2026-09-01T00:00:00.000Z',
            meta: { title },
            ...fields,
          },
        },
      };
    }

    /**
     * A backend that answers only the given paths; every other request gets
     * the 404 a server without that route answers.
     */
    function serveOnly(bodiesByPath: Record<string, unknown>) {
      const fetchMock = mock(async (input: RequestInfo | URL) => {
        const body = bodiesByPath[new URL(String(input), 'http://localhost').pathname];
        return body === undefined ? new Response('Not found', { status: 404 }) : jsonResponse(body);
      });
      setContentAPIClient(new ContentAPIClient({ baseUrl: '/api', fetch: fetchMock as unknown as typeof fetch }));
      return fetchMock;
    }

    it('builds the page feed from the content listing, with no data context route on the server', async () => {
      const listing = [
        manifest('a', 'page', { pathname: '/blog/a', title: 'A' }),
        manifest('b', 'page', { pathname: '/blog/b', title: 'B', publishAt: tomorrow() }),
        manifest('pricing', 'page', { pathname: '/pricing', title: 'Pricing' }),
      ];
      serveOnly({ '/api/content': { items: listing, total: listing.length } });

      const { result } = renderHook(() => useDataContext(openPage, blogFeed), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      expect(result.current.data?.pages?.map((page) => page.pathname)).toEqual(['/blog/a']);
    });

    // The editor resolves its blocks again whenever the context it holds
    // changes, and doing so replaces the editor, unsaved edits included. The
    // context's page timestamps are Dates, which the query cache cannot tell
    // apart from a change on its own.
    it('keeps the same context through a refetch that finds nothing changed', async () => {
      const listing = [manifest('a', 'page', { pathname: '/blog/a', title: 'A' })];
      const fetchMock = serveOnly({ '/api/content': { items: listing, total: listing.length } });

      const { result } = renderHook(() => useDataContext(openPage, blogFeed), { wrapper });
      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      const first = result.current.data;

      // The refetch's own result is what the component renders next; the
      // cache hands it over only on a later task.
      let refetched: Awaited<ReturnType<typeof result.current.refetch>> | undefined;
      await act(async () => {
        refetched = await result.current.refetch();
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(refetched?.data).toBe(first);
    });

    it('hands back a new context when a refetch finds a page edited since', async () => {
      const edited = manifest('a', 'page', { pathname: '/blog/a', title: 'A' });
      edited.locales.en!.modified = '2026-09-02T00:00:00.000Z';
      const bodies: Record<string, unknown> = {
        '/api/content': { items: [manifest('a', 'page', { pathname: '/blog/a', title: 'A' })], total: 1 },
      };
      serveOnly(bodies);

      const { result } = renderHook(() => useDataContext(openPage, blogFeed), { wrapper });
      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      const first = result.current.data;

      bodies['/api/content'] = { items: [edited], total: 1 };
      await act(async () => {
        await result.current.refetch();
      });

      await waitFor(() => {
        expect(result.current.data).not.toBe(first);
      });
      expect(result.current.data?.pages?.[0]?.timestamps?.modified).toEqual(new Date('2026-09-02T00:00:00.000Z'));
    });

    it('bounds concurrent localized reads for a large routed data collection', async () => {
      const team = Array.from({ length: 24 }, (_, index) =>
        manifest(`member-${index}`, 'data', { name: `member-${index}`, title: `Member ${index}` }),
      );
      let inFlight = 0;
      let maxInFlight = 0;
      mockClient.getData = mock(() => Promise.resolve({ items: team, total: team.length }));
      mockClient.getLocalizedWithManifest = mock(async (item: ContentManifest) => {
        const { id } = item;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return {
          id,
          kind: 'data' as const,
          type: 'json' as const,
          collection: 'team',
          localized: { ...item.locales.en!, content: { data: { id } } },
        };
      });
      const bindings = { siteName: 'default', locale: 'en', routes: { pages: { collections: ['team'] } } };
      const { result } = renderHook(() => useDataContext(openPage, bindings), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(result.current.data?.collections.team).toHaveLength(team.length);
      expect(maxInFlight).toBeLessThanOrEqual(8);
    });

    it("hands blocks each bound data collection's published, named entries with their data", async () => {
      const team = [
        manifest('jane', 'data', { name: 'jane', title: 'Jane' }),
        manifest('gone', 'data', { name: 'gone', title: 'Gone', unpublishAt: yesterday() }),
        manifest('unnamed', 'data', { title: 'Unnamed' }),
      ];
      const jane: LocalizedEntry = {
        id: 'jane',
        kind: 'data',
        type: 'json',
        collection: 'team',
        localized: { ...team[0].locales.en!, content: { data: { role: 'CTO' } } },
      };
      serveOnly({ '/api/data': { items: team, total: team.length }, '/api/content/jane/en': jane });

      const bindings = { siteName: 'default', locale: 'en', routes: { pages: { collections: ['team'] } } };
      const { result } = renderHook(() => useDataContext(openPage, bindings), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      expect(result.current.data).toEqual({
        collections: { team: [{ id: 'jane', name: 'jane', data: { role: 'CTO' }, meta: { title: 'Jane' } }] },
        locale: 'en',
        siteName: 'default',
        page: openPage,
      });
    });

    it('tells blocks which page they render, with its settings, on a route that binds nothing', async () => {
      const fetchMock = serveOnly({});
      const bindsNothing = { siteName: 'default', locale: 'en', routes: { pages: {} } };

      const { result } = renderHook(() => useDataContext(openPage, bindsNothing), { wrapper });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      expect(result.current.data).toEqual({ collections: {}, locale: 'en', siteName: 'default', page: openPage });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('hands over the page as it is now, without fetching the feed again, when its settings change', async () => {
      const listing = [manifest('a', 'page', { pathname: '/blog/a', title: 'A' })];
      const fetchMock = serveOnly({ '/api/content': { items: listing, total: listing.length } });

      const { result, rerender } = renderHook(({ page }) => useDataContext(page, blogFeed), {
        wrapper,
        initialProps: { page: openPage },
      });
      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      const feed = result.current.data?.pages;

      const retitled: PageReference = { ...openPage, title: 'Retitled', meta: { title: 'Retitled', author: 'Ada' } };
      rerender({ page: retitled });

      expect(result.current.data?.page).toBe(retitled);
      expect(result.current.data?.pages).toBe(feed);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('gives no context to a page no route serves, which has no published render either', async () => {
      const fetchMock = serveOnly({});

      const { result } = renderHook(() => useDataContext({ ...openPage, collection: 'posts' }, blogFeed), {
        wrapper,
      });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });
      expect(result.current.data).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('asks the backend nothing until the page has loaded', () => {
      const fetchMock = serveOnly({});

      const { result } = renderHook(() => useDataContext(undefined, blogFeed), { wrapper });

      expect(result.current.data).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    for (const unavailable of ['page', 'bindings'] as const) {
      it(`a manual refetch waits safely while ${unavailable} is unavailable`, async () => {
        const fetchMock = serveOnly({});
        const { result } = renderHook(
          () =>
            useDataContext(
              unavailable === 'page' ? undefined : openPage,
              unavailable === 'bindings' ? undefined : blogFeed,
            ),
          { wrapper },
        );
        await act(async () => {
          const refreshed = await result.current.refetch();
          expect(refreshed.isError).toBe(false);
          expect(refreshed.data).toBeNull();
        });
        expect(fetchMock).not.toHaveBeenCalled();
      });
    }

    it('asks the backend nothing while the editor has no bindings', () => {
      const fetchMock = serveOnly({});

      const { result } = renderHook(() => useDataContext(openPage, undefined), { wrapper });

      expect(result.current.isLoading).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reports a listing the backend fails to serve instead of an empty feed', async () => {
      serveOnly({});

      const { result } = renderHook(() => useDataContext(openPage, blogFeed), { wrapper });

      await waitFor(() => {
        expect(result.current.isError).toBe(true);
      });
      expect(result.current.data).toBeUndefined();
    });
  });

  describe('media changes keep the folder tree current', () => {
    const uploaded: AssetEntry = {
      filename: 'a.png',
      originalName: 'a.png',
      mimeType: 'image/png',
      size: 1,
      uploadedAt: '2024-01-01T00:00:00Z',
    };
    let serverTree: { tree: FolderTreeNode[] };

    /** The server's tree: Root holding `assetCount` files, with `children` beneath it. */
    const rootWith = (assetCount: number, children: FolderTreeNode[] = []) => ({
      tree: [{ name: 'Root', path: '/', assetCount, children }],
    });

    beforeEach(() => {
      serverTree = rootWith(0);
      mockClient.getFolderTree = mock(() => Promise.resolve(serverTree));
      mockClient.uploadAsset = mock(() => Promise.resolve(uploaded));
      mockClient.importAssetUrl = mock(() => Promise.resolve(uploaded));
      mockClient.deleteAsset = mock(() => Promise.resolve({ success: true }));
      mockClient.createFolder = mock(() => Promise.resolve());
    });

    /** Render the folder tree beside a media change, once the first tree has arrived. */
    async function renderTreeWith<T>(useMediaChange: () => T) {
      const view = renderHook(() => ({ tree: useFolderTree(), change: useMediaChange() }), { wrapper });
      await waitFor(() => expect(view.result.current.tree.isSuccess).toBe(true));
      return view;
    }

    it('counts an uploaded file in its folder', async () => {
      const { result } = await renderTreeWith(useUploadAsset);
      serverTree = rootWith(1);
      result.current.change.mutate(new FormData());
      await waitFor(() => expect(result.current.tree.data?.tree[0].assetCount).toBe(1));
    });

    it('counts an image imported from a URL in its folder', async () => {
      const { result } = await renderTreeWith(useImportAssetUrl);
      serverTree = rootWith(1);
      result.current.change.mutate({ url: 'https://example.com/a.png' });
      await waitFor(() => expect(result.current.tree.data?.tree[0].assetCount).toBe(1));
    });

    it('stops counting a deleted file', async () => {
      serverTree = rootWith(1);
      const { result } = await renderTreeWith(useDeleteAsset);
      serverTree = rootWith(0);
      result.current.change.mutate('a.png');
      await waitFor(() => expect(result.current.tree.data?.tree[0].assetCount).toBe(0));
    });

    it('stops counting files removed by a bulk delete', async () => {
      serverTree = rootWith(2);
      const { result } = await renderTreeWith(useBulkDeleteAssets);
      serverTree = rootWith(0);
      result.current.change.mutate(['a.png', 'b.png']);
      await waitFor(() => expect(result.current.tree.data?.tree[0].assetCount).toBe(0));
    });

    it('lists a newly created folder', async () => {
      const { result } = await renderTreeWith(useCreateFolder);
      serverTree = rootWith(0, [{ name: 'blog', path: '/blog', assetCount: 0, children: [] }]);
      result.current.change.mutate('/blog');
      await waitFor(() => expect(result.current.tree.data?.tree[0].children.map((c) => c.path)).toEqual(['/blog']));
    });
  });

  describe('page lists keep what the server says about a never-published page', () => {
    const FRESH_AT = '2026-10-21T10:00:00.000Z';

    function freshPage(overrides: Partial<LocaleVersion> = {}): ContentManifest {
      return {
        id: 'fresh',
        site: 'test-site',
        kind: 'page',
        type: 'puck',
        collection: 'pages',
        locales: {
          en: {
            locale: 'en',
            pathname: '/fresh',
            etag: 'etag-1',
            created: FRESH_AT,
            modified: FRESH_AT,
            meta: { title: 'Fresh' },
            unpublished: true,
            ...overrides,
          },
        },
      };
    }

    function germanVersion(): LocaleVersion {
      return {
        locale: 'de',
        pathname: '/de/fresh',
        etag: 'etag-de',
        created: FRESH_AT,
        modified: FRESH_AT,
        meta: { title: 'Frisch' },
      };
    }

    function savedLocalized(): LocalizedEntry {
      return {
        id: 'fresh',
        site: 'test-site',
        kind: 'page',
        type: 'puck',
        collection: 'pages',
        localized: {
          locale: 'en',
          pathname: '/fresh',
          etag: 'etag-2',
          created: FRESH_AT,
          modified: '2026-10-22T10:00:00.000Z',
          meta: { title: 'Fresh, edited' },
          content: { puckData: {} },
        },
      };
    }

    function germanLocalized(): LocalizedEntry {
      return { ...savedLocalized(), localized: { ...germanVersion(), content: { puckData: {} } } };
    }

    /** A server that lists the page in English only until the German save, then in both, each never published. */
    function serveListing(refetchGate: () => Promise<void>) {
      let germanSaved = false;
      mockClient.getSitePages = mock(async () => {
        if (germanSaved) await refetchGate();
        const page = freshPage();
        if (germanSaved) page.locales.de = { ...germanVersion(), unpublished: true };
        return { items: [page], total: 1 };
      });
      mockClient.updateLocalized = mock(() => {
        germanSaved = true;
        return Promise.resolve({ success: true, etag: 'etag-de', modified: new Date() });
      });
      mockClient.getLocalized = mock(() => Promise.resolve(germanLocalized()));
    }

    function expectSavedCaches() {
      const saved = savedLocalized();
      const manifest = queryClient.getQueryData<ContentManifest>(['content', 'fresh']);
      expect(manifest?.locales.en?.etag).toBe(saved.localized.etag);
      expect(manifest?.locales.en).not.toHaveProperty('content');
      expect(queryClient.getQueryData<LocalizedEntry>(['content', 'fresh', 'en'])).toEqual(saved);
    }

    it('keeps the marker on a page after one of its locales is saved', async () => {
      queryClient.setQueryData(['content', 'fresh'], freshPage());
      mockClient.getSitePages = mock(() => Promise.resolve({ items: [freshPage()], total: 1 }));
      mockClient.getLocalized = mock(() => Promise.resolve(savedLocalized()));
      const { result } = renderHook(() => ({ pages: useSitePages('test-site'), save: useUpdateLocalized() }), {
        wrapper,
      });
      await waitFor(() => expect(result.current.pages.isSuccess).toBe(true));

      result.current.save.mutate({
        id: 'fresh',
        locale: 'en',
        etag: 'etag-1',
        data: { meta: { title: 'Fresh, edited' } },
      });
      await waitFor(() => expect(result.current.save.isSuccess).toBe(true));

      expectSavedCaches();
      expect(result.current.pages.data?.items[0].locales.en?.meta.title).toBe('Fresh, edited');
      expect(unpublishedOfFresh(result.current.pages.data)).toBe(true);
    });

    it('keeps the marker on a page after a batch save', async () => {
      queryClient.setQueryData(['content', 'fresh'], freshPage());
      mockClient.getSitePages = mock(() => Promise.resolve({ items: [freshPage()], total: 1 }));
      mockClient.getLocalized = mock(() => Promise.resolve(savedLocalized()));
      mockClient.batchUpdate = mock(() =>
        Promise.resolve({
          success: true,
          updated: 1,
          failed: 0,
          operations: [{ id: 'fresh', locale: 'en', updated: true }],
        }),
      );
      const { result } = renderHook(() => ({ pages: useSitePages('test-site'), batch: useBatchUpdate() }), {
        wrapper,
      });
      await waitFor(() => expect(result.current.pages.isSuccess).toBe(true));

      result.current.batch.mutate([
        { id: 'fresh', locale: 'en', etag: 'etag-1', data: { meta: { title: 'Fresh, edited' } } },
      ]);
      await waitFor(() => expect(result.current.batch.isSuccess).toBe(true));

      expectSavedCaches();
      expect(result.current.pages.data?.items[0].locales.en?.meta.title).toBe('Fresh, edited');
      expect(unpublishedOfFresh(result.current.pages.data)).toBe(true);
    });

    it('lists a newly created page as the server lists it, marker included, in every locale filter', async () => {
      // The server lists pages only once the create has reached it.
      let serverHasPage = false;
      mockClient.getSitePages = mock(() =>
        Promise.resolve(serverHasPage ? { items: [freshPage()], total: 1 } : { items: [], total: 0 }),
      );
      mockClient.createContent = mock(() => {
        serverHasPage = true;
        return Promise.resolve({ success: true, id: 'fresh', etag: 'etag-1' });
      });
      const { result } = renderHook(
        () => ({
          all: useSitePages('test-site'),
          english: useSitePages('test-site', 'en'),
          create: useCreateContent(),
        }),
        { wrapper },
      );
      await waitFor(() => expect(result.current.all.isSuccess && result.current.english.isSuccess).toBe(true));

      result.current.create.mutate({
        kind: 'page',
        site: 'test-site',
        collection: 'pages',
        type: 'puck',
        locales: { en: { pathname: '/fresh', meta: { title: 'Fresh' }, content: { puckData: {} } } },
      });

      await waitFor(() => expect(unpublishedOfFresh(result.current.all.data)).toBe(true));
      await waitFor(() => expect(unpublishedOfFresh(result.current.english.data)).toBe(true));
    });

    const listing = async (): Promise<ContentListResult> => ({ items: [freshPage()], total: 1 });

    async function renderLists() {
      const read = mock<ContentAPIClient['getSitePages']>(listing);
      mockClient.getSitePages = read;
      mockClient.getLocalized = mock(() => Promise.resolve(savedLocalized()));
      queryClient.setDefaultOptions({ queries: { retry: 1, retryDelay: 1 } });
      const { result } = renderHook(
        () => ({
          all: shown(useSitePages('test-site')),
          english: shown(useSitePages('test-site', 'en')),
          other: shown(useSitePages('other-site')),
          save: useUpdateLocalized(),
        }),
        { wrapper },
      );
      await waitFor(() => {
        const { all, english, other } = result.current;
        expect([all, english, other].map((list) => list.data?.items.length)).toEqual([1, 1, 1]);
      });
      return { read, result };
    }

    describe('a refused page list', () => {
      it.each([401, 403])(
        'gives up every list of its site after a %i, through an outage and a save',
        async (status) => {
          const { read, result } = await renderLists();
          read.mockRejectedValueOnce(failed(status)).mockRejectedValueOnce(failed(503));
          await act(() => result.current.all.refetch());
          await act(() =>
            result.current.save.mutateAsync({
              id: 'fresh',
              locale: 'en',
              etag: 'etag-1',
              data: { meta: { title: 'x' } },
            }),
          );
          for (const list of [result.current.all, result.current.english]) {
            expect(list.isError).toBe(true);
            expect(list.data).toBeUndefined();
          }
          expect(result.current.other.data?.items).toHaveLength(1);

          await act(() => result.current.all.refetch());
          await waitFor(() => expect(result.current.all.data?.items).toHaveLength(1));
        },
      );

      it('is not undone by an answer another list was still waiting for', async () => {
        const { read, result } = await renderLists();
        const late = Promise.withResolvers<ContentListResult>();
        read.mockReturnValueOnce(late.promise);
        act(() => void result.current.english.refetch());
        read.mockRejectedValueOnce(failed(403)).mockRejectedValueOnce(failed(403));
        await act(() => result.current.all.refetch());
        await act(async () => late.resolve(await listing()));
        await waitFor(() => expect(result.current.english.isFetching).toBe(false));
        expect(result.current.english.data).toBeUndefined();
        await act(() => result.current.english.refetch());
        await waitFor(() => expect(result.current.english.data?.items).toHaveLength(1));
      });

      it('keeps every list through an outage', async () => {
        const { read, result } = await renderLists();
        read.mockRejectedValueOnce(failed(503)).mockRejectedValueOnce(failed(503));
        await act(() => result.current.all.refetch());
        await waitFor(() => expect(result.current.all.isError).toBe(true));
        expect(result.current.all.data?.items).toHaveLength(1);
        expect(result.current.english.data?.items).toHaveLength(1);
      });
    });

    describe('a locale the listed page does not have yet', () => {
      it('keeps a never-published page a draft while the server has not yet listed the saved locale', async () => {
        let release: (() => void) | undefined;
        const refetchHeld = new Promise<void>((resolve) => {
          release = resolve;
        });
        serveListing(() => refetchHeld);
        const { result } = renderHook(
          () => ({
            all: useSitePages('test-site'),
            english: useSitePages('test-site', 'en'),
            save: useUpdateLocalized(),
          }),
          { wrapper },
        );
        await waitFor(() => expect(result.current.all.isSuccess && result.current.english.isSuccess).toBe(true));

        result.current.save.mutate({ id: 'fresh', locale: 'de', etag: '', data: { meta: { title: 'Frisch' } } });
        await waitFor(() => expect(result.current.save.isSuccess).toBe(true));

        for (const list of [result.current.all.data, result.current.english.data]) {
          const listed = list?.items[0];
          if (!listed) throw new Error('the page list lost the page');
          expect(pageStatusOf(listed)).toBe('draft');
        }

        release?.();
        await waitFor(() => expect(result.current.all.data?.items[0]?.locales.de?.unpublished).toBe(true));
        expect(pageStatusOf(result.current.all.data?.items[0] ?? { locales: {} })).toBe('draft');
      });

      it('adds no unmarked entry for it when it is saved in a batch', async () => {
        serveListing(() => Promise.resolve());
        mockClient.batchUpdate = mock(() =>
          Promise.resolve({
            success: true,
            updated: 1,
            failed: 0,
            operations: [{ id: 'fresh', locale: 'de', updated: true }],
          }),
        );
        const { result } = renderHook(() => ({ pages: useSitePages('test-site'), batch: useBatchUpdate() }), {
          wrapper,
        });
        await waitFor(() => expect(result.current.pages.isSuccess).toBe(true));

        result.current.batch.mutate([{ id: 'fresh', locale: 'de', etag: '', data: { meta: { title: 'Frisch' } } }]);
        await waitFor(() => expect(result.current.batch.isSuccess).toBe(true));

        const german = result.current.pages.data?.items[0]?.locales.de;
        expect(german === undefined || german.unpublished === true).toBe(true);
      });
    });
  });
});
