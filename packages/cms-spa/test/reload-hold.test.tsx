/// <reference lib="dom" />
/** The local dev server wants the editor to load again while a window is open: typed text in it comes first. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { FieldConflictPicker } from '../src/components/conflicts/FieldConflictPicker.js';
import { CreatePageDialog } from '../src/components/dialogs/CreatePageDialog.js';
import { PageMetadataDialog } from '../src/components/dialogs/PageMetadataDialog.js';
import { AssetDetailSidebar } from '../src/components/media/AssetDetailSidebar.js';
import { ReloadHold } from '../src/components/ReloadHold.js';

const NOTICE = 'The editor will load again once your changes are saved or discarded.';

/** How the server answers a write; a read finds nothing in use and every path free. */
let answerWrite: () => Response | Promise<Response>;

beforeEach(() => {
  answerWrite = () => Response.json({});
  const answer = async (_url: URL | RequestInfo, init?: RequestInit) =>
    init?.method === 'PATCH' ? answerWrite() : Response.json({ usage: [], available: true });
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: '/__cms/api', fetch: Object.assign(answer, { preconnect() {} }) }),
  );
});

afterEach(cleanup);

/** An editor with the window `show` makes open, until that closes itself. */
function openWindow(show: (close: () => void) => ReactNode) {
  function Editor() {
    const [open, setOpen] = useState(true);
    return open && show(() => setOpen(false));
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Editor />
      <ReloadHold />
    </QueryClientProvider>,
  );
}

const pageSettings = (close: () => void) => (
  <PageMetadataDialog
    open
    onOpenChange={close}
    onSave={() => {}}
    page={{ title: 'Home', description: '', pathname: '/', publishDate: null, unpublishDate: null }}
  />
);

const mediaDetails = (close: () => void) => (
  <AssetDetailSidebar
    asset={{
      filename: 'hero.png',
      originalName: 'hero.png',
      mimeType: 'image/png',
      size: 1,
      folder: '/',
      uploadedAt: '2026-01-01T00:00:00.000Z',
    }}
    onClose={close}
  />
);

/** Asks to load the editor again as astro-cms does, and answers whether it may by now. */
async function askToReload() {
  const waitingFor: Promise<void>[] = [];
  act(() => void window.dispatchEvent(new CustomEvent('conloca:before-reload', { detail: waitingFor })));
  let allowed = false;
  void Promise.all(waitingFor).then(() => {
    allowed = true;
  });
  await act(() => Promise.resolve());
  return () => allowed;
}

/** Longer than the editor takes to notice that a window has closed. */
const aWhile = () => act(() => new Promise((resolve) => setTimeout(resolve, 400)));

test.each([
  ['Page settings', pageSettings, 'Description', 'Cancel'],
  ['a new page', (close: () => void) => <CreatePageDialog open onOpenChange={close} />, 'Title', 'Cancel'],
  ['media details', mediaDetails, 'Alt Text', 'Close'],
])(
  'a reload waits while %s holds typed text, says so there, and goes on once it closes',
  async (_, show, field, end) => {
    openWindow(show);
    fireEvent.input(await screen.findByLabelText(field), { target: { value: 'Everything we bake' } });

    const isAllowed = await askToReload();
    await aWhile();
    expect(isAllowed()).toBe(false);
    expect(screen.getByRole('dialog').textContent).toContain(NOTICE);

    fireEvent.click(screen.getByRole('button', { name: end }));
    await waitFor(() => expect(isAllowed()).toBe(true));
    await waitFor(() => expect(screen.queryByText(NOTICE) === null).toBe(true));
  },
);

test('a saved window lets the reload go on', async () => {
  openWindow(pageSettings);
  fireEvent.input(await screen.findByLabelText('Description'), { target: { value: 'Everything we bake' } });
  const isAllowed = await askToReload();

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(isAllowed()).toBe(true));
});

test('a field saved as it is left lets the reload go on, with its window still open', async () => {
  openWindow(mediaDetails);
  const alt = await screen.findByLabelText('Alt Text');
  fireEvent.input(alt, { target: { value: 'Our team at work' } });
  const isAllowed = await askToReload();
  await aWhile();
  expect(isAllowed()).toBe(false);

  fireEvent.blur(alt);
  await waitFor(() => expect(isAllowed()).toBe(true));
  expect(alt).toHaveValue('Our team at work');
});

test('a value typed to settle a field two people changed holds a reload', async () => {
  const conflict = { anchor: 'meta.title', base: 'House', ours: 'Home', theirs: 'Start' };
  openWindow(() => (
    <FieldConflictPicker
      conflict={conflict}
      label={{ field: 'Title', component: null }}
      sourceLabel="from GitHub"
      onPick={() => {}}
    />
  ));
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect((await askToReload())()).toBe(true);
  fireEvent.input(screen.getByLabelText('New value for Title'), { target: { value: 'Our bakery' } });
  const isAllowed = await askToReload();
  await aWhile();
  expect(isAllowed()).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(isAllowed()).toBe(true));
});

test('a window that was only opened does not hold a reload', async () => {
  openWindow(pageSettings);
  await screen.findByLabelText('Description');

  expect((await askToReload())()).toBe(true);
  expect(screen.queryByText(NOTICE) === null).toBe(true);
});

test('a reload waits, as the window does, for a save under way when it is closed', async () => {
  const save = Promise.withResolvers<Response>();
  answerWrite = () => save.promise;
  openWindow(mediaDetails);
  const alt = await screen.findByLabelText('Alt Text');
  fireEvent.input(alt, { target: { value: 'Our team at work' } });
  const isAllowed = await askToReload();

  fireEvent.blur(alt);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  await aWhile();
  expect(isAllowed()).toBe(false);
  expect(alt.isConnected).toBe(true);

  save.resolve(Response.json({}));
  await waitFor(() => expect(alt.isConnected).toBe(false));
  await waitFor(() => expect(isAllowed()).toBe(true));
});
