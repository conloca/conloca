import {
  ContentAPIClient,
  type ContentEntry,
  type ContentListResult,
  contentEtag,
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
import { DataOverview } from './DataOverview.js';

/** The Data page's entry panel around a live entry: Escape closes the innermost layer only, and Delete deletes the entry as stored now. */

const STAMP = '2026-11-01T10:00:00.000Z';

/** One stored author, Anna, listed at v1; `etag` is her version as stored now. */
class AuthorsAPI extends ContentAPIClient {
  etag = 'v1';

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
        etag: this.etag,
        created: STAMP,
        modified: STAMP,
        meta: { title: 'Anna' },
        content: { data: { name: 'Anna' } },
      },
    };
  }

  override async getContent(id: string): Promise<ContentEntry> {
    const { localized, ...entry } = await this.getLocalized(id, 'en');
    return { ...entry, locales: { en: localized } };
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

function DataOverviewRoute({
  dataSchemas = { authors: requiredBio },
  path = '/data',
}: {
  dataSchemas?: DataSchemas;
  /** The address the page opens at, such as one with `?locale=`. */
  path?: string;
}) {
  const [queryClient] = useState(() => {
    storyQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return storyQueryClient;
  });
  // The live leave guard needs a data router.
  const [router] = useState(() =>
    createMemoryRouter([{ path: '/data', element: <DataOverview dataSchemas={dataSchemas} /> }], {
      initialEntries: [path],
    }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

const meta = {
  title: 'Live/DataOverview',
  component: DataOverviewRoute,
  beforeEach: () => installLive(),
} satisfies Meta<typeof DataOverviewRoute>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Opens Anna's panel from her row, once its form has loaded. */
async function openAnna(canvasElement: HTMLElement) {
  const page = within(canvasElement.ownerDocument.body);
  await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Anna' }));
  await page.findByLabelText(/^Name/);
  return page;
}

/** Deletes Anna from her panel's menu and returns the question, once Delete in it was confirmed. */
async function confirmDelete(page: ReturnType<typeof within>) {
  await userEvent.click(within(page.getByTestId('edit-data-dialog')).getByRole('button', { name: 'Entry actions' }));
  await userEvent.click(await page.findByRole('menuitem', { name: 'Delete' }));
  const confirm = await page.findByRole('dialog', { name: 'Delete data entry' });
  await userEvent.click(within(confirm).getByRole('button', { name: 'Confirm Delete' }));
  return confirm;
}

/** Escape in the entry's menu or the versions dialog closes only that; Escape in the form closes the panel. */
export const EscapeClosesTheInnermostLayer: Story = {
  play: async ({ canvasElement }) => {
    const page = await openAnna(canvasElement);

    await userEvent.click(page.getByRole('button', { name: 'Entry actions' }));
    await page.findByRole('menuitem', { name: 'Discard changes' });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('menu')).toBeNull());
    await expect(page.getByTestId('edit-data-dialog')).toBeVisible();

    await userEvent.click(page.getByRole('button', { name: 'Entry actions' }));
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

/**
 * Anna's own live edits since the list loaded moved her stored version from v1 to v2. A delete must name the version
 * as stored, or the delete is refused as if someone else had changed her.
 */
class AuthorsEditedSinceListedAPI extends AuthorsAPI {
  override etag = 'v2';
  deletes: string[] = [];

  override async deleteContent(_id: string, etag: string) {
    this.deletes.push(etag);
    return etag === contentEtag({ en: this.etag })
      ? { success: true as const }
      : { success: false as const, reason: 'stale_write' as const, currentEtag: this.etag };
  }
}

let edited = new AuthorsEditedSinceListedAPI();

/** Deleting from the panel after editing there deletes the entry as it is now, without a refusal. */
export const DeleteFromThePanelAfterOwnEdits: Story = {
  beforeEach: () => {
    edited = new AuthorsEditedSinceListedAPI();
    return installLive(edited);
  },
  play: async ({ canvasElement }) => {
    const page = await openAnna(canvasElement);
    await confirmDelete(page);
    await waitFor(() => expect(page.queryByTestId('edit-data-dialog')).toBeNull());
    await expect(edited.deletes).toEqual([contentEtag({ en: 'v2' })]);
  },
};

/** Someone changes Anna to v3 just before the first delete lands; from then on only v3 deletes her. */
class AuthorsChangedDuringDeleteAPI extends AuthorsEditedSinceListedAPI {
  override async deleteContent(id: string, etag: string) {
    if (this.deletes.length === 0) this.etag = 'v3';
    return super.deleteContent(id, etag);
  }
}

/** A delete refused as stale says so without blaming anyone or reloading, and confirming again reads again. */
export const DeleteFromThePanelRetriesAStaleRefusal: Story = {
  beforeEach: () => {
    edited = new AuthorsChangedDuringDeleteAPI();
    return installLive(edited);
  },
  play: async ({ canvasElement }) => {
    const page = await openAnna(canvasElement);
    const confirm = await confirmDelete(page);
    await expect(
      await within(confirm).findByText('This entry changed just now. Confirm Delete again to delete it as it is now.'),
    ).toBeVisible();
    await expect(confirm).not.toHaveTextContent(/someone else|reload/i);
    await userEvent.click(within(confirm).getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(page.queryByTestId('edit-data-dialog')).toBeNull());
    // The second confirm read the entry again rather than reusing the version the first one read.
    await expect(edited.deletes).toEqual([contentEtag({ en: 'v2' }), contentEtag({ en: 'v3' })]);
  },
};

let dataHeld: { promise: Promise<void>; resolve: () => void } | undefined;

/** Anna, Ben and Cy, each with her or his own name and email: a table of three rows. */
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
      locales: { en: { ...en, name: id, meta: { title: capitalized(id) } } },
    });
    return { items: ['anna', 'ben', 'cy'].map(annaAs), total: 3 };
  }

  override async getLocalized(id: string, locale: string): Promise<LocalizedEntry> {
    const entry = await super.getLocalized(id, locale);
    const name = capitalized(id);
    return {
      ...entry,
      localized: { ...entry.localized, meta: { title: name }, content: { data: { name, email: `${id}@example.com` } } },
    };
  }
}

