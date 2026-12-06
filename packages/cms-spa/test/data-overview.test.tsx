/// <reference lib="dom" />
/**
 * The Data overview at `/data`: one table per collection in the order the site's code declares them, the five most
 * recently edited entries of each, single-entry collections in a Site-wide strip, and errors that stay inline.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataOverview } from '../src/components/data/DataOverview.js';
import { DataTable } from '../src/components/data/DataTable.js';
import type { DataSchemas } from '../src/data-schemas.js';
import { defineDataSchema, type HostSchema } from '../src/host-schema.js';
import { configureUI } from '../src/ui-config.js';
import {
  authorImageFields,
  bioFields,
  requiredBio,
  siteSettingsFields,
  teamMemberFields,
  testimonialFields,
} from './fixtures/typia/host-schemas.js';
import { clearAPIErrors, mockAPIError, renderWithProviders, setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  clearAPIErrors();
  testApi?.clear();
  configureUI({ readOnly: undefined });
});

/** Writes a data entry in English; returns its id. */
async function seed(collection: string, name: string, data: JsonObject = {}, title = name) {
  const created = await testApi.createContent({
    kind: 'data',
    collection,
    type: 'json',
    name,
    meta: { title },
    locales: { en: { meta: { title }, content: { data } } },
  });
  if (!created.success || !created.id) throw new Error(`${name} was not created`);
  return created.id;
}

