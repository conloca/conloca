import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, fn, userEvent, within } from 'storybook/test';
import '../../main.css';
import { requiredBio } from '../../../test/fixtures/typia/host-schemas.js';
import { DataTable } from './DataTable.js';
import type { DataRow } from './data-page-model.js';
import type { RowValues } from './use-row-values.js';

const STAMP = '2026-11-01T10:00:00.000Z';

/** A row of the authors collection, stored in English under `title`, the stored title its list knows it by. */
const author = (id: string, title: string): DataRow => ({
  id,
  collection: 'authors',
  name: id,
  locales: { en: { name: id, title, modified: STAMP } },
});

/** What the table needs around it: a query client for Retry, and the Data page's address. */
function TableProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/data/authors']}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

/** The authors collection's table, its rows already read, against no content API. */
const meta = {
  component: DataTable,
  args: {
    label: 'Authors',
    // Stored titles from before the name changed, so a row named by its title field shows it is.
    rows: [author('anna', 'Ann'), author('robert', 'Bob')],
    schema: requiredBio,
    values: new Map<string, RowValues>([
      ['anna', { name: 'Anna', email: 'anna@example.com' }],
      ['robert', { name: 'Robert' }],
    ]),
    pageLocale: 'en',
    defaultLocale: 'en',
    onOpen: fn(),
    onDelete: fn(),
  },
  decorators: [
    (Story) => (
      <TableProviders>
        <Story />
      </TableProviders>
    ),
  ],
} satisfies Meta<typeof DataTable>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each row is named by its title field's value; its name opens it, and its menu offers Delete. */
export const NamedByTheTitleField: Story = {
  play: async ({ canvasElement, args }) => {
    const table = within(within(canvasElement).getByRole('table', { name: 'Authors' }));
    await expect(table.getByRole('columnheader', { name: 'Name' })).toBeVisible();
    await userEvent.click(table.getByRole('button', { name: 'Anna' }));
    await expect(args.onOpen).toHaveBeenCalledWith('anna');
    await userEvent.click(table.getByRole('button', { name: 'More actions for Robert' }));
    await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole('menuitem', { name: 'Delete' }));
    await expect(args.onDelete).toHaveBeenCalledWith(author('robert', 'Bob'), 'Robert');
    await expect(table.queryByRole('button', { name: 'Ann' })).toBeNull();
  },
};

/** A row still being read is named by its stored title; one whose read failed offers Retry. */
export const StillReadingOrFailed: Story = {
  args: {
    values: new Map<string, RowValues>([
      ['anna', 'loading'],
      ['robert', 'error'],
    ]),
  },
  play: async ({ canvasElement }) => {
    const table = within(within(canvasElement).getByRole('table', { name: 'Authors' }));
    await expect(table.getByRole('button', { name: 'Ann' })).toBeVisible();
    await expect(table.getByText(/Couldn't load this entry/)).toBeVisible();
    await expect(table.getByRole('button', { name: 'Retry loading Bob' })).toBeVisible();
  },
};
