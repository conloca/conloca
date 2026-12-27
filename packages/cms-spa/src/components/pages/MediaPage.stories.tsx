import {
  type AssetEntry,
  ContentAPIClient,
  type FolderListing,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { focusSettled } from '../../../.storybook/focus.js';
import '../../main.css';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { MediaPage } from './MediaPage.js';

/**
 * The media library at the runner's 1200px width: the folder tree behind a "Folders" button, details over the grid.
 * The content API answers in memory; deleting `logo.png` fails.
 */

const team: AssetEntry = {
  filename: 'team.png',
  originalName: 'team.png',
  mimeType: 'image/png',
  size: 1,
  uploadedAt: '2026-01-01T00:00:00.000Z',
  folder: '/',
};
const logo: AssetEntry = { ...team, filename: 'logo.png', originalName: 'logo.png' };
const mark: AssetEntry = {
  ...team,
  filename: 'mark.svg',
  originalName: 'mark.svg',
  mimeType: 'image/svg+xml',
  folder: '/lotties/icons',
};

/** Root holds team.png and logo.png; archive is empty; lotties holds no file itself, its icons subfolder holds one. */
const LISTINGS = {
  '/': {
    assets: [team, logo],
    folders: [
      { name: 'archive', path: '/archive' },
      { name: 'lotties', path: '/lotties' },
    ],
  },
  '/archive': { assets: [], folders: [] },
  '/lotties': { assets: [], folders: [{ name: 'icons', path: '/lotties/icons' }] },
  '/lotties/icons': { assets: [mark], folders: [] },
} satisfies Record<string, FolderListing>;
const TREE = [
  {
    name: 'Root',
    path: '/',
    assetCount: 2,
    children: [
      { name: 'archive', path: '/archive', assetCount: 0, children: [] },
      {
        name: 'lotties',
        path: '/lotties',
        assetCount: 0,
        children: [{ name: 'icons', path: '/lotties/icons', assetCount: 1, children: [] }],
      },
    ],
  },
];

// A story may hold the folder listing back until it lets it go, or make the listings fail.
let assetsHeld: { promise: Promise<void>; resolve: () => void } | undefined;
let listingsFail = false;

async function respond(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
  const method = init?.method ?? 'GET';
  if (method === 'PATCH' && url.pathname.endsWith('/assets/meta/team.png')) {
    if (typeof init?.body !== 'string') throw new Error('Expected a JSON body for the metadata update.');
    const { alt } = JSON.parse(init.body);
    team.alt = alt;
    return Response.json(team);
  }
  if (method === 'PATCH' && url.pathname.endsWith('/assets/meta/logo.png')) {
    return Response.json({ error: { code: 'WRITE_ERROR', message: 'File locked' } }, { status: 409 });
  }
  if (method === 'DELETE') {
    return url.pathname.endsWith('logo.png')
      ? Response.json({ error: 'locked' }, { status: 500 })
      : Response.json({ success: true });
  }
  if (url.pathname.includes('/assets/usage/')) return Response.json({ usage: [] });
  const listing = url.pathname.endsWith('/assets/folder-tree') || url.pathname.endsWith('/assets/folders');
  if (listing && listingsFail)
    return Response.json(
      { error: { code: 'INTERNAL_ERROR', message: 'The asset service is unavailable' } },
      { status: 503 },
    );
  if (url.pathname.endsWith('/assets/folder-tree')) return Response.json({ tree: TREE });
  if (url.pathname.endsWith('/assets/folders')) {
    await assetsHeld?.promise;
    const path = url.searchParams.get('path') ?? '/';
    return Response.json(
      Object.entries(LISTINGS).find(([folder]) => folder === path)?.[1] ?? { assets: [], folders: [] },
    );
  }
  return new Response('Not found', { status: 404 });
}

function MediaStory() {
  const [queryClient] = useState(() => {
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(respond, { preconnect: fetch.preconnect }) }));
    return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  });
  return (
    <QueryClientProvider client={queryClient}>
      <div className="h-screen bg-page">
        <MediaPage />
      </div>
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Media/MediaPage',
  render: () => <MediaStory />,
  parameters: { layout: 'fullscreen' },
  // The theme lives on <html>, shared with every story in the preview; it goes back as it was.
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.remove('dark');
    return () => root.classList.toggle('dark', wasDark);
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const page = within(document.body);

/** The widths either side of the folder tree's breakpoint, and a phone, as Storybook viewports both runners honour. */
const VIEWPORTS = {
  viewport: {
    options: {
      phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      tablet768: { name: 'Tablet 768', styles: { width: '768px', height: '1024px' } },
      desktop1279: { name: 'Desktop 1279', styles: { width: '1279px', height: '900px' } },
      desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '900px' } },
      desktop1440: { name: 'Desktop 1440', styles: { width: '1440px', height: '900px' } },
    },
  },
};
const viewport = (value: keyof typeof VIEWPORTS.viewport.options) => ({
  parameters: VIEWPORTS,
  globals: { viewport: { value, isRotated: false } },
});

