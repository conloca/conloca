/// <reference lib="dom" />
/**
 * A list action that fails while its dialog is open.
 *
 * Each failure came up in an error dialog: stacked on the dialog that stayed open (a new entry the
 * server refused), or in place of the dialog, which closed and took the author's input with it (a
 * refused delete, rename or properties save). The reason now shows in the dialog the author acted
 * in, which stays open for a retry or Cancel.
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import { type CreateResult, getContentAPIClient } from '@conloca/content-api-client';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DataList } from '../src/components/pages/DataList.js';
import { FragmentList } from '../src/components/pages/FragmentList.js';
import { bioFields } from './fixtures/typia/host-schemas.js';
import { renderWithProviders, setupTestAPI, testApi } from './test-utils.js';

const REFUSAL = 'The store is read-only';
const STALE = 'This entry has been modified by someone else. Would you like to reload and try again?';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  testApi?.clear();
});

/** The alert inside the one open dialog; an error dialog on top would make it two (and hide the lower one). */
async function dialogAlert() {
  const [dialog, ...stacked] = await screen.findAllByRole('dialog', { hidden: true });
  expect(stacked).toHaveLength(0);
  if (!dialog) throw new Error('no dialog is open');
  return within(dialog).findByRole('alert');
}

function refuseDeletes(reason: 'delete_error' | 'stale_write') {
  const spy = spyOn(getContentAPIClient(), 'deleteContent').mockResolvedValue({
    success: false,
    reason,
    error: new Error(REFUSAL),
  });
  onTestFinished(() => spy.mockRestore());
}

function refuseUpdates() {
  const spy = spyOn(getContentAPIClient(), 'updateLocalized').mockResolvedValue({
    success: false,
    reason: 'write_error',
    error: new Error(REFUSAL),
  });
  onTestFinished(() => spy.mockRestore());
}

/** The fragments list with one fragment, 'Hero Fragment', and its More actions menu open. */
async function openFragmentActions() {
  await testApi.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type: 'mdx',
    name: 'hero',
    meta: { title: 'Hero Fragment' },
    locales: { en: { meta: { title: 'Hero Fragment' }, content: { mdx: '# Hero' } } },
  });
  renderWithProviders(<FragmentList />, {}, false);
  await screen.findByText('Hero Fragment');
  fireEvent.click(screen.getByRole('button', { name: /more actions/i }));
}

/** The data list with one author, 'Anna', and its More actions menu open. */
async function openAuthorActions() {
  const created = await testApi.createContent({
    kind: 'data',
    collection: 'authors',
    type: 'json',
    name: 'anna',
    meta: { title: 'Anna' },
    locales: { en: { meta: { title: 'Anna' }, content: { data: { name: 'Anna' } } } },
  });
  renderWithProviders(<DataList dataSchemas={{ authors: bioFields }} />, {}, false);
  fireEvent.click(await screen.findByTestId(`data-title-${created.id}`));
  fireEvent.click(screen.getByRole('button', { name: /more actions/i }));
}

