import {
  ContentAPIClient,
  type ContentListResult,
  getContentAPIClient,
  type LocalizedEntry,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { notifyManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, spyOn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { box, expectSameGeometry, type Geometry, layoutViewport } from '../../../.storybook/layout-shift.js';
import { createFakeDocChannel } from '../../../test/fake-doc-channel.js';
import { requiredBio } from '../../../test/fixtures/typia/host-schemas.js';
import type { DataSchemas } from '../../data-schemas.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { DataList } from './DataList.js';

/** The data list's edit dialog around a live entry: Escape closes the innermost layer only. */

const STAMP = '2026-11-01T10:00:00.000Z';

/** One stored author, Anna. */
class AuthorsAPI extends ContentAPIClient {
  override async getDataCollections(): Promise<string[]> {
    return ['authors'];
  }

  override async getData(): Promise<ContentListResult> {
    const en = { locale: 'en', name: 'anna', etag: 'v1', created: STAMP, modified: STAMP, meta: { title: 'Anna' } };
    return {
      items: [{ id: 'anna', type: 'json', kind: 'data', collection: 'authors', locales: { en } }],
      total: 1,
    };
  }

  override async getLocalized(id: string, locale: string): Promise<LocalizedEntry> {
    return {
      id,
      type: 'json',
      kind: 'data',
      site: 'default',
      collection: 'authors',
      localized: {
        locale,
        etag: 'v1',
        created: STAMP,
        modified: STAMP,
        meta: { title: 'Anna' },
        content: { data: { name: 'Anna' } },
      },
    };
  }
}

function installLive(api: ContentAPIClient = new AuthorsAPI()) {
  const previousApi = getContentAPIClient();
  const previousUi = getUIConfig();
  setContentAPIClient(api);
  configureUI({
    ...previousUi,
    docChannel: createFakeDocChannel({ data: { name: 'Anna' } }).channel,
    siteId: 'web',
    draftTools: {
      listConflicts: async () => [],
      resolveConflict: async () => ({ ok: true }),
      discardPage: async () => ({ ok: true }),
      listVersions: async () => [],
      restoreVersion: async () => ({ ok: true, kept: [] }),
      listPageNotes: async () => [],
    },
  });
  return () => {
    setContentAPIClient(previousApi);
    configureUI(previousUi);
  };
}

let storyQueryClient: QueryClient | undefined;

function DataListRoute({ dataSchemas = { authors: requiredBio } }: { dataSchemas?: DataSchemas }) {
  const [queryClient] = useState(() => {
    storyQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return storyQueryClient;
  });
  // The live leave guard needs a data router.
  const [router] = useState(() => createMemoryRouter([{ path: '/', element: <DataList dataSchemas={dataSchemas} /> }]));
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Live/DataList',
  component: DataListRoute,
  beforeEach: () => installLive(),
} satisfies Meta<typeof DataListRoute>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Escape in the draft menu or the versions dialog closes only that; Escape in the form closes the edit dialog. */
export const EscapeClosesTheInnermostLayer: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByTestId('data-title-anna'));
    await userEvent.click(canvas.getByTitle('Edit data'));
    await page.findByLabelText(/^Name/);

    await userEvent.click(page.getByRole('button', { name: 'Page draft' }));
    await page.findByRole('menuitem', { name: 'Discard changes' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
    await expect(page.getByTestId('edit-data-dialog')).toBeVisible();

    await userEvent.click(page.getByRole('button', { name: 'Page draft' }));
    await userEvent.click(await page.findByRole('menuitem', { name: 'Recent versions' }));
    await page.findByRole('dialog', { name: /versions/i });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog', { name: /versions/i })).toBeNull());
    await expect(page.getByTestId('edit-data-dialog')).toBeVisible();

    await userEvent.click(page.getByLabelText(/^Name/));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByTestId('edit-data-dialog')).toBeNull());
  },
};

/** Anna, stored in English and German. */
class AuthorsInTwoLocalesAPI extends AuthorsAPI {
  override async getData(): Promise<ContentListResult> {
    const de = { locale: 'de', name: 'anna', etag: 'v1', created: STAMP, modified: STAMP, meta: { title: 'Anna' } };
    const result = await super.getData();
    for (const item of result.items) item.locales.de = de;
    return result;
  }
}

