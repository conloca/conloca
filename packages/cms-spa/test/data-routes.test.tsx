/// <reference lib="dom" />
/**
 * The Data page's addresses: a collection has its own page, and the entry panel follows `?entry=`, `?new=` and
 * `?locale=`, so a link opens the same view and leaving an entry with unsaved edits asks first.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import { ErrorCodes, getContentAPIClient } from '@conloca/content-api-client';
import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { type DataUrl, useDataUrl } from '../src/components/data/data-url.js';
import { setDataSchemas } from '../src/data-schemas.js';
import { useUnsavedChangesGuard } from '../src/hooks/useUnsavedChangesGuard.js';
import { defineDataSchema } from '../src/host-schema.js';
import { bioFields, requiredBio } from './fixtures/typia/host-schemas.js';
import { clearAPIErrors, mockAPIError, renderAppWithDataRouter, setupTestAPI, testApi } from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
  testApi?.clear();
  setDataSchemas({});
});

describe('the collection page', () => {
  test('shows the collection by its label with a link back to Data', async () => {
    setDataSchemas({ authors: defineDataSchema({ ...bioFields, label: 'Writers' }) });
    renderAppWithDataRouter(['/data/authors'], undefined, false);

    expect(await screen.findByRole('heading', { level: 1, name: 'Writers' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '← Data' }).getAttribute('href')).toBe('/data');
  });

  test('shows a folder the site does not describe under its key in sentence case', async () => {
    await testApi.createContent({
      kind: 'data',
      collection: 'site_notes',
      type: 'json',
      name: 'first-note',
      meta: { title: 'First note' },
      locales: { en: { meta: { title: 'First note' }, content: { data: {} } } },
    });
    renderAppWithDataRouter(['/data/site_notes'], undefined, false);

    expect(await screen.findByRole('heading', { level: 1, name: 'Site notes' })).toBeTruthy();
  });

  test('says the data list failed, not that the collection was not found', async () => {
    mockAPIError('/data', 500, 'FETCH_ERROR', 'Server error');
    renderAppWithDataRouter(['/data/speakers'], undefined, false);

    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't load your data entries.");
    expect(screen.queryByText('Not found — it may have been deleted or renamed outside the editor')).toBeNull();
  });

  test.each(['speakers', 'constructor'])(
    'says a collection named %s, which does not exist, was not found',
    async (name) => {
      setDataSchemas({ authors: bioFields });
      renderAppWithDataRouter([`/data/${name}`], undefined, false);

      expect(
        await screen.findByText('Not found — it may have been deleted or renamed outside the editor'),
      ).toBeTruthy();
      expect(screen.getByRole('link', { name: '← Data' }).getAttribute('href')).toBe('/data');
    },
  );
});

const submitNewEntry = () => act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Create' })));

describe.each([
  ['the panel over Data', '/data?new=authors', false],
  ['the panel over its collection', '/data/authors?new=authors', false],
  ['Set up', '/data/authors?new=authors', true],
])('a new entry in %s', (_form, path, single) => {
  test('waiting offline is not sent once the list is refused, and is made once the list is read again', async () => {
    setDataSchemas({ authors: defineDataSchema({ ...requiredBio, single }) });
    const client = getContentAPIClient();
    const createContent = spyOn(client, 'createContent');
    const { queryClient } = renderAppWithDataRouter([path], undefined, false);
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ann' } });

    // The list is being read again as the connection drops, and is refused only once Create waits.
    const answered = Promise.withResolvers<void>();
    const readList = client.getData.bind(client);
    const getData = spyOn(client, 'getData').mockImplementationOnce(() => answered.promise.then(() => readList()));
    onTestFinished(() => {
      createContent.mockRestore();
      getData.mockRestore();
    });
    mockAPIError('/data', 403, ErrorCodes.FORBIDDEN, 'No access to this site');
    const reading = queryClient.invalidateQueries({ queryKey: ['data', undefined] });
    act(() => onlineManager.setOnline(false));
    await submitNewEntry();
    answered.resolve();
    await act(() => reading);
    await act(async () => onlineManager.setOnline(true));

    expect(createContent).not.toHaveBeenCalled();
    expect(await screen.findByText('No access to this site')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ann');

    clearAPIErrors();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data', undefined] }));
    // The create this good read allows is accepted; the list read that follows it is refused.
    mockAPIError('/data', 403, ErrorCodes.FORBIDDEN, 'No access to this site');
    await submitNewEntry();

    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create' }) === null).toBe(true);
    expect(Array.from(testApi.listAllContent({ kind: 'data', collection: 'authors' }))).toHaveLength(1);
  });

  test('sent before the list is read, and refused as access went while offline, says so and keeps its text', async () => {
    setDataSchemas({ authors: defineDataSchema({ ...requiredBio, single }) });
    const { queryClient } = renderAppWithDataRouter([path], undefined, false);
    fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ann' } });
    act(() => onlineManager.setOnline(false));
    await submitNewEntry();
    mockAPIError('/content', 403, ErrorCodes.FORBIDDEN, 'Writing needs access');
    mockAPIError('/data', 403, ErrorCodes.FORBIDDEN, 'No access to this site');
    await act(async () => onlineManager.setOnline(true));

    expect(await screen.findByText('Writing needs access')).toBeTruthy();
    await act(() => queryClient.invalidateQueries({ queryKey: ['data', undefined] }));
    expect(screen.getByText('Writing needs access')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ann');
    expect(Array.from(testApi.listAllContent({ kind: 'data' }))).toHaveLength(0);
  });
});

test('a new entry waiting offline is not sent when a delete was accepted since its list was refused', async () => {
  setDataSchemas({ authors: requiredBio });
  await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name: 'bob',
    locales: { en: { meta: { title: 'Bob' }, content: { data: { name: 'Bob' } } } },
  });
  const client = getContentAPIClient();
  const createContent = spyOn(client, 'createContent');
  const { queryClient } = renderAppWithDataRouter(['/data/authors'], undefined, false);
  await screen.findByRole('button', { name: 'Bob' });
  mockAPIError('/data', 403, ErrorCodes.FORBIDDEN, 'No access to this site');
  await act(() => queryClient.invalidateQueries({ queryKey: ['data', undefined] }));

  // Retry reads the list again; before it answers, a delete goes through, and a new entry is made offline.
  const unanswered = Promise.withResolvers<never>();
  const getData = spyOn(client, 'getData').mockReturnValueOnce(unanswered.promise);
  onTestFinished(() => {
    createContent.mockRestore();
    getData.mockRestore();
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  fireEvent.click(screen.getByRole('button', { name: 'More actions for Bob' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  const question = await screen.findByRole('dialog', { name: 'Delete data entry' });
  fireEvent.click(within(question).getByRole('button', { name: 'Confirm Delete' }));
  await waitFor(() => expect(Array.from(testApi.listAllContent({ kind: 'data' }))).toHaveLength(0));
  fireEvent.click(await screen.findByTestId('new-data-button'));
  fireEvent.change(await screen.findByLabelText(/^Name/), { target: { value: 'Ann' } });
  act(() => onlineManager.setOnline(false));
  await submitNewEntry();
  await act(async () => onlineManager.setOnline(true));

  expect(createContent).not.toHaveBeenCalled();
  expect(await screen.findByText('No access to this site')).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>(/^Name/).value).toBe('Ann');

  clearAPIErrors();
  await act(() => queryClient.invalidateQueries({ queryKey: ['data', undefined] }));
  await submitNewEntry();
  await screen.findByRole('button', { name: 'Save' });
  const [stored] = Array.from(testApi.listAllContent({ kind: 'data' }));
  expect((await testApi.getLocalized(stored?.id ?? '', 'en'))?.localized.content.data).toEqual({ name: 'Ann' });
});

/** Shows what `useDataUrl` reads and offers its moves as buttons. */
function DataUrlProbe() {
  const url = useDataUrl();
  return (
    <>
      <output data-testid="read">{JSON.stringify([url.collection, url.entry, url.newIn, url.locale])}</output>
      <button type="button" onClick={() => url.open('vx-anna')}>
        open
      </button>
      <button type="button" onClick={() => url.open('vx-anna', 'nl')}>
        open in Dutch
      </button>
      <button type="button" onClick={() => url.openNew('authors')}>
        new
      </button>
      <button type="button" onClick={() => url.close()}>
        close
      </button>
      <button type="button" onClick={() => url.setLocale('nl')}>
        Dutch
      </button>
    </>
  );
}