describe('the fragments list', () => {
  test('a refused delete says why in the delete dialog, which stays open', async () => {
    refuseDeletes('delete_error');
    await openFragmentActions();
    fireEvent.click(await screen.findByText('Delete'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));

    expect((await dialogAlert()).textContent).toBe(REFUSAL);
    expect(screen.getByTestId('delete-confirm-message')).toBeTruthy();
  });

  test('a stale delete offers the reload in the delete dialog', async () => {
    refuseDeletes('stale_write');
    await openFragmentActions();
    fireEvent.click(await screen.findByText('Delete'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));

    const alert = await dialogAlert();
    expect(alert.textContent).toContain(STALE);
    expect(within(alert).getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  test('a refused rename says why in the rename dialog and keeps the typed name', async () => {
    refuseUpdates();
    await openFragmentActions();
    fireEvent.click(await screen.findByText('Rename'));
    fireEvent.change(screen.getByTestId('fragment-name-input'), { target: { value: 'banner' } });
    fireEvent.click(screen.getByTestId('rename-fragment-submit'));

    expect((await dialogAlert()).textContent).toBe(REFUSAL);
    expect(screen.getByTestId('fragment-name-input')).toHaveValue('banner');
  });

  test('a refused properties save says why in the properties dialog', async () => {
    refuseUpdates();
    await openFragmentActions();
    fireEvent.click(await screen.findByText('Properties'));
    fireEvent.click(screen.getByTestId('save-properties-submit'));

    expect((await dialogAlert()).textContent).toBe(REFUSAL);
  });
});

describe('the data list', () => {
  test('a refused delete says why in the delete dialog, which stays open', async () => {
    refuseDeletes('delete_error');
    await openAuthorActions();
    fireEvent.click(await screen.findByText('Delete'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));

    expect((await dialogAlert()).textContent).toBe(REFUSAL);
    expect(screen.getByTestId('delete-confirm-message')).toBeTruthy();
  });

  test('a refused properties save says why in the properties dialog', async () => {
    refuseUpdates();
    await openAuthorActions();
    fireEvent.click(await screen.findByText('Properties'));
    fireEvent.click(screen.getByTestId('save-properties-submit'));

    expect((await dialogAlert()).textContent).toBe(REFUSAL);
  });

  test('a new entry whose name is taken says so in the create dialog', async () => {
    await testApi.createContent({
      kind: 'data',
      collection: 'authors',
      type: 'json',
      name: 'john-doe',
      meta: { title: 'John Doe' },
      locales: { en: { meta: { title: 'John Doe' }, content: { data: {} } } },
    });
    renderWithProviders(<DataList dataSchemas={{ authors: bioFields }} />, {}, false);
    fireEvent.click(await screen.findByTestId('new-data-button'));
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'John Doe' } });
    fireEvent.click(screen.getByTestId('create-data-submit'));

    expect((await dialogAlert()).textContent).toBe('Data name john-doe already exists in collection authors');
    expect(screen.getByTestId('create-data-dialog')).toBeTruthy();
  });

  test('a new entry the server refuses says why in its editor dialog', async () => {
    const spy = spyOn(getContentAPIClient(), 'createContent').mockResolvedValue({
      success: false,
      reason: 'write_error',
      error: new Error(REFUSAL),
    });
    onTestFinished(() => spy.mockRestore());
    renderWithProviders(<DataList dataSchemas={{ authors: bioFields }} />, {}, false);
    fireEvent.click(await screen.findByTestId('new-data-button'));
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByTestId('create-data-submit'));
    await screen.findByTestId('edit-data-dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect((await dialogAlert()).textContent).toBe(REFUSAL);
    expect(screen.getByTestId('edit-data-dialog')).toBeTruthy();
  });

  test('a new entry being created keeps its editor open until the refusal shows there', async () => {
    const answer = Promise.withResolvers<CreateResult>();
    const spy = spyOn(getContentAPIClient(), 'createContent').mockReturnValue(answer.promise);
    onTestFinished(() => spy.mockRestore());
    renderWithProviders(<DataList dataSchemas={{ authors: bioFields }} />, {}, false);
    fireEvent.click(await screen.findByTestId('new-data-button'));
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByTestId('create-data-submit'));
    const editor = await screen.findByTestId('edit-data-dialog');
    fireEvent.click(within(editor).getByRole('button', { name: 'Save' }));

    // A plain property: a failing toBeDisabled() makes bun's expect pretty-print the element, which blocks for seconds.
    await waitFor(() => expect(within(editor).getByRole('button', { name: 'Close' })).toHaveProperty('disabled', true));
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(screen.getByTestId('edit-data-dialog')).toBeTruthy();

    await act(async () => answer.resolve({ success: false, reason: 'write_error', error: new Error(REFUSAL) }));
    expect((await dialogAlert()).textContent).toBe(REFUSAL);
  });

  test('the create dialog stays open while it reads the names, then says why the read failed', async () => {
    const client = getContentAPIClient();
    const listData = client.getData.bind(client);
    const read = Promise.withResolvers<void>();
    const spy = spyOn(client, 'getData').mockImplementation(async (collection, locale) => {
      // Only the name lookup waits and fails: the list itself loads at once.
      if (!collection) return listData(collection, locale);
      await read.promise;
      throw new Error('offline');
    });
    onTestFinished(() => spy.mockRestore());
    renderWithProviders(<DataList dataSchemas={{ authors: bioFields }} />, {}, false);
    fireEvent.click(await screen.findByTestId('new-data-button'));
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByTestId('create-data-submit'));

    const dialog = screen.getByTestId('create-data-dialog');
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByTestId('create-data-dialog')).toBeTruthy();

    await act(async () => read.resolve());
    expect((await dialogAlert()).textContent).toBe('Failed to create data entry. Please try again.');
  });
});
