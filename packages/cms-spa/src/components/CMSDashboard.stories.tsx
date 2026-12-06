import {
  ContentAPIClient,
  type ContentListResult,
  type ContentManifest,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, userEvent, within } from 'storybook/test';
import { largeText, smallViewport } from '../../.storybook/reachable.js';
import '../main.css';
import { ThemeProvider } from '../hooks/useTheme.js';
import { configureUI, getUIConfig } from '../ui-config.js';
import { CMSDashboard } from './CMSDashboard.js';

/**
 * The CMS Dashboard against the real content-API client, whose `fetch` is answered in memory.
 * A `/pages` route that renders only a marker stands in for the Pages list, so a click that
 * navigates away is visible as the marker replacing the Dashboard.
 */

const MODIFIED = '2026-09-30T09:00:00.000Z';

function page(id: string, title: string, pathname: string): ContentManifest {
  return {
    id,
    type: 'puck',
    kind: 'page',
    site: 'default',
    collection: 'pages',
    locales: {
      en: {
        locale: 'en',
        pathname,
        etag: `${id}.1`,
        created: MODIFIED,
        modified: MODIFIED,
        meta: { title },
      },
    },
  };
}

const PAGES = [page('vx-home', 'Home', '/'), page('vx-pricing', 'Pricing', '/pricing')];
// The pages the content API answers with; a story may swap in its own for its run, or hold the answer back.
let storyPages: ContentManifest[] | 'held' = PAGES;

type StoryResponseBody = ContentListResult | { tree: never[] } | { success: false; error: string };

function json(body: StoryResponseBody): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

async function respond(input: RequestInfo | URL): Promise<Response> {
  const { pathname } = new URL(requestUrl(input), window.location.origin);
  if (pathname === '/__conloca/api/default/pages') {
    if (storyPages === 'held') return new Promise<Response>(() => {});
    const body: ContentListResult = { items: storyPages, total: storyPages.length };
    return json(body);
  }
  if (pathname === '/__conloca/api/assets/folder-tree') return json({ tree: [] });
  if (pathname === '/__conloca/api/fragments' || pathname === '/__conloca/api/data') {
    const body: ContentListResult = { items: [], total: 0 };
    return json(body);
  }
  return new Response(JSON.stringify({ success: false, error: 'Not found' }), { status: 404 });
}

function contentApiFetch(): typeof fetch {
  // Bun's `typeof fetch` carries `preconnect`; the client never calls it, but
  // the shape has to be honest rather than asserted past.
  return Object.assign(respond, { preconnect: fetch.preconnect });
}

function DashboardStory() {
  const [queryClient] = useState(() => {
    setContentAPIClient(new ContentAPIClient({ fetch: contentApiFetch() }));
    return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  });
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="/" element={<CMSDashboard />} />
            <Route path="/pages" element={<div data-testid="pages-route">Pages list</div>} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

const meta = {
  component: CMSDashboard,
  parameters: { layout: 'fullscreen' },
  render: () => <DashboardStory />,
} satisfies Meta<typeof CMSDashboard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One header row (Upload, New page) over the recent pages; no count cards. */
export const HeaderActionsAndRecentRows: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Home')).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Upload' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'New page' })).toBeVisible();
    // The count cards' test ids all started with "section-".
    await expect(canvasElement.querySelectorAll('[data-testid^="section-"]')).toHaveLength(0);
    await expect(canvas.getAllByTestId('recent-activity-row')).toHaveLength(2);
  },
};

/** At 200 % text on a phone the title, the buttons and the list text all double. */
export const DashboardTextGrows: Story = {
  ...smallViewport('phone390'),
  beforeEach: () => largeText(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const home = await canvas.findByText('Home');
    await expect(
      [
        canvas.getByRole('heading', { name: 'Dashboard' }),
        canvas.getByRole('button', { name: 'New page' }),
        canvas.getByRole('heading', { name: 'Recent activity' }),
        home,
      ].map((element) => getComputedStyle(element).fontSize),
    ).toEqual(['48px', '28px', '24px', '28px']);
  },
};

/** While the pages load, Recent activity keeps its heading and waits as five list rows, announced once. */
export const RecentActivityLoadingShowsRows: Story = {
  beforeEach: () => {
    storyPages = 'held';
    return () => {
      storyPages = PAGES;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Recent activity' })).toBeVisible();
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading recent activity');
    await expect(canvasElement.querySelectorAll('[aria-busy="true"] [data-slot="list-row"]')).toHaveLength(5);
  },
};

/** New page opens the create-page dialog over the Dashboard instead of navigating to the Pages list. */
export const NewPageOpensDialog: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'New page' }));
    await expect(await within(document.body).findByTestId('page-title-input')).toBeVisible();
    await expect(canvas.getByTestId('dashboard-title')).toBeVisible();
    await expect(canvas.queryByTestId('pages-route')).toBeNull();
  },
};

/** A site without Conloca pages shows the empty state in place of Recent activity. */
export const NoPagesShowsEmptyState: Story = {
  beforeEach: () => {
    // The UI config is module state shared across stories, so put back whatever was installed.
    const previous = getUIConfig();
    configureUI({
      ...previous,
      hosted: true,
      readOnly: undefined,
      pageConversion: { cliVersion: '0.3.0', site: 'default', routes: ['/', '/pricing'] },
    });
    storyPages = [];
    return () => {
      configureUI(previous);
      storyPages = PAGES;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'No pages yet' })).toBeVisible();
    await expect(canvas.queryByText('Recent activity')).toBeNull();
    await expect(canvas.queryByTestId('recent-activity-row')).toBeNull();
    // The header hides its New page while the empty state offers one.
    await expect(canvas.getAllByRole('button', { name: 'New page' })).toHaveLength(1);
    await expect(canvas.getByRole('button', { name: 'Make an existing page editable' })).toBeEnabled();
  },
};
