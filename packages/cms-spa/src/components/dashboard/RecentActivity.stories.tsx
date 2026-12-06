import {
  ContentAPIClient,
  type ContentListResult,
  type ContentManifest,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { box, expectSameGeometry, type Geometry, layoutViewport } from '../../../.storybook/layout-shift.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { configureUI } from '../../ui-config.js';
import { RecentActivity } from './RecentActivity.js';

/**
 * The Dashboard's recent pages against the real content-API client, whose
 * `fetch` answers the page listing in memory. Each row's dot says whether the
 * page is live, scheduled or a draft, the same status the Pages list shows.
 */

const LONG_AGO = '2026-01-10T09:00:00.000Z';

function page(
  id: string,
  title: string,
  pathname: string,
  modified: string,
  schedule: { publishAt?: string; unpublished?: true } = {},
) {
  const entry: ContentManifest = {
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
        created: LONG_AGO,
        modified,
        meta: { title },
        ...schedule,
      },
    },
  };
  return entry;
}

const PAGES: ContentManifest[] = [
  page('vx-new', 'homepage 2', '/homepage-2', '2026-10-21T10:00:00.000Z', { unpublished: true }),
  page('vx-home', 'Home', '/', '2026-10-19T10:00:00.000Z'),
  page('vx-launch', 'Launch announcement', '/blog/launch', '2026-10-18T10:00:00.000Z', {
    publishAt: '2099-01-01T00:00:00.000Z',
  }),
];

/** Set by a story to hold the listing until it lets it go. */
let listingHeld: { promise: Promise<void>; resolve: () => void } | undefined;

function listingFetch(): typeof fetch {
  const body: ContentListResult = { items: PAGES, total: PAGES.length };
  const respond = async () => {
    await listingHeld?.promise;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return Object.assign(respond, { preconnect: fetch.preconnect });
}

/** `wide`: the Dashboard's full width, as it lays the list out, instead of a narrow column. */
function RecentActivityStory({ wide = false }: { wide?: boolean }) {
  const [queryClient] = useState(() => {
    setContentAPIClient(new ContentAPIClient({ fetch: listingFetch() }));
    return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  });
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter>
          <div className={wide ? 'p-6' : 'max-w-xl p-6'}>
            <RecentActivity />
          </div>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

const meta = {
  component: RecentActivity,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof RecentActivity>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A page created and not yet published is marked draft beside a live page and a scheduled one. */
export const DraftLiveAndScheduled: Story = {
  render: () => <RecentActivityStory />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const statusOf = async (title: string) => {
      const row = (await canvas.findByText(title)).closest('a');
      if (!row) throw new Error(`no row for ${title}`);
      return within(row).getByText(
        (_, el) =>
          el?.tagName === 'SPAN' &&
          el.firstElementChild?.classList.contains('sr-only') === true &&
          (el.textContent ?? '').startsWith('Status:'),
      ).textContent;
    };
    await expect(await statusOf('homepage 2')).toBe('Status: draft');
    await expect(await statusOf('Home')).toBe('Status: published');
    await expect(await statusOf('Launch announcement')).toBe('Status: scheduled');
  },
};

/** The first two rows' boxes and the first row's status mark, title line and meta line. */
function rowsGeometry(canvasElement: HTMLElement): Geometry {
  const rows = [...canvasElement.querySelectorAll('[data-slot="list-row"]')];
  const [first, second] = rows;
  if (!first || !second) throw new Error('fewer than two rows');
  const body = first.querySelector(':scope > a') ?? first;
  const [leading, text] = body.children;
  const [title, metaLine] = text?.children ?? [];
  if (!leading || !title || !metaLine) throw new Error('the first row has no mark, title or meta line');
  return {
    'first row': box(first),
    'second row': box(second),
    mark: box(leading),
    title: box(title, ['x', 'y', 'height']),
    meta: box(metaLine, ['x', 'y', 'height']),
  };
}

/** While the listing loads, the placeholder rows are the loaded rows' anatomy: mark, title, meta and dividers, in place. */
const loadingRowsLandWithoutAShift: Story = {
  render: () => <RecentActivityStory wide />,
  beforeEach: () => {
    listingHeld = Promise.withResolvers<void>();
    const restore = customStatusLabel();
    return () => {
      listingHeld?.resolve();
      listingHeld = undefined;
      restore();
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading recent activity');
    await document.fonts.ready;
    const loading = rowsGeometry(canvasElement);
    listingHeld?.resolve();
    await canvas.findByText('homepage 2');
    await expectSameGeometry(rowsGeometry(canvasElement), loading);
  },
};

export const LoadingRowsLandWithoutAShift390: Story = {
  ...loadingRowsLandWithoutAShift,
  ...layoutViewport('phone390'),
};
export const LoadingRowsLandWithoutAShift1280: Story = {
  ...loadingRowsLandWithoutAShift,
  ...layoutViewport('desktop1280'),
};

function customStatusLabel() {
  configureUI({ pageStatusLabels: { published: 'Published to GitHub' } });
  return () => configureUI({});
}

/** A long custom status label reads on one line, and the status mark before the title stays a dot's width. */
const statusReadsOnOneLine: Story = {
  render: () => <RecentActivityStory wide />,
  beforeEach: customStatusLabel,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const status = (await canvas.findByText('Published to GitHub')).closest('span');
    if (!status) throw new Error('no status label');
    await expect(status.getClientRects()).toHaveLength(1);
    const marks = canvas
      .getAllByTestId('recent-activity-row')
      .map((row) => (row.querySelector(':scope > a') ?? row).firstElementChild?.getBoundingClientRect().width);
    await expect(marks.every((width) => width !== undefined && width <= 12)).toBe(true);
  },
};

export const StatusReadsOnOneLine390: Story = { ...statusReadsOnOneLine, ...layoutViewport('phone390') };
export const StatusReadsOnOneLine1024: Story = { ...statusReadsOnOneLine, ...layoutViewport('laptop1024') };
export const StatusReadsOnOneLine1280: Story = { ...statusReadsOnOneLine, ...layoutViewport('desktop1280') };
