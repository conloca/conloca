import {
  ContentAPIClient,
  type ContentListResult,
  type ContentManifest,
  contentEtag,
  ErrorCodes,
  localesOf,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { expect, fn, spyOn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { focusSettled } from '../../../.storybook/focus.js';
import { box, expectSameGeometry, type Geometry, layoutViewport } from '../../../.storybook/layout-shift.js';
import { largeText, smallViewport } from '../../../.storybook/reachable.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { configureUI } from '../../ui-config.js';
import { PageList } from './PageList.js';

/**
 * The CMS page list against the real content-API client, whose `fetch` is
 * answered in memory with the responses the content API's own routes send.
 * That `fetch` is the integration boundary: nothing leaves the browser, and
 * every row, empty state and failure is the fixture the story names.
 *
 * Recorded, not invented: the search box and the filter selects have no
 * accessible labels (placeholder and selected option only), so the stories
 * reach them by their visible values; and a delete refused as a stale write
 * arrives from the client as a thrown error, so the list shows its generic
 * delete failure rather than its stale-write prompt.
 */

const LONG_AGO = '2026-01-10T09:00:00.000Z';
const RECENTLY = '2026-09-30T09:00:00.000Z';
const FAR_FUTURE = '2099-01-01T00:00:00.000Z';

function page(
  id: string,
  title: string,
  pathname: string,
  schedule: { publishAt?: string; unpublishAt?: string; unpublished?: true } = {},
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
        modified: RECENTLY,
        meta: { title },
        ...schedule,
      },
    },
  };
  return entry;
}

const PAGES: ContentManifest[] = [
  page('vx-home', 'Home', '/'),
  page('vx-pricing', 'Pricing', '/pricing', { unpublishAt: LONG_AGO }),
  page('vx-launch', 'Launch announcement', '/blog/launch', { publishAt: FAR_FUTURE }),
];

/**
 * `hold`: the listing answers once the story lets `pagesHeld` go. `holdLocale`: the unfiltered listing answers, a
 * listing for one locale never does.
 */
type PagesResponse =
  | { kind: 'pages'; items: ContentManifest[]; hold?: true; holdLocale?: true }
  | { kind: 'failed'; hold?: true };
type DeleteResponse = 'deleted' | 'stale';

let pagesHeld: { promise: Promise<void>; resolve: () => void } | undefined;

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/**
 * The content API's answers, as `middleware.ts` shapes them. The listing is
 * live: a delete the API accepts removes the page from the next listing, and a
 * delete is accepted only for an id it knows with that entry's current etag.
 */
function contentApiFetch(pages: PagesResponse, onDelete: DeleteResponse): typeof fetch {
  let items = pages.kind === 'pages' ? pages.items : [];
  const remove = (url: URL, init?: RequestInit): Response => {
    const id = url.pathname.slice('/__conloca/api/content/'.length);
    const target = items.find((item) => item.id === id);
    const etag = new Headers(init?.headers).get('If-Match');
    const locale = url.searchParams.get('locale');
    if (!target) return json({ success: false, error: 'Content not found' }, 404);
    const expectedEtag = locale
      ? target.locales[locale]?.etag
      : contentEtag(Object.fromEntries(Array.from(localesOf(target), (version) => [version.locale, version.etag])));
    if (onDelete === 'deleted' && etag === expectedEtag) {
      items = locale
        ? items.map((item) =>
            item.id === id
              ? {
                  ...item,
                  locales: Object.fromEntries(Object.entries(item.locales).filter(([key]) => key !== locale)),
                }
              : item,
          )
        : items.filter((item) => item.id !== id);
      return json({ success: true }, 200);
    }
    return json(
      {
        success: false,
        reason: 'stale_write',
        currentEtag: 'vx-pricing.2',
        message: 'Content has been modified',
        error: {
          code: ErrorCodes.STALE_WRITE,
          message: 'Content has been modified since you last loaded it',
          details: { currentEtag: 'vx-pricing.2' },
        },
      },
      412,
    );
  };
  const respond = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), window.location.origin);
    const method = init?.method ?? 'GET';
    if (method === 'GET' && url.pathname === '/__conloca/api/default/pages') {
      if (pages.kind === 'pages' && pages.holdLocale && url.searchParams.has('locale')) {
        return Promise.withResolvers<Response>().promise;
      }
      if (pages.hold) await pagesHeld?.promise;
      if (pages.kind === 'failed') {
        return json(
          {
            error: {
              code: ErrorCodes.INTERNAL_ERROR,
              message: "Failed to list pages for site 'default'",
              details: { site: 'default' },
            },
          },
          500,
        );
      }
      const body: ContentListResult = { items, total: items.length };
      return json(body, 200);
    }
    if (method === 'DELETE' && url.pathname.startsWith('/__conloca/api/content/')) return remove(url, init);
    return json({ success: false, error: 'Not found' }, 404);
  };
  // Bun's `typeof fetch` carries `preconnect`; the client never calls it, but
  // the shape has to be honest rather than asserted past.
  return Object.assign(respond, { preconnect: fetch.preconnect });
}

function CurrentLocation() {
  const location = useLocation();
  return (
    <output hidden data-testid="page-route">
      {location.pathname + location.search}
    </output>
  );
}

/** Stands in for the page editor route, so a story can see where the list sent the author. */
function EditorRoute() {
  const { id } = useParams();
  return <p data-testid="editor-route">Editor for {id}</p>;
}

