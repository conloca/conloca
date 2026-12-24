/// <reference lib="dom" />
/**
 * A Puck page edited live, where nothing waits for a Save, when the editor reads again what it holds: a return to the
 * tab does that. The text in the page's shared doc is saved as it is typed, so the editor owes the author exactly that
 * text, whatever those reads answer. It used to be built again from the text the page was opened with.
 *
 * The page is opened from the Pages list and every request runs through the real client, the real content router and the
 * content files on disk. Made up: Puck, by a stand-in that like Puck keeps the data it was mounted with; the host that
 * stores the shared doc, by a save of that doc through the same router; and the page entry of a server that co-edits,
 * which names a live edit's version only once the page itself was read.
 */
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { serializeDoc } from '@conloca/content-api/ydoc';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import * as puckCore from '@puckeditor/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import * as canvas from '../src/components/editor/PuckWithUntouchedMetadata.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { configureUI, getUIConfig, type UIConfig } from '../src/ui-config.js';
import { createFakeDocChannel } from './fake-doc-channel.js';

type Read = 'linked' | 'fragments' | 'body' | 'manifest';
type Answer = 'good' | 'dropped' | 401 | 403 | 503;

let root: string;
let api: FileSystemContentAPI;
let previousClient: ContentAPIClient;
let previousBindings: UIConfig['dataBindings'];
let puck: Mock<typeof canvas.PuckWithUntouchedMetadata>;
let resolve: Mock<typeof puckCore.resolveAllData>;
/** What the next reads answer, first asked first; every later one goes to the server. */
let answers: Partial<Record<Read, Answer[]>>;
/** The version the page itself was last read at: the one its entry names. */
let servedEtag: string | undefined;

/**
 * Puck as far as these tests go: the first block's fields, from data it takes only as it mounts, and the pages its
 * blocks can list, from the metadata it follows.
 */
function PuckFields({ data, metadata, onChange }: Parameters<typeof canvas.PuckWithUntouchedMetadata>[0]) {
  const [held, setHeld] = useState(data);
  const [block] = held.content ?? [];
  if (!block) return null;
  return (
    <>
      {['title', 'note'].map((name) => (
        <input
          key={name}
          aria-label={name}
          value={block.props[name]}
          onChange={(event) => {
            const props = { ...block.props, [name]: event.currentTarget.value };
            const next = { root: {}, ...held, content: [{ ...block, props }] };
            setHeld(next);
            onChange?.(next);
          }}
        />
      ))}
      <output>{JSON.stringify(metadata?.pages)}</output>
    </>
  );
}

function readOf({ method, url }: Request): Read | null {
  const { pathname } = new URL(url);
  if (method !== 'GET') return null;
  if (pathname === '/content') return 'linked';
  if (pathname === '/fragments') return 'fragments';
  if (pathname.endsWith('/en')) return 'body';
  return pathname.startsWith('/content/') ? 'manifest' : null;
}

/** The server's answer, with the page entry naming the version last served. */
async function withServedVersion(read: Read | null, response: Response): Promise<Response> {
  if (read === 'body') servedEtag = (await response.clone().json()).localized.etag;
  if (read !== 'manifest' || servedEtag === undefined) return response;
  const manifest = await response.json();
  manifest.locales.en.etag = servedEtag;
  return Response.json(manifest);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'live-reads-'));
  const sites = { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  await writeFile(join(root, 'sites.json'), JSON.stringify(sites));
  api = await FileSystemContentAPI.create({ contentRoot: root });
  const server = createContentAPIRouter(api);
  answers = {};
  servedEtag = undefined;
  const answering = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(input instanceof Request ? input.url : input, 'http://localhost'), init);
    const read = readOf(request);
    const answer = (read && answers[read]?.shift()) || 'good';
    if (answer === 'good') return withServedVersion(read, await server.request(request));
    if (answer === 'dropped') throw new TypeError('Connection lost');
    // As the content router words a failure.
    return Response.json({ error: { code: 'INTERNAL_ERROR', message: `Answered ${answer}` } }, { status: answer });
  };
  previousClient = getContentAPIClient();
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: 'http://localhost', fetch: Object.assign(answering, { preconnect: () => {} }) }),
  );
  previousBindings = getUIConfig().dataBindings;
  puck = spyOn(canvas, 'PuckWithUntouchedMetadata').mockImplementation((props) => <PuckFields {...props} />);
  // As in the browser, the blocks resolve on a later task, so the loading screen shows meanwhile.
  const { resolveAllData } = puckCore;
  resolve = spyOn(puckCore, 'resolveAllData').mockImplementation(async (data, config) => {
    await new Promise((done) => setTimeout(done));
    return resolveAllData(data, config);
  });
});

afterEach(async () => {
  cleanup();
  puck.mockRestore();
  resolve.mockRestore();
  configureUI({ docChannel: undefined, dataBindings: previousBindings });
  setContentAPIClient(previousClient);
  FileSystemContentAPI.clearCaches();
  await rm(root, { recursive: true, force: true });
});

const PAGE = {
  content: [{ type: 'Hero', props: { id: 'hero', title: 'First title', note: 'First note' } }],
  root: { props: {} },
  zones: {},
};

async function createPage(pathname: string, title: string): Promise<string> {
  const { id } = await api.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    meta: { title },
    locales: { en: { pathname, meta: { title }, content: { puckData: PAGE } } },
  });
  if (!id) throw new Error(`${pathname} was not created`);
  return id;
}

async function createFragment(name: string): Promise<void> {
  const { success } = await api.createContent({
    kind: 'fragment',
    collection: 'shared',
    type: 'mdx',
    name,
    locales: { en: { meta: { title: name }, content: { mdx: 'Hello\n' } } },
  });
  if (!success) throw new Error(`${name} was not created`);
}

