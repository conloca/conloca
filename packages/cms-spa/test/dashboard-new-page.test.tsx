/// <reference lib="dom" />
/**
 * The Dashboard's New page button.
 *
 * It used to be a link to the Pages list, so an author who clicked it landed on a list and had to
 * click the list's own New page button. It now opens the same create-page dialog in place.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import { getContentAPIClient } from '@conloca/content-api-client';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { CMSDashboard } from '../src/components/CMSDashboard.js';
import { PageList } from '../src/components/pages/PageList.js';
import { configureUI } from '../src/ui-config.js';
import { renderWithProviders, setupTestAPI, testApi } from './test-utils.js';

afterEach(() => {
  cleanup();
  testApi?.clear();
});

beforeEach(() => {
  setupTestAPI();
});

function renderDashboardWithRoutes() {
  renderWithProviders(
    <Routes>
      <Route path="/" element={<CMSDashboard />} />
      <Route path="/pages" element={<div data-testid="pages-route" />} />
      <Route path="/pages/:id" element={<div data-testid="page-editor-route" />} />
    </Routes>,
    {},
    false,
  );
}

describe('Dashboard New page button', () => {
  test('opens the create-page dialog and stays on the Dashboard', async () => {
    renderDashboardWithRoutes();

    // The header's New page leaves once the empty site loads; click the empty state's, which stays.
    await screen.findByRole('heading', { name: 'No pages yet' });
    fireEvent.click(screen.getByRole('button', { name: 'New page' }));

    expect(await screen.findByTestId('page-title-input')).toBeDefined();
    expect(screen.getByTestId('dashboard-title')).toBeDefined();
    expect(screen.queryByTestId('pages-route')).toBeNull();
  });

  test('does not keep the canceled page type on reopening', async () => {
    renderDashboardWithRoutes();
    await screen.findByRole('heading', { name: 'No pages yet' });
    fireEvent.click(screen.getByRole('button', { name: 'New page' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Document page (MDX)' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Discard me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'New page' }));
    expect((await screen.findByLabelText<HTMLInputElement>('Title')).value).toBe('');
    expect(screen.getByRole('radio', { name: 'Document page (MDX)' }).getAttribute('aria-checked')).not.toBe('true');
    expect(Array.from(testApi.listAllContent())).toHaveLength(0);
  });

  test.each(['native', 'external'] as const)('sends the %s MDX owner for the chosen site', async (owner) => {
    setupTestAPI('/__cms/api', {
      sites: {
        default: { defaultLocale: 'en', locales: ['en'] },
        manual: { defaultLocale: 'en', locales: ['en'], mdxPages: './docs' },
      },
      globalLocales: ['en'],
    });
    const create = spyOn(getContentAPIClient(), 'createContent');
    onTestFinished(() => create.mockRestore());
    const { rerender } = renderWithProviders(<PageList selectedSite="manual" />, {}, false);
    // Shown once the sites config has loaded, so a site without a documentation folder is judged on it.
    await screen.findByRole('button', { name: 'New documentation page' });
    rerender(<PageList selectedSite="default" />);
    expect(screen.queryByRole('button', { name: 'New documentation page' })).toBeNull();
    rerender(<PageList selectedSite="manual" />);
    const documentation = await screen.findByRole('button', { name: 'New documentation page' });
    await screen.findByRole('heading', { name: 'No pages yet' });
    fireEvent.click(owner === 'external' ? documentation : screen.getByTestId('new-page-button'));
    if (owner === 'native') fireEvent.click(await screen.findByRole('radio', { name: 'Document page (MDX)' }));
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Guide' } });
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('create-page-submit').disabled).toBe(false));
    fireEvent.click(screen.getByTestId('create-page-submit'));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        site: 'manual',
        kind: 'page',
        type: 'mdx',
        collection: 'pages',
        mdxPageSource: owner,
        meta: { title: 'Guide' },
        locales: { en: { meta: { title: 'Guide' }, pathname: '/guide', content: { mdx: '' } } },
      }),
    );
  });

  test('offers no New documentation page to an editor who cannot write', async () => {
    setupTestAPI('/__cms/api', {
      sites: { manual: { defaultLocale: 'en', locales: ['en'], mdxPages: './docs' } },
      globalLocales: ['en'],
    });
    onTestFinished(() => configureUI({ readOnly: undefined }));
    const { rerender } = renderWithProviders(<PageList selectedSite="manual" />, {}, false);
    await screen.findByRole('button', { name: 'New documentation page' });

    configureUI({ readOnly: { reason: 'Your trial has ended.' } });
    rerender(<PageList selectedSite="manual" />);

    expect(screen.queryByRole('button', { name: 'New documentation page' })).toBeNull();
  });

  test('creates the page from the dialog and opens its editor', async () => {
    renderDashboardWithRoutes();

    await screen.findByRole('heading', { name: 'No pages yet' });
    fireEvent.click(screen.getByRole('button', { name: 'New page' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Visual page (Puck)' }));
    fireEvent.change(await screen.findByTestId('page-title-input'), { target: { value: 'Team' } });
    // Create waits for the path check; a short error keeps each poll cheap.
    await waitFor(() => {
      if (screen.getByTestId('create-page-submit').hasAttribute('disabled'))
        throw new Error('Create is still disabled');
    });
    fireEvent.click(screen.getByTestId('create-page-submit'));

    expect(await screen.findByTestId('page-editor-route')).toBeDefined();
    const titles = Array.from(testApi.listAllContent()).map((page) => page.locales.en?.meta.title);
    expect(titles).toEqual(['Team']);
  });
});
