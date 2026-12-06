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
import { DataCollectionPage } from './DataCollectionPage.js';

/** Authors, a collection of many entries, and Site settings, which holds one and is not set up yet. */
const dataSchemas: DataSchemas = {
  authors: requiredBio,
  siteSettings: defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single: true }),
};

/** A collection's page opened at `path`; the overview it links back to is a stand-in. */
function CollectionRoute({ dataSchemas: schemas, path }: { dataSchemas: DataSchemas; path: string }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  // The form's leave guard needs a data router.
  const [router] = useState(() =>
    createMemoryRouter(
      [
        { path: '/data', element: <p>The Data page</p> },
        { path: '/data/:collection', element: <DataCollectionPage dataSchemas={schemas} /> },
      ],
      { initialEntries: [path] },
    ),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

/** One collection's page against an in-memory content API holding three authors, listed out of name order. */
const meta = {
  component: DataCollectionPage,
  args: { dataSchemas },
  render: (args) => <CollectionRoute {...args} path="/data/authors" />,
  beforeEach: () => {
    const previous = getContentAPIClient();
    setContentAPIClient(
      new FakeDataAPI([
        { id: 'robert', collection: 'authors', title: 'Robert', data: { name: 'Robert' } },
        { id: 'anna', collection: 'authors', title: 'Anna', data: { name: 'Anna' } },
        { id: 'bea', collection: 'authors', title: 'Bea', data: { name: 'Bea' } },
      ]),
    );
    return () => setContentAPIClient(previous);
  },
} satisfies Meta<typeof DataCollectionPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every entry is a row, A to Z by name; the search keeps the rows whose name or ID it finds. */
export const SearchesItsEntries: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Authors' })).toBeVisible();
    const table = within(await canvas.findByRole('table', { name: 'Authors' }));
    await expect(await table.findByRole('button', { name: 'Robert' })).toBeVisible();
    const names = table
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('button')[0]?.textContent);
    await expect(names).toEqual(['Anna', 'Bea', 'Robert']);
    await expect(canvas.getByText("The order on your site is set by the site's code.")).toBeVisible();
    await userEvent.type(canvas.getByLabelText('Search Authors'), 'rob');
    await waitFor(() => expect(table.getAllByRole('row')).toHaveLength(2));
    await expect(table.getByRole('button', { name: 'Robert' })).toBeVisible();
  },
};

/** A collection that holds one entry, with none yet, offers Set up instead of a table. */
export const SingleEntryNotSetUp: Story = {
  render: (args) => <CollectionRoute {...args} path="/data/siteSettings" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Site settings' })).toBeVisible();
    await expect(await canvas.findByText('Not set up yet')).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Set up' })).toBeVisible();
    await expect(canvas.queryByRole('table')).toBeNull();
  },
};
