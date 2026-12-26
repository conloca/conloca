/// <reference lib="dom" />
/**
 * A page that holds unsaved text when one of its reads is refused: the sign-in expired (401) or the access was removed
 * (403). The page closes, but the author's text used to go with it, without a word. Every request runs
 * through the real client, the real content router and the content files on disk; the server knows its reader by the
 * header a sign-in proxy sets. Made up: the refusals, and Puck, by a stand-in that like Puck keeps the data it was
 * mounted with.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { $getRoot, $getSelection, $isRangeSelection, getNearestEditorFromDOMNode, type RangeSelection } from 'lexical';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { editorModules } from '../src/components/editor/editor-modules.js';
import { PageEditorWrapper } from '../src/components/editor/PageEditorWrapper.js';
import * as canvas from '../src/components/editor/PuckWithUntouchedMetadata.js';
import { PUT_WRITER_DEBOUNCE_MS } from '../src/components/editor/put-writer.js';
import { openEditorChrome } from '../src/editor-chrome.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { configureUI, getUIConfig, type UIConfig } from '../src/ui-config.js';

/** `puck` is saved with Save, as inside a host; `autosaved` is the same page on local files, which saves by itself. */
type Kind = 'mdx' | 'puck' | 'autosaved';
const KINDS: Kind[] = ['mdx', 'puck', 'autosaved'];
type Read = 'body' | 'versions' | 'linked';

const SAVED = 'Saved text';
const TYPED = 'Saved text and typed words';
const FAILED = "This page didn't load";
const OFFER = 'Download my version';

let root: string;
let api: FileSystemContentAPI;
let previousClient: ContentAPIClient;
let previousBindings: UIConfig['dataBindings'];
let puck: Mock<typeof canvas.PuckWithUntouchedMetadata>;
let offered: Mock<typeof URL.createObjectURL>;
/** The refusal each read answers with until it is taken away. */
let refused: Partial<Record<Read, 401 | 403>>;
/** Who the server takes the browser for; null when signed out. */
let account: string | null;
/** The server fails to say who that is. */
let accountDown: boolean;
/** The server names the account by its id only, without an email. */
let accountById: boolean;
let puts: number;
/** What the server answers a save with; null lets saves through. */
let saveAnswer: Promise<Response> | null;

/** Puck as far as these tests go: the first block's title, from data it takes only as it mounts. */
function PuckTitle({ data, onChange }: Parameters<typeof canvas.PuckWithUntouchedMetadata>[0]) {
  const [held, setHeld] = useState(data);
  const [block] = held.content ?? [];
  if (!block) return null;
  return (
    <input
      aria-label="title"
      value={block.props.title}
      onChange={(event) => {
        const props = { ...block.props, title: event.currentTarget.value };
        const next = { root: {}, ...held, content: [{ ...block, props }] };
        setHeld(next);
        onChange?.(next);
      }}
    />
  );
}

function readOf({ method, url }: Request): Read | null {
  const { pathname } = new URL(url);
  if (method !== 'GET') return null;
  if (pathname === '/content') return 'linked';
  if (pathname.endsWith('/en')) return 'body';
  return pathname.startsWith('/content/') ? 'versions' : null;
}

beforeAll(async () => {
  await editorModules.mdxEditor();
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'unsaved-refused-'));
  const sites = { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  await writeFile(join(root, 'sites.json'), JSON.stringify(sites));
  api = await FileSystemContentAPI.create({ contentRoot: root, validateDocumentMdx: async () => undefined });
  const server = createContentAPIRouter(api);
  refused = {};
  account = 'ann@example.com';
  accountDown = false;
  accountById = false;
  puts = 0;
  saveAnswer = null;
  const answering = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(input instanceof Request ? input.url : input, 'http://localhost'), init);
    if (account) request.headers.set('X-CF-User-Email', account);
    if (request.method === 'PUT') {
      puts += 1;
      if (saveAnswer) return saveAnswer;
    }
    if (request.url.endsWith('/auth/user')) {
      if (accountDown) return Response.json({}, { status: 503 });
      if (accountById && account) return Response.json({ authenticated: true, user: { sub: account } });
    }
    const read = readOf(request);
    const status = read && refused[read];
    if (!status) return server.request(request);
    return Response.json({}, { status, statusText: `Answered ${status}` });
  };
  previousClient = getContentAPIClient();
  setContentAPIClient(
    new ContentAPIClient({ baseUrl: 'http://localhost', fetch: Object.assign(answering, { preconnect: () => {} }) }),
  );
  previousBindings = getUIConfig().dataBindings;
  puck = spyOn(canvas, 'PuckWithUntouchedMetadata').mockImplementation((props) => <PuckTitle {...props} />);
  offered = spyOn(URL, 'createObjectURL');
});

