/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CMSMDXEditor } from '../src/components/editor/CMSMDXEditor.js';
import { setMdxComponents } from '../src/mdx-components.js';
import { configureUI } from '../src/ui-config.js';

// A site may mount the CMS somewhere other than /__cms (the integration's
// `route` option). The editor's own endpoints then live under that route,
// and a request to /__cms finds nothing there.
describe('an editor the site mounts under its own route', () => {
  const realFetch = globalThis.fetch;
  let requested: string[];

  beforeEach(() => {
    requested = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requested.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return new Response('', { status: 404 });
    }) as typeof fetch;
    configureUI({ basename: '/admin', apiBaseUrl: '/admin/api' });
    setMdxComponents([{ name: 'Callout', kind: 'flow', import: { from: './src/components/Callout.astro' } }]);
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = realFetch;
    setMdxComponents([]);
    configureUI({});
  });

  function renderEditor(markdown: string) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor value={markdown} onChange={() => {}} previewRouteUrl="/" />
      </QueryClientProvider>,
    );
  }

  test("asks that route for the page's styles and content wrapper", async () => {
    renderEditor('Hello');

    await waitFor(() => {
      expect(requested).toContain('/admin/api/styles?url=%2F');
      expect(requested).toContain('/admin/api/content-wrapper?url=%2F');
    });
    expect(requested.filter((url) => url.startsWith('/__cms'))).toEqual([]);
  });

  test('keeps a component’s own editor when the site has no render endpoint', async () => {
    configureUI({ renderEndpoint: false });
    setMdxComponents([{ name: 'Callout', kind: 'flow', Editor: () => <aside>Custom callout</aside> }]);
    renderEditor('<Callout />');

    expect(await screen.findByText('Custom callout')).toBeDefined();
    expect(requested.filter((url) => url.endsWith('/api/render'))).toEqual([]);
  });

  test('resumes rendering on the standalone route after a site without an endpoint', async () => {
    configureUI({ renderEndpoint: false });
    configureUI({ basename: '/admin' });
    renderEditor('<Callout>Note</Callout>');

    await waitFor(() => expect(requested).toContain('/admin/api/render'));
    expect(requested.filter((url) => url.startsWith('/__cms'))).toEqual([]);
  });

  test('page mode with the empty vocabulary still offers every descriptor and renders through /api/render', async () => {
    setMdxComponents([
      { name: 'Callout', kind: 'flow', import: { from: './src/components/Callout.astro' } },
      { name: 'LinkOut', kind: 'flow' },
      { name: 'Steps', kind: 'flow', import: { from: './src/components/Steps.astro' } },
    ]);
    renderEditor('<Callout>Note</Callout>');

    fireEvent.click(await screen.findByRole('button', { name: 'Insert' }));
    const items = (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
    expect(items).toEqual(['Picture', 'Table', 'Divider line', 'Code block', 'Callout', 'LinkOut', 'Steps']);
    await waitFor(() => expect(requested).toContain('/admin/api/render'));
  });
});

// A parent frame serves a static editor page: the dev-server endpoints for the
// page's styles and content wrapper do not exist there.
describe('an editor inside a parent frame', () => {
  let requested: string[];
  let fetchSpy: Mock<typeof fetch>;

  beforeEach(() => {
    requested = [];
    const answer = async (input: RequestInfo | URL) => {
      requested.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return new Response('', { status: 404 });
    };
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
    configureUI({ memoryRouter: { initialPath: '/', onNavigate() {}, subscribe: () => () => {} } });
    setMdxComponents([{ name: 'Callout', kind: 'flow', import: { from: './src/components/Callout.astro' } }]);
  });

  afterEach(() => {
    cleanup();
    fetchSpy.mockRestore();
    setMdxComponents([]);
    configureUI({});
  });

  test('never asks the site for dev-server styles or wrappers', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor value="<Callout>Note</Callout>" onChange={() => {}} previewRouteUrl="/" />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(requested.some((url) => url.endsWith('/api/render'))).toBe(true));
    expect(requested.filter((url) => url.includes('/api/styles') || url.includes('/api/content-wrapper'))).toEqual([]);
  });
});