/** The overview at `path`; returns the router, to read where a click led, and the query client. */
function openOverview(dataSchemas: DataSchemas, path = '/data') {
  const router = createMemoryRouter(
    [
      { path: '/data', element: <DataOverview dataSchemas={dataSchemas} /> },
      { path: '/data/:collection', element: <p>collection page</p> },
    ],
    { initialEntries: [path] },
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

const settings = (single = true) => defineDataSchema({ ...siteSettingsFields, label: 'Site settings', single });

describe('the Data overview', () => {
  test('shows each collection in the order the site declares it, folders it does not describe last', async () => {
    await seed('notes', 'first-note');
    openOverview({ testimonials: testimonialFields, authors: bioFields });

    await screen.findByRole('heading', { level: 2, name: 'Notes' });
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toEqual(['Testimonials', 'Authors', 'Notes']);
  });

  test('shows the five most recently edited entries and links to the rest', async () => {
    await Promise.all(Array.from({ length: 7 }, (_, index) => seed('authors', `author-${index}`)));
    openOverview({ authors: bioFields });

    const table = await screen.findByRole('table', { name: 'Authors' });
    expect(within(table).getAllByRole('row')).toHaveLength(6); // the header row and five entries
    expect(screen.getByText('5 most recently edited ·', { exact: false }).textContent).toBe(
      '5 most recently edited · View all 7 authors →',
    );
    expect(screen.getByRole('link', { name: 'View all 7 authors →' }).getAttribute('href')).toBe('/data/authors');
  });

  test('has no View all when every entry is shown', async () => {
    await Promise.all(Array.from({ length: 3 }, (_, index) => seed('authors', `author-${index}`)));
    openOverview({ authors: bioFields });

    await screen.findByRole('table', { name: 'Authors' });
    expect(screen.queryByRole('link', { name: /^View all/ })).toBeNull();
  });

  test("lists a collection's entries newest first", async () => {
    await seed('authors', 'first', {}, 'First');
    await Bun.sleep(5);
    await seed('authors', 'second', {}, 'Second');
    await Bun.sleep(5);
    await seed('authors', 'third', {}, 'Third');
    openOverview({ authors: bioFields });

    const table = await screen.findByRole('table', { name: 'Authors' });
    const names = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('button')[0]?.textContent);
    expect(names).toEqual(['Third', 'Second', 'First']);
  });

  test('says an empty collection has no entries and opens a new one in it', async () => {
    const { router } = openOverview({ authors: bioFields });

    await screen.findByText('No entries yet ·', { exact: false });
    fireEvent.click(screen.getByRole('button', { name: 'New entry in Authors' }));

    expect(router.state.location.search).toBe('?new=authors');
  });

  test('lists the names of a folder the site does not describe, read-only', async () => {
    await seed('notes', 'first-note', {}, 'First note');
    openOverview({ authors: bioFields });

    const table = await screen.findByRole('table', { name: 'Notes' });
    expect(within(table).getByRole('button', { name: 'First note' })).toBeTruthy();
    expect(
      screen.getByText("The site's code needs to describe this collection before it can be edited here."),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New entry in Notes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions for First note' })).toBeNull();
  });

  test('shows the outdated-schema notice for one collection and the others as usual', async () => {
    // A site bundle built before the generated contract: the editor gets it at runtime, unchecked by the types.
    const outdated: HostSchema = { validate: bioFields.validate, metadata: JSON.parse('{"version":"3.0"}') };
    await seed('authors', 'anna', { name: 'Anna' });
    await seed('legacy', 'old-entry', {}, 'Old entry');
    openOverview({ legacy: outdated, authors: requiredBio });

    expect(await screen.findByTestId('schema-form-outdated-schema')).toBeTruthy();
    expect(
      within(screen.getByRole('table', { name: 'Legacy' })).getByRole('button', { name: 'Old entry' }),
    ).toBeTruthy();
    expect(
      await within(screen.getByRole('table', { name: 'Authors' })).findByRole('button', { name: 'Anna' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New entry in Legacy' })).toBeNull();
  });

  test('shows the outdated-schema notice for a declared value that is no schema at all', async () => {
    // A stale site bundle can export `null` where the types promise a schema.
    const shipped: HostSchema = JSON.parse('null');
    await seed('authors', 'anna', {}, 'Anna');
    openOverview({ broken: shipped, authors: bioFields });

    expect(await screen.findByTestId('schema-form-outdated-schema')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Broken' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Anna' })).toBeTruthy();
  });

  test('has a jump bar only with more than four collections', async () => {
    const four = { a: bioFields, b: bioFields, c: bioFields, d: bioFields };
    openOverview(four);
    await screen.findByRole('heading', { level: 2, name: 'D' });
    expect(screen.queryByRole('navigation', { name: 'Collections' })).toBeNull();
    cleanup();

    await seed('e', 'only');
    openOverview({ ...four, e: bioFields, settings: settings() });
    const jump = await screen.findByRole('navigation', { name: 'Collections' });
    // In page order: the Site-wide strip first, then the tables.
    expect(
      within(jump)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Site settings 0', 'A 0', 'B 0', 'C 0', 'D 0', 'E 1']);
    expect(within(jump).getByRole('link', { name: 'E 1' }).getAttribute('href')).toBe('#data-collection-e');
  });

  test('shows a single-entry collection in the Site-wide strip, not as a table', async () => {
    await seed('settings', 'settings', { siteName: 'Acme' });
    openOverview({ settings: settings(), authors: bioFields });

    const strip = await screen.findByRole('region', { name: 'Site-wide' });
    expect(strip.textContent).toContain('Used on every page');
    expect(within(strip).getByRole('link', { name: 'Site settings' }).getAttribute('href')).toBe('/data/settings');
    expect(screen.queryByRole('table', { name: 'Site settings' })).toBeNull();
  });

  test('offers Set up for a single-entry collection with no entry, which opens its Set up form', async () => {
    const { router } = openOverview({ settings: settings() });

    const strip = await screen.findByRole('region', { name: 'Site-wide' });
    expect(strip.textContent).toContain('Not set up yet');
    fireEvent.click(within(strip).getByRole('link', { name: 'Set up Site settings' }));

    await screen.findByText('collection page');
    expect(router.state.location.pathname + router.state.location.search).toBe('/data/settings?new=settings');
  });

  test('shows a single-entry collection with two entries as a table with a warning', async () => {
    await seed('settings', 'one');
    await seed('settings', 'two');
    openOverview({ settings: settings() });

    expect(await screen.findByRole('table', { name: 'Site settings' })).toBeTruthy();
    expect(
      screen.getByText(
        "This collection should hold one entry. Your site can't build until only one is left — delete the extra ones.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Site-wide' })).toBeNull();
  });

  test('offers no New entry, Set up or Delete to a read-only editor', async () => {
    configureUI({ readOnly: { reason: 'Billing' } });
    await seed('authors', 'anna', {}, 'Anna');
    openOverview({ authors: bioFields, faq: bioFields, settings: settings() });

    await screen.findByRole('button', { name: 'Anna' });
    expect(screen.getByText('No entries yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^New entry/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Set up/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More actions/ })).toBeNull();
  });

  test('shows a failed list inline with Retry, without reloading the page', async () => {
    const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
    await seed('authors', 'anna', {}, 'Anna');
    mockAPIError('/data', 500, 'FETCH_ERROR', 'Server error');
    openOverview({ authors: bioFields });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Couldn't load your data entries.");
    expect(alert.textContent).not.toContain('Server error');
    clearAPIErrors();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('button', { name: 'Anna' })).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    reload.mockRestore();
  });

  test('keeps the tables when a reload fails and shows the error above them', async () => {
    await seed('authors', 'anna', {}, 'Anna');
    const { queryClient } = openOverview({ authors: bioFields });
    await screen.findByRole('button', { name: 'Anna' });

    mockAPIError('/data', 500, 'FETCH_ERROR', 'Server error');
    await act(() => queryClient.refetchQueries());

    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load your data entries.");
    expect(screen.getByRole('button', { name: 'Anna' })).toBeTruthy();
  });

  test('shows a row whose values failed to load with its own Retry', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna', email: 'anna@example.com' });
    mockAPIError(`/content/${id}/en`, 500, 'FETCH_ERROR', 'Server error');
    openOverview({ authors: requiredBio });

    const table = await screen.findByRole('table', { name: 'Authors' });
    expect(await within(table).findByText("Couldn't load this entry.", { exact: false })).toBeTruthy();
    expect(table.textContent).not.toContain('Server error');
    clearAPIErrors();
    fireEvent.click(within(table).getByRole('button', { name: 'Retry loading anna' }));

    expect((await within(table).findAllByText('anna@example.com')).length).toBeGreaterThan(0);
    expect(within(table).queryByText("Couldn't load this entry.", { exact: false })).toBeNull();
  });

  test("names a row by its title field once loaded and shows the other columns' values", async () => {
    await seed('authors', 'anna', { name: 'Anna Field', email: 'anna@example.com' }, 'Old title');
    openOverview({ authors: requiredBio });

    const table = await screen.findByRole('table', { name: 'Authors' });
    // A name cut short by the column keeps its full text in a tooltip.
    expect((await within(table).findByRole('button', { name: 'Anna Field' })).getAttribute('title')).toBe('Anna Field');
    const shown = within(table).getAllByText('anna@example.com');
    // Once in its column and once as the row's muted second line on a phone.
    expect(shown.some((cell) => cell.closest('td')?.className.includes('md:table-cell'))).toBe(true);
    expect(shown.some((cell) => cell.parentElement?.className.includes('md:hidden'))).toBe(true);
  });

  test('keeps a table with at most one column besides the title narrow', async () => {
    await seed('authors', 'anna', { name: 'Anna' });
    await seed('team', 'tom', { role: 'Developer', name: 'Tom', featured: true });
    openOverview({ authors: requiredBio, team: teamMemberFields });

    expect((await screen.findByRole('table', { name: 'Authors' })).parentElement?.className).toContain('md:max-w-2xl');
    expect(screen.getByRole('table', { name: 'Team' }).parentElement?.className).not.toContain('md:max-w-2xl');
  });

  test('shows a picture from the media folder as the media library loads it', async () => {
    await seed('team', 'ann', { author: 'Ann', featuredImage: '/assets/team/ann.jpg' });
    openOverview({ team: authorImageFields });

    const table = await screen.findByRole('table', { name: 'Team' });
    await waitFor(() =>
      expect(table.querySelector('img')?.getAttribute('src')).toBe('/__cms/api/assets/serve/team/ann.jpg'),
    );
  });

  test('opens a row by its address and marks the open row', async () => {
    const id = await seed('authors', 'anna', {}, 'Anna');
    const { router } = openOverview({ authors: bioFields });

    fireEvent.click(await screen.findByRole('button', { name: 'Anna' }));

    expect(router.state.location.search).toBe(`?entry=${id}`);
    // The entry's panel opens over the table, which is hidden from assistive tech meanwhile.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Anna', hidden: true }).getAttribute('aria-current')).toBe('true'),
    );
  });

  test('deletes an entry from its row after asking', async () => {
    await seed('authors', 'anna', {}, 'Anna');
    openOverview({ authors: bioFields });

    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Anna' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Delete' }));

    await screen.findByText('No entries yet ·', { exact: false });
    expect(Array.from(testApi.listAllContent({ kind: 'data', collection: 'authors' }))).toHaveLength(0);
  });
});

describe('DataTable', () => {
  test('calls a row with no name Untitled', () => {
    renderWithProviders(
      <DataTable
        label="Notes"
        rows={[
          { id: 'vx-note', collection: 'notes', name: '', locales: { en: { name: '', title: '', modified: '' } } },
        ]}
        values={new Map()}
        pageLocale="en"
        defaultLocale="en"
        onOpen={() => {}}
      />,
      undefined,
      false,
    );

    expect(screen.getByRole('button', { name: 'Untitled' })).toBeTruthy();
  });
});
