import { getContentAPIClient } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, spyOn, waitFor } from 'storybook/test';
import { editorModules } from '../editor/editor-modules.js';
import { MediaRoute } from './MediaRoute.js';

const meta = { title: 'Media/MediaRoute', component: MediaRoute } satisfies Meta<typeof MediaRoute>;
export default meta;

export const RootListingStartsWhileMediaLoads: StoryObj<typeof meta> = {
  play: async ({ mount }) => {
    const held = Promise.withResolvers<void>();
    const loadMedia = editorModules.mediaPage;
    const chunk = spyOn(editorModules, 'mediaPage').mockReturnValue(held.promise.then(loadMedia));
    const api = getContentAPIClient();
    const listing = spyOn(api, 'listFolder').mockResolvedValue({ assets: [], folders: [] });
    const tree = spyOn(api, 'getFolderTree').mockResolvedValue({ tree: [] });
    try {
      const canvas = await mount(
        <QueryClientProvider client={new QueryClient()}>
          <MediaRoute />
        </QueryClientProvider>,
      );
      await expect(canvas.getByRole('status')).toHaveTextContent('Loading media…');
      await waitFor(() => expect(listing).toHaveBeenCalledWith('/'));
      held.resolve();
      await expect(await canvas.findByText(/No assets yet/)).toBeVisible();
      await expect(listing).toHaveBeenCalledTimes(1);
    } finally {
      held.resolve();
      chunk.mockRestore();
      listing.mockRestore();
      tree.mockRestore();
    }
  },
};