function PageListStory({ pages, onDelete = 'deleted' }: { pages: PagesResponse; onDelete?: DeleteResponse }) {
  const [queryClient] = useState(() => {
    setContentAPIClient(new ContentAPIClient({ fetch: contentApiFetch(pages, onDelete) }));
    return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  });
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={['/pages']}>
          <Routes>
            <Route path="/pages" element={<PageList />} />
            <Route path="/pages/:id" element={<EditorRoute />} />
          </Routes>
          <CurrentLocation />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

const meta = {
  component: PageList,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PageList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The same pages, each also in German: a site whose locale filter and Locales column are known before it lists. */
const TRANSLATED_PAGES: ContentManifest[] = PAGES.map((entry) => {
  const en = entry.locales.en;
  if (!en) throw new Error(`${entry.id} has no English version`);
  return { ...entry, locales: { ...entry.locales, de: { ...en, locale: 'de', etag: `${entry.id}.de.1` } } };
});

function holdPages() {
  pagesHeld = Promise.withResolvers<void>();
  return () => {
    pagesHeld?.resolve();
    pagesHeld = undefined;
  };
}

/** The header and toolbar controls, which stay put whatever the listing answers. */
function headerGeometry(canvasElement: HTMLElement): Geometry {
  const canvas = within(canvasElement);
  const controls: [string, Element | null][] = [
    ['heading', canvas.getByRole('heading', { name: 'Pages' })],
    ['new page', canvas.getByRole('button', { name: 'New page' })],
    ['search', canvas.getByLabelText('Search pages')],
    ['status', canvas.getByRole('group', { name: 'Status' })],
    ['sort', canvas.getByLabelText('Sort pages')],
    ['locale', canvas.queryByRole('combobox', { name: 'Locale' })],
  ];
  return Object.fromEntries(controls.flatMap(([name, element]) => (element ? [[name, box(element)]] : [])));
}

/** The table's container, header row, first row and visible columns; the row count is unknown while it loads. */
function tableGeometry(canvasElement: HTMLElement): Geometry {
  const container = within(canvasElement).getByTestId('page-table-container');
  const table = within(container).getByRole('table');
  const header = table.querySelector('thead tr');
  const firstRow = table.querySelector('tbody tr');
  if (!header || !firstRow) throw new Error('page table anatomy is incomplete');
  const columns = [...table.querySelectorAll('th')].filter((cell) => cell.checkVisibility());
  return {
    container: box(container, ['x', 'y', 'width']),
    header: box(header),
    'first row': box(firstRow),
    ...Object.fromEntries(columns.map((cell, index) => [`column ${index}`, box(cell, ['x', 'width', 'right'])])),
  };
}

/** The loading table uses the final container, header, columns, rows, and action slot, and the loaded table fits. */
const loadingTableLandsWithoutAShift: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES, hold: true }} />,
  beforeEach: holdPages,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Pages' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'New page' })).toBeVisible();
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading pages');
    // A web font landing between the two measurements would move text for a reason that is not the load.
    await document.fonts.ready;
    const loading = { ...headerGeometry(canvasElement), ...tableGeometry(canvasElement) };
    pagesHeld?.resolve();
    await canvas.findByTestId('page-title-vx-home');
    await expectSameGeometry({ ...headerGeometry(canvasElement), ...tableGeometry(canvasElement) }, loading);
    const container = canvas.getByTestId('page-table-container');
    await expect(container.scrollWidth, 'the loaded table fits its wrapper').toBeLessThanOrEqual(container.clientWidth);
  },
};

export const LoadingTableLandsWithoutAShift390: Story = {
  ...loadingTableLandsWithoutAShift,
  ...layoutViewport('phone390'),
};

export const LoadingTableLandsWithoutAShift800: Story = {
  ...loadingTableLandsWithoutAShift,
  ...layoutViewport('tablet800'),
};

export const LoadingTableLandsWithoutAShift1280: Story = {
  ...loadingTableLandsWithoutAShift,
  ...layoutViewport('desktop1280'),
};

/** The editor's 240px side column beside the list, as the app lays a laptop window out. */
const inAppShell: Story = {
  decorators: [
    (Story) => (
      <div className="flex">
        <div className="w-60 shrink-0" />
        <div className="min-w-0 flex-1">
          <Story />
        </div>
      </div>
    ),
  ],
};

export const LoadingTableLandsWithoutAShiftInAppShell1024: Story = {
  ...loadingTableLandsWithoutAShift,
  ...inAppShell,
  ...layoutViewport('laptop1024'),
};

/** A site configured with two locales loads with its locale filter and Locales column already in place. */
const multiLocaleLoadingLandsWithoutAShift: Story = {
  ...loadingTableLandsWithoutAShift,
  render: () => <PageListStory pages={{ kind: 'pages', items: TRANSLATED_PAGES, hold: true }} />,
  beforeEach: () => {
    configureUI({ locales: { list: ['en', 'de'], defaultLocale: 'en' } });
    const release = holdPages();
    return () => {
      release();
      configureUI({});
    };
  },
};

export const MultiLocaleLoadingLandsWithoutAShift390: Story = {
  ...multiLocaleLoadingLandsWithoutAShift,
  ...layoutViewport('phone390'),
};

export const MultiLocaleLoadingLandsWithoutAShift1280: Story = {
  ...multiLocaleLoadingLandsWithoutAShift,
  ...layoutViewport('desktop1280'),
};

export const MultiLocaleLoadingLandsWithoutAShiftInAppShell1024: Story = {
  ...multiLocaleLoadingLandsWithoutAShift,
  ...inAppShell,
  ...layoutViewport('laptop1024'),
};

export const MultiLocaleLoadingLandsWithoutAShift800: Story = {
  ...multiLocaleLoadingLandsWithoutAShift,
  ...layoutViewport('tablet800'),
};

/** Without room for the Locales column (beside the side column on a laptop), each row lists its locales under its path. */
export const LocalesShowUnderTheTitleWithoutTheirColumn: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: [TRANSLATED_ABOUT, ...PAGES] }} />,
  ...inAppShell,
  ...layoutViewport('laptop1024'),
  play: async ({ canvasElement }) => {
    const row = await rowOf(canvasElement, 'vx-about');
    const columns = [...canvasElement.querySelectorAll('th')].filter((cell) => cell.checkVisibility());
    await expect(columns.map((cell) => cell.textContent)).not.toContain('Locales');
    const title = row.querySelector('td');
    if (!title) throw new Error('vx-about has no title cell');
    const shown = [...title.querySelectorAll('span')].filter(
      (chip) => chip.checkVisibility() && /^(en|nl)$/.test(chip.textContent ?? ''),
    );
    await expect(shown.map((chip) => chip.textContent)).toEqual(['en', 'nl']);
  },
};

/** A small site as authors name it: real-length titles and nested paths, in every status. */
const SITE_PAGES: ContentManifest[] = [
  page('vx-pricing', 'Pricing and plans', '/pricing'),
  page('vx-team', 'Meet the team', '/about/team', { unpublishAt: LONG_AGO }),
  page('vx-spring', 'Spring product update', '/blog/spring-update', { publishAt: FAR_FUTURE }),
  page('vx-home', 'Home', '/'),
  page('vx-contact', 'Contact us', '/contact'),
];

/**
 * A site that still has Astro pages to convert loads with its pages' rows in their final height, and the late
 * "Make an existing page editable" offer moves nothing: not the header, the toolbar, the table nor its first rows.
 */
const siteWithConversionLandsWithoutAShift: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: SITE_PAGES, hold: true }} />,
  beforeEach: () => {
    configureUI({
      hosted: true,
      pageConversion: { cliVersion: '0.2.4', site: 'default', routes: ['/', '/pricing', '/careers', '/press'] },
    });
    const release = holdPages();
    return () => {
      release();
      configureUI({});
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading pages');
    await document.fonts.ready;
    const geometry = () => {
      const rows = [...canvas.getByTestId('page-table-container').querySelectorAll('tbody tr')].slice(0, 3);
      return {
        ...headerGeometry(canvasElement),
        ...tableGeometry(canvasElement),
        ...Object.fromEntries(rows.map((row, index) => [`row ${index}`, box(row)])),
      };
    };
    const loading = geometry();
    pagesHeld?.resolve();
    await canvas.findByTestId('page-title-vx-pricing');
    await expect(canvas.getByRole('button', { name: 'Make an existing page editable' })).toBeVisible();
    await expectSameGeometry(geometry(), loading);
  },
};

export const SiteWithConversionLandsWithoutAShift390: Story = {
  ...siteWithConversionLandsWithoutAShift,
  ...layoutViewport('phone390'),
};

