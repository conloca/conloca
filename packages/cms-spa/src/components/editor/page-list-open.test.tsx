import { beforeAll, expect, it } from 'bun:test';
import {
  ContentAPIClient,
  type ContentManifest,
  getContentAPIClient,
  setContentAPIClient,
} from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { editorModules } from './editor-modules.js';
import { PageEditorWrapper } from './PageEditorWrapper.js';

const version = {
  locale: 'en',
  pathname: '/home',
  etag: 'v1',
  meta: { title: 'Home' },
  created: '2026-01-01T00:00:00Z',
  modified: '2026-01-01T00:00:00Z',
};
const manifest: ContentManifest = {
  id: 'home',
  kind: 'page',
  type: 'mdx',
  site: 'default',
  collection: 'pages',
  locales: { en: version },
};

beforeAll(async () => {
  // Keep the cold MDX import out of the first page body lookup.
  await editorModules.mdxEditor();
});

it('opens the surviving translation when the snapshot removes the locale named by the list', async () => {
  const fr = { ...version, locale: 'fr', pathname: '/fr', etag: 'translation' };
  const updated = { ...manifest, locales: { fr } };
  const reads: string[] = [];
  const previous = getContentAPIClient();
  setContentAPIClient(
    Object.assign(new ContentAPIClient(), {
      async getPageSnapshot(_id: string, locale: string) {
        reads.push(`snapshot:${locale}`);
        return { manifest: updated, entry: null };
      },
      async getContentManifest() {
        reads.push('point');
        return updated;
      },
      async getLocalizedWithManifest(current: ContentManifest, locale: string) {
        reads.push(`body:${locale}`);
        const selected = current.locales[locale];
        return selected ? { ...current, localized: { ...selected, content: { mdx: 'Version française' } } } : null;
      },
      async getSitesConfig() {
        return { sites: { default: { defaultLocale: 'en', locales: ['en', 'fr'] } }, globalLocales: ['en', 'fr'] };
      },
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['sites', 'default', 'pages', undefined], { items: [manifest], total: 1 });
  const router = createMemoryRouter(
    [{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> }],
    { initialEntries: ['/pages/home?locale=en'] },
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('Version française');
    expect(router.state.location.search).toBe('?locale=fr');
    expect(reads).toEqual(['snapshot:en', 'body:fr']);
  } finally {
    cleanup();
    router.dispose();
    client.clear();
    setContentAPIClient(previous);
  }
});

it('opens a listed page with one point manifest request and an independent read of the current body', async () => {
  const manifestGate = Promise.withResolvers<void>();
  const bodyGate = Promise.withResolvers<void>();
  let manifests = 0;
  let bodies = 0;
  // The two-stage adapter needs a point read only when the caller did not supply version metadata.
  class CountingClient extends ContentAPIClient {
    override async getContentManifest(_id: string) {
      manifests++;
      await manifestGate.promise;
      return manifest;
    }
    override async getLocalized(id: string, locale: string) {
      return this.getLocalizedWithManifest(await this.getContentManifest(id), locale);
    }
    override async getLocalizedWithManifest(hint: ContentManifest, locale: string) {
      bodies++;
      await bodyGate.promise;
      const current = hint.locales[locale];
      return current ? { ...hint, localized: { ...current, content: { mdx: 'Fresh body' } } } : null;
    }
    override async getSitesConfig() {
      return { sites: { default: { defaultLocale: 'en', locales: ['en'] } }, globalLocales: ['en'] };
    }
  }
  const previous = getContentAPIClient();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['sites', 'default', 'pages', undefined], { items: [manifest], total: 1 });
  client.setQueryData(['content', manifest.id, 'en'], {
    ...manifest,
    localized: { ...version, content: { mdx: 'Old cached body' } },
  });
  const router = createMemoryRouter(
    [{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> }],
    { initialEntries: ['/pages/home'] },
  );
  try {
    setContentAPIClient(new CountingClient());
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(bodies).toBe(1));
    expect(manifests).toBe(1);
    expect(screen.queryByText('Old cached body')).toBeNull();
    bodyGate.resolve();
    await screen.findByText('Fresh body');
    manifestGate.resolve();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(manifests).toBe(1);
    expect(bodies).toBe(1);
  } finally {
    cleanup();
    router.dispose();
    client.clear();
    manifestGate.resolve();
    bodyGate.resolve();
    setContentAPIClient(previous);
  }
});
