import {
  type AssetUsage,
  ContentAPIClient,
  type ContentListResult,
  setContentAPIClient,
  type UpdateResult,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { notifyManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { box, expectSameGeometry, type Geometry, layoutViewport } from '../../../.storybook/layout-shift.js';
import { expectBusyIgnoresPresses } from '../../../.storybook/press-busy.js';
import '../../main.css';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { FragmentList } from './FragmentList.js';

const HERO: ContentListResult = {
  items: [
    {
      id: 'hero',
      type: 'mdx',
      kind: 'fragment',
      collection: 'fragments',
      locales: {
        en: {
          locale: 'en',
          name: 'hero',
          etag: 'v1',
          created: '2026-10-28T00:00:00.000Z',
          modified: '2026-10-28T00:00:00.000Z',
          meta: { title: 'Hero Fragment' },
        },
      },
    },
  ],
  total: 1,
};
const hero = HERO.items[0];
if (!hero) throw new Error('hero fixture is missing');
const heroEn = hero.locales.en;
if (!heroEn) throw new Error('hero locale fixture is missing');

/** The hero fragment again, under the id and name `id`. */
const heroAs = (id: string) => ({
  ...hero,
  id,
  locales: {
    en: {
      ...heroEn,
      name: id,
      meta: { title: `${id} Fragment` },
    },
  },
});
const GRID_FRAGMENTS: ContentListResult = {
  items: ['hero', 'cta', 'footer'].map(heroAs),
  total: 3,
};

/** One fragment, `hero`; a rename is held until the story lets it go, and every rename is counted. */
class HeldRenameAPI extends ContentAPIClient {
  renames = 0;
  settle: (result: UpdateResult) => void = () => {};

  override async getFragments() {
    return HERO;
  }

  override async updateLocalized(): Promise<UpdateResult> {
    this.renames += 1;
    const { promise, resolve } = Promise.withResolvers<UpdateResult>();
    this.settle = resolve;
    return promise;
  }
}

let api = new HeldRenameAPI();
let storyQueryClient: QueryClient | undefined;

function FragmentListStory() {
  const [queryClient] = useState(() => {
    setContentAPIClient(api);
    storyQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    return storyQueryClient;
  });
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter>
          <FragmentList />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/** The fragments list against an in-memory content API. */
const meta = {
  title: 'Pages/FragmentList',
  component: FragmentList,
  render: () => <FragmentListStory />,
  beforeEach: () => {
    api = new HeldRenameAPI();
  },
} satisfies Meta<typeof FragmentList>;

export default meta;
type Story = StoryObj<typeof meta>;

let fragmentsHeld: { promise: Promise<void>; resolve: () => void } | undefined;

/** A fragments listing that answers `answer` (or fails with it) once the story lets `fragmentsHeld` go. */
class HeldFragmentsAPI extends HeldRenameAPI {
  answer: ContentListResult | Error;

  constructor(answer: ContentListResult | Error) {
    super();
    this.answer = answer;
  }

  override async getFragments() {
    await fragmentsHeld?.promise;
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
}

/** The header's title, category filter and New fragment, which stay put whatever the listing answers. */
function headerGeometry(canvasElement: HTMLElement): Geometry {
  const canvas = within(canvasElement);
  return {
    heading: box(canvas.getByRole('heading', { name: 'Fragments' })),
    category: box(canvas.getByRole('combobox', { name: 'Category' })),
    'new fragment': box(canvas.getByRole('button', { name: 'New fragment' })),
  };
}

/** The grid and its first cards; the card count is unknown while it loads, so the grid's height is not held. */
function gridGeometry(canvasElement: HTMLElement): Geometry {
  const grid = within(canvasElement).getByTestId('fragment-grid');
  return {
    ...headerGeometry(canvasElement),
    grid: box(grid, ['x', 'y', 'width']),
    ...Object.fromEntries([...grid.children].slice(0, 3).map((card, index) => [`card ${index}`, box(card)])),
  };
}

/** Holds the listing, measures the loading list, lets the listing answer, and measures again once `settled` shows. */
function heldLoad(
  answer: ContentListResult | Error,
  settled: (canvas: ReturnType<typeof within>) => Promise<HTMLElement>,
  geometry: (canvasElement: HTMLElement) => Geometry,
): Story {
  return {
    beforeEach: () => {
      fragmentsHeld = Promise.withResolvers<void>();
      api = new HeldFragmentsAPI(answer);
      return () => {
        fragmentsHeld?.resolve();
        fragmentsHeld = undefined;
      };
    },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await expect(canvas.getByRole('status')).toHaveTextContent('Loading fragments');
      await expect(canvas.getByRole('button', { name: 'New fragment' })).toBeVisible();
      // A web font landing between the two measurements would move text for a reason that is not the load.
      await document.fonts.ready;
      const loading = geometry(canvasElement);
      fragmentsHeld?.resolve();
      await expect(await settled(canvas)).toBeVisible();
      await expectSameGeometry(geometry(canvasElement), loading);
    },
  };
}

/** The loading cards use the final grid columns and card anatomy. */
const loadingGridLandsWithoutAShift = heldLoad(
  GRID_FRAGMENTS,
  (canvas) => canvas.findByTestId('fragment-title-hero'),
  gridGeometry,
);

export const LoadingGridLandsWithoutAShift390: Story = {
  ...loadingGridLandsWithoutAShift,
  ...layoutViewport('phone390'),
};

export const LoadingGridLandsWithoutAShift1280: Story = {
  ...loadingGridLandsWithoutAShift,
  ...layoutViewport('desktop1280'),
};

/** A failed listing says why below a header that stays where the loading list put it. */
const loadFailedKeepsTheHeader = heldLoad(
  new Error('The fragments folder could not be read'),
  (canvas) => canvas.findByRole('heading', { name: 'Failed to load fragments' }),
  headerGeometry,
);

export const LoadFailedKeepsTheHeader390: Story = {
  ...loadFailedKeepsTheHeader,
  ...layoutViewport('phone390'),
};

export const LoadFailedKeepsTheHeader1280: Story = {
  ...loadFailedKeepsTheHeader,
  ...layoutViewport('desktop1280'),
};

/** No fragments yet: the empty state lands below the same header, its category filter disabled with nothing to pick. */
const emptyHeld = heldLoad(
  { items: [], total: 0 },
  (canvas) => canvas.findByTestId('no-fragments-message'),
  headerGeometry,
);
const emptyKeepsTheHeader: Story = {
  ...emptyHeld,
  play: async (context) => {
    await emptyHeld.play?.(context);
    await expect(within(context.canvasElement).getByRole('combobox', { name: 'Category' })).toBeDisabled();
  },
};

export const EmptyKeepsTheHeader390: Story = {
  ...emptyKeepsTheHeader,
  ...layoutViewport('phone390'),
};

export const EmptyKeepsTheHeader1280: Story = {
  ...emptyKeepsTheHeader,
  ...layoutViewport('desktop1280'),
};

/** While a rename saves, Rename keeps focus and ignores click, Enter and Space. */
export const RenamingIgnoresPresses: Story = {
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole('button', { name: /more actions/i }));
    await userEvent.click(await body.findByRole('menuitem', { name: 'Rename' }));
    const name = await body.findByTestId('fragment-name-input');
    await userEvent.clear(name);
    await userEvent.type(name, 'banner');
    const rename = body.getByTestId('rename-fragment-submit');
    await userEvent.click(rename);
    await expect(rename).toHaveTextContent('Renaming...');
    await expect(api.renames).toBe(1);
    await expectBusyIgnoresPresses(rename, () => api.renames);
    api.settle({ success: true, etag: 'v2' });
  },
};

/** Offline, the listing waits paused: it says so with Try again, not "No fragments yet" with a Create button. */
export const OfflineSaysSo: Story = {
  ...layoutViewport('desktop1280'),
  beforeEach: () => {
    api = new HeldFragmentsAPI(GRID_FRAGMENTS);
    const wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(false);
    return () => onlineManager.setOnline(wasOnline);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Failed to load fragments' })).toBeVisible();
    await expect(canvas.getByText(/offline/i)).toBeVisible();
    await expect(canvas.queryByTestId('no-fragments-message')).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'New fragment' })).toBeVisible();
    onlineManager.setOnline(true);
    await expect(await canvas.findByTestId('fragment-title-hero')).toBeVisible();
  },
};