/** Opens team.png's details and checks they are a sheet over the grid, not a column beside it. */
async function detailsAreASheet(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByTitle('team.png'));
  const details = await page.findByRole('dialog', { name: 'team.png' });
  await expect(details).toHaveAttribute('data-slot', 'sheet');
  await expect(canvas.queryByRole('complementary')).toBeNull();
}

export const EscapeSavesThePictureDescription: Story = {
  // Real keys come from the browser runner, which isn't available in the static catalog.
  tags: ['!dev', '!autodocs'],
  beforeEach: () => {
    const previous = getUIConfig();
    configureUI({ ...previous, hosted: true });
    return () => {
      assetsHeld?.resolve();
      assetsHeld = undefined;
      delete team.alt;
      configureUI(previous);
    };
  },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const canvas = within(canvasElement);
    const open = async (name: string) => {
      await real.click(await canvas.findByTitle(name));
      const field = await page.findByLabelText('Alt Text');
      await focusSettled();
      await real.click(field);
      return field;
    };
    const alt = await open('team.png');
    assetsHeld = Promise.withResolvers<void>();
    await real.keyboard('Our bakers{Escape}');
    await waitFor(() => expect(alt).not.toBeInTheDocument());
    await expect(await open('team.png')).toHaveValue('Our bakers');
    await real.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    assetsHeld.resolve();
    await canvas.findByAltText('Our bakers');

    const logoAlt = await open('logo.png');
    await expect(logoAlt).toHaveValue('');
    await real.keyboard('Bakery logo{Escape}');
    await expect(await page.findByRole('alert')).toHaveTextContent('File locked');
    await expect(logoAlt).toHaveValue('Bakery logo');
  },
};

/** Below 1280px the folder tree moves behind a "Folders" button, and an asset's details open as a sheet. */
export const MediaDetailIsASheetBelow1280: Story = {
  ...viewport('desktop1279'),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('folder-tree-sidebar')).not.toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Folders' }));
    const folders = await page.findByRole('dialog', { name: 'Folders' });
    await expect(within(folders).getByTestId('folder-tree-sidebar')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog', { name: 'Folders' })).toBeNull());
    await detailsAreASheet(canvasElement);
  },
};

/** From 1280px the tree stands beside the grid with no "Folders" button, and the details are still a sheet. */
export const MediaDetailIsASheetAt1280: Story = {
  ...viewport('desktop1280'),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByTestId('folder-tree-sidebar')).toBeVisible();
    // Hidden by CSS, so it is out of the accessibility tree too.
    await expect(canvas.queryByRole('button', { name: 'Folders' })).toBeNull();
    await detailsAreASheet(canvasElement);
  },
};

/** On a phone the Folders sheet lists the folders by name, not as a rail of identical icons. */
export const PhoneFoldersSheetShowsNames: Story = {
  ...viewport('phone390'),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Folders' }));
    const folders = await page.findByRole('dialog', { name: 'Folders' });
    await expect(await within(folders).findByText('archive')).toBeVisible();
    await expect(within(folders).getByText('Root')).toBeVisible();
    await expect(within(folders).getByRole('heading', { name: 'Folders' })).toBeVisible();
  },
};