export const SiteWithConversionLandsWithoutAShift1280: Story = {
  ...siteWithConversionLandsWithoutAShift,
  ...layoutViewport('desktop1280'),
};

/**
 * A failed listing shows the API's own reason and offers Try again (a full reload, so it is not clicked); the header and
 * toolbar stay where the loading list put them.
 */
const loadFailed: Story = {
  render: () => <PageListStory pages={{ kind: 'failed', hold: true }} />,
  beforeEach: holdPages,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status')).toHaveTextContent('Loading pages');
    // A web font landing between the two measurements would move text for a reason that is not the load.
    await document.fonts.ready;
    const loading = headerGeometry(canvasElement);
    pagesHeld?.resolve();
    await expect(await canvas.findByRole('heading', { name: 'Failed to load pages' })).toBeVisible();
    await expect(canvas.getByText("Failed to list pages for site 'default'")).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeEnabled();
    await expect(canvas.getByRole('button', { name: 'New page' })).toBeVisible();
    await expectSameGeometry(headerGeometry(canvasElement), loading);
  },
};

export const LoadFailed390: Story = {
  ...loadFailed,
  ...layoutViewport('phone390'),
};

export const LoadFailed1280: Story = {
  ...loadFailed,
  ...layoutViewport('desktop1280'),
};

/** A site with no Conloca pages explains why, and its New page action opens the create dialog. */
export const NoPagesYet: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: [] }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'No pages yet' })).toBeVisible();
    // The header hides its New page while the empty state offers one.
    const newPage = canvas.getAllByRole('button', { name: 'New page' });
    await expect(newPage).toHaveLength(1);
    await userEvent.click(newPage[0]);
    await expect(await within(document.body).findByTestId('page-title-input')).toBeVisible();
  },
};

/**
 * Published, unpublished and scheduled pages list together; the status filter
 * narrows to drafts, a search with no match says so, and the table drops its
 * Path and Status columns when it is narrow instead of overflowing.
 */
export const FilterAndSearch: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-home');
    const table = canvas.getByRole('table');
    await expect(within(table).getAllByRole('row')).toHaveLength(1 + PAGES.length);

    // By its own width, the table hides Path below 56rem and Status below 36rem instead of overflowing.
    // By text, not role: a role query skips the very headers that are hidden.
    const pathHeader = within(table).getByText('Path', { selector: 'th' });
    const statusHeader = within(table).getByText('Status', { selector: 'th' });
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const rems = canvas.getByTestId('page-table-container').clientWidth / rem;
    await expect(pathHeader.checkVisibility()).toBe(rems >= 56);
    await expect(statusHeader.checkVisibility()).toBe(rems >= 36);

    const status = within(canvas.getByRole('group', { name: 'Status' }));
    await userEvent.click(status.getByRole('button', { name: 'Draft' }));
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(2));
    await expect(canvas.getByTestId('page-title-vx-pricing')).toBeVisible();

    await userEvent.click(status.getByRole('button', { name: 'All' }));
    await userEvent.type(canvas.getByPlaceholderText('Search pages...'), 'careers');
    await expect(await canvas.findByText('No pages match your search')).toBeVisible();
  },
};

/** At tablet width (834px) Path is hidden and Status still shows; the filters work the same. */
export const FilterAndSearchOnTablet: Story = {
  ...FilterAndSearch,
  globals: { viewport: { value: 'tablet', isRotated: false } },
};

/** At phone width (320px) both Path and Status are hidden. */
export const FilterAndSearchOnPhone: Story = {
  ...FilterAndSearch,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
};

/** On a phone the Status filter scrolls, and the focused option's whole outline stays inside the scrolling box. */
export const StatusFocusRingIsNotClippedOnPhone: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-home');
    const group = canvas.getByRole('group', { name: 'Status' });
    // Tab from the search field, not .focus(): only keyboard focus draws the :focus-visible ring.
    const focused = within(group).getByRole('button', { name: 'All' });
    canvas.getByLabelText('Search pages').focus();
    await userEvent.tab();
    await expect(focused).toHaveFocus();
    let clip: HTMLElement | null = focused.parentElement;
    while (clip && getComputedStyle(clip).overflowX === 'visible') clip = clip.parentElement;
    if (!clip) throw new Error('no scrolling box');
    const style = getComputedStyle(focused);
    await expect(style.outlineStyle).not.toBe('none');
    const width = Number.parseFloat(style.outlineWidth);
    await expect(width).toBeGreaterThan(0);
    const reach = width + Number.parseFloat(style.outlineOffset);
    const ring = focused.getBoundingClientRect();
    const clipRect = clip.getBoundingClientRect();
    await expect({ top: ring.top - reach >= clipRect.top, bottom: ring.bottom + reach <= clipRect.bottom }).toEqual({
      top: true,
      bottom: true,
    });
  },
};

const NEW_WORKSPACE_PAGES = [
  page('vx-home', 'Home', '/'),
  page('vx-new', 'homepage 2', '/homepage-2', { unpublished: true }),
];

/** A page created and not yet published reads Draft in the list, beside a live page that reads Published. */
export const NeverPublishedPageReadsDraft: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: NEW_WORKSPACE_PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const statusBadges = async (id: string) => {
      const row = (await canvas.findByTestId(`page-title-${id}`)).closest('tr');
      if (!row) throw new Error(`${id} has no row`);
      return within(row);
    };
    await expect((await statusBadges('vx-new')).getAllByText('Draft').length).toBeGreaterThan(0);
    await expect((await statusBadges('vx-new')).queryByText('Published')).toBeNull();
    await expect((await statusBadges('vx-home')).getAllByText('Published').length).toBeGreaterThan(0);
  },
};

/** The Draft filter lists the never-published page and leaves the live one out. */
export const DraftFilterListsNeverPublishedPage: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: NEW_WORKSPACE_PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-new');
    const table = canvas.getByRole('table');
    await userEvent.click(within(canvas.getByRole('group', { name: 'Status' })).getByRole('button', { name: 'Draft' }));
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(2));
    await expect(canvas.getByTestId('page-title-vx-new')).toBeVisible();
    await expect(canvas.queryByTestId('page-title-vx-home')).toBeNull();
  },
};

/** Delete asks first; confirming removes the page through the client. */
export const DeleteAsksFirst: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByTestId('page-actions-vx-pricing'));
    const body = within(document.body);
    await userEvent.click(await body.findByRole('menuitem', { name: 'Delete' }));
    await expect(await body.findByTestId('delete-item-name')).toHaveTextContent('Pricing');
    await userEvent.click(body.getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(body.queryByTestId('delete-confirm-message')).toBeNull());
    await expect(body.queryByText('Failed to delete page. Please try again.')).toBeNull();
    await waitFor(() => expect(canvas.queryByTestId('page-title-vx-pricing')).toBeNull());
    await expect(canvas.getByTestId('page-title-vx-home')).toBeVisible();
    await expect(canvas.getByTestId('page-title-vx-launch')).toBeVisible();
  },
};