/** Enter on the locale trigger opens its list; Escape in the list closes the list, not the edit dialog. */
export const LocaleListOpensByKeyboardAndEscapeClosesOnlyIt: Story = {
  beforeEach: () => {
    const previousApi = getContentAPIClient();
    const previousUi = getUIConfig();
    setContentAPIClient(new AuthorsInTwoLocalesAPI());
    configureUI({ ...previousUi, locales: { list: ['en', 'de'], defaultLocale: 'en' } });
    return () => {
      setContentAPIClient(previousApi);
      configureUI(previousUi);
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByTestId('data-title-anna'));
    await userEvent.click(canvas.getByTitle('Edit data'));
    await page.findByLabelText(/^Name/);

    page.getByRole('combobox', { name: 'Locale' }).focus();
    await userEvent.keyboard('{Enter}');
    const list = await page.findByRole('listbox');
    await waitFor(() => expect(within(list).getByRole('option', { name: 'en' })).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    // Base UI keeps a Select's items mounted (hidden) once its trigger has had focus; closed means no visible list.
    await waitFor(() => expect(page.queryByRole('listbox')).toBeNull());
    await expect(page.getByTestId('edit-data-dialog')).toBeVisible();
  },
};

/**
 * Anna's own live edits since the list loaded moved her stored version from v1 to v2. A delete must name the version
 * as stored, or the delete is refused as if someone else had changed her.
 */
class AuthorsEditedSinceListedAPI extends AuthorsAPI {
  deletes: string[] = [];

  override async getLocalized(id: string, locale: string): Promise<LocalizedEntry> {
    const entry = await super.getLocalized(id, locale);
    return { ...entry, localized: { ...entry.localized, etag: 'v2' } };
  }

  override async deleteContent(_id: string, etag: string) {
    this.deletes.push(etag);
    return etag === 'v2'
      ? { success: true as const }
      : { success: false as const, reason: 'stale_write' as const, currentEtag: 'v2' };
  }
}

let edited = new AuthorsEditedSinceListedAPI();

/** Deleting from inside the editor after editing there deletes the entry as it is now, without a refusal. */
export const DeleteFromTheEditorAfterOwnEdits: Story = {
  beforeEach: () => {
    edited = new AuthorsEditedSinceListedAPI();
    return installLive(edited);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByTestId('data-title-anna'));
    await userEvent.click(canvas.getByTitle('Edit data'));
    await page.findByLabelText(/^Name/);
    await userEvent.click(within(page.getByTestId('edit-data-dialog')).getByRole('button', { name: 'Delete' }));
    const confirm = await page.findByRole('dialog', { name: 'Delete data entry' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(page.queryByTestId('edit-data-dialog')).toBeNull());
    await expect(edited.deletes).toEqual(['v2']);
  },
};

/** Someone changes Anna to v3 between the read and the first delete; from then on only v3 deletes her. */
class AuthorsChangedDuringDeleteAPI extends AuthorsEditedSinceListedAPI {
  override async getLocalized(id: string, locale: string): Promise<LocalizedEntry> {
    const entry = await super.getLocalized(id, locale);
    return this.deletes.length === 0 ? entry : { ...entry, localized: { ...entry.localized, etag: 'v3' } };
  }

  override async deleteContent(_id: string, etag: string) {
    this.deletes.push(etag);
    return this.deletes.length > 1 && etag === 'v3'
      ? { success: true as const }
      : { success: false as const, reason: 'stale_write' as const, currentEtag: 'v3' };
  }
}

/** A delete refused as stale says so without blaming anyone or reloading, and confirming again reads again. */
export const DeleteFromTheEditorRetriesAStaleRefusal: Story = {
  beforeEach: () => {
    edited = new AuthorsChangedDuringDeleteAPI();
    return installLive(edited);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByTestId('data-title-anna'));
    await userEvent.click(canvas.getByTitle('Edit data'));
    await page.findByLabelText(/^Name/);
    await userEvent.click(within(page.getByTestId('edit-data-dialog')).getByRole('button', { name: 'Delete' }));
    const confirm = await page.findByRole('dialog', { name: 'Delete data entry' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Confirm Delete' }));
    await expect(
      await within(confirm).findByText('This entry changed just now. Confirm Delete again to delete it as it is now.'),
    ).toBeVisible();
    await expect(confirm).not.toHaveTextContent(/someone else|reload/i);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(page.queryByTestId('edit-data-dialog')).toBeNull());
    // The second confirm read the entry again rather than reusing the version the first one read.
    await expect(edited.deletes).toEqual(['v2', 'v3']);
  },
};

let dataHeld: { promise: Promise<void>; resolve: () => void } | undefined;

/** Anna, Ben and Cy: enough entries to fill a desktop row of the grid. */
class ThreeAuthorsAPI extends AuthorsAPI {
  override async getData(): Promise<ContentListResult> {
    const { items } = await super.getData();
    const anna = items[0];
    if (!anna) throw new Error('Anna fixture is missing');
    const en = anna.locales.en;
    if (!en) throw new Error('Anna locale fixture is missing');
    const annaAs = (id: string) => ({
      ...anna,
      id,
      locales: { en: { ...en, name: id, meta: { title: id.charAt(0).toUpperCase() + id.slice(1) } } },
    });
    return { items: ['anna', 'ben', 'cy'].map(annaAs), total: 3 };
  }
}

/** A data listing that answers `answer` (or fails with it) once the story lets `dataHeld` go. */
class HeldDataAPI extends ThreeAuthorsAPI {
  readonly answer: 'three authors' | ContentListResult | Error;

  constructor(answer: 'three authors' | ContentListResult | Error) {
    super();
    this.answer = answer;
  }

  override async getData(): Promise<ContentListResult> {
    await dataHeld?.promise;
    if (this.answer instanceof Error) throw this.answer;
    return this.answer === 'three authors' ? super.getData() : this.answer;
  }
}

/** The header's title, collection filter and New entry, which stay put whatever the listing answers. */
function headerGeometry(canvasElement: HTMLElement): Geometry {
  const canvas = within(canvasElement);
  return {
    heading: box(canvas.getByRole('heading', { name: 'Data' })),
    collection: box(canvas.getByRole('combobox', { name: 'Collection' })),
    'new entry': box(canvas.getByRole('button', { name: 'New entry' })),
  };
}

/** The grid and its first cards; the card count is unknown while it loads, so the grid's height is not held. */
function gridGeometry(canvasElement: HTMLElement): Geometry {
  const grid = within(canvasElement).getByTestId('data-grid');
  return {
    ...headerGeometry(canvasElement),
    grid: box(grid, ['x', 'y', 'width']),
    ...Object.fromEntries([...grid.children].slice(0, 3).map((card, index) => [`card ${index}`, box(card)])),
  };
}

/** Holds the listing, measures the loading list, lets the listing answer, and measures again once `settled` shows. */
function heldLoad(
  answer: 'three authors' | ContentListResult | Error,
  settled: (canvas: ReturnType<typeof within>) => Promise<HTMLElement>,
  geometry: (canvasElement: HTMLElement) => Geometry,
): Story {
  return {
    beforeEach: () => {
      dataHeld = Promise.withResolvers<void>();
      const restore = installLive(new HeldDataAPI(answer));
      return () => {
        dataHeld?.resolve();
        dataHeld = undefined;
        restore();
      };
    },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await expect(canvas.getByRole('status')).toHaveTextContent('Loading data');
      await expect(canvas.getByRole('button', { name: 'New entry' })).toBeVisible();
      // A web font landing between the two measurements would move text for a reason that is not the load.
      await document.fonts.ready;
      const loading = geometry(canvasElement);
      dataHeld?.resolve();
      await expect(await settled(canvas)).toBeVisible();
      await expectSameGeometry(geometry(canvasElement), loading);
    },
  };
}