/** The grid waits as twelve tiles in its own columns, and the first thumbnail lands exactly where the first tile was. */
const gridLandsWithoutAShift: Story = {
  beforeEach: () => {
    assetsHeld = Promise.withResolvers<void>();
    return () => {
      assetsHeld?.resolve();
      assetsHeld = undefined;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const status = await canvas.findByText('Loading media');
    await expect(status).toHaveAttribute('role', 'status');
    // The status region's sibling is the busy grid; the folder tree waits in its own group.
    const tiles = [...(status.nextElementSibling?.children ?? [])];
    await expect(tiles).toHaveLength(12);
    const first = tiles[0]?.querySelector('[data-slot="skeleton"]');
    if (!first) throw new Error('no skeleton tile');
    const before = first.getBoundingClientRect().toJSON();
    assetsHeld?.resolve();
    await canvas.findByTitle('team.png');
    const frame = canvasElement.querySelector('[data-slot="asset-tile-frame"]');
    if (!frame) throw new Error('no thumbnail');
    await expect(frame.getBoundingClientRect().toJSON()).toEqual(before);
  },
};

export const LoadingGridLandsWithoutAShift390: Story = { ...gridLandsWithoutAShift, ...viewport('phone390') };

export const LoadingGridLandsWithoutAShift1280: Story = { ...gridLandsWithoutAShift, ...viewport('desktop1280') };

/** A delete that partly fails keeps its warning on screen, and "Show failed" names what is still there. */
export const PartialBulkDeleteStays: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTitle('team.png');
    await userEvent.click(canvas.getByRole('button', { name: 'Select' }));
    await userEvent.click(canvas.getByTitle('team.png'));
    await userEvent.click(canvas.getByTitle('logo.png'));
    await userEvent.click(page.getByRole('button', { name: 'Delete' }));
    const confirm = await page.findByRole('button', { name: 'Confirm Delete' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);

    const result = await canvas.findByText(/1 deleted, 1 failed/);
    const banner = result.closest('[data-slot="banner"]');
    if (!(banner instanceof HTMLElement)) throw new Error('the result is no banner');
    await expect(banner).toHaveClass('bg-warning-subtle');
    // That it outlasts the 5-second dismiss is proven with fake timers in test/media-bulk-delete-result.test.tsx.
    await userEvent.click(within(banner).getByRole('button', { name: 'Show failed' }));
    await expect(within(banner).getByText('logo.png')).toBeVisible();
  },
};

/** A listing that fails says so with a Try again that reads it again, under the same header and toolbar. */
const loadFailureSaysSo: Story = {
  beforeEach: () => {
    listingsFail = true;
    return () => {
      listingsFail = false;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Failed to load media' })).toBeVisible();
    await expect(canvas.getByText('The asset service is unavailable')).toBeVisible();
    await expect(canvas.queryByText(/No assets yet/)).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Upload' })).toBeVisible();
    await expect(canvas.getByLabelText('Search files')).toBeVisible();
    listingsFail = false;
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await expect(await canvas.findByTitle('team.png')).toBeVisible();
  },
};

export const LoadFailureSaysSo390: Story = { ...loadFailureSaysSo, ...viewport('phone390') };

export const LoadFailureSaysSo1280: Story = { ...loadFailureSaysSo, ...viewport('desktop1280') };

/** The folder tree that fails to load says so with its own Try again, never "No folders yet" under an empty Root. */
export const FolderTreeFailureSaysSo: Story = {
  ...loadFailureSaysSo,
  ...viewport('desktop1280'),
  play: async ({ canvasElement }) => {
    const sidebar = within(within(canvasElement).getByTestId('folder-tree-sidebar'));
    await expect(await sidebar.findByText('Failed to load folders')).toBeVisible();
    await expect(sidebar.queryByText('No folders yet')).toBeNull();
    await expect(sidebar.queryByRole('tree')).toBeNull();
    listingsFail = false;
    await userEvent.click(sidebar.getByRole('button', { name: 'Try loading folders again' }));
    await expect(await sidebar.findByRole('treeitem', { name: 'Folder: lotties' })).toBeVisible();
  },
};

/** Offline, the listing waits paused: it says the editor is offline instead of showing an empty library. */
export const OfflineSaysSo: Story = {
  ...viewport('desktop1280'),
  beforeEach: () => {
    const wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(false);
    return () => onlineManager.setOnline(wasOnline);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Failed to load media' })).toBeVisible();
    await expect(canvas.getByText(/offline/i)).toBeVisible();
    await expect(canvas.queryByText(/No assets yet/)).toBeNull();
    await expect(within(canvas.getByTestId('folder-tree-sidebar')).getByText('Failed to load folders')).toBeVisible();
    onlineManager.setOnline(true);
    await expect(await canvas.findByTitle('team.png')).toBeVisible();
  },
};

/** An empty folder says the folder is empty; a folder whose files are all in subfolders says where they are. */
export const EmptyFolderSaysSo: Story = {
  ...viewport('desktop1280'),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('treeitem', { name: 'Folder: archive' }));
    await expect(await canvas.findByText('This folder is empty.')).toBeVisible();
    await expect(canvas.queryByText(/No assets yet/)).toBeNull();
    await userEvent.click(canvas.getByRole('treeitem', { name: 'Folder: lotties' }));
    await expect(
      await canvas.findByText('No files directly in this folder. Open one of its subfolders.'),
    ).toBeVisible();
  },
};