/** Someone else changed the page first: the delete dialog stays open, says so and offers Reload. */
export const DeleteRefusedAsStale: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} onDelete="stale" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByTestId('page-actions-vx-pricing'));
    const body = within(document.body);
    await userEvent.click(await body.findByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(await body.findByRole('button', { name: 'Confirm Delete' }));
    const alert = await within(await body.findByRole('dialog')).findByRole('alert');
    await expect(alert).toHaveTextContent('modified by someone else');
    await expect(within(alert).getByRole('button', { name: 'Reload' })).toBeVisible();
    await userEvent.click(body.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(body.queryByTestId('delete-confirm-message')).toBeNull());
    await expect(canvas.getByTestId('page-title-vx-pricing')).toBeVisible();
  },
};

/*
 * Row actions: the row opens the page editor, the eye opens the preview.
 *
 * The editor route is a stand-in element, so a story reads where the list sent the author. The parent app that
 * opens the live site is a recorded `openSiteUrl`; `window.open` is replaced in every story here so a regression
 * that opens a tab again shows as a failed assertion instead of a stray tab in the test browser.
 */

const previewed: string[] = [];

/** A parent app that opens the live site: the story reads the paths Preview asked it for. */
function parentOpensPreview() {
  previewed.length = 0;
  configureUI({
    openSiteUrl: async ({ path }) => {
      previewed.push(path);
    },
  });
  const open = spyOn(window, 'open').mockImplementation(() => null);
  return () => {
    open.mockRestore();
    configureUI({});
  };
}

async function rowOf(canvasElement: HTMLElement, id: string): Promise<HTMLElement> {
  const row = (await within(canvasElement).findByTestId(`page-title-${id}`)).closest('tr');
  if (!row) throw new Error(`${id} has no row`);
  return row;
}

/** What a real pointer would hit at the centre of `element` (a click helper dispatches on the element it is given). */
function elementUnderCentreOf(element: HTMLElement): Element {
  element.scrollIntoView({ block: 'nearest' });
  const rect = element.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  if (!hit) throw new Error('nothing is under the centre of the element');
  return hit;
}

/** A click anywhere on a row, not just on its title text, opens that page's editor and opens no tab. */
export const RowClickOpensEditor: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = await rowOf(canvasElement, 'vx-pricing');
    const title = canvas.getByTestId('page-title-vx-pricing');
    await expect(canvas.getByRole('button', { name: 'Pricing' })).toBe(title);

    // Every visible cell except Actions hands a pointer to the title button: it is the row's click target.
    const cells = within(row)
      .getAllByRole('cell')
      .filter((cell) => cell.checkVisibility());
    await expect(cells.length).toBeGreaterThan(1);
    const hits = cells.slice(0, -1).map(elementUnderCentreOf);
    await expect(hits.every((hit) => hit === title)).toBe(true);

    // The gap between action buttons is part of the row too, not a dead zone.
    const eyeBox = within(row).getByRole('button', { name: 'Preview Pricing' }).getBoundingClientRect();
    const copyBox = within(row).getByRole('button', { name: 'Copy path for Pricing' }).getBoundingClientRect();
    await expect(copyBox.left).toBeGreaterThan(eyeBox.right);
    const gap = document.elementFromPoint((eyeBox.right + copyBox.left) / 2, eyeBox.top + eyeBox.height / 2);
    await expect(gap).toBe(title);

    const [, ...otherCells] = cells.slice(0, -1);
    const navigationCell = otherCells[0] ?? cells[0];
    if (!navigationCell) throw new Error('the row has no visible primary cell');
    await userEvent.click(elementUnderCentreOf(navigationCell));

    await expect(await canvas.findByTestId('editor-route')).toHaveTextContent('Editor for vx-pricing');
    await expect(canvas.queryByRole('table')).toBeNull();
    await expect(window.open).not.toHaveBeenCalled();
    await expect(previewed).toEqual([]);
  },
};

/** The eye opens preview through the parent app independently of the row editor entry. */
export const EyeOpensPreviewNotEditor: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await rowOf(canvasElement, 'vx-pricing');
    await expect(canvas.getByTestId('page-title-vx-pricing')).toBeVisible();

    const eye = canvas.getByRole('button', { name: 'Preview Pricing' });
    await expect(eye.contains(elementUnderCentreOf(eye))).toBe(true);
    await userEvent.click(eye);

    await waitFor(() => expect(previewed).toEqual(['/pricing']));
    await expect(canvas.queryByTestId('editor-route')).toBeNull();
    await expect(canvas.getByTestId('page-title-vx-pricing')).toBeVisible();
    await expect(window.open).not.toHaveBeenCalled();
  },
};

/** Without a parent app to open it, Preview opens the page's cache-busted live-site URL in a new tab. */
export const EyeOpensNewTabWithoutParent: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: () => {
    configureUI({ siteBaseUrl: 'https://site.example' });
    const open = spyOn(window, 'open').mockImplementation(() => null);
    return () => {
      open.mockRestore();
      configureUI({});
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Preview Launch announcement' }));
    await expect(window.open).toHaveBeenCalledTimes(1);
    await expect(window.open).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/site\.example\/blog\/launch\?_t=\d+$/),
      '_blank',
    );
    await expect(canvas.queryByTestId('editor-route')).toBeNull();
  },
};

/**
 * Keyboard: the title button is the row's tab stop and Enter on it opens the editor; the eye is the next stop and
 * Enter or Space on it previews without opening the editor.
 */
export const KeyboardReachesEditorButtonThenPreview: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByTestId('page-title-vx-home');
    // Tab from the search box: status filter, sort, then the first row's title button.
    await userEvent.click(canvas.getByPlaceholderText('Search pages...'));
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.tab();
    await expect(title).toHaveFocus();

    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Preview Home' })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(previewed).toEqual(['/']));
    await userEvent.keyboard(' ');
    await waitFor(() => expect(previewed).toEqual(['/', '/']));
    await expect(canvas.queryByTestId('editor-route')).toBeNull();

    await userEvent.tab({ shift: true });
    await expect(title).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(await canvas.findByTestId('editor-route')).toHaveTextContent('Editor for vx-home');
  },
};

/** Regression: Delete still asks first and does not open the editor, and cancelling leaves the row in place. */
export const DeleteDoesNotOpenEditor: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const actions = await canvas.findByTestId('page-actions-vx-pricing');
    await expect(actions.contains(elementUnderCentreOf(actions))).toBe(true);
    await userEvent.click(actions);
    await expect(canvas.queryByTestId('editor-route')).toBeNull();

    const body = within(document.body);
    await userEvent.click(await body.findByRole('menuitem', { name: 'Delete' }));
    await expect(await body.findByTestId('delete-item-name')).toHaveTextContent('Pricing');
    await expect(canvas.queryByTestId('editor-route')).toBeNull();
    await userEvent.click(body.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(body.queryByTestId('delete-confirm-message')).toBeNull());
    await expect(canvas.queryByTestId('editor-route')).toBeNull();
    await expect(within(await canvas.findByRole('table')).getAllByRole('row')).toHaveLength(1 + PAGES.length);
  },
};

