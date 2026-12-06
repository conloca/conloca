/// <reference lib="dom" />
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { type AssetEntry, ContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MediaLibrary } from './MediaLibrary.js';

const asset = (filename: string, mimeType: string): AssetEntry => ({
  filename,
  originalName: filename,
  mimeType,
  size: 3,
  uploadedAt: '2026-01-01T00:00:00.000Z',
  folder: '/',
});

async function renderLibrary() {
  const client = new ContentAPIClient();
  const listFolder = spyOn(client, 'listFolder').mockResolvedValue({
    assets: [asset('photo.png', 'image/png'), asset('logo.svg', 'image/svg+xml')],
    folders: [],
  });
  setContentAPIClient(client);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MediaLibrary />
    </QueryClientProvider>,
  );
  await screen.findByText('photo.png');
  return { listFolder, queryClient };
}

const typeOption = (name: string) =>
  within(screen.getByRole('group', { name: 'File type' })).getByRole('button', { name });

afterEach(cleanup);

describe('Media library file type filter', () => {
  test('a type shows only its assets, and clicking it again keeps the filter', async () => {
    await renderLibrary();
    expect(screen.getByText('logo.svg')).toBeTruthy();

    fireEvent.click(typeOption('SVG'));
    expect(screen.queryByText('photo.png')).toBeNull();
    expect(screen.getByText('logo.svg')).toBeTruthy();

    fireEvent.click(typeOption('SVG'));
    expect(typeOption('SVG').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('photo.png')).toBeNull();

    fireEvent.click(typeOption('Images'));
    expect(screen.getByText('photo.png')).toBeTruthy();
    expect(screen.queryByText('logo.svg')).toBeNull();
  });

  test('the sort select is named', async () => {
    await renderLibrary();
    expect(screen.getByRole('combobox', { name: 'Sort media' })).toBeTruthy();
  });
});

describe('Media library background refresh', () => {
  // A refresh on focus or after an upload that fails keeps the error beside the media already shown.
  test('error with cached data keeps the grid', async () => {
    const { listFolder, queryClient } = await renderLibrary();
    listFolder.mockRejectedValue(new Error('The media folder could not be read'));
    await act(() => queryClient.refetchQueries());
    // The query tells its readers on the next tick; wait for that, so the screen shows the failed refresh.
    await act(() => new Promise<void>((resolve) => notifyManager.schedule(resolve)));
    expect(queryClient.getQueryState(['asset-folders', '/'])?.status).toBe('error');
    expect(screen.getByText('photo.png')).toBeTruthy();
    expect(screen.queryByText('Failed to load media')).toBeNull();
  });
});