/** A folder's count takes in its subfolders' files, so Root counts the whole library and no folder with files reads 0. */
export const FolderCountsIncludeSubfolders: Story = {
  ...viewport('desktop1280'),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('treeitem', { name: 'Folder: lotties' })).toHaveTextContent(/1$/);
    await expect(canvas.getByRole('treeitem', { name: 'Folder: icons' })).toHaveTextContent(/1$/);
    await expect(canvas.getByRole('treeitem', { name: 'Folder: archive' })).toHaveTextContent(/0$/);
    await expect(canvas.getByRole('treeitem', { name: 'Folder: Root' })).toHaveTextContent(/3$/);
  },
};

/** On a phone the Folders sheet has a close button, and the page names the folder picked in it. */
export const PhoneFoldersSheetClosesAndNamesTheFolder: Story = {
  ...viewport('phone390'),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByTitle('team.png')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Folders' }));
    let folders = await page.findByRole('dialog', { name: 'Folders' });
    await userEvent.click(within(folders).getByRole('button', { name: 'Close folders' }));
    await waitFor(() => expect(page.queryByRole('dialog', { name: 'Folders' })).toBeNull());

    await userEvent.click(canvas.getByRole('button', { name: 'Folders' }));
    folders = await page.findByRole('dialog', { name: 'Folders' });
    await userEvent.click(await within(folders).findByRole('treeitem', { name: 'Folder: archive' }));
    await waitFor(() => expect(page.queryByRole('dialog', { name: 'Folders' })).toBeNull());
    const current = canvas.getByTestId('current-folder');
    await expect(current).toBeVisible();
    await expect(current).toHaveTextContent('archive');
  },
};

/** The grid's columns share out the whole width, so no strip is left empty beside the last column. */
const gridFillsTheWidth: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const grid = (await canvas.findByTitle('team.png')).closest('.grid');
    if (!(grid instanceof HTMLElement)) throw new Error('no grid');
    const style = getComputedStyle(grid);
    const tracks = style.gridTemplateColumns.split(' ').map(Number.parseFloat);
    const used =
      tracks.reduce((sum, track) => sum + track, 0) + Number.parseFloat(style.columnGap) * (tracks.length - 1);
    await expect(grid.clientWidth - used).toBeLessThanOrEqual(2);
  },
};

export const GridFillsTheWidth390: Story = { ...gridFillsTheWidth, ...viewport('phone390') };

export const GridFillsTheWidth768: Story = { ...gridFillsTheWidth, ...viewport('tablet768') };

export const GridFillsTheWidth1280: Story = { ...gridFillsTheWidth, ...viewport('desktop1280') };

export const GridFillsTheWidth1440: Story = { ...gridFillsTheWidth, ...viewport('desktop1440') };

/** A 16px drawing with no size of its own to scale by. */
const SMALL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>';

/** The details scale a vector image to the preview box, and the scope badge is as wide as its words. */
export const DetailsScaleAVectorAndFitTheBadge: Story = {
  ...viewport('desktop1280'),
  beforeEach: () => {
    const previous = getUIConfig();
    configureUI({
      ...previous,
      loadMedia: async () => new Blob([SMALL_SVG], { type: 'image/svg+xml' }),
      mediaBridge: { getAssetScope: async () => 'branch', getMediaIssue: async () => null },
    });
    return () => configureUI(previous);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('treeitem', { name: 'Folder: icons' }));
    await userEvent.click(await canvas.findByTitle('mark.svg'));
    const details = await page.findByRole('dialog', { name: 'mark.svg' });
    const image = await within(details).findByRole('img', { name: 'mark.svg' });
    const frame = image.parentElement;
    if (!frame) throw new Error('no preview box');
    await waitFor(() =>
      expect(frame.getBoundingClientRect().width - image.getBoundingClientRect().width).toBeLessThanOrEqual(2),
    );
    const badge = await within(details).findByRole('status', { name: 'Asset scope: Branch only' });
    const column = badge.parentElement;
    if (!column) throw new Error('no header column');
    await expect(badge.getBoundingClientRect().width).toBeLessThan(column.getBoundingClientRect().width / 2);
  },
};
