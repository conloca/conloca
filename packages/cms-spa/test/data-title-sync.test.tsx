/// <reference lib="dom" />
/**
 * A data entry's stored title (`meta.title`), the name its list sorts and searches by before the row's values load,
 * follows its title field: once the panel closes after the name changed, the title is written again. Merely opening
 * an entry writes nothing, however far its title is from its name.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import type { JsonObject } from '@conloca/content-api';
import { applyContentDiff, serializeDoc } from '@conloca/content-api/ydoc';
import { getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataCollectionPage } from '../src/components/data/DataCollectionPage.js';
import type { DataSchemas } from '../src/data-schemas.js';
import type { EditorFlushResult } from '../src/editor-flush.js';
import { defineDataSchema } from '../src/host-schema.js';
import { dropHeldDataValues } from '../src/live/data-binding.js';
import { configureUI, setEditorReadOnly } from '../src/ui-config.js';
import { ApplyClashError } from '../src/utils/apply-clash.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { authorFields, requiredBio, siteSettingsFields } from './fixtures/typia/host-schemas.js';
import { setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  dropHeldDataValues();
  testApi?.clear();
  configureUI({ docChannel: undefined, siteId: undefined });
});

const authors: DataSchemas = { authors: requiredBio };

/** Writes an author entry in English, and in Dutch when `nl` is given; returns its id. */
async function seed(data: JsonObject, title: string, nl?: { data: JsonObject; title: string }) {
  const created = await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name: 'anna',
    meta: { title },
    locales: {
      en: { meta: { title }, content: { data } },
      ...(nl && { nl: { meta: { title: nl.title }, content: { data: nl.data } } }),
    },
  });
  if (!created.success || !created.id) throw new Error('anna was not created');
  return created.id;
}

/**
 * The authors page with `id` open in its panel, once its form has loaded (its field labelled `loaded` shows `value`);
 * the router moves the page.
 */
async function openEntry(id: string, dataSchemas = authors, loaded = /^Name/, value = 'Anna') {
  const router = createMemoryRouter(
    [{ path: '/data/:collection', element: <DataCollectionPage dataSchemas={dataSchemas} /> }],
    { initialEntries: [`/data/authors?entry=${id}`] },
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const panel = await screen.findByTestId('edit-data-dialog');
  await showsValue(panel, loaded, value);
  return { panel, router };
}

const field = (panel: HTMLElement, label: RegExp) => within(panel).getByLabelText<HTMLInputElement>(label);

/** Waits until the field shows its loaded `value`: the form renders its labels before it fills the values in. */
async function showsValue(panel: HTMLElement, label: RegExp, value: string) {
  await within(panel).findByLabelText(label);
  await waitFor(() => expect(field(panel, label).value).toBe(value));
}

async function close(panel: HTMLElement) {
  fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByTestId('edit-data-dialog') === null).toBe(true));
}

/**
 * The page's language moves to `locale`, as the panel's language select moves it, once the form there has loaded and
 * shows `name`.
 */
async function showIn(
  router: Awaited<ReturnType<typeof openEntry>>['router'],
  panel: HTMLElement,
  locale: string,
  name: string,
) {
  const search = new URLSearchParams(router.state.location.search);
  search.set('locale', locale);
  await act(() => router.navigate(`${router.state.location.pathname}?${search}`));
  await showsValue(panel, /^Name/, name);
}

async function save(panel: HTMLElement) {
  fireEvent.click(within(panel).getByRole('button', { name: 'Save' }));
  expect(await within(panel).findByText('Saved')).toBeTruthy();
}

/** The meta each write sent, in order; `updateLocalized` passes on to the test API unless a test answers it. */
function metaWrites() {
  const update = spyOn(getContentAPIClient(), 'updateLocalized');
  onTestFinished(() => update.mockRestore());
  return {
    update,
    sent: () => update.mock.calls.flatMap(([input]) => (input.data.meta ? [input.data.meta] : [])),
  };
}

const storedTitle = async (id: string, locale = 'en') => (await testApi.getLocalized(id, locale))?.localized.meta.title;

/** Long enough for any write the close starts to have landed. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/**
 * A live editor on `id`'s English draft. Its flush answers `answer`, storing the draft first when ok, as the host
 * does; `steps` lists each flush and each title written.
 */
function editLive(id: string, answer: EditorFlushResult = { ok: true }) {
  const docKey = `data:web:${id}:en`;
  const steps: string[] = [];
  const fake = createFakeDocChannel(
    { data: { name: 'Anna' } },
    {
      oneKeyPerPage: true,
      flush: async () => {
        steps.push('flush');
        if (!answer.ok) return answer;
        const current = await testApi.getLocalized(id, 'en');
        if (!current) throw new Error('anna is gone');
        const data = serializeDoc(fake.parent(docKey)).data;
        await testApi.updateLocalized({ id, locale: 'en', data: { content: { data } }, etag: current.localized.etag });
        return answer;
      },
    },
  );
  configureUI({ docChannel: fake.channel, siteId: 'web' });
  const { update, sent } = metaWrites();
  update.mockImplementation(async (input) => {
    if (input.data.meta) steps.push(`title ${String(input.data.meta.title)}`);
    return testApi.updateLocalized(input);
  });
  return {
    draft: () => serializeDoc(fake.parent(docKey)).data,
    /** A teammate renames the entry in the shared draft. */
    rename: (name: string) => fake.parentEdit(docKey, (doc) => applyContentDiff(doc, { data: { name } }, 'teammate')),
    steps,
    sent,
  };
}

