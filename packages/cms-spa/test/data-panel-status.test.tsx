/// <reference lib="dom" />
/**
 * What an entry's form says about its edits: whether they are saved, which field holds them back and why, on that
 * field; and fields the form cannot edit yet (a group, a list of groups) show what they hold and are kept as stored.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { serializeDoc } from '@conloca/content-api/ydoc';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import { SchemaForm } from '../src/components/forms/SchemaForm.js';
import type { DataSchemas } from '../src/data-schemas.js';
import { defineDataSchema } from '../src/host-schema.js';
import { dropHeldDataValues } from '../src/live/data-binding.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { articleFields, navigationFields, requiredBio } from './fixtures/typia/host-schemas.js';
import { clearAPIErrors, setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  clearAPIErrors();
  dropHeldDataValues();
  testApi?.clear();
  configureUI({ docChannel: undefined, siteId: undefined });
});

/** Writes a data entry in English; returns its id. */
async function seed(collection: string, name: string, data: JsonObject) {
  const created = await testApi.createContent({
    kind: 'data',
    collection,
    type: 'json',
    name,
    meta: { title: name },
    locales: { en: { meta: { title: name }, content: { data } } },
  });
  if (!created.success || !created.id) throw new Error(`${name} was not created`);
  return created.id;
}

/** The collection page at `path`. */
function openPage(dataSchemas: DataSchemas, path: string) {
  const router = createMemoryRouter(
    [{ path: '/data/:collection', element: <DataCollectionPage dataSchemas={dataSchemas} /> }],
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
  return queryClient;
}

/** The panel of entry `id`, once its form shows `field`. */
async function openPanel(dataSchemas: DataSchemas, collection: string, id: string, field: RegExp) {
  openPage(dataSchemas, `/data/${collection}?entry=${id}`);
  const panel = await screen.findByTestId('edit-data-dialog');
  await within(panel).findByLabelText(field);
  return panel;
}

/** Writes into a shared draft, as a live editor does; returns the host. */
function editLive(data: JsonObject) {
  const fake = createFakeDocChannel({ data });
  configureUI({ docChannel: fake.channel, siteId: 'web' });
  return fake;
}

/** The message a field's control is described by while its value is refused, or null. */
function errorOf(control: HTMLElement): string | null {
  if (control.getAttribute('aria-invalid') !== 'true') return null;
  const id = control.getAttribute('aria-describedby');
  return (id && document.getElementById(id)?.textContent) || null;
}

const emailField = (panel: HTMLElement) => within(panel).getByLabelText<HTMLInputElement>(/^Email/);
const EMAIL = 'Enter an email address, like name@example.com';

const storedData = async (id: string) => (await testApi.getLocalized(id, 'en'))?.localized.content.data;

describe('the status line in a live editor', () => {
  test('says which field holds the entry back, with the reason on that field, until it is fixed', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const fake = editLive({ name: 'Anna' });
    const panel = await openPanel({ authors: requiredBio }, 'authors', id, /^Email/);
    expect(await within(panel).findByText('Saved as draft')).toBeTruthy();

    fireEvent.change(emailField(panel), { target: { value: 'not-an-email' } });

    const status = await within(panel).findByText('Not saved: fix Email');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(errorOf(emailField(panel))).toBe(EMAIL);
    expect(errorOf(within(panel).getByLabelText(/^Name/))).toBeNull();
    const [docKey] = fake.held().map((held) => held.docKey);
    expect(docKey && serializeDoc(fake.parent(docKey)).data).toEqual({ name: 'Anna' });

    fireEvent.change(emailField(panel), { target: { value: 'anna@example.com' } });

    expect(await within(panel).findByText('Saved as draft')).toBeTruthy();
    expect(errorOf(emailField(panel))).toBeNull();
  });

  test('names the first held field in form order, not the order they were held in', async () => {
    // The stored entry lists Email before Name; the form lists Name first.
    const stored = { email: 'anna@example.com', name: 'Anna' };
    const id = await seed('authors', 'anna', stored);
    editLive(stored);
    const panel = await openPanel({ authors: requiredBio }, 'authors', id, /^Email/);

    fireEvent.change(emailField(panel), { target: { value: 'not-an-email' } });
    await within(panel).findByText('Not saved: fix Email');
    fireEvent.change(within(panel).getByLabelText(/^Name/), { target: { value: '' } });

    expect(await within(panel).findByText('Not saved: fix Name')).toBeTruthy();
  });

  test('names the stored field to fix when it, not the typed one, holds the entry back', async () => {
    // Stored before Name was required: every change is checked against the whole entry, so each is held.
    const id = await seed('authors', 'anna', { email: 'anna@example.com' });
    editLive({ email: 'anna@example.com' });
    const panel = await openPanel({ authors: requiredBio }, 'authors', id, /^Email/);

    fireEvent.change(emailField(panel), { target: { value: 'ann@example.com' } });

    expect(await within(panel).findByText('Not saved: fix Name')).toBeTruthy();
    expect(errorOf(emailField(panel))).toBe('Not saved: fix Name first');
    expect(errorOf(within(panel).getByLabelText(/^Name/))).toBeNull();
  });

  test('says Not saved, never Saved as draft, once the host stops taking its changes', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const fake = editLive({ name: 'Anna' });
    const panel = await openPanel({ authors: requiredBio }, 'authors', id, /^Email/);
    await within(panel).findByText('Saved as draft');

    // The host refuses a draft grown too large: the frame keeps every change to itself from then on.
    await act(async () => {
      fake.channel.receive('live.status', {
        connection: 'read-only',
        pending: true,
        persisted: true,
        readOnly: { status: 413, code: 'update-too-large-unsaved' },
        deletedExport: null,
      });
    });

    expect(await within(panel).findByText('Not saved')).toBeTruthy();
    expect(within(panel).queryByText('Saved as draft')).toBeNull();
  });

  test('shows the same status in a single-entry form', async () => {
    await seed('owner', 'owner', { name: 'Bo' });
    editLive({ name: 'Bo' });
    openPage({ owner: defineDataSchema({ ...requiredBio, label: 'Site owner', single: true }) }, '/data/owner');
    const name = await screen.findByLabelText<HTMLInputElement>(/^Name/);
    expect(await screen.findByText('Saved as draft')).toBeTruthy();

    fireEvent.change(name, { target: { value: '' } });

    expect((await screen.findByText('Not saved: fix Name')).getAttribute('aria-live')).toBe('polite');
    expect(errorOf(name)).toBe('Required');
  });
});