/** A failed listing's Try again reads it again in place, without reloading the editor, loading until it answers. */
export const RetryReadsAgain: Story = {
  beforeEach: () => {
    api = new HeldFragmentsAPI(new Error('The fragments folder could not be read'));
    return () => {
      fragmentsHeld?.resolve();
      fragmentsHeld = undefined;
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const retry = await canvas.findByRole('button', { name: 'Try again' });
    if (api instanceof HeldFragmentsAPI) api.answer = GRID_FRAGMENTS;
    fragmentsHeld = Promise.withResolvers<void>();
    await userEvent.click(retry);
    await expect(await canvas.findByRole('status')).toHaveTextContent('Loading fragments');
    fragmentsHeld.resolve();
    await expect(await canvas.findByTestId('fragment-title-hero')).toBeVisible();
  },
};

/** A refresh that fails (on focus, or after a change) keeps the fragments already shown, not a failure screen. */
export const ErrorWithCachedDataKeepsTheList: Story = {
  beforeEach: () => {
    api = new HeldFragmentsAPI(GRID_FRAGMENTS);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByTestId('fragment-title-hero')).toBeVisible();
    if (api instanceof HeldFragmentsAPI) api.answer = new Error('The fragments folder could not be read');
    await storyQueryClient?.refetchQueries();
    // The query tells its readers on the next tick; wait for that, so the list shows the failed refresh.
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await expect(
      storyQueryClient
        ?.getQueryCache()
        .getAll()
        .map((query) => query.state.status),
    ).toContain('error');
    await expect(canvas.getByTestId('fragment-title-hero')).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Failed to load fragments' })).toBeNull();
  },
};

