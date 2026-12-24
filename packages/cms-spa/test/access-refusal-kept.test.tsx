/// <reference lib="dom" />
/**
 * An open page whose access is refused, while the editor's automatic retry of that read fails for another reason. The
 * retry's failure used to replace the refusal, so the page and its Save stayed as after a lost connection.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  APIClientError,
  ContentAPIClient,
  type ContentManifest,
  ErrorCodes,
  getContentAPIClient,
  type LocalizedEntry,
  setContentAPIClient,
} from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { $getRoot, $getSelection, $isRangeSelection, getNearestEditorFromDOMNode } from 'lexical';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { editorModules } from '../src/components/editor/editor-modules.js';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { configureUI, getUIConfig } from '../src/ui-config.js';

const version = {
  locale: 'en',
  pathname: '/home',
  etag: 'v1',
  meta: { title: 'Home' },
  created: '2026-01-01T00:00:00Z',
  modified: '2026-01-01T00:00:00Z',
};
const manifest: ContentManifest = {
  id: 'home',
  kind: 'page',
  type: 'mdx',
  site: 'default',
  collection: 'pages',
  locales: { en: version },
};
const entry: LocalizedEntry = { ...manifest, localized: { ...version, content: { mdx: 'Private text\n' } } };

type Answer = 'good' | 'dropped' | 401 | 403 | 503;
/** One of something for each read an open page makes. */
interface PerRead<T> {
  body: T;
  versions: T;
}
type Read = keyof PerRead<unknown>;
const KEYS: PerRead<string[]> = { body: ['content', 'home', 'en'], versions: ['content', 'home'] };

/** What the next reads answer, first asked first; every later read is good. */
let answers: PerRead<Answer[]>;

async function answer<T>(read: Read, good: T): Promise<T> {
  const next = answers[read].shift() ?? 'good';
  if (next === 'good') return good;
  throw next === 'dropped'
    ? new APIClientError('Connection lost', ErrorCodes.FETCH_ERROR, { kind: 'network' })
    : new APIClientError(`Answered ${next}`, ErrorCodes.FETCH_ERROR, { status: next });
}

class ScriptedClient extends ContentAPIClient {
  override getContentManifest = () => answer('versions', manifest);
  override getLocalized = () => answer('body', entry);
  override getLocalizedWithManifest = () => answer('body', entry);
  override getSitesConfig = async () => ({
    sites: { default: { defaultLocale: 'en', locales: ['en'] } },
    globalLocales: ['en'],
  });
}

let previous: ContentAPIClient;
beforeAll(async () => {
  await editorModules.mdxEditor();
});
beforeEach(() => {
  // The editor's own retry rule. The config is process-wide, and one an earlier test file left without that rule means
  // three retries: the third read is good and hides both scripted failures.
  configureUI({ readOnly: undefined });
  answers = { body: [], versions: [] };
  previous = getContentAPIClient();
  setContentAPIClient(new ScriptedClient());
});
afterEach(() => {
  cleanup();
  setContentAPIClient(previous);
});

/** Opens the page as the editor does, automatic retry included, and types into it. */
async function openDraft() {
  const wait = { ms: 1 };
  const { queries } = getUIConfig().queryClientOptions?.defaultOptions ?? {};
  const client = new QueryClient({ defaultOptions: { queries: { ...queries, retryDelay: () => wait.ms } } });
  const router = createMemoryRouter(
    [{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> }],
    { initialEntries: ['/pages/home'] },
  );
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await screen.findByText('Private text');
  const root = document.querySelector<HTMLElement>('[contenteditable]');
  const editor = getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('the editor is not mounted');
  await act(async () =>
    editor.update(
      () => {
        $getRoot().selectEnd();
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertText(' draft');
      },
      { discrete: true },
    ),
  );
  await waitFor(() => expect(root?.textContent).toBe('Private text draft'));
  /** Reads the page again, as a teammate's change makes the editor do; the reads answer `next`. */
  const readAgain = async (read: Read, ...next: Answer[]) => {
    answers[read] = next;
    await act(() => client.invalidateQueries({ queryKey: KEYS[read], exact: true }));
    expect(answers[read]).toEqual([]);
  };
  return { client, readAgain, wait };
}

const FAILED = "This page didn't load";
/** What an open page says once a read of it failed for a reason other than access. */
const STAYS_OPEN: PerRead<RegExp> = {
  body: /^Could not check for changes to this translation/,
  versions: /^Showing cached page versions/,
};
const draftShown = () => screen.queryByText('Private text draft') !== null;

async function expectRefused(status: number) {
  expect(await screen.findByRole('heading', { name: FAILED })).toBeTruthy();
  expect(screen.getByText(`Answered ${status}`)).toBeTruthy();
  expect(draftShown()).toBe(false);
  expect(screen.queryByRole('button', { name: 'Save' }) === null).toBe(true);
}

describe.each(['body', 'versions'] as const)("a refused read of the page's %s", (read) => {
  test.each([
    [403, 503],
    [401, 503],
    [403, 'dropped'],
    [403, 403],
    [503, 403],
  ] as const)('closes the page when the reads answer %p, then %p', async (first, retry) => {
    const { readAgain } = await openDraft();
    await readAgain(read, first, retry);
    await expectRefused(first === 503 ? 403 : first);
  });

  test('stays through later failures until a good read, which opens the page', async () => {
    const { client, readAgain } = await openDraft();
    await readAgain(read, 403, 403);
    await readAgain(read, 503, 'dropped');
    expect(client.getQueryState(KEYS[read])?.error).toMatchObject({ message: 'Answered 403' });
    await expectRefused(403);
    await readAgain(read, 'good');
    expect(await screen.findByText(/^Private text/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: FAILED }) === null).toBe(true);
  });

  test('counts when another read replaces its automatic retry', async () => {
    const { client, readAgain, wait } = await openDraft();
    wait.ms = 60_000;
    answers[read] = [403];
    void client.invalidateQueries({ queryKey: KEYS[read], exact: true });
    await waitFor(() => expect(client.getQueryState(KEYS[read])?.fetchFailureCount).toBe(1));
    wait.ms = 1;
    await readAgain(read, 503, 503);
    await expectRefused(403);
  });

  test.each([
    [503, 503],
    ['dropped', 'dropped'],
  ] as const)('is not assumed: the draft stays when the reads answer %p, then %p', async (first, retry) => {
    const { readAgain } = await openDraft();
    await readAgain(read, first, retry);
    expect(await screen.findByText(STAYS_OPEN[read])).toBeTruthy();
    expect(draftShown()).toBe(true);
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  test('is over once the automatic retry is good: the draft stays, through a later failure too', async () => {
    const { readAgain } = await openDraft();
    await readAgain(read, 403, 'good');
    await readAgain(read, 503, 503);
    expect(await screen.findByText(STAYS_OPEN[read])).toBeTruthy();
    expect(draftShown()).toBe(true);
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });
});