const capitalized = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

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

/** The page's title, which stays put whatever the listing answers. */
function headerGeometry(canvasElement: HTMLElement): Geometry {
  return { heading: box(within(canvasElement).getByRole('heading', { name: 'Data', level: 1 })) };
}

/**
 * The Authors section's heading and New entry, its table's columns and first rows; the row count is unknown while it
 * loads, so the table's height is not held. `hidden`: while loading they are a placeholder hidden from assistive tech.
 */
function tableGeometry(canvasElement: HTMLElement): Geometry {
  const canvas = within(canvasElement);
  const table = canvas.getByRole('table', { name: 'Authors', hidden: true });
  return {
    ...headerGeometry(canvasElement),
    collection: box(canvas.getByRole('heading', { name: 'Authors', level: 2, hidden: true })),
    'new entry': box(canvas.getByRole('button', { name: 'New entry in Authors', hidden: true })),
    table: box(table, ['x', 'y', 'width']),
    ...Object.fromEntries([...table.querySelectorAll('th')].map((cell, index) => [`column ${index}`, box(cell)])),
    ...Object.fromEntries(
      [...table.querySelectorAll('tbody tr')].slice(0, 3).map((row, index) => [`row ${index}`, box(row)]),
    ),
  };
}

/** Holds the listing, measures the loading page, lets the listing answer, and measures again once `settled` shows. */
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
      await expect(canvas.getByRole('status')).toHaveTextContent('Loading data entries…');
      // In place, though inert and hidden from assistive tech until the list answers.
      await expect(canvas.getByRole('button', { name: 'New entry in Authors', hidden: true })).toBeVisible();
      // A web font landing between the two measurements would move text for a reason that is not the load.
      await document.fonts.ready;
      const loading = geometry(canvasElement);
      dataHeld?.resolve();
      await expect(await settled(canvas)).toBeVisible();
      await expectSameGeometry(geometry(canvasElement), loading);
    },
  };
}

