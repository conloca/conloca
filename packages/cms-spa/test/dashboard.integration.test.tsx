/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { ErrorCodes } from '@conloca/content-api-client';
import { cleanup, screen } from '@testing-library/react';
import { CMSDashboard } from '../src/components/CMSDashboard.js';
import { API_ROUTES, mockAPIError, renderWithProviders, setupTestAPI, testApi } from './test-utils.js';

// Cleanup after each test, including a clock a test stopped
afterEach(() => {
  cleanup();
  testApi?.clear();
  setSystemTime();
});

beforeEach(() => {
  setupTestAPI();
});

describe('CMSDashboard Integration', () => {
  test('fetches and displays content statistics', async () => {
    // Add test data to InMemoryContentAPI
    await testApi.createContent({
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type: 'puck',
      meta: { title: 'Home' },
      locales: {
        en: {
          meta: { title: 'Home' },
          pathname: '/',
          content: { puckData: { root: {}, content: [], zones: {} } },
        },
        nl: {
          meta: { title: 'Thuis' },
          pathname: '/',
          content: { puckData: { root: {}, content: [], zones: {} } },
        },
      },
    });

    await testApi.createContent({
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type: 'puck',
      meta: { title: 'About' },
      locales: {
        en: {
          meta: { title: 'About' },
          pathname: '/about',
          content: { puckData: { root: {}, content: [], zones: {} } },
        },
      },
    });

    await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'hero',
      meta: { title: 'Hero' },
      locales: {
        en: {
          meta: { title: 'Hero' },
          content: { mdx: '# Hero' },
        },
      },
    });

    await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'cta',
      meta: { title: 'CTA' },
      locales: {
        en: {
          meta: { title: 'CTA' },
          content: { mdx: '## Call to Action' },
        },
      },
    });

    renderWithProviders(<CMSDashboard />, {}, false);

    // The default site's two pages show as recent-activity rows; fragments are not listed.
    const rows = await screen.findAllByTestId('recent-activity-row');
    expect(rows).toHaveLength(2);
    expect(screen.queryByText('Hero')).toBeNull();
  });

  test('shows empty state when no content exists', async () => {
    // Don't add any content - InMemoryContentAPI starts empty

    renderWithProviders(<CMSDashboard />, {}, false);

    await screen.findByTestId('dashboard-title');

    expect(await screen.findByRole('heading', { name: 'No pages yet' })).toBeTruthy();
    expect(screen.queryAllByTestId('recent-activity-row')).toHaveLength(0);
  });

  test('a failed pages load keeps Recent activity and does not claim the site has no pages', async () => {
    mockAPIError(API_ROUTES.SITE_PAGES('default'), 500, ErrorCodes.WRITE_ERROR, 'Server error');

    renderWithProviders(<CMSDashboard />, {}, false);

    // Recent activity reports the failed load once the pages request has settled.
    await screen.findByText('Failed to load recent activity');
    expect(screen.queryByRole('heading', { name: 'No pages yet' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Recent activity' })).toBeTruthy();
  });

  test('recent activity calls a page a draft from the instant its unpublish time arrives', async () => {
    // The clock stands still, so the dashboard judges the page at exactly its unpublish time.
    const unpublishAt = new Date('2026-09-23T12:00:00Z');
    setSystemTime(unpublishAt);
    await testApi.createContent({
      kind: 'page',
      site: 'default',
      collection: 'pages',
      type: 'puck',
      meta: { title: 'Retired' },
      locales: {
        en: {
          meta: { title: 'Retired' },
          pathname: '/retired',
          unpublishAt: unpublishAt.toISOString(),
          content: { puckData: { root: {}, content: [], zones: {} } },
        },
      },
    });

    renderWithProviders(<CMSDashboard />, {}, false);

    const recentPage = (await screen.findByText('Retired')).closest('a');
    expect(recentPage).toHaveTextContent('Status: draft');
  });
});
