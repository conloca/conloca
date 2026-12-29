import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, InMemoryContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient, setContentAPIClient, videoRefusal } from '@conloca/content-api-client';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ImagePicker } from '../src/components/media/ImagePicker.js';
import { MediaPage } from '../src/components/pages/MediaPage.js';

const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (c) => c.charCodeAt(0));
const gif = (name: string) => new File([GIF], name, { type: 'image/gif' });
/** Longer than the window shows a finished upload before it closes. */
const pastClosing = () => act(() => new Promise((resolve) => setTimeout(resolve, 2300)));
const lostAnswer = () => new TypeError('Failed to fetch');

function show(screenUnderTest = <MediaPage />) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}>{screenUnderTest}</QueryClientProvider>);
}

async function openWindow() {
  const openers = await screen.findAllByRole('button', { name: 'Upload' });
  if (openers[0]) fireEvent.click(openers[0]);
  return screen.findByRole('dialog', { name: 'Upload Assets' });
}

const uploadWindow = () => screen.queryByRole('dialog', { name: 'Upload Assets' });

function pick(...files: File[]) {
  const input = uploadWindow()?.querySelector('input[type="file"]');
  if (!input) throw new Error('the window takes no file now');
  fireEvent.change(input, { target: { files } });
}

const press = (name: string) =>
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Upload Assets' })).getByRole('button', { name }));
const altField = () => screen.getByLabelText<HTMLInputElement>('Alt Text');
const typeAlt = (value: string) => fireEvent.change(altField(), { target: { value } });

