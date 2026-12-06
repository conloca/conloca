import { getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { FakeDataAPI } from '../../../test/fake-data-api.js';
import { requiredBio, siteSettingsFields } from '../../../test/fixtures/typia/host-schemas.js';
import type { DataSchemas } from '../../data-schemas.js';
import { defineDataSchema } from '../../host-schema.js';
import { DataOverview } from './DataOverview.js';

/** Authors, a collection of many entries, and Site settings, which holds one and is not set up yet. */
const dataSchemas: DataSchemas = {
  authors: requiredBio,
  siteSettings: defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single: true }),
};

let api = new FakeDataAPI([]);

/** The overview at `/data`, with a route for each collection's page the overview links to. */
function OverviewRoute({ dataSchemas: schemas }: { dataSchemas: DataSchemas }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  // The entry panel's leave guard needs a data router.
  const [router] = useState(() =>
    createMemoryRouter(
      [
        { path: '/data', element: <DataOverview dataSchemas={schemas} /> },
        { path: '/data/:collection', element: <p>A collection's page</p> },
      ],
      { initialEntries: ['/data'] },
    ),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

/** The Data page against an in-memory content API holding two authors, Anna and Robert. */
const meta = {
  component: DataOverview,
  args: { dataSchemas },
  render: (args) => <OverviewRoute {...args} />,
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new FakeDataAPI([
      { id: 'anna', collection: 'authors', title: 'Anna', data: { name: 'Anna', email: 'anna@example.com' } },
      { id: 'robert', collection: 'authors', title: 'Robert', data: { name: 'Robert' } },
    ]);
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
} satisfies Meta<typeof DataOverview>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each collection of many entries is a table; one that holds a single entry sits in the Site-wide strip. */
export const TablesAndSiteWide: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Data' })).toBeVisible();
    const table = within(await canvas.findByRole('table', { name: 'Authors' }));
    await expect(await table.findByRole('button', { name: 'Anna' })).toBeVisible();
    await expect(table.getByRole('button', { name: 'Robert' })).toBeVisible();
    await expect(canvas.getByRole('heading', { name: 'Site-wide' })).toBeVisible();
    await expect(canvas.getByRole('link', { name: 'Set up Site settings' })).toBeVisible();
  },
};

/** A row opens its entry in the panel: the collection over the entry's title, its form, and its ID. */
export const OpensAnEntryInThePanel: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Anna' }));
    const panel = within(await within(canvasElement.ownerDocument.body).findByTestId('edit-data-dialog'));
    await expect(panel.getByRole('heading', { name: 'Anna' })).toBeVisible();
    await expect(await panel.findByLabelText(/^Name/)).toHaveValue('Anna');
    await expect(panel.getByText('ID: anna')).toBeVisible();
  },
};

/** New entry opens an empty form whose ID follows the title typed, with the next free number when it is taken. */
export const NewEntryTakesItsIdFromTheTitle: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'New entry in Authors' }));
    const sheet = await within(canvasElement.ownerDocument.body).findByTestId('edit-data-dialog');
    await expect(sheet).toHaveAccessibleName('New entry in Authors');
    const panel = within(sheet);
    await userEvent.type(await panel.findByLabelText(/^Name/), 'Robert');
    await expect(await panel.findByText(/^ID: robert-2/)).toBeVisible();
    await expect(panel.getByText('robert is taken; using robert-2')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Create' })).toBeVisible();
  },
};

/** More collections than the jump bar needs, with two entries each, so the last ones start below the fold. */
const manyCollections = ['authors', 'books', 'events', 'places', 'quotes', 'venues'];
/** Whether a click went unhandled by the page, so the browser would have followed the link. */
let leftToTheBrowser = false;

/**
 * A jump-bar link scrolls its collection into view and moves focus to its heading, also in a framed editor whose
 * `<base>` points a bare `#` link at another page's address; the page's own address stays as it was.
 */
export const JumpBarWorksUnderABase: Story = {
  args: { dataSchemas: Object.fromEntries(manyCollections.map((name) => [name, requiredBio])) },
  // The app's pages scroll inside a box no taller than the window.
  render: (args) => (
    <div data-testid="scroller" style={{ height: 480, overflow: 'auto' }}>
      <OverviewRoute {...args} />
    </div>
  ),
  beforeEach: () => {
    api = new FakeDataAPI(
      manyCollections.flatMap((collection) =>
        [1, 2].map((n) => ({
          id: `${collection}-${n}`,
          collection,
          title: `Entry ${n}`,
          data: { name: `Entry ${n}` },
        })),
      ),
    );
    setContentAPIClient(api);
    const base = document.createElement('base');
    base.href = 'https://elsewhere.example/editor/';
    document.head.prepend(base);
    // Following the link would take the test's own frame to that address; note it and stay.
    leftToTheBrowser = false;
    const stay = (event: MouseEvent) => {
      if (!event.defaultPrevented) leftToTheBrowser = true;
      event.preventDefault();
    };
    window.addEventListener('click', stay);
    return () => {
      base.remove();
      window.removeEventListener('click', stay);
    };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const scroller = canvas.getByTestId('scroller');
    const address = location.href;
    const jump = await canvas.findByRole('navigation', { name: 'Collections' });
    await canvas.findByRole('table', { name: 'Venues' });
    await userEvent.click(within(jump).getByRole('link', { name: 'Venues 2' }));
    const heading = canvas.getByRole('heading', { level: 2, name: 'Venues' });
    await expect(heading).toHaveFocus();
    await expect(scroller.scrollTop).toBeGreaterThan(0);
    const box = scroller.getBoundingClientRect();
    const top = heading.getBoundingClientRect().top;
    await expect(top).toBeGreaterThanOrEqual(box.top);
    await expect(top).toBeLessThan(box.bottom);
    await expect(leftToTheBrowser).toBe(false);
    await expect(location.href).toBe(address);
  },
};

/** Delete in a row's menu asks first, then deletes the entry and its row goes. */
export const DeleteAsksFirst: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole('button', { name: 'More actions for Robert' }));
    await userEvent.click(await page.findByRole('menuitem', { name: 'Delete' }));
    const question = await page.findByRole('dialog', { name: 'Delete data entry' });
    await expect(question).toHaveTextContent('Are you sure you want to delete this data entry?');
    await userEvent.click(within(question).getByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(canvas.queryByRole('button', { name: 'Robert' })).toBeNull());
    await expect(api.deleted).toEqual(['robert']);
  },
};