describe('the status line in a local editor', () => {
  test('says the edits are unsaved, and puts a refused value’s reason on its field when Save refuses it', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const panel = await openPanel({ authors: requiredBio }, 'authors', id, /^Email/);

    fireEvent.change(emailField(panel), { target: { value: 'not-an-email' } });

    const status = within(panel).getByText('Unsaved changes');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(errorOf(emailField(panel))).toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(errorOf(emailField(panel))).toBe(EMAIL));
    expect(within(panel).getByText('Not saved: fix Email')).toBeTruthy();
    expect(await storedData(id)).toEqual({ name: 'Anna' });

    // Fixing the value clears its message before the next Save.
    fireEvent.change(emailField(panel), { target: { value: 'anna@example.com' } });
    expect(errorOf(emailField(panel))).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    expect(await within(panel).findByText('Saved')).toBeTruthy();
  });
});

describe('a local editor whose entry goes away', () => {
  test('no longer says what to fix before saving', async () => {
    const id = await seed('authors', 'anna', { name: 'Anna' });
    const queryClient = openPage({ authors: requiredBio }, `/data/authors?entry=${id}`);
    const panel = await screen.findByTestId('edit-data-dialog');
    fireEvent.change(await within(panel).findByLabelText(/^Email/), { target: { value: 'not-an-email' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await within(panel).findByText('Not saved: fix Email');

    testApi.clear();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data'] }));

    await within(panel).findByText('This entry was deleted or renamed outside the editor');
    expect(within(panel).queryByText('Not saved: fix Email')).toBeNull();
  });
});

/** Review Focus 1: a menu (a list of groups) and a group of fields, beside a field the form edits. */
describe('fields the form cannot edit yet', () => {
  const menu = [
    { label: 'Home', href: '/' },
    { label: 'Docs', href: '/docs' },
  ];
  const seo = { title: 'Main menu' };
  const navigation = { navigation: navigationFields };

  async function openNavigation(id: string) {
    const panel = await openPanel(navigation, 'navigation', id, /^Title/);
    const menuField = within(panel).getByLabelText<HTMLInputElement>(/^Menu/);
    const seoField = within(panel).getByLabelText<HTMLInputElement>(/^Seo/);
    expect(menuField.value).toBe('2 items · editing arrives soon');
    expect(menuField.readOnly).toBe(true);
    expect(seoField.value).toBe('Group · editing arrives soon');
    expect(seoField.readOnly).toBe(true);
    return panel;
  }

  test('show a summary to read, and Save keeps their values exactly as stored', async () => {
    const id = await seed('navigation', 'main', { title: 'Main', menu, seo });
    const panel = await openNavigation(id);

    fireEvent.change(within(panel).getByLabelText(/^Title/), { target: { value: 'Main nav' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

    expect(await within(panel).findByText('Saved')).toBeTruthy();
    const stored = await storedData(id);
    expect(stored?.title).toBe('Main nav');
    expect(JSON.stringify(stored?.menu)).toBe(JSON.stringify(menu));
    expect(JSON.stringify(stored?.seo)).toBe(JSON.stringify(seo));
  });

  test('say only the site’s code can change them when the schema refuses what they hold', async () => {
    const id = await seed('navigation', 'main', { title: 'Main', seo });
    const panel = await openPanel(navigation, 'navigation', id, /^Title/);

    fireEvent.change(within(panel).getByLabelText(/^Title/), { target: { value: 'Main nav' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));

    const only = "Only the site's code can change Menu for now";
    await waitFor(() => expect(errorOf(within(panel).getByLabelText(/^Menu/))).toBe(only));
    expect(within(panel).getByText("Not saved: only the site's code can change Menu for now")).toBeTruthy();
    expect(await storedData(id)).toEqual({ title: 'Main', seo });
  });

  test('in a live editor, name a missing one the site’s code must fill, not the field typed in', async () => {
    const id = await seed('navigation', 'main', { title: 'Main', seo });
    editLive({ title: 'Main', seo });
    const panel = await openPanel(navigation, 'navigation', id, /^Title/);

    fireEvent.change(within(panel).getByLabelText(/^Title/), { target: { value: 'Main nav' } });

    expect(await within(panel).findByText("Not saved: only the site's code can change Menu for now")).toBeTruthy();
    expect(within(panel).queryByText('Not saved: fix Title')).toBeNull();
    expect(errorOf(within(panel).getByLabelText(/^Title/))).toBe("Only the site's code can change Menu for now");
  });

  test('show their summary, not raw data, once the entry is gone', async () => {
    const id = await seed('navigation', 'main', { title: 'Main', menu, seo });
    const queryClient = openPage(navigation, `/data/navigation?entry=${id}`);
    const panel = await screen.findByTestId('edit-data-dialog');
    await within(panel).findByLabelText(/^Title/);

    testApi.clear();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data'] }));

    await within(panel).findByText('This entry was deleted or renamed outside the editor');
    expect(within(panel).getByLabelText<HTMLInputElement>(/^Menu/).value).toBe('2 items · editing arrives soon');
    expect(within(panel).getByLabelText<HTMLInputElement>(/^Seo/).value).toBe('Group · editing arrives soon');
  });

  test('in a live editor are never written into the draft', async () => {
    const id = await seed('navigation', 'main', { title: 'Main', menu, seo });
    const fake = editLive({ title: 'Main', menu, seo });
    const panel = await openNavigation(id);

    fireEvent.change(within(panel).getByLabelText(/^Title/), { target: { value: 'Main nav' } });

    await waitFor(() => expect(fake.updates()).not.toHaveLength(0));
    const [{ docKey }] = fake.updates();
    const data = serializeDoc(fake.parent(docKey)).data;
    expect(data?.title).toBe('Main nav');
    expect(JSON.stringify(data?.menu)).toBe(JSON.stringify(menu));
    expect(JSON.stringify(data?.seo)).toBe(JSON.stringify(seo));
  });
});

describe('a field message on a list of text or a picture field', () => {
  test('describes the control, as on any other field', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SchemaForm
          schema={articleFields}
          values={{}}
          onChange={() => {}}
          fieldErrors={{ tags: 'Use 5 characters or fewer', featuredImage: 'Required' }}
        />
      </QueryClientProvider>,
    );

    expect(errorOf(screen.getByLabelText('Tags'))).toBe('Use 5 characters or fewer');
    expect(errorOf(screen.getByLabelText('Featured Image'))).toBe('Required');
  });
});