const ABOUT = page('vx-about', 'About', '/about');
const TRANSLATED_ABOUT: ContentManifest = {
  ...ABOUT,
  locales: {
    ...ABOUT.locales,
    nl: {
      locale: 'nl',
      pathname: '/nl/over-ons',
      etag: 'vx-about.nl.1',
      created: LONG_AGO,
      modified: RECENTLY,
      meta: { title: 'Over ons' },
    },
  },
};

/** A translated page keeps one editor entry on its row and one independent preview eye. */
export const TranslatedPageHasOneEye: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: [TRANSLATED_ABOUT, ...PAGES] }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const row = await rowOf(canvasElement, 'vx-about');
    await expect(within(row).getAllByTestId('locale-indicator')).toHaveLength(2);
    await expect(within(row).getAllByRole('button', { name: /^Preview / })).toHaveLength(1);
    await expect(within(row).getAllByRole('button')).toHaveLength(4);
    await expect(within(row).queryByRole('button', { name: /^Edit$/ })).not.toBeInTheDocument();
    await expect(within(row).getAllByRole('button', { name: 'About' })).toHaveLength(1);
    await userEvent.click(within(row).getByRole('button', { name: 'Preview About' }));
    await waitFor(() => expect(previewed).toEqual(['/about']));
    await expect(canvas.queryByTestId('editor-route')).toBeNull();
  },
};

/** Choosing a locale keeps the locale filter in place, with focus, while that locale's listing loads. */
export const LocaleSwitchKeepsTheFilter: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: [TRANSLATED_ABOUT, ...PAGES], holdLocale: true }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const select = await canvas.findByTestId('locale-selector');
    await userEvent.selectOptions(select, 'nl');
    await expect(canvas.getByTestId('locale-selector')).toBe(select);
    await expect(select).toHaveFocus();
    await expect(select).toHaveValue('nl');
  },
};

/** Space on the focused title opens the editor, as Enter does. */
export const SpaceOnTitleOpensEditor: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByTestId('page-title-vx-launch');
    title.focus();
    await expect(title).toHaveFocus();
    await userEvent.keyboard(' ');
    await expect(await canvas.findByTestId('editor-route')).toHaveTextContent('Editor for vx-launch');
    await expect(previewed).toEqual([]);
  },
};

/** Regression: the row's raised action buttons stay beneath the New Page dialog and cannot be clicked through it. */
export const NewPageDialogCoversRowActions: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const eye = await canvas.findByRole('button', { name: 'Preview Pricing' });
    await expect(eye.contains(elementUnderCentreOf(eye))).toBe(true);
    await userEvent.click(canvas.getByTestId('new-page-button'));
    await expect(await within(document.body).findByTestId('page-title-input')).toBeVisible();
    await expect(eye.contains(elementUnderCentreOf(eye))).toBe(false);
    await expect(previewed).toEqual([]);
  },
};

/** The actual title selector used by staging opens the editor through its real pointer target. */
export const TitleSelectorOpensEditor: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByTestId('page-title-vx-pricing');
    await userEvent.click(elementUnderCentreOf(title));
    await expect(await canvas.findByTestId('editor-route')).toHaveTextContent('Editor for vx-pricing');
    await expect(previewed).toEqual([]);
  },
};

export const RowOverlayWithoutPositionedTableRows: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await rowOf(canvasElement, 'vx-pricing');
    // The overlay must stay within its row even when table-row positioning is ignored.
    for (const row of canvasElement.querySelectorAll('tbody tr')) {
      if (row instanceof HTMLElement) row.style.position = 'static';
    }
    const title = canvas.getByTestId('page-title-vx-home');
    await expect(elementUnderCentreOf(title)).toBe(title);
    const create = canvas.getByTestId('new-page-button');
    await expect(create.contains(elementUnderCentreOf(create))).toBe(true);
    await userEvent.click(title);
    await expect(await canvas.findByTestId('editor-route')).toHaveTextContent('Editor for vx-home');
    await expect(previewed).toEqual([]);
    await expect(window.open).not.toHaveBeenCalled();
  },
};

/** Every action must fit inside the scroll viewport and receive a real pointer hit. */
async function assertMobileActionsFit(row: HTMLElement, title: HTMLElement) {
  const wrapper = row.closest('table')?.parentElement;
  if (!wrapper) throw new Error('The page table has no scroll wrapper.');
  const bounds = wrapper.getBoundingClientRect();
  await Promise.all(
    within(row)
      .getAllByRole('button')
      .filter((action) => action !== title)
      .map(async (action) => {
        const rect = action.getBoundingClientRect();
        await expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
        await expect(rect.right).toBeLessThanOrEqual(bounds.right);
        await expect(action.contains(elementUnderCentreOf(action))).toBe(true);
      }),
  );
  await expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth);
}

/** A narrow row still has a background click target when the other columns are hidden. */
export const MobileRowClickOpensEditor: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: parentOpensPreview,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  play: async ({ canvasElement }) => {
    const row = await rowOf(canvasElement, 'vx-pricing');
    await assertMobileActionsFit(row, within(row).getByRole('button', { name: 'Pricing' }));
    const cell = within(row).getAllByRole('cell')[0];
    if (!cell) throw new Error('The page has no title cell.');
    await userEvent.click(elementUnderCentreOf(cell));
    await expect(await within(canvasElement).findByTestId('editor-route')).toHaveTextContent('Editor for vx-pricing');
    await expect(previewed).toEqual([]);
  },
};

const clipboardWrite = fn<Clipboard['writeText']>();

/** Copy path is independent of both editor navigation and preview. */
export const CopyPathKeepsThePageList: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  beforeEach: () => {
    const restorePreview = parentOpensPreview();
    clipboardWrite.mockReset();
    clipboardWrite.mockResolvedValue(undefined);
    const copy = spyOn(navigator.clipboard, 'writeText').mockImplementation(clipboardWrite);
    return () => {
      copy.mockRestore();
      restorePreview();
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const copy = await canvas.findByRole('button', { name: 'Copy path for Pricing' });
    copy.focus();
    await userEvent.keyboard('{Enter}');
    await expect(clipboardWrite).toHaveBeenCalledWith('/pricing');
    await expect(
      canvas.getAllByRole('status').find((status) => status.textContent === 'Copied page path.'),
    ).toBeDefined();
    await expect(canvas.getByTestId('page-title-vx-pricing')).toBeVisible();
    await expect(canvas.queryByTestId('editor-route')).toBeNull();
    await expect(previewed).toEqual([]);
    await expect(window.open).not.toHaveBeenCalled();
  },
};

