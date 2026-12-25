/// <reference lib="dom" />
/**
 * An open data entry whose refresh is refused. The form came from an earlier read, so it kept its fields and its Save
 * and said nothing; it now says so and keeps what was typed to read, until a good read opens it again.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import { getContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataOverview } from '../src/components/data/DataOverview.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { dropHeldDataValues, readDataValues } from '../src/live/data-binding.js';
import { configureUI } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';
import { articleFields, requiredBio } from './fixtures/typia/host-schemas.js';
import { API_ROUTES, clearAPIErrors, mockAPIError, setupTestAPI, testApi } from './test-utils.js';

const STORED = { name: 'Anna' };
const ARTICLE = { author: 'Anna', featuredImage: '/old.png', tags: ['news'] };
const TYPED = 'typed@example.com';

beforeEach(() => {
  setupTestAPI('/__cms/api', { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] });
  configureUI({ docChannel: undefined, readOnly: undefined, locales: { list: ['en'], defaultLocale: 'en' } });
});

afterEach(() => {
  cleanup();
  clearAPIErrors();
  dropHeldDataValues();
  configureUI({ docChannel: undefined });
  testApi?.clear();
});

type Answer = 'good' | 401 | 403 | 503;

/**
 * The Data page at `path`. `script` sets what the next reads of the entry `id` answer, a failed read's automatic retry
 * included; `readAgain` also makes the page read it again.
 */
function renderData(path: string) {
  let answers: Answer[] = [];
  let reading = '';
  const answerNext = () => {
    const next = answers.shift() ?? 'good';
    clearAPIErrors();
    if (next !== 'good') {
      mockAPIError(API_ROUTES.LOCALIZED_CONTENT(reading, 'en'), next, 'FETCH_ERROR', 'scripted');
    }
  };
  const script = (id: string, ...next: Answer[]) => {
    reading = id;
    answers = next;
    answerNext();
  };
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: Number.POSITIVE_INFINITY,
        // Runs between a failed read and its automatic retry.
        retryDelay: () => {
          answerNext();
          return 1;
        },
      },
    },
  });
  const router = createMemoryRouter(
    [{ path: '/data', element: <DataOverview dataSchemas={{ articles: articleFields, authors: requiredBio }} /> }],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const readAgain = async (id: string, ...next: Answer[]) => {
    script(id, ...next);
    await act(() => queryClient.invalidateQueries({ queryKey: ['content', id] }));
    expect(answers).toEqual([]);
    clearAPIErrors();
  };
  return { script, readAgain };
}

/** Stores an entry holding `data` and opens its panel; returns the entry's id and the page. */
async function openEntry(collection: 'articles' | 'authors', data: typeof STORED | typeof ARTICLE) {
  const created = await testApi.createContent({
    kind: 'data',
    collection,
    type: 'json',
    name: 'anna',
    meta: { title: 'Anna' },
    locales: { en: { meta: { title: 'Anna' }, content: { data } } },
  });
  if (!created.id) throw new Error('the entry was not created');
  const page = renderData(`/data?entry=${created.id}`);
  await screen.findByDisplayValue('Anna');
  return { id: created.id, ...page };
}

/** Opens a stored author's panel and types an email in it. */
async function openAuthor() {
  const page = await openEntry('authors', STORED);
  fireEvent.change(emailField(), { target: { value: TYPED } });
  return page;
}

/** The fields that keep what is typed to themselves until they are left, and what the entry holds once they are. */
const UNFINISHED = [
  { name: 'tags', typed: 'travel', finished: { ...ARTICLE, tags: ['news', 'travel'] } },
  { name: 'featuredImage', typed: '/new.png', finished: { ...ARTICLE, featuredImage: '/new.png' } },
];

/** Types `typed` in the open article's field `name` and stays in it; returns whether the field still shows it. */
function typeAndStay(name: string, typed: string) {
  const field = () => {
    const input = document.querySelector<HTMLInputElement>(`[data-field-name="${name}"] input`);
    if (!input) throw new Error(`no field ${name}`);
    return input;
  };
  act(() => field().focus());
  fireEvent.change(field(), { target: { value: typed } });
  expect(document.activeElement === field()).toBe(true);
  return () => field().value === typed || screen.queryByRole('button', { name: `Remove ${typed}` }) !== null;
}

const emailField = () => screen.getByLabelText<HTMLInputElement>(/^Email/);
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const storedData = async (id: string) => (await testApi.getLocalized(id, 'en'))?.localized.content.data;

const refusalShown = () => screen.queryByText(/^Access to this entry was refused/) !== null;

/** The typed email, and whether the form around it is turned off. */
const emailState = () => ({ value: emailField().value, off: emailField().closest('fieldset')?.disabled });

/** The form says its read was refused and shows the typed email, turned off. */
async function expectRefused() {
  // Plain booleans in this file's polls: a failing query makes bun print the whole page, which blocks for seconds.
  await waitFor(() => expect(refusalShown()).toBe(true));
  expect(emailState()).toEqual({ value: TYPED, off: true });
}

