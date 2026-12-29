import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { localesOf } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, waitForElementToBeRemoved, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { FragmentList } from '../src/components/pages/FragmentList.js';
import { PageList } from '../src/components/pages/PageList.js';
import { API_ROUTES, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

// Clean up after each test
afterEach(() => {
  cleanup();
  testApi?.clear();
});

// Helper function to click the "More actions" menu and then the delete option
async function clickDeleteInActionsMenu(index = 0) {
  // The delete button is now inside a "More actions" dropdown menu
  const moreActionsButtons = screen.getAllByRole('button', { name: /more actions/i });
  fireEvent.click(moreActionsButtons[index]);

  // Wait for and click the delete option in the dropdown
  // The dropdown items use button role, not menuitem
  await waitFor(() => {
    expect(screen.getByText('Delete')).toBeDefined();
  });
  fireEvent.click(screen.getByText('Delete'));
}

describe('Delete Functionality', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    // Setup real in-memory API with test data
    setupTestAPI('/__conloca/api');
  });

  describe('FragmentList Delete', () => {
    it('should show more actions button for each fragment', async () => {
      // Create test fragments using real API
      await testApi.createContent({
        type: 'mdx',
        kind: 'fragment',
        collection: 'shared',
        name: 'hero-fragment',
        meta: { title: 'Hero Fragment' },
        locales: {
          en: {
            meta: { title: 'Hero Fragment' },
            content: { mdx: '# Hero Fragment' },
          },
        },
      });

      await testApi.createContent({
        type: 'mdx',
        kind: 'fragment',
        collection: 'shared',
        name: 'feature-fragment',
        meta: { title: 'Feature Fragment' },
        locales: {
          en: {
            meta: { title: 'Feature Fragment' },
            content: { mdx: '# Feature Fragment' },
          },
        },
      });

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <FragmentList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      await waitFor(() => {
        expect(screen.getByText('Hero Fragment')).toBeDefined();
        expect(screen.getByText('Feature Fragment')).toBeDefined();
      });

      // Should have "More actions" buttons for each fragment
      const moreActionsButtons = screen.getAllByRole('button', { name: /more actions/i });
      expect(moreActionsButtons).toHaveLength(2);
    });

    it('should show confirmation dialog when delete is clicked', async () => {
      // Create a test fragment
      await testApi.createContent({
        type: 'mdx',
        kind: 'fragment',
        collection: 'shared',
        name: 'hero-fragment',
        meta: { title: 'Hero Fragment' },
        locales: {
          en: {
            meta: { title: 'Hero Fragment' },
            content: { mdx: '# Hero Fragment' },
          },
        },
      });

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <FragmentList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      await screen.findByText('Hero Fragment');

      // Click "More actions" button and then delete option
      await clickDeleteInActionsMenu();

      // Should show confirmation dialog
      await waitFor(() => {
        expect(screen.getByText(/are you sure you want to delete/i)).toBeDefined();
        expect(screen.getByText(/this action cannot be undone/i)).toBeDefined();
      });

      // Should have cancel and confirm buttons
      expect(screen.getByRole('button', { name: /cancel/i })).toBeDefined();
      expect(screen.getByRole('button', { name: /confirm delete/i })).toBeDefined();
    });

    it('should call deleteContent when confirmed', async () => {
      // Create a test fragment
      await testApi.createContent({
        type: 'mdx',
        kind: 'fragment',
        collection: 'shared',
        name: 'hero-fragment',
        meta: { title: 'Hero Fragment' },
        locales: {
          en: {
            meta: { title: 'Hero Fragment' },
            content: { mdx: '# Hero Fragment' },
          },
        },
      });

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <FragmentList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      await screen.findByText('Hero Fragment');

      // Click "More actions" button and then delete option
      await clickDeleteInActionsMenu();

      // Confirm deletion
      const confirmButton = await screen.findByRole('button', { name: /confirm delete/i });
      await waitFor(() => expect(confirmButton).toBeEnabled());
      fireEvent.click(confirmButton);

      // Wait for the fragment to be removed from the UI
      await waitForElementToBeRemoved(() => screen.queryByText('Hero Fragment'));

      // Verify the fragment was actually deleted from the API
      const allContent = Array.from(testApi.listAllContent());
      expect(allContent).toHaveLength(0);
    });

    it('should handle delete errors gracefully', async () => {
      // Create a test fragment
      const createResult = await testApi.createContent({
        type: 'mdx',
        kind: 'fragment',
        collection: 'shared',
        name: 'hero-fragment',
        meta: { title: 'Hero Fragment' },
        locales: {
          en: {
            meta: { title: 'Hero Fragment' },
            content: { mdx: '# Hero Fragment' },
          },
        },
      });

      const fragmentId = createResult.id!;

      // Mock a stale write error for the delete request
      mockAPIError(API_ROUTES.CONTENT_BY_ID(fragmentId), 409, 'STALE_WRITE', 'Content has been modified', {
        currentEtag: 'newer-etag',
      });

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <FragmentList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      await screen.findByText('Hero Fragment');

      // Delete and confirm via "More actions" menu
      await clickDeleteInActionsMenu();
      const confirmButton = await screen.findByRole('button', { name: /confirm delete/i });
      await waitFor(() => expect(confirmButton).toBeEnabled());
      fireEvent.click(confirmButton);

      // The dialog stays open, says the fragment changed since it was read, and offers the reload
      const alert = await within(screen.getByRole('dialog')).findByRole('alert');
      expect(alert.textContent).toContain('modified by someone else');
      expect(within(alert).getByRole('button', { name: 'Reload' })).toBeTruthy();
      expect(screen.getByTestId('delete-confirm-message')).toBeTruthy();
    });

    it('should remove fragment from list after successful deletion', async () => {
      // Create multiple test fragments
      await testApi.createContent({
        type: 'mdx',
        kind: 'fragment',
        collection: 'shared',
        name: 'hero-fragment',
        meta: { title: 'Hero Fragment' },
        locales: {
          en: {
            meta: { title: 'Hero Fragment' },
            content: { mdx: '# Hero Fragment' },
          },
        },
      });

      await testApi.createContent({
        type: 'mdx',
        kind: 'fragment',
        collection: 'shared',
        name: 'feature-fragment',
        meta: { title: 'Feature Fragment' },
        locales: {
          en: {
            meta: { title: 'Feature Fragment' },
            content: { mdx: '# Feature Fragment' },
          },
        },
      });

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <FragmentList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      await waitFor(() => {
        expect(screen.getByText('Hero Fragment')).toBeDefined();
        expect(screen.getByText('Feature Fragment')).toBeDefined();
      });

      // Delete first fragment via "More actions" menu (index 0 for first fragment)
      await clickDeleteInActionsMenu(0);

      const confirmButton = await screen.findByRole('button', { name: /confirm delete/i });
      await waitFor(() => expect(confirmButton).toBeEnabled());
      fireEvent.click(confirmButton);

      // Hero Fragment should be removed, Feature Fragment should remain
      await waitForElementToBeRemoved(() => screen.queryByText('Hero Fragment'));
      expect(screen.getByText('Feature Fragment')).toBeDefined();
    });
  });

  describe('PageList Delete', () => {
    it('offers one whole-page deletion action for a multilingual page', async () => {
      // Create test pages
      await testApi.createContent({
        type: 'puck',
        kind: 'page',
        site: 'default',
        collection: 'pages',
        meta: { title: 'Homepage' },
        locales: {
          en: {
            meta: { title: 'Homepage' },
            pathname: '/',
            content: { puckData: { root: {}, content: [], zones: {} } },
          },
          nl: {
            meta: { title: 'Startpagina' },
            pathname: '/',
            content: { puckData: { root: {}, content: [], zones: {} } },
          },
        },
      });

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <PageList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      // Wait for page to load
      await screen.findByText('Homepage');

      fireEvent.keyDown(screen.getByRole('button', { name: /more actions/i }), { key: 'ArrowDown' });
      const actions = await screen.findAllByRole('menuitem');
      expect(actions.map((action) => action.textContent)).toEqual(['Delete']);
    });

    it('should allow deletion of entire page when only one locale exists', async () => {
      // Create a page with only one locale
      const createResult = await testApi.createContent({
        type: 'puck',
        kind: 'page',
        site: 'default',
        collection: 'pages',
        meta: { title: 'Single Locale Page' },
        locales: {
          en: {
            meta: { title: 'Single Locale Page' },
            pathname: '/single',
            content: { puckData: { root: {}, content: [], zones: {} } },
          },
        },
      });

      const pageId = createResult.id!;

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <PageList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      await screen.findByText('Single Locale Page');

      fireEvent.click(screen.getByTestId(`page-actions-${pageId}`));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));

      // Should show confirmation dialog for deleting the entire page
      await waitFor(() => {
        expect(screen.getByText(/are you sure you want to delete this entire page/i)).toBeDefined();
      });

      // Confirm deletion
      const confirmButton = await screen.findByRole('button', { name: /confirm delete/i });
      fireEvent.click(confirmButton);

      // Page should be completely removed
      await waitForElementToBeRemoved(() => screen.queryByText('Single Locale Page'));

      // Verify the page was actually deleted from the API
      const allContent = Array.from(testApi.listAllContent());
      expect(allContent).toHaveLength(0);
    });

    it.each(['changed', 'added'] as const)(
      'refuses whole-page deletion when another locale is %s while confirmation is open',
      async (change) => {
        setupTestAPI('/__conloca/api', {
          sites: { default: { locales: ['en', 'nl', 'fr'], defaultLocale: 'en' } },
          globalLocales: ['en', 'nl', 'fr'],
        });
        const created = await testApi.createContent({
          type: 'puck',
          kind: 'page',
          site: 'default',
          collection: 'pages',
          locales: {
            en: {
              meta: { title: 'Contended page' },
              pathname: '/contended',
              content: { puckData: { root: {}, content: [], zones: {} } },
            },
            nl: {
              meta: { title: 'Nederlandse pagina' },
              pathname: '/contended',
              content: { puckData: { root: {}, content: [], zones: {} } },
            },
          },
        });
        const pageId = created.id;
        if (!pageId) throw new Error('Content fixture creation failed');
        render(
          <MemoryRouter>
            <QueryClientProvider client={queryClient}>
              <PageList />
            </QueryClientProvider>
          </MemoryRouter>,
        );
        await screen.findByTestId(`page-title-${pageId}`);
        fireEvent.click(screen.getByTestId(`page-actions-${pageId}`));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));

        const current = await testApi.getContent(pageId);
        const dutch = current?.locales.nl;
        if (!current || !dutch) throw new Error('Dutch fixture is missing');
        if (change === 'changed') {
          const updated = await testApi.updateLocalized({
            id: pageId,
            locale: 'nl',
            etag: dutch.etag,
            data: { meta: { title: 'A concurrent edit' } },
          });
          expect(updated.success).toBe(true);
        } else {
          testApi.setContent({
            ...current,
            locales: { ...current.locales, fr: { ...dutch, locale: 'fr', etag: 'added.fr.1' } },
          });
        }

        fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));
        // Changed since the dialog read it: the delete dialog says so and offers the reload, not a retry.
        const alert = await within(screen.getByRole('dialog')).findByRole('alert');
        expect(alert.textContent).toContain('modified by someone else');
        expect(within(alert).getByRole('button', { name: 'Reload' })).toBeTruthy();
        const remaining = await testApi.getContent(pageId);
        expect(remaining).not.toBeNull();
        expect(remaining ? new Set(Array.from(localesOf(remaining), (version) => version.locale)) : null).toEqual(
          new Set(change === 'changed' ? ['en', 'nl'] : ['en', 'fr', 'nl']),
        );
        expect(remaining?.locales.nl?.meta.title).toBe(
          change === 'changed' ? 'A concurrent edit' : 'Nederlandse pagina',
        );
      },
    );

    it('deletes every language version after whole-page confirmation', async () => {
      // Create a page with multiple locales
      await testApi.createContent({
        type: 'puck',
        kind: 'page',
        site: 'default',
        collection: 'pages',
        meta: { title: 'Multi-locale Page' },
        locales: {
          en: {
            meta: { title: 'Multi-locale Page' },
            pathname: '/multi',
            content: { puckData: { root: {}, content: [], zones: {} } },
          },
          nl: {
            meta: { title: 'Meertalige Pagina' },
            pathname: '/multi',
            content: { puckData: { root: {}, content: [], zones: {} } },
          },
        },
      });

      render(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <PageList />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      // Wait for the page to load - it might show either locale's title
      await waitFor(() => {
        const titles = ['Multi-locale Page', 'Meertalige Pagina'];
        const hasTitle = titles.some((title) => screen.queryByText(title));
        expect(hasTitle).toBe(true);
      });

      fireEvent.keyDown(screen.getByRole('button', { name: /more actions/i }), { key: 'ArrowDown' });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      expect(screen.getByTestId('delete-confirm-message').textContent).toContain('entire page');

      // Confirm deletion
      const confirmButton = await screen.findByRole('button', { name: /confirm delete/i });
      fireEvent.click(confirmButton);

      await waitFor(() => {
        expect(Array.from(testApi.listAllContent())).toHaveLength(0);
        // Plain booleans in this file's polls: a failing toBeNull() makes bun's expect pretty-print the element, which blocks for seconds.
        expect(screen.queryByTestId('delete-confirm-message') === null).toBe(true);
        expect(screen.queryByText('Multi-locale Page') === null).toBe(true);
        expect(screen.queryByText('Meertalige Pagina') === null).toBe(true);
      });
    });
  });
});