afterEach(async () => {
  cleanup();
  puck.mockRestore();
  offered.mockRestore();
  configureUI({ dataBindings: previousBindings, embeddedChrome: undefined });
  setContentAPIClient(previousClient);
  FileSystemContentAPI.clearCaches();
  await rm(root, { recursive: true, force: true });
});

const contentOf = (kind: Kind, text: string) =>
  kind === 'mdx'
    ? { mdx: `${text}\n` }
    : { puckData: { content: [{ type: 'Hero', props: { id: 'hero', title: text } }], root: { props: {} }, zones: {} } };

function textOf(content: { mdx?: string; puckData?: { content: { props: { title: string } }[] } } | undefined) {
  return content?.mdx?.trim() ?? content?.puckData?.content[0]?.props.title;
}

/** The text the open editor shows; null while there is none. */
function shown(kind: Kind): string | null {
  if (kind !== 'mdx') return screen.queryByLabelText<HTMLInputElement>('title')?.value ?? null;
  return document.querySelector('[contenteditable]')?.textContent ?? null;
}

/** Types at the end of the open MDX page. */
async function typeMdx(write: (selection: RangeSelection) => void) {
  const editor = getNearestEditorFromDOMNode(document.querySelector('[contenteditable]'));
  if (!editor) throw new Error('the editor is not mounted');
  await act(async () =>
    editor.update(
      () => {
        $getRoot().selectEnd();
        const selection = $getSelection();
        if ($isRangeSelection(selection)) write(selection);
      },
      { discrete: true },
    ),
  );
}

/** Types on until the open page reads `text`. */
async function type(kind: Kind, text = TYPED) {
  const rest = text.slice(shown(kind)?.length);
  if (kind !== 'mdx') fireEvent.change(screen.getByLabelText('title'), { target: { value: text } });
  else await typeMdx((selection) => selection.insertText(rest));
  await waitFor(() => expect(shown(kind)).toBe(text));
  await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
}

async function open(kind: Kind, embeddedChrome = false) {
  const inHost = kind === 'puck' || embeddedChrome;
  configureUI({
    readOnly: undefined,
    hosted: inHost,
    embeddedChrome,
    dataBindings: { siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/blog/' } } } },
  });
  const { id } = await api.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: kind === 'mdx' ? 'mdx' : 'puck',
    meta: { title: 'Home' },
    locales: { en: { pathname: '/home', meta: { title: 'Home' }, content: contentOf(kind, SAVED) } },
  });
  if (!id) throw new Error('the page was not created');
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: 1, retryDelay: 1 } },
  });
  const router = createMemoryRouter(
    [
      { path: '/pages/:id', element: <PageEditorWrapper puckConfig={{ components: {} }} /> },
      { path: '/pages', element: <p>All pages</p> },
    ],
    { initialEntries: [`/pages/${id}`] },
  );
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(shown(kind)).toBe(SAVED));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const keys = { body: ['content', id, 'en'], versions: ['content', id], linked: ['data', 'context'] };
  /** Reads again, as a return to the tab does. */
  const readAgain = async (...reads: Read[]) => {
    await act(async () => {
      await Promise.all(
        reads.map((read) => client.invalidateQueries({ queryKey: keys[read], exact: read !== 'linked' })),
      );
      // The cache tells the editor on the next task.
      await new Promise((resolve) => setTimeout(resolve));
    });
  };
  return {
    readAgain,
    refuse: async (status: 401 | 403, ...reads: Read[]) => {
      for (const read of reads) refused[read] = status;
      // An expired sign-in is nobody's.
      if (status === 401) account = null;
      await readAgain(...reads);
    },
    allow: async (...reads: Read[]) => {
      for (const read of reads) delete refused[read];
      account ??= 'ann@example.com';
      await readAgain(...reads);
    },
    /** Someone deletes the page elsewhere. */
    deleteElsewhere: async () => {
      const etag = (await api.getLocalized(id, 'en'))?.localized.etag ?? '';
      expect(await api.deleteContent(id, etag)).toMatchObject({ success: true });
    },
    stored: async () => textOf((await api.getLocalized(id, 'en'))?.localized.content),
    /** A teammate saves the page elsewhere. */
    saveElsewhere: async (text: string) => {
      const etag = (await api.getLocalized(id, 'en'))?.localized.etag ?? '';
      const saved = await api.updateLocalized({ id, locale: 'en', etag, data: { content: contentOf(kind, text) } });
      expect(saved.success).toBe(true);
    },
  };
}

