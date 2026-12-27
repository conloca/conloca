import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, InMemoryContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, waitForElementToBeRemoved, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { ImagePicker } from '../src/components/media/ImagePicker.js';
import { MediaPage } from '../src/components/pages/MediaPage.js';
import { invalidateEditorQueries } from '../src/editor-queries.js';
import { configureUI, getUIConfig } from '../src/ui-config.js';

/**
 * The details panel the media library opens for a clicked picture. It edits what is saved for that
 * picture, so it has to follow each save, and leave alone what is being typed when a save comes back.
 */
describe('the details panel of the media library', () => {
  let assetsPath: string;
  let contentRoot: string;
  let client: ContentAPIClient;
  let queryClient: QueryClient;
  // While set, folder listings wait for it, the way a slow reply does
  let listingHeld: Promise<void> | null = null;
  let releaseListing = () => {};

  beforeEach(async () => {
    assetsPath = join(tmpdir(), `conloca-detail-panel-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    contentRoot = `${assetsPath}-content`;
    await Promise.all([mkdir(assetsPath, { recursive: true }), mkdir(contentRoot, { recursive: true })]);
    await writeFile(join(assetsPath, 'beach.png'), new Uint8Array([0x89, 0x50]));
    await writeFile(
      join(assetsPath, '.asset-manifest.json'),
      JSON.stringify({ 'beach.png': { originalName: 'beach.png', alt: 'Yellow sand', tags: ['beach'] } }),
    );

    const api = new InMemoryContentAPI({
      sites: { default: { locales: ['en'], defaultLocale: 'en' } },
      globalLocales: ['en'],
    });
    const router = createContentAPIRouter(api, { assetsPath, contentRoot });
    const fetchRouter = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (listingHeld && url.includes('/assets/folders') && (init?.method ?? 'GET') === 'GET') await listingHeld;
      return router.request(input, init);
    };
    client = new ContentAPIClient({
      baseUrl: 'http://localhost:4321',
      fetch: Object.assign(fetchRouter, { preconnect: () => {} }),
    });
    setContentAPIClient(client);
  });

  afterEach(async () => {
    releaseListing();
    listingHeld = null;
    await Promise.all([
      rm(assetsPath, { recursive: true, force: true }),
      rm(contentRoot, { recursive: true, force: true }),
    ]);
  });

  async function openBeach() {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(<MediaPage />, {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });
    await repliesShown();
    fireEvent.click(screen.getByTitle('beach.png'));
    return screen.getByLabelText('Alt Text');
  }

  /**
   * Waits for the replies themselves, not for a fixed time: a save and the listing it refreshes come one after the
   * other, which on a busy machine takes longer than the second `findBy` waits. A held listing is not waited for.
   */
  async function repliesShown() {
    await act(async () => {
      let waiting = true;
      while (waiting) {
        // Read before the timer: React Query hands a reply to the page in a timer of its own, so the last round lets it run
        waiting = queryClient.isMutating() > 0 || (!listingHeld && queryClient.isFetching() > 0);
        // oxlint-disable-next-line no-await-in-loop -- each round looks again at what is still on its way.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
  }

  function holdListings() {
    listingHeld = new Promise((resolve) => {
      releaseListing = resolve;
    });
  }

  async function releaseListings() {
    await act(async () => {
      releaseListing();
      listingHeld = null;
    });
  }

  // How this tab learns of a change made in another one
  async function refreshListings() {
    await act(() => queryClient.invalidateQueries({ queryKey: ['asset-folders'] }));
  }

  async function savedBeach(): Promise<{ alt?: string; tags?: string[] } | undefined> {
    return (await client.getAsset('beach.png')) ?? undefined;
  }

  test('tiles are toggle buttons only in select mode, plain buttons when browsing or picking', async () => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const page = render(<MediaPage />, { wrapper });
    const browsing = await screen.findByRole('button', { name: 'beach.png' });
    expect(browsing.hasAttribute('aria-pressed')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getByRole('button', { name: 'beach.png' }).getAttribute('aria-pressed')).toBe('false');
    page.unmount();
    render(<ImagePicker isOpen onSelect={() => {}} onClose={() => {}} />, { wrapper });
    expect((await screen.findByRole('button', { name: 'beach.png' })).hasAttribute('aria-pressed')).toBe(false);
  });

  test('refreshing media queries removes missing files and folders from the mounted media page', async () => {
    await mkdir(join(assetsPath, 'discarded'));
    const previous = getUIConfig();
    configureUI({
      contentClient: client,
      memoryRouter: { initialPath: '/media', onNavigate() {}, subscribe: () => () => {} },
    });
    const page = render(<CmsSpaApp />);
    try {
      await screen.findByTitle('beach.png');
      await screen.findByLabelText('Folder: discarded');
      await Promise.all([rm(join(assetsPath, 'beach.png')), rm(join(assetsPath, 'discarded'), { recursive: true })]);
      act(() => invalidateEditorQueries('media'));
      await waitFor(() => {
        expect(screen.queryByTitle('beach.png')).toBeNull();
        expect(screen.queryByLabelText('Folder: discarded')).toBeNull();
      });
    } finally {
      page.unmount();
      configureUI(previous);
    }
  });

  test.each(['Move', 'Delete', 'none'] as const)('folder refresh prunes the bulk selection: %s', async (operation) => {
    await writeFile(join(assetsPath, 'draft.png'), new Uint8Array([0x89, 0x50]));
    await mkdir(join(assetsPath, 'archive'));
    queryClient = new QueryClient();
    render(<MediaPage />, {
      wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    fireEvent.click(await screen.findByTitle('draft.png'));
    if (operation !== 'none') fireEvent.click(screen.getByTitle('beach.png'));
    fireEvent.click(screen.getByRole('button', { name: operation === 'Move' ? 'Move' : 'Delete' }));
    const dialog = within(await screen.findByRole('dialog'));

    await rm(join(assetsPath, 'draft.png'));
    await refreshListings();
    if (operation === 'none') {
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.queryByText('1 selected')).toBeNull();
      return;
    }
    await screen.findByText('1 selected');
    if (operation === 'Move') {
      const move = spyOn(client, 'moveAssets');
      fireEvent.click(dialog.getByText('archive'));
      const confirm = dialog.getByRole('button', { name: 'Move' });
      await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false));
      fireEvent.click(confirm);
      await waitFor(() => expect(move).toHaveBeenCalledWith(['beach.png'], '/', '/archive'));
    } else {
      const remove = spyOn(client, 'deleteAsset');
      const confirm = dialog.getByRole('button', { name: 'Confirm Delete' });
      await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false));
      fireEvent.click(confirm);
      await screen.findByText(/1 deleted/);
      expect(remove.mock.calls).toEqual([['beach.png']]);
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test.each([
    ['Alt Text', 'Golden sand'],
    ['Alt Text', ''],
    ['Tags', 'sand, sea'],
    ['Tags', ''],
  ])('immediate reopen shows %s saved as "%s" before the folder responds', async (label, text) => {
    const save = spyOn(client, 'updateAssetMetadata');
    await openBeach();
    holdListings();
    const field = screen.getByLabelText(label);
    act(() => field.focus());
    fireEvent.change(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: 'Escape' });
    await waitFor(() => expect(field.isConnected).toBe(false));

    fireEvent.click(screen.getByTitle('beach.png'));
    const reopened = screen.getByLabelText<HTMLInputElement>(label);
    const immediate = reopened.value;

    // A new tile proves the delayed listing reached the page, not just the server.
    fireEvent.change(reopened, { target: { value: 'still typing' } });
    await writeFile(join(assetsPath, 'coast.png'), new Uint8Array([0x89, 0x50]));
    await releaseListings();
    await screen.findByTitle('coast.png');
    expect(screen.getByLabelText(label)).toHaveValue('still typing');
    expect(save).toHaveBeenCalledTimes(1);
    const stored = await savedBeach();
    expect(stored).toBeDefined();
    expect((label === 'Alt Text' ? stored?.alt : stored?.tags?.join(', ')) ?? '').toBe(text);
    expect(immediate).toBe(text);
  });

  test('immediate reopen keeps both edits when the first reply arrives last, not on a namesake', async () => {
    await mkdir(join(assetsPath, 'trip'));
    await writeFile(join(assetsPath, 'trip', 'beach.png'), new Uint8Array([0x89, 0x50]));
    const root = await openBeach();
    fireEvent.keyDown(root, { key: 'Escape' });
    fireEvent.click(screen.getByRole('treeitem', { name: 'Folder: trip' }));
    await repliesShown();
    fireEvent.click(screen.getByTitle('beach.png'));
    const alt = screen.getByLabelText('Alt Text');
    expect(alt).toHaveValue('');
    holdListings();

    const update = client.updateAssetMetadata.bind(client);
    const written = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    spyOn(client, 'updateAssetMetadata').mockImplementationOnce(async (...args) => {
      const saved = await update(...args);
      written.resolve();
      await reply.promise;
      return saved;
    });
    fireEvent.change(alt, { target: { value: 'Dunes' } });
    fireEvent.blur(alt);
    await written.promise;
    const tags = screen.getByLabelText('Tags');
    fireEvent.change(tags, { target: { value: 'trip' } });
    fireEvent.keyDown(tags, { key: 'Escape' });
    // The tags save has finished and started its refresh. The older reply has no tags.
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ['asset-folders'] })).toBe(1));
    reply.resolve();
    await waitFor(() => expect(alt.isConnected).toBe(false));

    fireEvent.click(screen.getByTitle('beach.png'));
    expect(screen.getByLabelText('Alt Text')).toHaveValue('Dunes');
    expect(screen.getByLabelText('Tags')).toHaveValue('trip');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('treeitem', { name: 'Folder: Root' }));
    fireEvent.click(screen.getByTitle('beach.png'));
    expect(screen.getByLabelText('Alt Text')).toHaveValue('Yellow sand');
    expect(screen.getByLabelText('Tags')).toHaveValue('beach');
    await releaseListings();
    await repliesShown();
  });

  test('saves alt text changed back to what it was', async () => {
    const alt = await openBeach();
    fireEvent.change(alt, { target: { value: 'Golden sand' } });
    fireEvent.blur(alt);
    // The grid shows the saved text once the folder's listing comes back
    await repliesShown();
    screen.getAllByAltText('Golden sand');

    fireEvent.change(alt, { target: { value: 'Yellow sand' } });
    fireEvent.blur(alt);

    await repliesShown();
    expect((await savedBeach())?.alt).toBe('Yellow sand');
  });

  test('keeps and then saves what is typed again in a field while its last save comes back', async () => {
    const alt = await openBeach();
    holdListings();
    fireEvent.change(alt, { target: { value: 'Golden sand' } });
    fireEvent.blur(alt);
    await repliesShown();
    expect((await savedBeach())?.alt).toBe('Golden sand');

    fireEvent.focus(alt);
    fireEvent.change(alt, { target: { value: 'Golden sand at dusk' } });
    await releaseListings();
    await repliesShown();
    screen.getAllByAltText('Golden sand');
    expect(alt).toHaveValue('Golden sand at dusk');

    fireEvent.blur(alt);
    await repliesShown();
    expect((await savedBeach())?.alt).toBe('Golden sand at dusk');
  });

  test('keeps tags being typed while an alt text save comes back', async () => {
    const alt = await openBeach();
    fireEvent.change(alt, { target: { value: 'Golden sand' } });
    fireEvent.blur(alt);
    fireEvent.change(screen.getByLabelText('Tags'), { target: { value: 'beach, sea' } });

    await repliesShown();
    screen.getAllByAltText('Golden sand');

    expect(screen.getByLabelText('Tags')).toHaveValue('beach, sea');
  });

  test('keeps the Move dialog open while an alt text saved just before comes back', async () => {
    const alt = await openBeach();
    fireEvent.change(alt, { target: { value: 'Golden sand' } });
    fireEvent.blur(alt);
    fireEvent.click(screen.getByText('Move to Folder'));

    await repliesShown();
    screen.getAllByAltText('Golden sand');

    expect(screen.queryByTestId('move-folder-dialog')).not.toBeNull();
  });

  test('stays closed once its picture is deleted elsewhere, even when a new picture then takes its name', async () => {
    await openBeach();
    await client.deleteAsset('beach.png');
    await refreshListings();
    await waitForElementToBeRemoved(() => screen.queryByLabelText('Alt Text'));

    const upload = new FormData();
    // A real 1×1 PNG: the server reads what a file is from its bytes.
    const png = Uint8Array.from(
      atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
      (c) => c.charCodeAt(0),
    );
    upload.append('file', new File([png], 'beach.png', { type: 'image/png' }));
    await client.uploadAsset(upload);
    await refreshListings();
    await screen.findAllByTitle('beach.png');

    expect(screen.queryByLabelText('Alt Text')).toBeNull();
  });
});