/** The loading cards use the final grid columns and card anatomy. */
const loadingGridLandsWithoutAShift = heldLoad(
  'three authors',
  (canvas) => canvas.findByTestId('data-title-anna'),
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
  new Error('The data folder could not be read'),
  (canvas) => canvas.findByRole('heading', { name: 'Failed to load data entries' }),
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

/** No entries yet: the empty state lands below the same header, its one collection leaving nothing to filter by. */
const emptyHeld = heldLoad({ items: [], total: 0 }, (canvas) => canvas.findByTestId('no-data-message'), headerGeometry);
const emptyKeepsTheHeader: Story = {
  ...emptyHeld,
  play: async (context) => {
    await emptyHeld.play?.(context);
    await expect(within(context.canvasElement).getByRole('combobox', { name: 'Collection' })).toBeDisabled();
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

/** Offline, the listing waits paused: it says so with Try again, not "No data entries yet". */
export const OfflineSaysSo: Story = {
  ...layoutViewport('desktop1280'),
  beforeEach: () => {
    const restore = installLive(new ThreeAuthorsAPI());
    const wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(false);
    return () => {
      onlineManager.setOnline(wasOnline);
      restore();
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Failed to load data entries' })).toBeVisible();
    await expect(canvas.getByText(/offline/i)).toBeVisible();
    await expect(canvas.queryByTestId('no-data-message')).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Try again' })).toBeVisible();
    onlineManager.setOnline(true);
    await expect(await canvas.findByTestId('data-title-anna')).toBeVisible();
  },
};

/** A refresh that fails (on focus, or after a change) keeps the entries already shown, not a failure screen. */
export const ErrorWithCachedDataKeepsTheList: Story = {
  beforeEach: () => installLive(new ThreeAuthorsAPI()),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByTestId('data-title-anna')).toBeVisible();
    spyOn(getContentAPIClient(), 'getData').mockRejectedValue(new Error('The data folder could not be read'));
    await storyQueryClient?.refetchQueries();
    // The query tells its readers on the next tick; wait for that, so the list shows the failed refresh.
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await expect(
      storyQueryClient
        ?.getQueryCache()
        .getAll()
        .map((query) => query.state.status),
    ).toContain('error');
    await expect(canvas.getByTestId('data-title-anna')).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: 'Failed to load data entries' })).toBeNull();
  },
};