const offer = () => screen.queryByRole('button', { name: OFFER });

async function expectClosed(kind: Kind, status: number) {
  expect(await screen.findByRole('heading', { name: FAILED })).toBeTruthy();
  expect(screen.getByText(new RegExp(`Answered ${status}$`))).toBeTruthy();
  expect(shown(kind)).toBeNull();
  expect(document.body.textContent).not.toContain(SAVED);
  expect(screen.queryByRole('button', { name: 'Save' }) === null).toBe(true);
}

/** Takes the offer; the text in the file it saves. */
async function download(kind: Kind) {
  offered.mockClear();
  fireEvent.click(await screen.findByRole('button', { name: OFFER }));
  const [file] = offered.mock.calls[0] ?? [];
  if (!(file instanceof Blob)) throw new Error('no file was saved');
  const text = await file.text();
  return kind === 'mdx' ? text.trim() : textOf({ puckData: JSON.parse(text) });
}

/** Every read whose refusal closes a page of that kind. */
const CLOSING: [Kind, Read][] = [
  ['mdx', 'body'],
  ['mdx', 'versions'],
  ['puck', 'body'],
  ['puck', 'versions'],
  ['puck', 'linked'],
  ['autosaved', 'body'],
  ['autosaved', 'versions'],
  ['autosaved', 'linked'],
];
const REFUSALS = CLOSING.flatMap(([kind, read]) =>
  ([401, 403] as const).map((status) => [kind, read, status] as const),
);