/** The loading table has the final columns and row anatomy, and lands once every row's values have. */
const loadingTableLandsWithoutAShift = heldLoad(
  'three authors',
  async (canvas) => {
    // A phone shows each row's email under its name once the row's values load; a desktop, in its column.
    await waitFor(() =>
      expect(['anna', 'ben', 'cy'].map((id) => canvas.queryAllByText(`${id}@example.com`).length)).toEqual([2, 2, 2]),
    );
    return canvas.getByRole('button', { name: 'Cy' });
  },
  tableGeometry,
);

export const LoadingTableLandsWithoutAShift390: Story = {
  ...loadingTableLandsWithoutAShift,
  ...layoutViewport('phone390'),
};

export const LoadingTableLandsWithoutAShift1280: Story = {
  ...loadingTableLandsWithoutAShift,
  ...layoutViewport('desktop1280'),
};

/** A failed listing says why below a header that stays where the loading page put it. */
const loadFailedKeepsTheHeader = heldLoad(
  new Error('The data folder could not be read'),
  (canvas) => canvas.findByText("Couldn't load your data entries."),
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

/** No entries yet: the collection says so below the same header, with New entry beside it. */
const emptyHeld = heldLoad({ items: [], total: 0 }, (canvas) => canvas.findByText(/^No entries yet/), headerGeometry);
const emptyKeepsTheHeader: Story = {
  ...emptyHeld,
  play: async (context) => {
    await emptyHeld.play?.(context);
    const section = within(context.canvasElement).getByRole('region', { name: 'Authors' });
    await expect(within(section).getByText(/^No entries yet/)).toBeVisible();
    await expect(within(section).getByRole('button', { name: 'New entry in Authors' })).toBeVisible();
    await expect(within(section).queryByRole('table')).toBeNull();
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

/** Offline, the listing waits paused: it says so with Retry, not "No entries yet", and loads once back online. */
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
    const alert = await canvas.findByRole('alert');
    await expect(alert).toHaveTextContent(/offline/i);
    await expect(within(alert).getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(canvas.queryByText(/^No entries yet/)).toBeNull();
    await expect(canvas.queryByRole('status')).toBeNull();
    onlineManager.setOnline(true);
    await expect(await canvas.findByRole('button', { name: 'Cy' })).toBeVisible();
    await expect(canvas.queryByRole('alert')).toBeNull();
  },
};

/** A refresh that fails (on focus, or after a change) keeps the entries already shown, the failure above them. */
export const ErrorWithCachedDataKeepsTheList: Story = {
  beforeEach: () => installLive(new ThreeAuthorsAPI()),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: 'Anna' })).toBeVisible();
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
    await expect(await canvas.findByRole('alert')).toHaveTextContent("Couldn't load your data entries.");
    await expect(canvas.getByRole('button', { name: 'Anna' })).toBeVisible();
    await expect(canvas.getByRole('table', { name: 'Authors' })).toBeVisible();
  },
};

/** In a language the site does not have, New entry is disabled, still focusable, and says why. */
export const NewEntryDisabledSaysWhy: Story = {
  render: () => <DataOverviewRoute path="/data?locale=fr" />,
  beforeEach: () => {
    const restore = installLive(new ThreeAuthorsAPI());
    configureUI({ ...getUIConfig(), locales: { list: ['en', 'ka'], defaultLocale: 'en' } });
    return restore;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('table', { name: 'Authors' });
    const newEntry = canvas.getByRole('button', { name: 'New entry in Authors' });
    await expect(newEntry).toHaveAttribute('aria-disabled', 'true');
    await expect(newEntry).toHaveAccessibleDescription("French isn't one of your site's languages");
    newEntry.focus();
    await expect(newEntry).toHaveFocus();
  },
};
