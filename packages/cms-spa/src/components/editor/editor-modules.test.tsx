import { afterEach, beforeEach, expect, it, mock, spyOn } from 'bun:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { type FolderListing, getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { type ReactElement, Suspense } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { setupTestAPI, testApi } from '../../../test/test-utils.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { configureUI } from '../../ui-config.js';
import * as media from '../pages/MediaPage.js';
import { MediaRoute } from '../pages/MediaRoute.js';
import { RouteErrorPage } from '../RouteErrorPage.js';
import { editorModules, once } from './editor-modules.js';
import { MdxPageEditor } from './MdxPageEditor.js';
import { PageEditorWrapper } from './PageEditorWrapper.js';

beforeEach(() => {
  setupTestAPI('/__cms/api');
});
afterEach(() => {
  cleanup();
  mock.restore();
  configureUI({});
  testApi.clear();
});

function mount(element: ReactElement, id = 'page') {
  const router = createMemoryRouter([{ path: '/:id', element, errorElement: <RouteErrorPage /> }], {
    initialEntries: [`/${id}`],
  });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return client;
}
const pending = () => new Promise<never>(() => {});

it('starts the MDX editor and page read without waiting for either', () => {
  const load = spyOn(editorModules, 'mdxEditor').mockImplementation(pending);
  const read = spyOn(getContentAPIClient(), 'getLocalized').mockImplementation(pending);
  mount(<MdxPageEditor />);
  expect(load).toHaveBeenCalled();
  expect(read).toHaveBeenCalledWith('page', 'en');
});

it('starts the visual editor alongside the localized page read in a host app', async () => {
  configureUI({ hosted: true });
  const page = await testApi.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    meta: { title: 'Home' },
    locales: { en: { pathname: '/home', content: { puckData: { root: { props: {} }, content: [] } } } },
  });
  const load = spyOn(editorModules, 'pageEditor').mockImplementation(pending);
  const read = spyOn(getContentAPIClient(), 'getLocalized').mockImplementation(pending);
  mount(<PageEditorWrapper puckConfig={{ components: {} }} />, page.id);
  await waitFor(() => expect(read).toHaveBeenCalledWith(page.id, 'en'));
  expect(load).toHaveBeenCalled();
});

it('opens an MDX page on local files without loading the visual editor and its automatic saving', async () => {
  const page = await testApi.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'mdx',
    meta: { title: 'Text' },
    locales: { en: { pathname: '/text', content: { mdx: 'Hello' } } },
  });
  const text = spyOn(editorModules, 'mdxEditor').mockImplementation(pending);
  const visual = spyOn(editorModules, 'pageEditor').mockImplementation(pending);
  mount(<PageEditorWrapper puckConfig={{ components: {} }} />, page.id);
  await waitFor(() => expect(text).toHaveBeenCalled());
  expect(visual).not.toHaveBeenCalled();
});

it.each(['listing', 'module'])('reads the root folder once when the %s arrives first', async (first) => {
  const chunk = Promise.withResolvers<typeof media>();
  const listing = Promise.withResolvers<FolderListing>();
  const load = spyOn(editorModules, 'mediaPage').mockReturnValue(chunk.promise);
  const read = spyOn(getContentAPIClient(), 'listFolder').mockReturnValue(listing.promise);
  const client = mount(<MediaRoute />);
  expect(load).toHaveBeenCalled();
  expect(read).toHaveBeenCalledWith('/');

  const data: FolderListing = {
    assets: [
      { filename: 'logo.png', originalName: 'logo.png', mimeType: 'image/png', size: 5, folder: '/', uploadedAt: '' },
    ],
    folders: [],
  };
  if (first === 'listing') {
    listing.resolve(data);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByText('Loading media…')).toBeTruthy();
    chunk.resolve(media);
  } else {
    chunk.resolve(media);
    await screen.findByRole('heading', { name: 'Media' });
    listing.resolve(data);
  }
  await screen.findByTitle('logo.png');
  expect(read).toHaveBeenCalledTimes(1);
});

it('handles a chunk rejected after an abandoned render and shows the error on the next visit', async () => {
  const chunk = Promise.withResolvers<never>();
  const load = spyOn(editorModules, 'mediaPage').mockImplementation(once(() => chunk.promise));
  const blocked = pending();
  function Suspend(): never {
    throw blocked;
  }
  mount(
    <Suspense fallback="Waiting">
      <MediaRoute />
      <Suspend />
    </Suspense>,
  );
  expect(screen.getByText('Waiting')).toBeTruthy();
  expect(load).toHaveBeenCalled();
  cleanup();

  const failure = new Error('Media download failed');
  const unhandled = mock(() => {});
  process.on('unhandledRejection', unhandled);
  try {
    chunk.reject(failure);
    await nextTurn();
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
  spyOn(console, 'error').mockImplementation(() => {});
  mount(<MediaRoute />);
  expect(await screen.findByText(failure.message)).toBeTruthy();
});