/** The upload window over the media library, sending to the real content API and its files on disk. */
describe('the upload window', () => {
  let root: string;
  let client: ContentAPIClient;
  /** What happens to an upload on its way: `send` hands it to the server. */
  let onUpload: (name: string, send: () => Promise<Response>) => Promise<Response>;
  let sent: string[];

  beforeEach(async () => {
    root = join(tmpdir(), `conloca-upload-window-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const [assetsPath, contentRoot] = [join(root, 'assets'), join(root, 'content')];
    await Promise.all([mkdir(assetsPath, { recursive: true }), mkdir(contentRoot, { recursive: true })]);
    const api = new InMemoryContentAPI({
      sites: { default: { locales: ['en'], defaultLocale: 'en' } },
      globalLocales: ['en'],
    });
    const router = createContentAPIRouter(api, { assetsPath, contentRoot });
    onUpload = (_name, send) => send();
    sent = [];
    const fetchRouter = async (input: RequestInfo | URL, init?: RequestInit) => {
      const file = init?.body instanceof FormData ? init.body.get('file') : null;
      if (!(file instanceof File)) return router.request(input, init);
      sent.push(file.name);
      return onUpload(file.name, async () => router.request(input, init));
    };
    client = new ContentAPIClient({
      baseUrl: 'http://localhost:4321',
      fetch: Object.assign(fetchRouter, { preconnect: () => {} }),
    });
    setContentAPIClient(client);
  });

  afterEach(async () => {
    onlineManager.setOnline(true);
    await rm(root, { recursive: true, force: true });
  });

  const stored = async () => (await client.listAssets()).assets.map(({ filename }) => filename).toSorted();

  test.each([
    ['the media page', <MediaPage key="page" />],
    ['the image picker', <ImagePicker key="picker" isOpen onSelect={() => {}} onClose={() => {}} />],
  ])(
    'over %s stays open while files upload, so Escape cannot leave them to close the next window',
    async (_where, over) => {
      const held = Promise.withResolvers<void>();
      onUpload = (_name, send) => held.promise.then(send);
      show(over);
      const dialog = await openWindow();
      pick(gif('one.gif'), gif('two.gif'));
      await screen.findByText('Uploading 2 files...');

      fireEvent.keyDown(dialog, { key: 'Escape' });
      await pastClosing();
      expect(uploadWindow()).not.toBeNull();

      held.resolve();
      await screen.findByText('Upload complete: 2/2 succeeded');
      await waitFor(() => expect(uploadWindow()).toBeNull(), { timeout: 4000 });
      expect(await stored()).toEqual(['one.gif', 'two.gif']);
    },
  );

  test('keeps a picture and its text picked just after other files finished, and stores that text', async () => {
    show();
    await openWindow();
    pick(gif('one.gif'), gif('two.gif'));
    await screen.findByText('Upload complete: 2/2 succeeded');

    pick(gif('office.gif'));
    typeAlt('Our office, seen from the river');
    await pastClosing();
    expect(altField().value).toBe('Our office, seen from the river');

    press('Upload');
    await waitFor(() => expect(uploadWindow()).toBeNull());
    expect((await client.getAsset('office.gif'))?.alt).toBe('Our office, seen from the river');
  });

  test('names each file that was not stored, says why, and stays until it is closed', async () => {
    onUpload = (name, send) =>
      name === 'two.gif'
        ? Promise.resolve(Response.json({ error: { message: 'The disk is full.' } }, { status: 500 }))
        : send();
    show(<ImagePicker isOpen onSelect={() => {}} onClose={() => {}} />);
    await openWindow();
    pick(gif('one.gif'), gif('two.gif'), gif('three.gif'), new File([], 'clip.mov'));

    await screen.findByText('Upload complete: 2/4 succeeded');
    await pastClosing();
    expect(
      within(screen.getByRole('dialog', { name: 'Upload Assets' }))
        .getAllByRole('listitem')
        .map((line) => line.textContent)
        .toSorted(),
    ).toEqual([videoRefusal('clip.mov'), 'two.gif: The disk is full.']);
    expect(await stored()).toEqual(['one.gif', 'three.gif']);
    // Closed and opened again, it starts afresh.
    press('Cancel');
    await waitFor(() => expect(uploadWindow()).toBeNull());
    await openWindow();
    expect(screen.queryByText(/two\.gif/)).toBeNull();
  });

  test('shows nothing of a refused file beside the next one', async () => {
    onUpload = () =>
      Promise.resolve(Response.json({ error: { message: 'a.gif could not be read.' } }, { status: 422 }));
    show();
    const dialog = await openWindow();
    pick(gif('a.gif'));
    press('Upload');
    await screen.findByText('a.gif could not be read.');

    press('Clear');
    pick(gif('b.gif'));
    expect(screen.queryByText('a.gif could not be read.')).toBeNull();

    press('Upload');
    await screen.findByText('a.gif could not be read.');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(uploadWindow()).toBeNull());
    await openWindow();
    pick(gif('b.gif'));
    expect(screen.queryByText('a.gif could not be read.')).toBeNull();
  });

  test('says that no answer arrived when it is lost, keeps the text, and lists what the server stored', async () => {
    onUpload = async (_name, send) => {
      await send();
      throw lostAnswer();
    };
    show();
    await openWindow();
    pick(gif('office.gif'));
    typeAlt('Our office');
    press('Upload');

    await screen.findByText('No answer arrived. Check the media list before you try again.');
    expect(altField().value).toBe('Our office');
    expect(sent).toEqual(['office.gif']);
    await waitFor(() => expect(screen.getAllByTitle('office.gif').length).toBeGreaterThan(0));
    expect((await client.getAsset('office.gif'))?.alt).toBe('Our office');
  });

  test.each([1, 3])('says at once offline that %d did not go, and sends nothing on reconnect', async (count) => {
    onUpload = () => Promise.reject(lostAnswer());
    show();
    await openWindow();
    act(() => onlineManager.setOnline(false));
    pick(...['one.gif', 'two.gif', 'three.gif'].slice(0, count).map(gif));
    if (count === 1) press('Upload');

    expect(await screen.findAllByText(/No answer arrived\. Check the media list/)).toHaveLength(count);
    onUpload = (_name, send) => send();
    act(() => onlineManager.setOnline(true));
    await pastClosing();
    expect(sent).toHaveLength(count);
    expect(await stored()).toEqual([]);
  });

  test('offline, an address says at once that it was not imported, and is not sent on reconnect', async () => {
    const asked: string[] = [];
    client.importAssetUrl = (url) => {
      asked.push(url);
      return Promise.reject(lostAnswer());
    };
    show();
    await openWindow();
    act(() => onlineManager.setOnline(false));
    fireEvent.click(screen.getByRole('tab', { name: 'From URL' }));
    fireEvent.change(await screen.findByLabelText('Image URL'), { target: { value: 'https://example.com/a.gif' } });
    press('Import');

    await screen.findByText('No answer arrived. Check the media list before you try again.');
    act(() => onlineManager.setOnline(true));
    await pastClosing();
    expect(asked).toEqual(['https://example.com/a.gif']);
    expect(screen.getByLabelText<HTMLInputElement>('Image URL').value).toBe('https://example.com/a.gif');
  });

  test('keeps an address and text typed under From URL while files upload beside them', async () => {
    show();
    await openWindow();
    fireEvent.click(screen.getByRole('tab', { name: 'From URL' }));
    fireEvent.change(await screen.findByLabelText('Image URL'), { target: { value: 'https://example.com/a.gif' } });
    typeAlt('A river');
    fireEvent.click(screen.getByRole('tab', { name: 'Upload file' }));
    await screen.findByText(/Drag and drop images here/);
    pick(gif('one.gif'), gif('two.gif'));
    await screen.findByText('Upload complete: 2/2 succeeded');
    await pastClosing();

    pick(gif('river.gif'));
    expect(altField().value).toBe('A river');
    press('Upload');
    await screen.findByText('Upload complete: 1/1 succeeded');
    await pastClosing();
    fireEvent.click(screen.getByRole('tab', { name: 'From URL' }));
    expect((await screen.findByLabelText<HTMLInputElement>('Image URL')).value).toBe('https://example.com/a.gif');
    expect((await client.getAsset('river.gif'))?.alt).toBe('A river');
  });

  test("stores a teammate's file of the same name beside this one, each with its own text", async () => {
    onUpload = async (_name, send) => {
      onUpload = (_other, sendOther) => sendOther();
      const theirs = new FormData();
      theirs.append('file', gif('office.gif'));
      theirs.append('alt', 'Their office');
      const [answer] = await Promise.all([send(), client.uploadAsset(theirs)]);
      return answer;
    };
    show();
    await openWindow();
    pick(gif('office.gif'));
    typeAlt('Our office');
    press('Upload');
    await waitFor(() => expect(uploadWindow()).toBeNull());

    const { assets } = await client.listAssets();
    expect(new Set(assets.map(({ alt }) => alt))).toEqual(new Set(['Our office', 'Their office']));
  });
});
