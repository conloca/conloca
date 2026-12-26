/// <reference lib="dom" />
/**
 * A page saved with Save whose blocks show other pages, when a later read of those pages fails. The editor used to give
 * way to a failure screen and come back with the blocks the page was opened with, so the next Save stored them over the
 * saved ones. Every request runs through the real client, the real content router and the content files on disk.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import { requestEditorChrome } from '../src/editor-chrome.js';
import { isOpenEditorDirty } from '../src/editor-flush.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { configureUI, getUIConfig, type UIConfig } from '../src/ui-config.js';

type Answer = 'good' | 'dropped' | 401 | 403 | 500 | 503;
/** What the next reads of an open page answer, first asked first; every later one goes to the server. */
interface Answers {
  /** The pages its blocks show. */
  linked: Answer[];
  /** Its own content. */
  body: Answer[];
}

let root: string;
let api: FileSystemContentAPI;
let previousClient: ContentAPIClient;
let previousBindings: UIConfig['dataBindings'];
let answers: Answers;
/** How many saves the server has taken. */
let saves: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'linked-data-failure-'));
  const sites = { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  await writeFile(join(root, 'sites.json'), JSON.stringify(sites));
  api = await FileSystemContentAPI.create({ contentRoot: root });
  const server = createContentAPIRouter(api);
  answers = { linked: [], body: [] };
  saves = 0;
  const answering = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(input instanceof Request ? input.url : input, 'http://localhost'), init);
    const { pathname } = new URL(request.url);
    const read = pathname === '/content' ? 'linked' : pathname.endsWith('/en') ? 'body' : null;
    const answer = (request.method === 'GET' && read && answers[read].shift()) || 'good';
    if (answer === 'good') {
      const response = await server.request(request);
      if (request.method === 'PUT' && response.ok) saves += 1;
      return response;
    }
    if (answer === 'dropped') throw new TypeError('Connection lost');
    // As the content router words a failure.
    return Response.json({ error: { code: 'INTERNAL_ERROR', message: `Answered ${answer}` } }, { status: answer });
  };
  previousClient = getContentAPIClient();
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: 'http://localhost', fetch: Object.assign(answering, { preconnect: () => {} }) }),
  );
  previousBindings = getUIConfig().dataBindings;
  configureUI({
    // Blocks are saved with Save only inside a host; on local files the page saves by itself.
    hosted: true,
    embeddedChrome: true,
    dataBindings: { siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/blog/' } } } },
  });
});

afterEach(async () => {
  cleanup();
  configureUI({ dataBindings: previousBindings });
  setContentAPIClient(previousClient);
  FileSystemContentAPI.clearCaches();
  await rm(root, { recursive: true, force: true });
});

const blocks = (id: string) => ({ content: [{ type: 'Test', props: { id } }], root: { props: {} }, zones: {} });

async function createPage(pathname: string, title: string): Promise<string> {
  const { id } = await api.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'puck',
    meta: { title },
    locales: { en: { pathname, meta: { title }, content: { puckData: blocks('original') } } },
  });
  if (!id) throw new Error(`${pathname} was not created`);
  return id;
}