/** A narrow row keeps its actions reachable and offers only whole-page deletion. */
export const MobileTranslatedActionsFit: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: [TRANSLATED_ABOUT] }} />,
  beforeEach: parentOpensPreview,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  play: async ({ canvasElement }) => {
    const row = await rowOf(canvasElement, 'vx-about');
    await expect(within(row).getAllByRole('button')).toHaveLength(4);
    await expect(within(row).queryByRole('button', { name: /^Edit$/ })).not.toBeInTheDocument();
    await expect(within(row).queryByRole('button', { name: /^Choose locale/ })).not.toBeInTheDocument();
    await assertMobileActionsFit(row, within(row).getByRole('button', { name: 'About' }));
    await userEvent.click(within(row).getByRole('button', { name: 'More actions for About' }));
    const body = within(document.body);
    await expect((await body.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Delete']);
    await expect(within(canvasElement).queryByTestId('editor-route')).toBeNull();
  },
};

const MULTILINGUAL_PAGES = structuredClone(PAGES);
for (const entry of MULTILINGUAL_PAGES) {
  const english = entry.locales.en;
  if (!english) throw new Error('English fixture is missing');
  entry.locales.rs = { ...english, locale: 'rs', pathname: `/rs${english.pathname}`, etag: `${entry.id}.rs.1` };
  entry.locales.ru = { ...english, locale: 'ru', pathname: `/ru${english.pathname}`, etag: `${entry.id}.ru.1` };
}

/** Adding languages does not add editing or deletion controls to a row. */
export const ThreeLocalesKeepOneEditorEntry: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: MULTILINGUAL_PAGES }} />,
  play: async ({ canvasElement }) => {
    const row = await rowOf(canvasElement, 'vx-home');
    await expect(
      within(row)
        .getAllByTestId('locale-indicator')
        .map((item) => item.textContent),
    ).toEqual(['en', 'rs', 'ru']);
    await expect(within(row).getAllByRole('button')).toHaveLength(4);
    await expect(within(row).queryByRole('button', { name: /^Edit$/ })).not.toBeInTheDocument();
    await expect(within(row).queryByRole('button', { name: /^Choose locale/ })).not.toBeInTheDocument();
  },
};

/**
 * At phone width the three-locale row keeps its actions inside the viewport, and a title long enough to wrap keeps
 * its 16px (`h-4 w-4`) page-type icon instead of squeezing it.
 */
export const ThreeLocalesKeepOneEditorEntryOnPhone: Story = {
  ...ThreeLocalesKeepOneEditorEntry,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  play: async ({ canvasElement }) => {
    const row = await rowOf(canvasElement, 'vx-home');
    await expect(within(row).getAllByRole('button')).toHaveLength(4);
    await assertMobileActionsFit(row, within(row).getByRole('button', { name: 'Home' }));
    const launchRow = await rowOf(canvasElement, 'vx-launch');
    const title = within(launchRow).getByTestId('page-title-vx-launch');
    // The check only means something while the title is too long for one line.
    await expect(title.getBoundingClientRect().height).toBeGreaterThan(
      Number.parseFloat(getComputedStyle(title).lineHeight),
    );
    const icon = within(launchRow).getByLabelText('Puck page').getBoundingClientRect();
    await expect({ width: icon.width, height: icon.height }).toEqual({ width: 16, height: 16 });
  },
};

/** The row title opens the first locale through the actual editor route. */
export const TitleOpensFirstLocale: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: MULTILINGUAL_PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByTestId('page-title-vx-home'));
    await expect(canvas.getByTestId('page-route')).toHaveTextContent('/pages/vx-home?locale=en');
    await expect(await canvas.findByTestId('editor-route')).toHaveTextContent('Editor for vx-home');
  },
};

/** Cancelling whole-page deletion preserves all language versions. */
export const CancelDeleteKeepsAllLocales: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: MULTILINGUAL_PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByTestId('page-actions-vx-home'));
    const body = within(document.body);
    await expect((await body.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Delete']);
    await userEvent.click(body.getByRole('menuitem', { name: 'Delete' }));
    await expect(body.getByTestId('delete-confirm-message')).toHaveTextContent('entire page');
    await userEvent.click(body.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(body.queryByTestId('delete-confirm-message')).toBeNull());
    const row = canvas.getByTestId('page-title-vx-home').closest('tr');
    if (!row) throw new Error('Home has no row');
    await waitFor(() =>
      expect(
        within(row)
          .getAllByTestId('locale-indicator')
          .map((item) => item.textContent),
      ).toEqual(['en', 'rs', 'ru']),
    );
  },
};

/** The single Delete action removes all language versions after confirmation. */
export const DeleteAllLocales: Story = {
  ...DeleteAsksFirst,
  render: () => <PageListStory pages={{ kind: 'pages', items: MULTILINGUAL_PAGES }} />,
};

const LONG_PATH = '/guides/writing-guidelines-for-the-documentation-team-and-every-contributor';

/** At 200 % text on a 320 phone the title cell keeps half the row, and a long path wraps inside it. */
export const PathsWrapOnAPhone: Story = {
  ...smallViewport('phone320'),
  beforeEach: () => largeText(),
  render: () => <PageListStory pages={{ kind: 'pages', items: [page('vx-long', 'Writing guidelines', LONG_PATH)] }} />,
  play: async ({ canvasElement }) => {
    const paths = (await within(canvasElement).findAllByText(LONG_PATH)).filter((path) => path.checkVisibility());
    await expect(paths).not.toHaveLength(0);
    const cell = paths[0]?.closest('td');
    const table = cell?.closest('table');
    if (!cell || !table) throw new Error('The path is not in the table.');
    await expect(cell.getBoundingClientRect().width).toBeGreaterThanOrEqual(table.getBoundingClientRect().width / 2);
    await expect(
      paths.filter(
        (path) => path.scrollWidth > path.clientWidth || path.getBoundingClientRect().right > window.innerWidth,
      ),
    ).toEqual([]);
    // The phone row's status sits under its actions, in the row's last cell.
    const actions = cell.closest('tr')?.lastElementChild;
    const badge = actions?.querySelector<HTMLElement>('[data-slot="badge"]');
    if (!actions || !badge?.checkVisibility()) throw new Error('The phone row has no status badge.');
    await expect(badge.getBoundingClientRect().right).toBeLessThanOrEqual(actions.getBoundingClientRect().right);
  },
};

/**
 * Clearing the search with its ✕ leaves the cursor in the search field; New page then takes it: the cursor is in
 * Title, what the author types goes there, not into the search behind the dialog, and Tab stays in the dialog. Real pointer and keys (the test
 * runner's), as an author's browser sends them.
 */
