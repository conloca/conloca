/// <reference lib="dom" />
/**
 * The local dev server stops while a text page or a fragment is open, and starts again. The whole app runs here over the
 * real client, router and files, so what a test expects of a save is read from the file.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContentAPIRouter, FileSystemContentAPI } from '@conloca/content-api/node';
import { ContentAPIClient } from '@conloca/content-api-client';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { $getRoot, getNearestEditorFromDOMNode } from 'lexical';
import { CmsSpaApp } from '../src/CmsSpaApp.js';
import { ReloadHold } from '../src/components/ReloadHold.js';
import { Toaster } from '../src/components/toast.js';
import { configureUI } from '../src/ui-config.js';

const NOT_ANSWERING = "Not saved: the server isn't answering. Press Save again once it's back.";

let dir: string;
let files: FileSystemContentAPI;
let file: string;
/** What a write gets instead of being stored; a browser rejects every request to a stopped server. */
let answerWrite: (() => Response) | undefined;
const stopped = () => {
  throw new TypeError('Failed to fetch');
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'text-server-stopped-'));
  await mkdir(join(dir, 'locks'));
  await mkdir(join(dir, 'content'));
  await writeFile(
    join(dir, 'content', 'sites.json'),
    JSON.stringify({ sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
  );
  files = await FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async () => undefined,
  });
  answerWrite = undefined;
});

afterEach(async () => {
  cleanup();
  configureUI({});
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

type Kind = 'page' | 'fragment';

/** Opens a stored text of `kind` in the app, beside what holds the dev server's reloads, as the local editor does. */
async function open(kind: Kind, mdx = 'Before\n') {
  const entry =
    kind === 'page'
      ? ({ kind, site: 'default', collection: 'pages', type: 'mdx' } as const)
      : ({ kind, collection: 'fragments', type: 'mdx', name: 'footer' } as const);
  const { id } = await files.createContent({
    ...entry,
    locales: { en: { ...(kind === 'page' && { pathname: '/guide' }), meta: { title: 'Title' }, content: { mdx } } },
  });
  if (!id) throw new Error('the entry was not created');
  file = join(dir, 'content', kind === 'page' ? 'default/pages/guide.en.mdx' : 'fragments/fragments/footer.en.mdx');
  const routes = createContentAPIRouter(files);
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(input instanceof Request ? input.url : input, 'http://localhost');
    if (init?.method === 'PUT' && answerWrite) return answerWrite();
    return routes.request(`${pathname.replace('/__cms/api', '')}${search}`, init);
  };
  configureUI({
    contentClient: new ContentAPIClient({
      baseUrl: '/__cms/api',
      fetch: Object.assign(transport, { preconnect() {} }),
    }),
    apiBaseUrl: '/__cms/api',
    locales: { list: ['en'], defaultLocale: 'en' },
    memoryRouter: { initialPath: `/${kind}s/${id}`, onNavigate: () => {}, subscribe: () => () => {} },
  });
  render(<CmsSpaApp />);
  await waitFor(() => expect(shown()).toContain('Before'));
  const { __QUERY_CLIENT__: client } = window;
  if (!client) throw new Error('the app has no query client');
  render(
    <QueryClientProvider client={client}>
      <Toaster />
      <ReloadHold />
    </QueryClientProvider>,
  );
}

const WAITS = 'The editor will load again once your changes are saved or discarded.';

const editable = () => document.querySelector<HTMLElement>('[contenteditable="true"]');
const shown = () => editable()?.textContent;

/** Makes `text` the last text of the document, as typing over it does. */
function type(text: string) {
  const root = editable();
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no text editor is open');
  act(() => editor.update(() => void $getRoot().getAllTextNodes().at(-1)?.setTextContent(text), { discrete: true }));
}

const save = () => fireEvent.click(screen.getByRole('button', { name: /^Save( edits)?$/ }));

const onDisk = async () => (await readFile(file, 'utf8')).replace(/^---\n[\s\S]*?\n---\n/, '').trim();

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

/** Longer than the editor takes to notice that nothing holds the reload any more. */
const aWhile = () => act(() => new Promise((resolve) => setTimeout(resolve, 600)));

describe.each(['page', 'fragment'] as const)('a text %s while the dev server restarts', (kind) => {
  test('says that the server is not answering, and is not loaded again before its text is saved', async () => {
    await open(kind);
    type('Mine');
    answerWrite = stopped;
    save();
    await screen.findByText(NOT_ANSWERING);
    expect(await onDisk()).toBe('Before');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    answerWrite = undefined;
    const isAllowed = await askToReload();
    await aWhile();
    expect(isAllowed()).toBe(false);
    expect(shown()).toBe('Mine');

    save();
    await waitFor(() => expect(isAllowed()).toBe(true));
    expect(await onDisk()).toBe('Mine');
  });

  test('is loaded again at once when nothing is unsaved', async () => {
    await open(kind);
    expect((await askToReload())()).toBe(true);
  });

  test('is loaded again once the typed text is taken back', async () => {
    await open(kind);
    type('Mine');
    const isAllowed = await askToReload();
    // The author sees that the text holds a reload, and can take it.
    await screen.findByText(WAITS);
    expect(screen.getByRole('button', { name: 'Reload now' })).toBeTruthy();
    type('Before');
    await waitFor(() => expect(isAllowed()).toBe(true));
    await waitFor(() => expect(screen.queryByText(WAITS) === null).toBe(true));
  });

  test('keeps the message for a save that the server refuses', async () => {
    await open(kind);
    type('Mine');
    answerWrite = () => Response.json({ error: { code: 'WRITE_ERROR', message: 'The disk is full' } }, { status: 500 });
    save();
    await screen.findByText(`Failed to save ${kind}`);
    expect(screen.queryByText(NOT_ANSWERING) === null).toBe(true);
  });

  test('names the reason when the server stops before an overwrite', async () => {
    await open(kind);
    type('Mine');
    await writeFile(file, (await readFile(file, 'utf8')).replace('Before', 'Elsewhere'));
    await files.reindex([file], { handleDeletions: true });
    save();
    const dialog = await screen.findByRole('dialog', { name: /changed while you were editing/ });
    answerWrite = stopped;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Overwrite theirs' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain("Your version was not saved: the server isn't answering.");
    expect(await onDisk()).toBe('Elsewhere');
  });

  test('keeps a file name still being typed above a code block', async () => {
    await open(kind, 'Before\n\n```js\nlet a = 1;\n```\n');
    const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Code block filename' });
    act(() => field.focus());
    fireEvent.input(field, { target: { value: 'mine.js' } });
    const isAllowed = await askToReload();
    await aWhile();
    expect(isAllowed()).toBe(false);

    save();
    await waitFor(() => expect(isAllowed()).toBe(true));
    expect(await onDisk()).toContain('mine.js');
  });
});