describe('typed text when the page is closed by a refusal', () => {
  test.each(REFUSALS)(
    'is offered, not saved, and there to save once access is back: %s page, %s read, %p',
    async (kind, read, status) => {
      const page = await open(kind);
      await type(kind);
      await page.refuse(status, read);
      await expectClosed(kind, status);
      expect(await download(kind)).toBe(TYPED);

      fireEvent.keyDown(document, { key: 's', metaKey: true });
      expect(await act(flushOpenEditor)).toMatchObject({ ok: false });
      expect(puts).toBe(0);
      expect(await page.stored()).toBe(SAVED);

      await page.allow(read);
      await waitFor(() => expect(shown(kind)).toBe(TYPED));
      expect(isOpenEditorDirty()).toBe(true);
      expect(await act(flushOpenEditor)).toEqual({ ok: true });
      expect(await page.stored()).toBe(TYPED);
      await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    },
  );

  // The editor drops an empty paragraph from the text it opens on, so what comes back is not word for word what closed.
  test.each(['body', 'versions'] as const)(
    'is still unsaved once back with an empty paragraph in it: %s read',
    async (read) => {
      const page = await open('mdx');
      await typeMdx((selection) => {
        selection.insertText(TYPED.slice(SAVED.length));
        selection.insertParagraph();
        selection.insertParagraph();
        selection.insertText('Last words');
      });
      await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
      await page.refuse(403, read);
      await expectClosed('mdx', 403);
      expect(await download('mdx')).toMatch(/^Saved text and typed words\n{3,}Last words$/);

      await page.allow(read);
      await waitFor(() => expect(shown('mdx')).toBe(`${TYPED}Last words`));
      expect(isOpenEditorDirty()).toBe(true);
      expect(await act(flushOpenEditor)).toEqual({ ok: true });
      expect(await page.stored()).toMatch(/^Saved text and typed words\n{2,}Last words$/);
      await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    },
  );

  test.each(KINDS)('outlasts two refused reads that come back one by one: %s page', async (kind) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(403, 'body', 'versions');
    await expectClosed(kind, 403);
    await page.allow('versions');
    await expectClosed(kind, 403);
    expect(await download(kind)).toBe(TYPED);
    await page.allow('body');
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
  });

  test.each(CLOSING)('comes back with Try again: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(403, read);
    await expectClosed(kind, 403);
    delete refused[read];
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
  });

  test.each(CLOSING)('is asked about before leaving drops it: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(403, read);
    const reload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(reload);
    expect(reload.defaultPrevented).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Back to pages' }));
    expect(await screen.findByText('Discard unsaved changes?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Discard unsaved changes?') === null).toBe(true));
    expect(await download(kind)).toBe(TYPED);

    fireEvent.click(screen.getByRole('button', { name: 'Back to pages' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('All pages')).toBeTruthy();
    expect(puts).toBe(0);
    expect(await page.stored()).toBe(SAVED);
  });

  test('is saved by itself once access is back, also when a save sent before was refused', async () => {
    const page = await open('autosaved');
    await type('autosaved');
    const answer = Promise.withResolvers<Response>();
    saveAnswer = answer.promise;
    const save = flushOpenEditor();
    await waitFor(() => expect(puts).toBe(1));
    await page.refuse(403, 'body');
    await expectClosed('autosaved', 403);
    answer.resolve(Response.json({}, { status: 403, statusText: 'No access' }));
    expect(await act(() => save)).toMatchObject({ ok: false });
    expect(await download('autosaved')).toBe(TYPED);
    expect(puts).toBe(1);

    saveAnswer = null;
    await page.allow('body');
    await waitFor(() => expect(shown('autosaved')).toBe(TYPED));
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false), { timeout: PUT_WRITER_DEBOUNCE_MS + 5_000 });
    expect(await page.stored()).toBe(TYPED);
  });

  test.each(KINDS)("does not write over a teammate's save made meanwhile: %s page", async (kind) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(403, 'body');
    await expectClosed(kind, 403);
    await page.saveElsewhere('Their text');
    await page.allow('body');
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
    expect(await act(flushOpenEditor)).toMatchObject({ ok: false });
    expect(await page.stored()).toBe('Their text');
  });
});

test.each(['mdx', 'puck'] as const)(
  'typed text is offered once the page is deleted elsewhere: %s page',
  async (kind) => {
    // Inside a host, where an MDX page is saved with Save too.
    const page = await open(kind, true);
    await type(kind);
    await page.deleteElsewhere();
    await page.readAgain('versions');
    expect(shown(kind)).toBe(TYPED);
    await page.readAgain('body');
    expect(await screen.findByRole('heading', { name: FAILED })).toBeTruthy();
    expect(await download(kind)).toBe(TYPED);
  },
);

describe.each(['mdx', 'puck'] as const)('a %s page in a shell that shows its header', (kind) => {
  test('gives the shell no actions while it is closed, also once a save sent before is refused, and gives them back', async () => {
    const page = await open(kind, true);
    await type(kind);
    await waitFor(() => expect(openEditorChrome().page).not.toBeNull());
    const answer = Promise.withResolvers<Response>();
    saveAnswer = answer.promise;
    const save = flushOpenEditor();
    await waitFor(() => expect(puts).toBe(1));
    await page.refuse(403, 'body');
    await expectClosed(kind, 403);
    await waitFor(() => expect(openEditorChrome()).toMatchObject({ page: null, save: null, noPage: true }));

    answer.resolve(Response.json({}, { status: 403, statusText: 'No access' }));
    expect(await act(() => save)).toMatchObject({ ok: false });
    expect(openEditorChrome()).toMatchObject({ page: null, save: null, noPage: true });
    expect(await download(kind)).toBe(TYPED);

    saveAnswer = null;
    await page.allow('body');
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
    await waitFor(() => expect(openEditorChrome()).toMatchObject({ save: { dirty: true } }));
    expect(openEditorChrome().noPage).toBeUndefined();
  });
});