function openProbe(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/data', element: <DataUrlProbe /> },
      { path: '/data/:collection', element: <DataUrlProbe /> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const at = (router: ReturnType<typeof openProbe>) => router.state.location.pathname + router.state.location.search;

describe('useDataUrl', () => {
  test('reads the collection, the open entry, the new-entry collection and the page language', () => {
    openProbe('/data/authors?entry=vx-anna&locale=nl');
    expect(screen.getByTestId('read').textContent).toBe(JSON.stringify(['authors', 'vx-anna', null, 'nl']));

    cleanup();
    openProbe('/data?new=authors');
    expect(screen.getByTestId('read').textContent).toBe(JSON.stringify([null, null, 'authors', null]));
  });

  test('opening an entry replaces a new-entry panel and keeps the page language unless given one', () => {
    const router = openProbe('/data?new=authors&locale=de');

    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(at(router)).toBe('/data?locale=de&entry=vx-anna');

    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    fireEvent.click(screen.getByRole('button', { name: 'open in Dutch' }));
    expect(at(router)).toBe('/data?locale=nl&entry=vx-anna');
  });

  test('keeps search parameters it does not own', () => {
    const router = openProbe('/data/authors?page=2');

    fireEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(at(router)).toBe('/data/authors?page=2&entry=vx-anna');

    fireEvent.click(screen.getByRole('button', { name: 'new' }));
    expect(at(router)).toBe('/data/authors?page=2&new=authors');

    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(at(router)).toBe('/data/authors?page=2');
  });

  test('gives the same moves on every render of one address', () => {
    const seen: DataUrl[] = [];
    function Rerendering() {
      const [, rerender] = useState(0);
      seen.push(useDataUrl());
      return (
        <button type="button" onClick={() => rerender((count) => count + 1)}>
          rerender
        </button>
      );
    }
    render(
      <RouterProvider
        router={createMemoryRouter([{ path: '/data', element: <Rerendering /> }], { initialEntries: ['/data'] })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'rerender' }));

    const [first, last] = [seen[0], seen.at(-1)];
    if (!first || !last || first === last) throw new Error(`expected two renders, got ${seen.length}`);
    expect([last.open, last.openNew, last.close, last.setLocale]).toEqual([
      first.open,
      first.openNew,
      first.close,
      first.setLocale,
    ]);
  });

  test('a new entry replaces the open entry, and closing keeps the page language', () => {
    const router = openProbe('/data/authors?entry=vx-anna');

    fireEvent.click(screen.getByRole('button', { name: 'Dutch' }));
    expect(at(router)).toBe('/data/authors?entry=vx-anna&locale=nl');

    fireEvent.click(screen.getByRole('button', { name: 'new' }));
    expect(at(router)).toBe('/data/authors?locale=nl&new=authors');

    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(at(router)).toBe('/data/authors?locale=nl');
  });
});

/** Stands in for the panel of entry vx-anna holding edits: shows whether the guard stopped the last move. */
function DirtyPanel({ dirty }: { dirty: boolean }) {
  const blocker = useUnsavedChangesGuard(dirty, false, 'vx-anna');
  return <output data-testid="blocker">{blocker.state}</output>;
}

function openPanel(path: string, dirty = true) {
  const router = createMemoryRouter([{ path: '/data/:collection', element: <DirtyPanel dirty={dirty} /> }], {
    initialEntries: [path],
  });
  render(<RouterProvider router={router} />);
  return router;
}

describe('leaving an entry with unsaved edits', () => {
  test.each([
    ['another entry', '/data/authors?entry=vx-bob'],
    ['a new entry', '/data/authors?new=authors'],
    ['no entry', '/data/authors'],
    ['another language', '/data/authors?entry=vx-anna&locale=nl'],
  ])('opening %s asks first', async (_move, next) => {
    const router = openPanel('/data/authors?entry=vx-anna');

    await act(() => router.navigate(next));

    expect(screen.getByTestId('blocker').textContent).toBe('blocked');
    expect(at(router)).toBe('/data/authors?entry=vx-anna');
  });

  test("putting the panel's own entry in place of a new one is not leaving", async () => {
    const router = openPanel('/data/authors?new=authors');

    await act(() => router.navigate('/data/authors?entry=vx-anna'));

    expect(screen.getByTestId('blocker').textContent).toBe('unblocked');
    expect(at(router)).toBe('/data/authors?entry=vx-anna');
  });

  test('another search parameter is not leaving', async () => {
    const router = openPanel('/data/authors?entry=vx-anna');

    await act(() => router.navigate('/data/authors?entry=vx-anna&page=2'));

    expect(screen.getByTestId('blocker').textContent).toBe('unblocked');
    expect(at(router)).toBe('/data/authors?entry=vx-anna&page=2');
  });

  test('an entry with nothing unsaved closes without asking', async () => {
    const router = openPanel('/data/authors?entry=vx-anna', false);

    await act(() => router.navigate('/data/authors'));

    expect(at(router)).toBe('/data/authors');
  });
});
