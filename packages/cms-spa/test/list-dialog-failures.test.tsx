/// <reference lib="dom" />
/**
 * A fragments list action that fails while its dialog is open.
 *
 * Each failure came up in an error dialog in place of the dialog, which closed and took the
 * author's input with it (a refused delete, rename or properties save). The reason now shows in
 * the dialog the author acted in, which stays open for a retry or Cancel. (The Data page's own
 * refusals: data-delete and data-new-entry tests.)
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, spyOn, test } from 'bun:test';
import { getContentAPIClient } from '@conloca/content-api-client';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { FragmentList } from '../src/components/pages/FragmentList.js';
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

/** Picks Delete in the open menu and confirms, once the dialog knows which pages use the fragment. */
async function confirmDelete() {
  fireEvent.click(await screen.findByText('Delete'));
  const confirm = screen.getByRole('button', { name: 'Confirm Delete' });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
}

describe('the fragments list', () => {
  test('a refused delete says why in the delete dialog, which stays open', async () => {
    refuseDeletes('delete_error');
    await openFragmentActions();
    await confirmDelete();

    expect((await dialogAlert()).textContent).toBe(REFUSAL);
    expect(screen.getByTestId('delete-confirm-message')).toBeTruthy();
  });

  test('a stale delete offers the reload in the delete dialog', async () => {
    refuseDeletes('stale_write');
    await openFragmentActions();
    await confirmDelete();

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