describe("another account that signs in where someone's typed text is kept", () => {
  test.each(CLOSING)('opens the page as saved, never the text: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(401, read);
    await expectClosed(kind, 401);
    account = 'ben@example.com';
    await page.allow(read);
    await waitFor(() => expect(shown(kind)).toBe(SAVED));
    expect(isOpenEditorDirty()).toBe(false);
    expect(offer() === null).toBe(true);
    expect(puts).toBe(0);
    expect(await page.stored()).toBe(SAVED);
  });

  test.each(CLOSING)('is not offered it on the closed page either: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(401, read);
    expect(await download(kind)).toBe(TYPED);
    account = 'ben@example.com';
    await page.refuse(403, read);
    await waitFor(() => expect(offer() === null).toBe(true));
    await expectClosed(kind, 403);
  });

  test.each(CLOSING)('never gets text typed after the sign-in expired: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    account = null;
    await type(kind);
    await page.refuse(401, read);
    expect(await download(kind)).toBe(TYPED);
    account = 'ben@example.com';
    await page.allow(read);
    await waitFor(() => expect(shown(kind)).toBe(SAVED));
    expect(isOpenEditorDirty()).toBe(false);
  });

  test.each(KINDS)('nor text typed on after a save: %s page', async (kind) => {
    const page = await open(kind);
    await type(kind);
    expect(await act(flushOpenEditor)).toEqual({ ok: true });
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
    account = null;
    await type(kind, `${TYPED}, and more`);
    await page.refuse(401, 'body');
    await expectClosed(kind, 401);
    account = 'ben@example.com';
    await page.allow('body');
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
    expect(isOpenEditorDirty()).toBe(false);
    expect(await page.stored()).toBe(TYPED);
  });

  test.each(CLOSING)('waits until the server says who it is: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(401, read);
    expect(await download(kind)).toBe(TYPED);
    account = 'ben@example.com';
    accountDown = true;
    await page.allow(read);
    await waitFor(() => expect(offer() === null).toBe(true));
    await expectClosed(kind, 401);
    await page.refuse(403, read);
    await expectClosed(kind, 403);
    expect(offer() === null).toBe(true);
    await page.allow(read);
    await expectClosed(kind, 403);

    accountDown = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(shown(kind)).toBe(SAVED));
    expect(isOpenEditorDirty()).toBe(false);
  });

  test.each(KINDS)('is told apart by its id where it has no email: %s page', async (kind) => {
    accountById = true;
    const page = await open(kind);
    await type(kind);
    await page.refuse(401, 'body');
    await expectClosed(kind, 401);
    account = 'ben';
    await page.allow('body');
    await waitFor(() => expect(shown(kind)).toBe(SAVED));
  });
});

describe('the author who signs in again has the typed text back', () => {
  test.each(CLOSING)('typed after the sign-in expired: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    account = null;
    await type(kind);
    await page.refuse(401, read);
    await expectClosed(kind, 401);
    await page.allow(read);
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
    expect(isOpenEditorDirty()).toBe(true);
  });

  test.each(CLOSING)('with Try again once the server says who it is: %s page, %s read', async (kind, read) => {
    const page = await open(kind);
    await type(kind);
    await page.refuse(401, read);
    accountDown = true;
    await page.allow(read);
    await waitFor(() => expect(offer() === null).toBe(true));
    await expectClosed(kind, 401);
    accountDown = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
    expect(isOpenEditorDirty()).toBe(true);
  });

  test.each(KINDS)('on a page someone else had opened: %s page', async (kind) => {
    const page = await open(kind);
    account = 'ben@example.com';
    await type(kind);
    await page.refuse(401, 'body');
    await expectClosed(kind, 401);
    account = 'ben@example.com';
    await page.allow('body');
    await waitFor(() => expect(shown(kind)).toBe(TYPED));
  });
});

test.each(CLOSING)(
  'a page without unsaved text closes as before, offering none: %s page, %s read',
  async (kind, read) => {
    const page = await open(kind);
    await page.refuse(403, read);
    await expectClosed(kind, 403);
    expect(offer() === null).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to pages' }));
    expect(await screen.findByText('All pages')).toBeTruthy();
  },
);