/** The form says nothing and takes typing, the typed email still in it. */
async function expectEditable() {
  await waitFor(() => expect(screen.queryByRole('alert') === null).toBe(true));
  expect(emailState()).toEqual({ value: TYPED, off: false });
}

describe('an open data entry that Save stores', () => {
  test.each([
    [403, 403],
    [403, 503],
    [401, 503],
  ] as const)(
    'keeps its typed text, without Save, when a refresh answers %p, then %p, and stores it once readable',
    async (first, retry) => {
      const { id, readAgain } = await openAuthor();
      const update = spyOn(getContentAPIClient(), 'updateLocalized');
      onTestFinished(() => update.mockRestore());

      await readAgain(id, first, retry);

      await expectRefused();
      expect(saveButton()).toHaveProperty('disabled', true);
      expect((await act(() => flushOpenEditor())).ok).toBe(false);
      expect(update).not.toHaveBeenCalled();
      expect(isOpenEditorDirty()).toBe(true);

      await readAgain(id, 503, 503);
      await expectRefused();

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await expectEditable();
      fireEvent.click(saveButton());
      await waitFor(async () => expect(await storedData(id)).toEqual({ ...STORED, email: TYPED }));
    },
  );

  test.each([
    [503, 503],
    [403, 'good'],
  ] as const)('stays as it was when a refresh answers %p, then %p', async (first, retry) => {
    const { id, readAgain } = await openAuthor();

    await readAgain(id, first, retry);

    await expectEditable();
    fireEvent.click(saveButton());
    await waitFor(async () => expect(await storedData(id)).toEqual({ ...STORED, email: TYPED }));
  });

  test.each(UNFINISHED)('keeps text still being typed in $name, and stores it once readable', async (field) => {
    const { id, readAgain } = await openEntry('articles', ARTICLE);
    const shown = typeAndStay(field.name, field.typed);

    await readAgain(id, 403, 503);

    await waitFor(() => expect(refusalShown()).toBe(true));
    expect(shown()).toBe(true);
    expect(saveButton()).toHaveProperty('disabled', true);
    expect(await storedData(id)).toEqual(ARTICLE);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(refusalShown()).toBe(false));
    expect(shown()).toBe(true);
    fireEvent.click(saveButton());
    await waitFor(async () => expect(await storedData(id)).toEqual(field.finished));
  });
});

describe('a data entry just created', () => {
  test('keeps what was typed during Create when its first read is refused, and stores it once readable', async () => {
    const { script } = renderData('/data?new=authors');
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: STORED.name } });
    const client = getContentAPIClient();
    const create = client.createContent.bind(client);
    const released = Promise.withResolvers<void>();
    let id = '';
    const creates = spyOn(client, 'createContent').mockImplementation(async (input) => {
      await released.promise;
      const created = await create(input);
      id = created.id ?? '';
      script(id, 403, 403);
      return created;
    });
    onTestFinished(() => creates.mockRestore());
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.change(emailField(), { target: { value: TYPED } });

    await act(async () => released.resolve());

    await expectRefused();
    expect(saveButton()).toHaveProperty('disabled', true);
    clearAPIErrors();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await expectEditable();
    fireEvent.click(saveButton());
    await waitFor(async () => expect(await storedData(id)).toEqual({ ...STORED, email: TYPED }));
  });
});

/** As {@link openAuthor}, with the entry's shared draft taking what is typed. */
async function openLiveAuthor() {
  const fake = createFakeDocChannel({ data: STORED });
  configureUI({ docChannel: fake.channel });
  const page = await openAuthor();
  expect(fake.updates()).toHaveLength(1);
  return { fake, ...page };
}

describe('an open data entry edited in its shared draft', () => {
  test('shows its text, turned off, when a refresh is refused, and is edited again once readable', async () => {
    const { fake, id, readAgain } = await openLiveAuthor();

    await readAgain(id, 403, 503);
    await expectRefused();

    await readAgain(id, 'good');
    await expectEditable();
    fireEvent.change(emailField(), { target: { value: 'again@example.com' } });
    expect(fake.updates()).toHaveLength(2);
  });

  test.each(UNFINISHED)('keeps text still being typed in $name when a refresh is refused', async (field) => {
    const fake = createFakeDocChannel({ data: ARTICLE });
    configureUI({ docChannel: fake.channel });
    const { id, readAgain } = await openEntry('articles', ARTICLE);
    const shown = typeAndStay(field.name, field.typed);
    expect(fake.updates()).toEqual([]);

    await readAgain(id, 403, 503);

    await waitFor(() => expect(refusalShown()).toBe(true));
    expect(shown()).toBe(true);

    await readAgain(id, 'good');
    await waitFor(() => expect(refusalShown()).toBe(false));
    expect(shown()).toBe(true);
    const [update, ...more] = fake.updates();
    expect(more).toEqual([]);
    expect(readDataValues(fake.parent(update?.docKey ?? ''))).toEqual(field.finished);
  });

  test('stays as it was when the server is unavailable', async () => {
    const { id, readAgain } = await openLiveAuthor();

    await readAgain(id, 503, 503);

    await expectEditable();
  });
});