describe("a data entry's stored title", () => {
  test('follows a changed name once the panel closes, cut to 120 characters', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna');
    const { sent } = metaWrites();
    const { panel } = await openEntry(id);
    const long = 'Annie '.padEnd(130, 'x');
    fireEvent.change(field(panel, /^Name/), { target: { value: long } });
    await save(panel);
    expect(sent()).toEqual([]);

    await close(panel);

    await waitFor(async () => expect(await storedTitle(id)).toBe(long.slice(0, 120)));
    await settle();
    expect(sent()).toEqual([{ title: long.slice(0, 120) }]);
  });

  test("falls back to the entry's ID once its name is cleared", async () => {
    const id = await seed({ author: 'Anna' }, 'Anna');
    const { sent } = metaWrites();
    const { panel } = await openEntry(id, { authors: authorFields }, /^Author/);
    fireEvent.change(field(panel, /^Author/), { target: { value: '' } });
    await save(panel);

    await close(panel);

    await waitFor(async () => expect(await storedTitle(id)).toBe('anna'));
    await settle();
    expect(sent()).toEqual([{ title: 'anna' }]);
  });

  test('passes to the next field that names the entry once its title field is cleared, as an added version does', async () => {
    const id = await seed({ siteName: 'Acme', footerNote: 'Made in Tbilisi' }, 'Made in Tbilisi');
    const { sent } = metaWrites();
    const schemas = { authors: defineDataSchema({ ...siteSettingsFields, titleField: 'footerNote' }) };
    const { panel } = await openEntry(id, schemas, /^Footer Note/, 'Made in Tbilisi');
    fireEvent.change(field(panel, /^Footer Note/), { target: { value: '' } });
    await save(panel);

    await close(panel);

    await waitFor(async () => expect(await storedTitle(id)).toBe('Acme'));
    await settle();
    expect(sent()).toEqual([{ title: 'Acme' }]);
  });

  test('stays as it is when only the email changes', async () => {
    const id = await seed({ name: 'Anna' }, 'Legacy title');
    const { sent } = metaWrites();
    const { panel } = await openEntry(id);

    fireEvent.change(field(panel, /^Email/), { target: { value: 'anna@example.com' } });
    await save(panel);
    await close(panel);

    await settle();
    const stored = (await testApi.getLocalized(id, 'en'))?.localized;
    expect(stored?.content.data).toEqual({ name: 'Anna', email: 'anna@example.com' });
    expect(stored?.meta.title).toBe('Legacy title');
    expect(sent()).toEqual([]);
  });

  test.each([
    ['opened and closed', async () => {}],
    [
      'its name typed and then discarded',
      async (panel: HTMLElement) => {
        fireEvent.change(field(panel, /^Name/), { target: { value: 'Annie' } });
        fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
        const ask = await screen.findByRole('dialog', { name: 'Save changes to Annie?' });
        fireEvent.click(within(ask).getByRole('button', { name: 'Discard changes' }));
      },
    ],
  ])('stays as it is when the entry was %s', async (_how, edit) => {
    const id = await seed({ name: 'Anna' }, 'Legacy title');
    const { sent } = metaWrites();
    const { panel } = await openEntry(id);

    await edit(panel);
    if (screen.queryByTestId('edit-data-dialog')) await close(panel);

    await settle();
    expect(sent()).toEqual([]);
    expect(await storedTitle(id)).toBe('Legacy title');
  });

  test("keeps the title someone else wrote meanwhile, as a fragment's Properties dialog does", async () => {
    const id = await seed({ name: 'Anna' }, 'Anna');
    const { update, sent } = metaWrites();
    update.mockImplementation(async (input) => {
      if (!input.data.meta) return testApi.updateLocalized(input);
      return {
        success: false,
        reason: 'stale_write',
        conflictDetails: {
          metaChanged: true,
          contentChanged: false,
          conflicts: [{ anchor: 'meta.title', base: 'Anna', ours: 'Annie', theirs: 'Ann' }],
          changedBy: 'Maria',
        },
      };
    });
    const logged = spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const { panel } = await openEntry(id);
    fireEvent.change(field(panel, /^Name/), { target: { value: 'Annie' } });
    await save(panel);

    await close(panel);

    await waitFor(() => expect(logged.mock.calls.some(([, error]) => error instanceof ApplyClashError)).toBe(true));
    await settle();
    expect(sent()).toEqual([{ title: 'Annie' }]);
    expect(await storedTitle(id)).toBe('Anna');
  });

  test('is not written by a viewer who can no longer write when the panel closes', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna');
    const { sent } = metaWrites();
    const { panel } = await openEntry(id);
    fireEvent.change(field(panel, /^Name/), { target: { value: 'Annie' } });
    await save(panel);
    setEditorReadOnly({ reason: 'Your plan has ended.' });
    onTestFinished(() => setEditorReadOnly(null));

    await close(panel);

    await settle();
    expect(sent()).toEqual([]);
    expect(await storedTitle(id)).toBe('Anna');
  });

  test('is not written for an entry deleted after its name changed', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna');
    const { sent } = metaWrites();
    const { panel } = await openEntry(id);
    fireEvent.change(field(panel, /^Name/), { target: { value: 'Annie' } });
    await save(panel);

    fireEvent.click(within(panel).getByRole('button', { name: 'Entry actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Delete' }));
    await waitFor(() => expect(screen.queryByTestId('edit-data-dialog') === null).toBe(true));

    await settle();
    expect(sent()).toEqual([]);
  });
});