/** What the editor shows of the block; null while no editor is up. */
function shown(): { title: string; note: string } | null {
  const title = screen.queryByLabelText<HTMLInputElement>('title');
  const note = screen.queryByLabelText<HTMLInputElement>('note');
  return title && note && { title: title.value, note: note.value };
}

/** Opens the page that lists the stories under `/blog/` from the Pages list, live, with the editor's own one retry. */
async function openLive(first: typeof answers = {}) {
  await createPage('/blog/first-story', 'First story');
  await createFragment('banner');
  const id = await createPage('/blog', 'Blog');
  answers = first;
  const fake = createFakeDocChannel({ puckData: PAGE });
  configureUI({
    docChannel: fake.channel,
    dataBindings: { siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/blog/' } } } },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: 1, retryDelay: 1 } },
  });
  client.setQueryData(['sites', 'default', 'pages', undefined], await getContentAPIClient().getSitePages('default'));
  const router = createMemoryRouter(
    [{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> }],
    { initialEntries: [`/pages/${id}`] },
  );
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(shown()?.title).toBe('First title'));
  await waitFor(() => expect(client.isFetching()).toBe(0));

  const stored = async () => (await api.getLocalized(id, 'en'))?.localized;
  /** Types into a field; the host stores the shared doc. */
  const type = async (name: 'title' | 'note', text: string) => {
    fireEvent.change(screen.getByLabelText(name), { target: { value: text } });
    const etag = (await stored())?.etag ?? '';
    const data = { content: serializeDoc(fake.parent(`puck:web:${id}:en#1`)) };
    expect(await getContentAPIClient().updateLocalized({ id, locale: 'en', etag, data })).toMatchObject({
      success: true,
    });
  };
  /** The block in the page's file. */
  const onServer = async () => {
    const { title, note } = (await stored())?.content.puckData.content[0].props ?? {};
    return { title, note };
  };
  /** Everything the editor holds is read again, as on a return to the tab. */
  const readAllAgain = async (next: typeof answers = {}) => {
    answers = next;
    await act(async () => {
      await client.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'sites' });
      // The cache tells the editor on the next task.
      await new Promise((done) => setTimeout(done));
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(Object.values(answers).flat()).toEqual([]);
  };
  return { readAllAgain, type, onServer };
}

const notice = () => screen.queryByText(/^Could not check for changes/);

describe('text typed into a page edited live', () => {
  test('is on screen and on the server after a failed read of the linked pages, after Try again and after one more edit', async () => {
    const { readAllAgain, type, onServer } = await openLive();
    await type('title', 'Typed title');
    const editor = screen.getByLabelText('title');

    await readAllAgain({ linked: [503, 503] });
    expect(notice()?.textContent).toContain('the pages and data this page shows. Your edits are still here.');
    expect(shown()).toEqual({ title: 'Typed title', note: 'First note' });
    expect(await onServer()).toEqual({ title: 'Typed title', note: 'First note' });

    // A story added meanwhile reaches the open editor.
    await createPage('/blog/second-story', 'Second story');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Second story'));
    await waitFor(() => expect(notice()).toBeNull());
    expect(shown()).toEqual({ title: 'Typed title', note: 'First note' });

    await type('note', 'Typed note');
    expect(shown()).toEqual({ title: 'Typed title', note: 'Typed note' });
    expect(await onServer()).toEqual({ title: 'Typed title', note: 'Typed note' });
    // The editor the author typed into, never a new one.
    expect(screen.getByLabelText('title') === editor).toBe(true);
  });

  test.each([
    ['good reads', {}],
    ['a failed read of the page itself', { body: [503, 503] }],
    ['a lost connection', { body: ['dropped', 'dropped'], linked: ['dropped', 'dropped'] }],
    ['a failed read of the fragments', { fragments: [503, 503] }],
  ] satisfies [string, typeof answers][])('stays in the same editor through %s', async (_reads, next) => {
    const { readAllAgain, type, onServer } = await openLive();
    await type('title', 'Typed title');
    const editor = screen.getByLabelText('title');
    await createFragment('footer');
    await createPage('/blog/second-story', 'Second story');

    await readAllAgain(next);
    expect(shown()).toEqual({ title: 'Typed title', note: 'First note' });
    await readAllAgain();
    await type('note', 'Typed note');
    await readAllAgain();

    expect(notice()).toBeNull();
    expect(shown()).toEqual({ title: 'Typed title', note: 'Typed note' });
    expect(await onServer()).toEqual({ title: 'Typed title', note: 'Typed note' });
    expect(screen.getByLabelText('title') === editor).toBe(true);
  });

  test.each([
    ['linked', 403],
    ['body', 401],
  ] as const)('is what the editor opens with after the %s read was refused with %p', async (read, status) => {
    const { readAllAgain, type, onServer } = await openLive();
    await type('title', 'Typed title');

    await readAllAgain({ [read]: [status, status] });
    expect(screen.getByRole('heading', { name: "This page didn't load" })).toBeTruthy();
    expect(shown()).toBeNull();
    await readAllAgain();

    await waitFor(() => expect(shown()).toEqual({ title: 'Typed title', note: 'First note' }));
    await type('note', 'Typed note');
    expect(await onServer()).toEqual({ title: 'Typed title', note: 'Typed note' });
  });

  test('is what the editor opens with once fragments that failed to load at first arrive', async () => {
    const { readAllAgain, type, onServer } = await openLive({ fragments: [503, 503] });
    await type('title', 'Typed title');

    await readAllAgain();

    await waitFor(() => expect(shown()).toEqual({ title: 'Typed title', note: 'First note' }));
    await type('note', 'Typed note');
    expect(await onServer()).toEqual({ title: 'Typed title', note: 'Typed note' });
  });
});