/** Three fragments in a row; the first has a title that wraps and a three-line description. */
const UNEVEN_FRAGMENTS: ContentListResult = {
  items: [
    {
      ...heroAs('hero'),
      locales: {
        en: {
          ...heroEn,
          meta: {
            title: 'A homepage hero fragment whose long title wraps',
            description:
              'A long description of the hero that runs well past one line in a card of this width, so it takes three lines.',
          },
        },
      },
    },
    heroAs('cta'),
    heroAs('footer'),
  ],
  total: 3,
};

/** A wrapped title keeps its 16px icon, and every card's footer sits on the bottom of equal-height cards. */
const cardsLineUp: Story = {
  beforeEach: () => {
    api = new HeldFragmentsAPI(UNEVEN_FRAGMENTS);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('fragment-title-hero');
    const cards = [...canvas.getByTestId('fragment-grid').children];
    const icons = cards.map((card) => {
      const icon = card.querySelector('svg')?.getBoundingClientRect();
      return `${icon?.width}x${icon?.height}`;
    });
    await expect(icons).toEqual(cards.map(() => '16x16'));
    // Cards on one row: each footer's bottom stands the same distance above its card's bottom.
    const gaps = cards.map((card) => {
      const footer = card.querySelector('[data-testid="locale-indicator"]')?.parentElement?.parentElement;
      return card.getBoundingClientRect().bottom - (footer?.getBoundingClientRect().bottom ?? Number.NaN);
    });
    await waitFor(() => expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(2));
  },
};

export const CardsLineUp390: Story = { ...cardsLineUp, ...layoutViewport('phone390') };

export const CardsLineUp1280: Story = { ...cardsLineUp, ...layoutViewport('desktop1280') };

/** 30 pages place the fragment, one under a long path. */
const USING_PAGES: AssetUsage[] = Array.from({ length: 30 }, (_, index) => ({
  page: index === 0 ? `/${'getting-started-'.repeat(8)}guide (en)` : `/page-${index} (en)`,
  field: 'content.puckData.content[0].props.fragmentId',
}));

class UsedFragmentAPI extends HeldRenameAPI {
  deletes = 0;

  override async getFragmentUsage(): Promise<AssetUsage[]> {
    return USING_PAGES;
  }

  override async deleteContent() {
    this.deletes += 1;
    return { success: true };
  }
}

/**
 * Deleting a used fragment by keyboard alone: the dialog is a named modal that lists every page, scrolls that list
 * inside itself so both buttons stay in view, and takes Enter on Confirm Delete.
 */
const deleteListsThePages: Story = {
  beforeEach: () => {
    api = new UsedFragmentAPI();
  },
  play: async ({ canvasElement }) => {
    const { ownerDocument } = canvasElement;
    const body = within(ownerDocument.body);
    (await body.findByRole('button', { name: /more actions/i })).focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(body.getByRole('menuitem', { name: 'Properties' })).toHaveFocus());
    await userEvent.keyboard('{ArrowUp}');
    await waitFor(() => expect(body.getByRole('menuitem', { name: 'Delete' })).toHaveFocus());
    await userEvent.keyboard('{Enter}');

    const element = await body.findByRole('dialog', { name: 'Delete Fragment' });
    const dialog = within(element);
    await waitFor(() => expect(dialog.getAllByRole('listitem')).toHaveLength(30));
    await expect(dialog.getByRole('status')).toHaveTextContent(
      'These pages use this fragment. Its text will disappear from them.',
    );
    const confirm = dialog.getByRole('button', { name: 'Confirm Delete' });
    const view = ownerDocument.defaultView;
    if (!view) throw new Error('the story has no window');
    const inView = [dialog.getByRole('button', { name: 'Cancel' }), confirm].map((button) => {
      const { top, bottom, left, right } = button.getBoundingClientRect();
      return top >= 0 && left >= 0 && bottom <= view.innerHeight && right <= view.innerWidth;
    });
    await expect(inView).toEqual([true, true]);
    const cutOff = [element, ...element.querySelectorAll('*')].filter(
      ({ scrollWidth, clientWidth }) => clientWidth > 1 && scrollWidth > clientWidth + 1,
    );
    await expect(cutOff).toEqual([]);

    for (let presses = 0; ownerDocument.activeElement !== confirm && presses < 8; presses += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one key press after another, as a person does.
      await userEvent.tab();
    }
    await expect(confirm).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await expect(api instanceof UsedFragmentAPI && api.deletes).toBe(1);
  },
};

export const DeleteListsThePages390: Story = { ...deleteListsThePages, ...layoutViewport('phone390') };

export const DeleteListsThePages1280: Story = { ...deleteListsThePages, ...layoutViewport('desktop1280') };