describe("a data entry's stored title in another language", () => {
  const nl = { data: { name: 'Anna NL' }, title: 'Legacy NL' };

  beforeEach(() => {
    configureUI({ locales: { list: ['en', 'nl'], defaultLocale: 'en' } });
  });

  test('stays as it is when that language was only looked at', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna', nl);
    const { sent } = metaWrites();
    const { panel, router } = await openEntry(id);

    await showIn(router, panel, 'nl', nl.data.name);
    expect(field(panel, /^Name/).value).toBe('Anna NL');
    await close(panel);

    await settle();
    expect(sent()).toEqual([]);
    expect(await storedTitle(id, 'nl')).toBe('Legacy NL');
  });

  test('is written in the language whose name changed, not the one shown at close', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna', nl);
    const { sent } = metaWrites();
    const { panel, router } = await openEntry(id);
    fireEvent.change(field(panel, /^Name/), { target: { value: 'Annie' } });
    await save(panel);

    await showIn(router, panel, 'nl', nl.data.name);
    await close(panel);

    await waitFor(async () => expect(await storedTitle(id)).toBe('Annie'));
    await settle();
    expect(sent()).toEqual([{ title: 'Annie' }]);
    expect(await storedTitle(id, 'nl')).toBe('Legacy NL');
  });

  test('is written only in the language the form showed when its name changed', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna', nl);
    const { sent } = metaWrites();
    const { panel, router } = await openEntry(id);

    await showIn(router, panel, 'nl', nl.data.name);
    fireEvent.change(field(panel, /^Name/), { target: { value: 'Anneke' } });
    await save(panel);
    await close(panel);

    await waitFor(async () => expect(await storedTitle(id, 'nl')).toBe('Anneke'));
    await settle();
    expect(sent()).toEqual([{ title: 'Anneke' }]);
    expect(await storedTitle(id)).toBe('Anna');
  });
});

describe("a data entry's stored title in a live editor", () => {
  test('is written after the shared draft is stored', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna');
    const { draft, steps } = editLive(id);
    const { panel } = await openEntry(id);
    fireEvent.change(field(panel, /^Name/), { target: { value: 'Annie' } });
    await waitFor(() => expect(draft()).toMatchObject({ name: 'Annie' }));

    await close(panel);

    await waitFor(async () => expect(await storedTitle(id)).toBe('Annie'));
    await settle();
    expect(steps).toEqual(['flush', 'title Annie']);
  });

  test.each([
    ['who can edit', null],
    ['who can only read', { reason: 'Your plan has ended.' }],
  ])('stays as it is when only a teammate renamed the entry, for a viewer %s', async (_who, readOnly) => {
    const id = await seed({ name: 'Anna' }, 'Anna');
    const { rename, steps } = editLive(id);
    setEditorReadOnly(readOnly);
    onTestFinished(() => setEditorReadOnly(null));
    const { panel } = await openEntry(id);

    act(() => rename('Ann'));
    await waitFor(() => expect(field(panel, /^Name/).value).toBe('Ann'));
    await close(panel);

    await settle();
    expect(steps.filter((step) => step.startsWith('title'))).toEqual([]);
    expect(await storedTitle(id)).toBe('Anna');
  });

  test('asks the host for nothing when the entry was only opened', async () => {
    const id = await seed({ name: 'Anna' }, 'Legacy title');
    const { steps } = editLive(id);
    const { panel } = await openEntry(id);

    await close(panel);

    await settle();
    expect(steps).toEqual([]);
    expect(await storedTitle(id)).toBe('Legacy title');
  });

  test('stays as it is when the host could not store the draft', async () => {
    const id = await seed({ name: 'Anna' }, 'Anna');
    const { draft, steps } = editLive(id, { ok: false, message: 'Not saved.' });
    const { panel } = await openEntry(id);
    fireEvent.change(field(panel, /^Name/), { target: { value: 'Annie' } });
    await waitFor(() => expect(draft()).toMatchObject({ name: 'Annie' }));

    await close(panel);

    await settle();
    expect(steps).toEqual(['flush']);
    expect(await storedTitle(id)).toBe('Anna');
  });
});
