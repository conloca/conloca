/// <reference lib="dom" />
/**
 * The data editor bound to its entry's shared doc: every valid change is written as it is typed, so there is no Save,
 * and a refetch of the stored entry never puts old values back over what the user typed.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { serializeDoc } from '@conloca/content-api/ydoc';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataOverview } from '../src/components/data/DataOverview.js';
import { DataEditor } from '../src/components/editors/DataEditor.js';
import type { DataSchemas } from '../src/data-schemas.js';
import type { DraftToolsHost } from '../src/draft-tools.js';
import {
  type EditorFlushResult,
  flushOpenEditor,
  isOpenEditorDirty,
  registerEditorFlushHandler,
} from '../src/editor-flush.js';
import { invalidateEditorQueries } from '../src/editor-queries.js';
import type { HostSchema } from '../src/host-schema.js';
import { dropHeldDataValues, hasHeldDataValues } from '../src/live/data-binding.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel, type FakeDocChannelOptions } from './fake-doc-channel.js';
import { requiredBio } from './fixtures/typia/host-schemas.js';
import { setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI('/__cms/api', {
    sites: { default: { locales: ['en', 'de'], defaultLocale: 'en' } },
    globalLocales: ['en', 'de'],
  });
});

afterEach(() => {
  cleanup();
  dropHeldDataValues();
  configureUI({ docChannel: undefined, draftTools: undefined, siteId: undefined });
  // oxlint-disable-next-line no-underscore-dangle -- the browser global invalidateEditorQueries reads.
  window.__QUERY_CLIENT__ = undefined;
  testApi?.clear();
});

async function createAuthor() {
  const created = await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name: 'anna',
    meta: { title: 'Anna' },
    locales: Object.fromEntries(
      ['en', 'de'].map((locale) => [locale, { meta: { title: 'Anna' }, content: { data: { name: 'Anna' } } }]),
    ),
  });
  if (!created.success || !created.id) throw new Error('the author was not created');
  return created.id;
}

/** The editor of entry `id` (`''`: a new one), with the doc channel on; `schema` null gives the no-schema screen. */
function renderEditor(
  id: string,
  schema: HostSchema | null = requiredBio,
  create: () => Promise<{ id?: string; etag?: string }> = async () => ({}),
  options: FakeDocChannelOptions = {},
) {
  const fake = createFakeDocChannel({ data: { name: 'Anna' } }, options);
  configureUI({
    docChannel: fake.channel,
    locales: { list: ['en', 'de'], defaultLocale: 'en' },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // oxlint-disable-next-line no-underscore-dangle -- the browser global invalidateEditorQueries reads.
  window.__QUERY_CLIENT__ = queryClient;
  const opens: string[] = [];
  const open = fake.channel.open.bind(fake.channel);
  fake.channel.open = (req, signal) => {
    opens.push(`${req.id}:${req.locale}`);
    return open(req, signal);
  };
  // The editor's leave guard needs a data router.
  const router = createMemoryRouter([
    {
      path: '/',
      element: (
        <DataEditor id={id} locale="en" existingLocales={['en', 'de']} schema={schema} title="Anna" create={create} />
      ),
    },
    { path: '/elsewhere', element: <p>elsewhere</p> },
  ]);
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fake, opens, router };
}

/** What a site bundle built before the generated contract exports; the editor gets it unchecked by the types. */
const outdatedSchema: HostSchema = JSON.parse('{"shape":{"name":{"type":"string"}}}');

/** Waits for the screen of an entry that has no form: the outdated-schema notice, or the no-schema sentence. */
function findFormless(schema: HostSchema | null, scope: Pick<typeof screen, 'findByTestId' | 'findByText'> = screen) {
  return schema
    ? scope.findByTestId('schema-form-outdated-schema')
    : scope.findByText("The site's code needs to describe this collection before it can be edited here.");
}

/** Types Bo, saves, and types Bob while the create runs; the create then stores the entry. */
async function typeDuringCreate(options: FakeDocChannelOptions) {
  const created = Promise.withResolvers<void>();
  let id = '';
  const create = async () => {
    await created.promise;
    id = await createAuthor();
    return { id, etag: (await testApi.getLocalized(id, 'en'))?.localized.etag };
  };
  const view = renderEditor('', requiredBio, create, options);
  fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Bo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Bob' } });
  await act(async () => created.resolve());
  await waitFor(() => expect(id).not.toBe(''));
  return { ...view, id };
}

describe('the data editor on a shared doc', () => {
  test('keeps typed values when the entry query is invalidated while bound', async () => {
    const id = await createAuthor();
    const { fake } = renderEditor(id);
    const name = await screen.findByLabelText(/^Name/);
    fireEvent.change(name, { target: { value: 'Ab' } });
    await act(async () => {
      invalidateEditorQueries('content');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ab');
    const [{ docKey }] = fake.updates();
    expect(serializeDoc(fake.parent(docKey)).data).toMatchObject({ name: 'Ab' });
  });

  test('shows no Save button when bound to a shared doc', async () => {
    const id = await createAuthor();
    renderEditor(id);
    await screen.findByLabelText(/^Name/);
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
  });

  test('keeps the create path with a Create button for a new entry', async () => {
    const { opens } = renderEditor('');
    await screen.findByLabelText(/^Name/);
    expect(screen.getByRole('button', { name: 'Create' })).toBeDefined();
    expect(opens).toEqual([]);
  });

  test('binds an entry created here to its shared doc, keeping what was typed during the create', async () => {
    const created = Promise.withResolvers<{ id: string; etag: string }>();
    const { fake, opens } = renderEditor('', requiredBio, () => created.promise);
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Bo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Bob' } });
    await act(async () => created.resolve({ id: 'new-1', etag: 'e1' }));
    await screen.findByLabelText(/^Name/);
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(opens).toEqual(['new-1:en']);
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Bob');
    const [{ docKey }] = fake.updates();
    expect(serializeDoc(fake.parent(docKey)).data).toMatchObject({ name: 'Bob' });
    // Written once: the next replica the form binds to keeps what it holds, not the values typed during the create.
    await act(async () => fake.replace(docKey, { data: { name: 'Cy' } }));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Cy'));
    expect(fake.updates()).toHaveLength(1);
  });

  test("keeps what was typed during the create, with Save, when the entry's doc fails to open", async () => {
    const { id, fake, opens } = await typeDuringCreate({ refuseOpen: new Error('no doc') });
    await waitFor(() => expect(opens).toEqual([`${id}:en`]));
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Bob');
    expect(isOpenEditorDirty()).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect((await testApi.getLocalized(id, 'en'))?.localized.content?.data).toMatchObject({ name: 'Bob' }),
    );
    expect(fake.updates()).toEqual([]);
  });

  test('warns before leaving what was typed during the create while its doc is still opening', async () => {
    const { fake, router } = await typeDuringCreate({ holdOpen: true });
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Bob');
    // The host asks before an unload while the open editor is dirty, and its Save flushes it.
    expect(isOpenEditorDirty()).toBe(true);
    expect(screen.getByRole('button', { name: 'Save' })).toBeDefined();
    await act(() => router.navigate('/elsewhere'));
    await screen.findByText('Save changes?');
    expect(router.state.location.pathname).toBe('/');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // Plain booleans in this file's polls: a failing toBeNull() makes bun's expect pretty-print the element, which blocks for seconds.
    await waitFor(() => expect(screen.queryByText('Save changes?') === null).toBe(true));
    await act(async () => fake.releaseOpens());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' }) === null).toBe(true));
    expect(isOpenEditorDirty()).toBe(false);
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Bob');
    const [{ docKey }] = fake.updates();
    expect(serializeDoc(fake.parent(docKey)).data).toMatchObject({ name: 'Bob' });
  });

  test('drops held values only once the user leaves anyway', async () => {
    const id = await createAuthor();
    const { fake, router } = renderEditor(id);
    act(() => {
      fake.channel.receive('live.status', { connection: 'connected', pending: false, persisted: true, readOnly: null });
    });
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'not-an-email' } });
    await act(() => router.navigate('/elsewhere'));
    await screen.findByText('Changes not synced yet');
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(hasHeldDataValues()).toBe(true);
    await act(() => router.navigate('/elsewhere'));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));
    await screen.findByText('elsewhere');
    expect(hasHeldDataValues()).toBe(false);
  });

  test('says once which value is held when Sync and continue cannot sync it', async () => {
    const id = await createAuthor();
    const { fake, router } = renderEditor(id);
    act(() => {
      fake.channel.receive('live.status', { connection: 'connected', pending: false, persisted: true, readOnly: null });
    });
    fireEvent.change(await screen.findByLabelText(/^Email/), { target: { value: 'not-an-email' } });
    await act(() => router.navigate('/elsewhere'));
    await screen.findByText('Changes not synced yet');

    fireEvent.click(screen.getByRole('button', { name: 'Sync and continue' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync and continue' })).toBeEnabled());
    expect(screen.getAllByText("Email isn't valid yet, so it hasn't been saved.")).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(router.state.location.pathname).toBe('/');
  });

  const unsynced = { connection: 'connected', pending: true, persisted: false, readOnly: null } as const;

  const formless = [
    ['no schema', null],
    ['an outdated schema', outdatedSchema],
  ] as const;

  test.each(formless)('opens no shared doc for an entry whose collection has %s', async (_what, schema) => {
    const id = await createAuthor();
    const { opens } = renderEditor(id, schema);

    await findFormless(schema);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(opens).toEqual([]);
  });

  test.each(formless)(
    'asks before leaving unsynced work from the screen of an entry whose collection has %s too',
    async (_what, schema) => {
      const id = await createAuthor();
      const { fake, router } = renderEditor(id, schema);
      await findFormless(schema);
      act(() => {
        fake.channel.receive('live.status', unsynced);
      });
      await act(() => router.navigate('/elsewhere'));
      await screen.findByText('Changes not synced yet');
      expect(router.state.location.pathname).toBe('/');
    },
  );

  test('a new entry leaves without the live question', async () => {
    const { fake, router } = renderEditor('');
    await screen.findByLabelText(/^Name/);
    act(() => {
      fake.channel.receive('live.status', unsynced);
    });
    await act(() => router.navigate('/elsewhere'));
    await screen.findByText('elsewhere');
    expect(screen.queryByText('Changes not synced yet')).toBeNull();
  });

  test('leaves the host save to whoever saves the shared doc', async () => {
    const live: EditorFlushResult = { ok: false, message: 'the shared doc' };
    const stop = registerEditorFlushHandler(async () => live);
    try {
      const id = await createAuthor();
      renderEditor(id);
      fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ab' } });
      expect(await flushOpenEditor()).toEqual(live);
    } finally {
      stop();
    }
  });
});

function draftTools(discardPage: DraftToolsHost['discardPage']): DraftToolsHost {
  return {
    listConflicts: async () => [],
    resolveConflict: async () => ({ ok: true }),
    discardPage,
    listVersions: async () => [],
    restoreVersion: async () => ({ ok: true, kept: [] }),
    listPageNotes: async () => [],
  };
}

/** The Data page with the panel of entry `id` open, as `App` mounts it; returns the panel. */
function renderPanel(id: string, dataSchemas: DataSchemas = { authors: requiredBio }) {
  const router = createMemoryRouter([{ path: '/data', element: <DataOverview dataSchemas={dataSchemas} /> }], {
    initialEntries: [`/data?entry=${id}`],
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return screen.findByTestId('edit-data-dialog');
}

/** The Data page with the panel of entry `id` open, as `App` mounts it; returns the panel's Name field. */
async function openPanel(id: string) {
  await renderPanel(id);
  return screen.findByLabelText<HTMLInputElement>(/^Name/);
}

describe('the data editor in the entry panel', () => {
  // The editor opens with the doc channel on and off.

  test('opens with Save without a doc channel', async () => {
    const id = await createAuthor();
    expect((await openPanel(id)).value).toBe('Anna');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDefined();
  });

  test('opens bound to the shared doc with the channel on', async () => {
    const id = await createAuthor();
    configureUI({ docChannel: createFakeDocChannel({ data: { name: 'Anna' } }).channel });
    expect((await openPanel(id)).value).toBe('Anna');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test.each([
    ['no schema', {}, null],
    ['an outdated schema', { authors: outdatedSchema }, outdatedSchema],
  ] as const)(
    'says nothing about saving, bound to the shared docs, for an entry whose collection has %s',
    async (_what, dataSchemas, schema) => {
      const id = await createAuthor();
      configureUI({ docChannel: createFakeDocChannel({ data: { name: 'Anna' } }).channel });
      const panel = await renderPanel(id, dataSchemas);
      await findFormless(schema, within(panel));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

      expect(within(panel).queryByText('Saved')).toBeNull();
      expect(within(panel).queryByRole('button', { name: 'Save' })).toBeNull();
    },
  );

  test("Escape in the entry's menu closes the menu, not the panel", async () => {
    const id = await createAuthor();
    configureUI({
      docChannel: createFakeDocChannel({ data: { name: 'Anna' } }).channel,
      draftTools: draftTools(async () => ({ ok: true })),
      siteId: 'web',
    });
    await openPanel(id);
    expect(screen.getByTestId('edit-data-dialog')).toBeDefined();
    fireEvent.click(await screen.findByRole('button', { name: 'Entry actions' }));
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Discard changes' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menuitem') === null).toBe(true));
    expect(screen.getByTestId('edit-data-dialog')).toBeDefined();
  });
});