/** No collections, no entries. */
class NoCollectionsAPI extends AuthorsAPI {
  override async getDataCollections(): Promise<string[]> {
    return [];
  }

  override async getData(): Promise<ContentListResult> {
    return { items: [], total: 0 };
  }
}

/** With no collection to put an entry in, New entry is disabled, still focusable, and says why. */
export const NewEntryDisabledSaysWhy: Story = {
  render: () => <DataListRoute dataSchemas={{}} />,
  beforeEach: () => installLive(new NoCollectionsAPI()),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('no-data-message');
    const newEntry = canvas.getByRole('button', { name: 'New entry' });
    await expect(newEntry).toHaveAttribute('aria-disabled', 'true');
    await expect(newEntry).toHaveAccessibleDescription(/Create a data collection folder first/);
    newEntry.focus();
    await expect(newEntry).toHaveFocus();
  },
};

/** Three entries in a row; Anna's title wraps and only she has a description. */
class UnevenAuthorsAPI extends ThreeAuthorsAPI {
  override async getData(): Promise<ContentListResult> {
    const result = await super.getData();
    const en = result.items[0]?.locales.en;
    if (!en) throw new Error('Anna locale fixture is missing');
    en.meta = {
      title: 'Anna Example, the author whose long name wraps onto a second line',
      description: 'Writes the long reads.',
    };
    return result;
  }
}

/** A wrapped title keeps its 16px icon, and every card's footer sits on the bottom of equal-height cards. */
const cardsLineUp: Story = {
  beforeEach: () => installLive(new UnevenAuthorsAPI()),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByTestId('data-title-anna');
    const cards = [...canvas.getByTestId('data-grid').children];
    const icons = cards.map((card) => {
      const icon = card.querySelector('svg')?.getBoundingClientRect();
      return `${icon?.width}x${icon?.height}`;
    });
    await expect(icons).toEqual(cards.map(() => '16x16'));
    const gaps = cards.map((card) => {
      const footer = card.querySelector('[data-testid="locale-indicator"]')?.parentElement?.parentElement;
      return card.getBoundingClientRect().bottom - (footer?.getBoundingClientRect().bottom ?? Number.NaN);
    });
    await expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(2);
  },
};

export const CardsLineUp390: Story = { ...cardsLineUp, ...layoutViewport('phone390') };

export const CardsLineUp1280: Story = { ...cardsLineUp, ...layoutViewport('desktop1280') };