export const NewPageTakesTheKeysAfterClearingSearch: Story = {
  tags: ['!dev', '!autodocs'],
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-home');
    const search = canvas.getByLabelText('Search pages');
    await real.click(search);
    await real.keyboard('pri');
    await real.click(canvas.getByRole('button', { name: 'Clear search' }));
    await expect(search).toHaveFocus();
    await real.click(canvas.getByTestId('new-page-button'));
    const title = await within(document.body).findByTestId('page-title-input');
    await waitFor(() => expect(title).toHaveFocus());
    await real.keyboard('Team');
    await expect(title).toHaveValue('Team');
    await expect(search).toHaveValue('');
    // Tab and Shift+Tab go round the dialog's own controls; none reaches the list behind it.
    const dialog = within(document.body).getByTestId('create-page-dialog');
    // Tab past either end lands on the dialog's focus guard, which passes focus round a frame later; a key pressed on
    // the guard would leave the dialog.
    const press = async (key: string) => {
      await real.keyboard(key);
      return focusSettled();
    };
    const forward = '{Tab}';
    const back = '{Shift>}{Tab}{/Shift}';
    const reached = [
      await press(forward),
      await press(forward),
      await press(forward),
      await press(forward),
      await press(forward),
      await press(back),
      await press(back),
    ];
    await expect(reached.filter((element) => !dialog.contains(element))).toEqual([]);
    // By the DOM, not by role: the open dialog hides the list from assistive tech.
    await expect(canvasElement.querySelectorAll('tbody tr')).toHaveLength(PAGES.length);
  },
};

/** Whether a dialog backdrop takes its opening style, which starts the fade in, while `act` runs and just after. */
async function backdropFadesIn(act: () => Promise<void>): Promise<boolean> {
  const backdrop = '[data-slot="dialog-backdrop"]';
  const starting = `${backdrop}[data-starting-style]`;
  let started = false;
  // The style comes with the mounted backdrop or is set on it after; a change to it on a backdrop means it was there.
  const observer = new MutationObserver((records) => {
    started ||= records.some((record) =>
      record.type === 'attributes'
        ? record.target instanceof Element && record.target.matches(backdrop)
        : document.querySelector(starting) !== null,
    );
  });
  observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['data-starting-style'] });
  await act();
  await waitFor(() => expect(document.querySelector(starting)).toBeNull());
  observer.disconnect();
  return started;
}

/**
 * A draft left with Escape, once the question about it is answered with Leave, is gone the next time New page opens:
 * the form starts empty, the cursor in Title, and Escape closes it at once. Each opening fades in: the fresh form
 * mounts after the last close, not already open.
 */
export const NewPageStartsEmptyAfterEscape: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(document.body);
    const opened = () => userEvent.click(canvas.getByTestId('new-page-button'));
    await canvas.findByTestId('new-page-button');
    await expect(await backdropFadesIn(opened)).toBe(true);
    await userEvent.type(await body.findByTestId('page-title-input'), 'Team');
    await expect(body.getByTestId('page-path-input')).toHaveValue('/team');
    await userEvent.keyboard('{Escape}');
    const question = await body.findByRole('dialog', { name: 'Leave without saving?' });
    await expect(body.getByTestId('page-title-input')).toHaveValue('Team');
    await userEvent.click(within(question).getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(body.queryByTestId('create-page-dialog')).toBeNull());
    await expect(await backdropFadesIn(opened)).toBe(true);
    const title = await body.findByTestId('page-title-input');
    await expect(title).toHaveValue('');
    await expect(body.getByTestId('page-path-input')).toHaveValue('');
    await waitFor(() => expect(title).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await expect(body.queryByRole('dialog', { name: 'Leave without saving?' })).toBeNull();
    await waitFor(() => expect(body.queryByTestId('create-page-dialog')).toBeNull());
  },
};

/** A status filter that matches nothing says which status it is, and the table keeps its column headings. */
export const EmptyStatusFilterNamesTheStatus: Story = {
  render: () => <PageListStory pages={{ kind: 'pages', items: [page('vx-home', 'Home', '/')] }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-home');
    await userEvent.click(within(canvas.getByRole('group', { name: 'Status' })).getByRole('button', { name: 'Draft' }));
    await expect(await canvas.findByText('No pages with the status “Draft”')).toBeVisible();
    await expect(canvas.queryByText('No pages match your search')).toBeNull();
    await expect(canvas.getByRole('columnheader', { name: 'Title' })).toBeVisible();
    await userEvent.type(canvas.getByLabelText('Search pages'), 'careers');
    await expect(await canvas.findByText('No pages with the status “Draft” match your search')).toBeVisible();
    await expect(canvas.getByRole('columnheader', { name: 'Title' })).toBeVisible();
  },
};

/** A configured status label reads the same way: quoted after "with the status". */
export const EmptyStatusFilterNamesAConfiguredStatus: Story = {
  render: () => (
    <PageListStory pages={{ kind: 'pages', items: [page('vx-new', 'New', '/new', { unpublished: true })] }} />
  ),
  beforeEach: () => {
    configureUI({ pageStatusLabels: { published: 'Published to GitHub' } });
    return () => configureUI({});
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-new');
    const status = within(canvas.getByRole('group', { name: 'Status' }));
    await userEvent.click(status.getByRole('button', { name: 'Published to GitHub' }));
    await expect(await canvas.findByText('No pages with the status “Published to GitHub”')).toBeVisible();
  },
};

/** The lines `element`'s text lies on, as the indexes of the characters that start each line after the first. */
function lineStarts(element: Element): number[] {
  const text = element.textContent ?? '';
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const tops: number[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let index = 0; index < (node.textContent ?? '').length; index += 1) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const rect = range.getClientRects()[0];
      // A break opportunity (<wbr>, a zero-width space) draws no box of its own.
      if (rect && rect.width > 0) tops.push(Math.round(rect.top));
      else tops.push(tops.at(-1) ?? 0);
    }
  }
  if (tops.length !== text.length) throw new Error('the text and its characters disagree');
  return tops.flatMap((top, index) => (index > 0 && top > (tops[index - 1] ?? top) ? [index] : []));
}

const PACKAGE_TITLE = '@conloca/content-api-client';
const PACKAGE_PATH = '/docs/packages/content-api-client/getting-started';
const CUSTOM_STATUS_LABEL = 'Published to GitHub';
/** Pages whose titles fit one line wherever the table shows its Status column, in each status. */
const CUSTOM_LABEL_SHORT_PAGES: ContentManifest[] = [
  page('vx-home', 'Home', '/'),
  page('vx-pricing', 'Pricing and plans', '/pricing'),
  page('vx-spring', 'Spring product update', '/blog/spring-update', { publishAt: FAR_FUTURE }),
  page('vx-team', 'Meet the team', '/about/team', { unpublishAt: LONG_AGO }),
];
/** A document page named after a package, beside them: its MDX badge leaves its title the least room. */
const CUSTOM_LABEL_PAGES: ContentManifest[] = [
  { ...page('vx-package', PACKAGE_TITLE, PACKAGE_PATH), type: 'mdx' },
  ...CUSTOM_LABEL_SHORT_PAGES,
];
const customStatusLabel = () => {
  configureUI({ pageStatusLabels: { published: CUSTOM_STATUS_LABEL } });
  return () => configureUI({});
};

