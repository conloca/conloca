import { ContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import '../../main.css';
import { MoveFolderDialog } from '../dialogs/MoveFolderDialog.js';
import { FolderTreeSidebar } from './FolderTreeSidebar.js';

/** The media folders and the move dialog as the e2e specs find them; the content API answers with a fixed tree. */

const tree = {
  tree: [
    {
      name: 'Root',
      path: '/',
      assetCount: 2,
      children: [
        { name: 'archive', path: '/archive', assetCount: 0, children: [] },
        { name: 'library', path: '/library', assetCount: 1, children: [] },
      ],
    },
  ],
};

// A story may hold the tree back until it lets it go, or make the next reads fail.
let treeHeld: { promise: Promise<void>; resolve: () => void } | undefined;
let treeFails = false;
let storyQueryClient: QueryClient | undefined;

async function respond(): Promise<Response> {
  await treeHeld?.promise;
  if (treeFails) return new Response(JSON.stringify({ error: 'The media folder could not be read' }), { status: 500 });
  return new Response(JSON.stringify(tree), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function MediaFolders() {
  const [queryClient] = useState(() => {
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(respond, { preconnect: fetch.preconnect }) }));
    storyQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    return storyQueryClient;
  });
  const [folder, setFolder] = useState('/');
  const [moving, setMoving] = useState(false);
  return (
    <QueryClientProvider client={queryClient}>
      <div className="h-96">
        <FolderTreeSidebar currentFolder={folder} onFolderSelect={setFolder} />
      </div>
      <button type="button" onClick={() => setMoving(true)}>
        Move to Folder
      </button>
      <MoveFolderDialog
        isOpen={moving}
        assetCount={1}
        currentFolder={folder}
        onMove={async () => {}}
        onCancel={() => setMoving(false)}
      />
    </QueryClientProvider>
  );
}

const meta = { title: 'Media/FolderTreeSidebar', render: () => <MediaFolders /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * While the tree loads its scroll box is busy with four lines, and the status sits outside every busy element so it
 * is announced; two-tab-branch-isolation waits for the lines inside the sidebar to go.
 */
export const LoadingKeepsTheE2eHook: Story = {
  beforeEach: () => {
    treeHeld = Promise.withResolvers<void>();
    return () => {
      treeHeld?.resolve();
      treeHeld = undefined;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const sidebar = canvas.getByTestId('folder-tree-sidebar');
    const status = within(sidebar).getByRole('status');
    await expect(status).toHaveTextContent('Loading folders');
    await expect(status.closest('[aria-busy]')).toBeNull();
    const busy = sidebar.querySelector('[aria-busy="true"]');
    await expect(busy).toHaveClass('overflow-y-auto');
    await expect(busy?.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(4);
    treeHeld?.resolve();
    await expect(await within(sidebar).findByRole('tree', { name: 'Folders' })).toBeVisible();
    await expect(sidebar.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
    await expect(sidebar.querySelector('[aria-busy]')).toBeNull();
  },
};

/** The selectors the e2e specs use (Playwright-style locators) find the folders as tree items, by mouse and keyboard. */
export const E2eLocatorsFindTreeItems: Story = {
  tags: ['!dev', '!autodocs'],
  play: async () => {
    // Only the browser test runner provides `vitest/browser`; a static import breaks the Storybook dev server.
    const { page, userEvent } = await import('vitest/browser');
    const folders = page.getByTestId('folder-tree-sidebar');
    const archive = folders.getByRole('treeitem', { name: 'Folder: archive', exact: true });
    const library = folders.getByRole('treeitem', { name: 'Folder: library', exact: true });
    await waitFor(() => expect(archive.element()).toBeVisible());
    // two-tab-branch-isolation asks the whole page, without `exact`.
    await expect(page.getByRole('treeitem', { name: 'Folder: archive' }).element()).toBe(archive.element());
    await userEvent.click(archive);
    await expect(archive.element()).toHaveAttribute('aria-selected', 'true');
    // Keyboard: Down reaches library, Enter opens it.
    await userEvent.keyboard('{ArrowDown}');
    await expect(library.element()).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(library.element()).toHaveAttribute('aria-selected', 'true');

    // The modal dialog makes the sidebar inert, as in the app, so it opens after the sidebar steps.
    await userEvent.click(page.getByRole('button', { name: 'Move to Folder' }));
    const moveDialog = page.getByTestId('move-folder-dialog');
    const moveButton = moveDialog.getByRole('button', { name: 'Move', exact: true });
    await expect(moveButton.element()).toBeDisabled();
    await userEvent.click(moveDialog.getByRole('treeitem', { name: 'archive', exact: true }));
    await expect(moveButton.element()).toBeEnabled();

    // The dialog's folders open and close: Left on archive goes to Root, Left closes Root, Right opens it.
    const root = moveDialog.getByRole('treeitem', { name: 'Root', exact: true });
    const dialogArchive = () => moveDialog.getByRole('treeitem', { name: 'archive', exact: true }).query();
    await userEvent.keyboard('{ArrowLeft}');
    await expect(root.element()).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    await expect(root.element()).toHaveAttribute('aria-expanded', 'false');
    await expect(dialogArchive()).toBeNull();
    await userEvent.keyboard('{ArrowRight}');
    await expect(root.element()).toHaveAttribute('aria-expanded', 'true');
    await expect(dialogArchive()).not.toBeNull();
    // The chevron toggles without selecting: archive stays the chosen folder.
    const chevron = root.element().querySelector('svg')?.parentElement;
    if (!chevron) throw new Error('Expected the Root chevron');
    await userEvent.click(chevron);
    await expect(root.element()).toHaveAttribute('aria-expanded', 'false');
    await expect(root.element()).toHaveAttribute('aria-selected', 'false');
    await expect(moveButton.element()).toBeEnabled();
    // Reopened, the dialog starts with every folder open.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(moveDialog.query()).toBeNull());
    await userEvent.click(page.getByRole('button', { name: 'Move to Folder' }));
    await expect(root.element()).toHaveAttribute('aria-expanded', 'true');
    await expect(dialogArchive()).not.toBeNull();
  },
};

/** A refresh that fails (on focus, after an upload or a move) keeps the folders already shown, not a failure screen. */
export const ErrorWithCachedDataKeepsTheTree: Story = {
  beforeEach: () => () => {
    treeFails = false;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('treeitem', { name: 'Folder: library' })).toBeVisible();
    treeFails = true;
    await storyQueryClient?.refetchQueries();
    // The query tells its readers on the next tick; wait for that, so the sidebar shows the failed refresh.
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await expect(
      storyQueryClient
        ?.getQueryCache()
        .getAll()
        .map((query) => query.state.status),
    ).toContain('error');
    await expect(canvas.getByRole('treeitem', { name: 'Folder: library' })).toBeVisible();
    await expect(canvas.queryByText('Failed to load folders')).toBeNull();
  },
};