/** Opens a page that lists the stories under `/blog/`, with the editor's own rule of one automatic retry. */
async function openBlog() {
  await createPage('/blog/first-story', 'First story');
  const id = await createPage('/blog', 'Blog');
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: 1, retryDelay: 1 } },
  });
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
  await waitFor(() => expect(shown()).toBe('original'));
  /** Reads again, as a return to the tab does; the reads answer `next`. */
  const readAgain = async (read: keyof Answers, ...next: Answer[]) => {
    answers[read] = next;
    await act(async () => {
      await client.invalidateQueries({ queryKey: read === 'linked' ? ['data', 'context'] : ['content', id, 'en'] });
      // The cache tells the editor on the next task.
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(answers[read]).toEqual([]);
  };
  /** The block in the page's file. */
  const stored = async () => blockOf((await api.getLocalized(id, 'en'))?.localized.content.puckData);
  return { readAgain, stored };
}

function blockOf(data: { content?: { props: { id?: string } }[] } | undefined): string | undefined {
  return data?.content?.[0]?.props.id;
}

/** The block on the canvas; undefined while there is no editor. */
function shown(): string | undefined {
  const canvas = screen.queryByTestId('mock-puck-data');
  return canvas ? blockOf(JSON.parse(canvas.textContent ?? '{}')) : undefined;
}

async function edit() {
  fireEvent.click(screen.getByTestId('mock-puck-change'));
  await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
}

/** Saves what the editor holds, edited or not. */
async function save() {
  const before = saves;
  act(() => requestEditorChrome({ action: 'save' }));
  await waitFor(() => expect(saves).toBe(before + 1));
  await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
}

const failed = () => screen.queryByRole('heading', { name: "This page didn't load" }) !== null;
const listed = () => screen.queryByTestId('mock-puck-metadata')?.textContent ?? '';

describe('a saved page whose linked pages fail to load', () => {
  test.each([
    [500, 500],
    [503, 503],
    ['dropped', 'dropped'],
    [403, 403],
    [401, 503],
  ] as const)(
    'shows the saved text once they load again, and the next Save keeps it: %p, then %p',
    async (first, retry) => {
      const { readAgain, stored } = await openBlog();
      await edit();
      await save();
      expect(await stored()).toBe('changed');

      await readAgain('linked', first, retry);
      await readAgain('linked', 'good');

      await waitFor(() => expect(shown()).toBe('changed'));
      await save();
      expect(await stored()).toBe('changed');
    },
  );

  test.each([503, 403] as const)('does so when a story was added meanwhile, after a %p', async (status) => {
    const { readAgain, stored } = await openBlog();
    await edit();
    await save();

    await readAgain('linked', status, status);
    await createPage('/blog/second-story', 'Second story');
    await readAgain('linked', 'good');

    await waitFor(() => expect(listed()).toContain('Second story'));
    await waitFor(() => expect(shown()).toBe('changed'));
    await save();
    expect(await stored()).toBe('changed');
  });

  test('stays on the saved text through a failed read of the page itself', async () => {
    const { readAgain, stored } = await openBlog();
    await edit();
    await save();
    const editor = screen.getByTestId('mock-puck-data');

    await readAgain('body', 'dropped', 'dropped');
    expect(failed()).toBe(false);
    expect(screen.getByText(/^Could not check for changes/)).toBeTruthy();
    await readAgain('body', 'good');

    await waitFor(() => expect(screen.queryByText(/^Could not check for changes/) === null).toBe(true));
    expect(screen.getByTestId('mock-puck-data') === editor).toBe(true);
    expect(shown()).toBe('changed');
    await save();
    expect(await stored()).toBe('changed');
  });
});

describe('unsaved edits when the linked pages fail to load', () => {
  test.each([500, 503, 'dropped'] as const)('stay, with a word and a way to try again: %p', async (answer) => {
    const { readAgain, stored } = await openBlog();
    await edit();

    await readAgain('linked', answer, answer);
    expect(shown()).toBe('changed');
    expect(screen.getByText(/^Could not check for changes to the pages and data this page shows/)).toBeTruthy();

    // A story added meanwhile shows without taking the edits.
    await createPage('/blog/second-story', 'Second story');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(listed()).toContain('Second story'));
    await waitFor(() => expect(screen.queryByText(/^Could not check for changes/) === null).toBe(true));
    expect(shown()).toBe('changed');
    expect(isOpenEditorDirty()).toBe(true);

    await save();
    expect(await stored()).toBe('changed');
    await waitFor(() => expect(shown()).toBe('changed'));
  });

  test.each([
    [403, 403],
    [403, 503],
    [401, 'dropped'],
  ] as const)('do not keep a page open whose linked pages are refused: %p, then %p', async (first, retry) => {
    const { readAgain } = await openBlog();
    await edit();
    await readAgain('linked', first, retry);
    expect(failed()).toBe(true);
    expect(screen.getByText(`Answered ${first}`)).toBeTruthy();
    expect(shown()).toBeUndefined();
  });
});