/** On a 390 phone the status filter is one row that scrolls, and a package-name title wraps only after a slash or a hyphen. */
export const PhoneKeepsTheStatusFilterOnOneRow: Story = {
  ...layoutViewport('phone390'),
  beforeEach: customStatusLabel,
  render: () => <PageListStory pages={{ kind: 'pages', items: CUSTOM_LABEL_PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByTestId('page-title-vx-package');
    const options = within(canvas.getByRole('group', { name: 'Status' })).getAllByRole('button');
    await expect(new Set(options.map((option) => Math.round(option.getBoundingClientRect().top))).size).toBe(1);
    const breaks = lineStarts(title);
    // The check only means something while the title is too long for one line.
    await expect(breaks).not.toEqual([]);
    await expect(breaks.map((index) => PACKAGE_TITLE[index - 1])).toEqual(
      breaks.map(() => expect.stringMatching(/[/-]/)),
    );
  },
};

/** A width set on the story's own viewport, beside the editor's side column. */
const shellWidth = (width: number): Story => ({
  ...inAppShell,
  parameters: {
    viewport: { options: { [`w${width}`]: { name: `${width}`, styles: { width: `${width}px`, height: '900px' } } } },
  },
  globals: { viewport: { value: `w${width}`, isRotated: false } },
});

/** The visible cells of the column headed `heading` (a hidden column keeps its cells, so the heading's index holds). */
function columnCells(container: HTMLElement, heading: string): HTMLTableCellElement[] {
  const header = within(container).getByText(heading, { selector: 'th' });
  if (!(header instanceof HTMLTableCellElement) || !header.checkVisibility()) return [];
  return [...container.querySelectorAll('tbody tr')].flatMap((row) => {
    const cell = row instanceof HTMLTableRowElement ? row.cells[header.cellIndex] : undefined;
    return cell ? [cell] : [];
  });
}

/**
 * Beside the side column at `width`, every shown column and every row action fits the list's own width with no
 * sideways scroll, a long custom status reads on one line in its column, the date on one, a long path on at most
 * `pathLines`, and the search keeps room to type.
 */
const columnsFitBesideTheSideColumn = (width: number, pathLines: number): Story => ({
  ...shellWidth(width),
  render: () => <PageListStory pages={{ kind: 'pages', items: CUSTOM_LABEL_PAGES }} />,
  beforeEach: customStatusLabel,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-package');
    await document.fonts.ready;
    const container = canvas.getByTestId('page-table-container');
    const bounds = container.getBoundingClientRect();
    await expect(container.scrollWidth, 'the table scrolls sideways').toBeLessThanOrEqual(container.clientWidth);
    const cells = [...container.querySelectorAll('th, td')].filter((cell) => cell.checkVisibility());
    await expect(
      cells
        .filter(
          (cell) => cell.scrollWidth > cell.clientWidth || cell.getBoundingClientRect().right > bounds.right + 0.5,
        )
        .map((cell) => cell.textContent),
      'cells cut off',
    ).toEqual([]);
    const actions = within(container)
      .getAllByRole('button')
      .filter((button) => /^(Preview|Copy path|More actions)/.test(button.getAttribute('aria-label') ?? ''));
    await expect(actions).not.toHaveLength(0);
    await expect(actions.filter((action) => action.getBoundingClientRect().right > bounds.right + 0.5)).toEqual([]);
    const statuses = columnCells(container, 'Status');
    const dates = columnCells(container, 'Modified');
    // Below 36rem neither column shows: the status sits under the actions, as on a phone.
    await expect(statuses.length > 0).toBe(container.clientWidth >= 36 * 16);
    await expect(
      [...statuses, ...dates].map((cell) => lineStarts(cell).length),
      'status and date lines beyond the first',
    ).toEqual([...statuses, ...dates].map(() => 0));
    const paths = within(container)
      .getAllByText(PACKAGE_PATH)
      .filter((path) => path.checkVisibility());
    await expect(paths).toHaveLength(1);
    const [path] = paths;
    if (!path) throw new Error('the path is not shown');
    await expect(lineStarts(path).length + 1, 'path lines').toBeLessThanOrEqual(pathLines);
    await expect(canvas.getByLabelText('Search pages').getBoundingClientRect().width).toBeGreaterThanOrEqual(192);
  },
});

export const ColumnsFitBesideTheSideColumn768 = columnsFitBesideTheSideColumn(768, 4);
export const ColumnsFitBesideTheSideColumn900 = columnsFitBesideTheSideColumn(900, 4);
export const ColumnsFitBesideTheSideColumn1024 = columnsFitBesideTheSideColumn(1024, 2);
export const ColumnsFitBesideTheSideColumn1280 = columnsFitBesideTheSideColumn(1280, 2);

/**
 * The load-without-a-shift check with a long custom status label, where the table has its Status column beside the side
 * column. (Narrower, a longer label wraps under the row's actions, which its placeholder cannot know.)
 */
const customLabelLoadingLandsWithoutAShift: Story = {
  ...loadingTableLandsWithoutAShift,
  render: () => <PageListStory pages={{ kind: 'pages', items: CUSTOM_LABEL_SHORT_PAGES, hold: true }} />,
  beforeEach: () => {
    const restore = customStatusLabel();
    const release = holdPages();
    return () => {
      release();
      restore();
    };
  },
};

export const CustomLabelLoadingLandsWithoutAShiftInAppShell1024: Story = {
  ...customLabelLoadingLandsWithoutAShift,
  ...shellWidth(1024),
};
export const CustomLabelLoadingLandsWithoutAShiftInAppShell1280: Story = {
  ...customLabelLoadingLandsWithoutAShift,
  ...shellWidth(1280),
};

/** Long single words, as a documentation site names its pages, beside a package name; the MDX badge narrows them most. */
const LONG_WORD_TITLES = ['Configuration Reference', 'documentation', '@conloca/content-api'];
const LONG_WORD_PAGES: ContentManifest[] = LONG_WORD_TITLES.map((title, index) => ({
  ...page(`vx-word-${index}`, title, `/docs/${index}`),
  type: 'mdx',
}));

/** Beside the side column at `width`, a title wraps only between words, or after a package name's slash or hyphen. */
const titlesWrapBetweenWords = (width: number): Story => ({
  ...shellWidth(width),
  beforeEach: customStatusLabel,
  render: () => <PageListStory pages={{ kind: 'pages', items: LONG_WORD_PAGES }} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('page-title-vx-word-0');
    await document.fonts.ready;
    const midWord = LONG_WORD_TITLES.flatMap((title, index) =>
      lineStarts(canvas.getByTestId(`page-title-vx-word-${index}`))
        .filter((start) => !/[\s/-]/.test(title[start - 1] ?? ''))
        .map((start) => `${title.slice(0, start)}|${title.slice(start)}`),
    );
    await expect(midWord, 'titles broken inside a word').toEqual([]);
  },
});

export const TitlesWrapBetweenWordsBesideTheSideColumn768 = titlesWrapBetweenWords(768);
export const TitlesWrapBetweenWordsBesideTheSideColumn900 = titlesWrapBetweenWords(900);
export const TitlesWrapBetweenWordsBesideTheSideColumn1024 = titlesWrapBetweenWords(1024);
export const TitlesWrapBetweenWordsBesideTheSideColumn1280 = titlesWrapBetweenWords(1280);
