/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, it, onTestFinished, spyOn } from 'bun:test';
import { EditorView } from '@codemirror/view';
import {
  APIClientError,
  type ContentManifest,
  ErrorCodes,
  getContentAPIClient,
  type UpdateResult,
} from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
} from '@testing-library/react';
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  REDO_COMMAND,
  UNDO_COMMAND,
} from 'lexical';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type * as Y from 'yjs';
import {
  createFakeDocChannel,
  type FakeDocChannel,
  type FakeDocChannelOptions,
} from '../../../test/fake-doc-channel.js';
import { pressOption, setupTestAPI, testApi } from '../../../test/test-utils.js';
import { TABLE_MARKDOWN, WORD_TABLE } from '../../../test/word-table.js';
import { openEditorChrome, requestEditorChrome } from '../../editor-chrome.js';
import { type EditorFlushResult, isOpenEditorDirty } from '../../editor-flush.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { HELD_TOO_LARGE } from '../../live/doc-channel.js';
import { dropHeldFragmentEdits, heldFragmentEdit } from '../../live/held-fragment-edits.js';
import { hasHeldWork } from '../../live/held-work.js';
import { HTML_COMMENT_NOTICE } from '../../live/markdown-live-plugin.js';
import type { LiveStatus } from '../../live/messages.js';
import { setMdxComponents } from '../../mdx-components.js';
import { setSiteRender } from '../../site-render.js';
import { configureUI } from '../../ui-config.js';
import { MdxPageEditor } from './MdxPageEditor.js';
import { PageBodyVersions } from './use-page-body.js';

const BASE_URL = '/__cms/api';
let fake: FakeDocChannel;
let puts = 0;
let docKey = '';

beforeEach(() => {
  // The site stores Georgian, while the configured global choices still omit it.
  setupTestAPI(BASE_URL, {
    sites: { default: { locales: ['en', 'nl', 'ka', 'fr', 'de'], defaultLocale: 'en', mdxPages: './docs' } },
    globalLocales: ['en', 'nl', 'fr'],
  });
  puts = 0;
  const inner = global.fetch;
  const counting = async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET').toUpperCase() === 'PUT') puts++;
    return inner(input, init);
  };
  counting.preconnect = () => {};
  global.fetch = counting;
});

afterEach(() => {
  cleanup();
  dropHeldFragmentEdits();
  configureUI({ docChannel: undefined });
  testApi?.clear();
});

/** Renders `mdx` as a live page in the MDX page editor, with the doc channel `fake` made with `options`. */
interface PageOptions {
  mdxPageSource?: 'native' | 'external';
  live?: boolean;
  existingLocales?: readonly string[];
  initialLocale?: string;
  embeddedChrome?: boolean;
  client?: QueryClient;
  confirmVersions?: boolean;
}

async function mount(
  mdx: string,
  options?: FakeDocChannelOptions,
  {
    live = true,
    existingLocales = [],
    initialLocale,
    embeddedChrome,
    client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } }),
    confirmVersions = false,
    mdxPageSource = 'external',
  }: PageOptions = {},
) {
  const created = await testApi.createContent({
    kind: 'page',
    site: 'default',
    collection: 'pages',
    type: 'mdx',
    mdxPageSource,
    meta: { title: 'Old' },
    locales: { en: { pathname: '/live', meta: { title: 'Old' }, content: { mdx } } },
  });
  const id = created.id;
  if (!id) throw new Error('Page fixture was not created');
  if (existingLocales.length > 0) {
    const entry = await testApi.getContent(id);
    const english = entry?.locales.en;
    if (!entry || !english) throw new Error('English fixture was not created');
    // Stored translations can be absent from the editor's configured global choices.
    for (const locale of existingLocales) {
      if (locale === 'en') continue;
      entry.locales[locale] = {
        ...english,
        locale,
        pathname: `/${locale}/live`,
        content: { mdx: `${locale} translation\n` },
      };
    }
    testApi.setContent(entry);
  }
  const confirmed = confirmVersions ? await getContentAPIClient().getContentManifest(id) : null;
  fake = createFakeDocChannel({ mdx }, options);
  configureUI({ docChannel: live ? fake.channel : undefined, embeddedChrome });
  const router = createMemoryRouter(
    [
      {
        path: '/pages/:id',
        element: <MdxPageEditor initialLocale={initialLocale} existingLocales={existingLocales} />,
      },
      { path: '/pages', element: <div /> },
    ],
    { initialEntries: [`/pages/${id}`] },
  );
  const view = (manifest: ContentManifest | null) => (
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <PageBodyVersions.Provider value={{ readHint: confirmed ?? undefined, confirmed: manifest ?? undefined }}>
          <RouterProvider router={router} />
        </PageBodyVersions.Provider>
      </ThemeProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(view(confirmed));
  return { router, id, client, confirm: (manifest: ContentManifest) => rerender(view(manifest)) };
}

/** Opens `mdx` as a live page in the MDX page editor, with the doc channel `fake`. */
async function openLive(mdx: string, options?: FakeDocChannelOptions, pageOptions?: PageOptions) {
  const { router, id, client, confirm } = await mount(mdx, options, pageOptions);
  const root = await waitFor(() => {
    const element = document.querySelector<HTMLElement>('[contenteditable]');
    if (!element) throw new Error('editor not mounted');
    return element;
  });
  const editor = getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no Lexical editor on the content root');
  // The replica the editor is bound to: the fake numbers each open of the page.
  const opened = [4, 3, 2, 1].map((generation) => `mdx:web:${id}:en#${generation}`);
  docKey = opened.find((key) => fake.channel.live(key) !== undefined) ?? '';
  return { editor, root, router, id, client, confirm };
}

async function openPage(
  mdx: string,
  { channelOptions, ...pageOptions }: PageOptions & { channelOptions?: FakeDocChannelOptions } = {},
) {
  return openLive(mdx, channelOptions, pageOptions);
}

/** Types `keys` at the end of the editor's last block, as one discrete update. */
function typeAtEnd(editor: LexicalEditor, keys: string): void {
  editor.update(
    () => {
      $getRoot().selectEnd();
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText(keys);
    },
    { discrete: true },
  );
}

const body = (): Y.Text => fake.parent(docKey).getText('body');

function nextFrame(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  requestAnimationFrame(() => resolve());
  return promise;
}

const unsynced: LiveStatus = {
  connection: 'connected',
  pending: true,
  persisted: false,
  readOnly: null,
  deletedExport: null,
};

/** The parent refuses a change as too large to keep, which locks the editor. */
function lock(): void {
  act(() => {
    fake.channel.receive('live.status', {
      connection: 'read-only',
      pending: true,
      persisted: true,
      readOnly: { status: 413, code: 'update-too-large-unsaved' },
      deletedExport: null,
    });
  });
}

/** What each copy button on screen puts on the clipboard, by its label. */
async function offeredCopies(): Promise<Record<string, string>> {
  const copies: Record<string, string> = {};
  for (const button of screen.queryAllByRole('button', { name: /^Copy / })) {
    const writeText = async (text: string) => {
      copies[button.textContent ?? ''] = text;
    };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    // oxlint-disable-next-line no-await-in-loop -- one clipboard, read after each click.
    await act(async () => {
      fireEvent.click(button);
    });
  }
  return copies;
}

/** The copies of two bars, when neither text has all of the other: each button says which of the two it copies. */
const both = (page: string, latest: string) => ({
  'Copy page without your latest text': page,
  'Copy your latest text': latest,
});

/** Past the typing pause: the held page still reads `page`, and nothing was sent. */
async function expectNothingWritten(page: string): Promise<void> {
  await act(() => Bun.sleep(400));
  expect(fake.updates()).toHaveLength(0);
  expect(body().toJSON()).toBe(page);
  expect(fake.channel.live(docKey)?.doc.getText('body').toJSON()).toBe(page);
}

describe('document page Source view', () => {
  it.each([false, true])('keeps imported source intact so the author can remove it (live: %s)', async (live) => {
    const raw = "import Bad from './Bad.astro'\n\n# Old\n";
    const { id } = await mount(raw, undefined, { live, mdxPageSource: 'native' });
    if (live) {
      const view = await waitFor(() => {
        const node = document.querySelector<HTMLElement>('.cm-content');
        const source = node && EditorView.findFromDOM(node);
        if (!source || source.state.doc.toString() !== raw) throw new Error('Original source is not shown');
        return source;
      });
      act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# Fixed' } }));
      await waitFor(() => expect(fake.parent(`mdx:web:${id}:en#1`).getText('body').toJSON().trim()).toBe('# Fixed'));
    } else {
      const source = await screen.findByLabelText<HTMLTextAreaElement>('Document source');
      expect(source.value).toBe(raw);
      fireEvent.change(source, { target: { value: '# Fixed' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(async () => expect((await testApi.getContent(id))?.locales.en?.content.mdx).toBe('# Fixed'));
    }
  });

  it.each([false, true])(
    'names an unregistered component and keeps it out of saved content (live: %s)',
    async (live) => {
      const { id } = await openPage('Hello\n', { live, mdxPageSource: 'native' });
      fireEvent.click(screen.getByLabelText('Source mode'));
      const view = await waitFor(() => {
        const node = document.querySelector<HTMLElement>('.cm-content');
        const editor = node && EditorView.findFromDOM(node);
        if (!editor) throw new Error('Source editor not mounted');
        return editor;
      });
      const replace = (insert: string) =>
        act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } }));
      replace('<OnlyInDocs />');
      if (!live) fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(
          screen.getAllByRole(live ? 'alert' : 'dialog').some((node) => node.textContent?.includes('OnlyInDocs')),
        ).toBe(true),
      );
      expect(puts).toBe(0);
      if (live) {
        expect(body().toJSON()).toBe('Hello\n');
        replace('# Safe');
        await waitFor(() => expect(body().toJSON()).toContain('# Safe'));
      } else {
        expect((await testApi.getContent(id))?.locales.en?.content.mdx).toBe('Hello\n');
      }
    },
  );

  it('refuses an HTML tag written by hand, names it, and keeps it on screen', async () => {
    const { editor, id, root } = await openPage('Hello\n', { mdxPageSource: 'native' });
    (await openSource())('Hello <u>you</u>\n');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain("can't use <u> (line 1)"));
    fireEvent.click(screen.getByLabelText('Rich text'));
    act(() => typeAtEnd(editor, ' there'));
    await waitFor(() => expect(heldFragmentEdit(`${id}:en`)?.markdown).toContain('there'));
    expect(heldFragmentEdit(`${id}:en`)?.markdown).toContain('<u>you');
    expect(root.textContent).toBe('Hello you there');
    expect(screen.getByRole('alert').textContent).toContain("can't use <u>");
    expect(body().toJSON()).toBe('Hello\n');
  });
});

function pasteTable(editor: LexicalEditor, html: string) {
  const told: unknown[] = [];
  const listen = (event: Event) => told.push(event instanceof CustomEvent ? event.detail : event);
  window.addEventListener('conloca:toast-error', listen);
  onTestFinished(() => window.removeEventListener('conloca:toast-error', listen));
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/html', html);
  act(() => {
    editor.update(() => $getRoot().selectEnd(), { discrete: true });
    editor
      .getRootElement()
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  return told;
}

describe('a table pasted into a document page', () => {
  it('stores bold cells and plain exceptions without a loss notice', async () => {
    const { editor, id } = await openPage('', { live: false, mdxPageSource: 'native' });
    const told = pasteTable(editor, WORD_TABLE);
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stored = await waitFor(async () => {
      const mdx = (await testApi.getContent(id))?.locales.en?.content.mdx;
      expect(mdx).toContain('Whole');
      return mdx?.trim();
    });
    expect(stored).toBe(TABLE_MARKDOWN);
    expect(told).toEqual([]);
  });

  it.each([true, false])('is stored as Markdown with the text typed after it (live: %s)', async (live) => {
    const { editor, id } = await openPage('Hello\n', { live, mdxPageSource: 'native' });
    const told = pasteTable(
      editor,
      '<table><tr><td><p>Plan</p></td><td><p>Notes</p></td></tr>' +
        '<tr><td><p><b>First.</b></p><p><a href="https://example.com/guide"><u>Second</u></a>.</p></td>' +
        '<td><u>Line</u> H<sub>2</sub>O m<sup>2</sup></td></tr>' +
        '<tr><td><img alt="Cat" src="https://example.com/cat.png" width="40" height="20"></td><td>End</td></tr></table>' +
        '<p>After</p>',
    );
    act(() => typeAtEnd(editor, ' word'));
    if (!live) fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const stored = await waitFor(async () => {
      const mdx = String(live ? body().toJSON() : (await testApi.getContent(id))?.locales.en?.content.mdx);
      expect(mdx).toContain('After word');
      return mdx;
    });
    // Without the spaces and dashes that line up the columns.
    expect(stored.trim().replace(/ +/g, ' ').replace(/-{2,}/g, '-')).toBe(`Hello

| Plan | Notes |
| - | - |
| **First.** [Second](https://example.com/guide). | Line H2O m2 |
| ![Cat](https://example.com/cat.png) | End |

After word`);
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(told).toEqual([
      'Table cells cannot hold everything you pasted. Not kept: line breaks, underlined text, lowered text, raised text, picture sizes. The text is still there.',
    ]);
  });
});

describe('undo on a document page while an edit is held', () => {
  it('undoes and redoes step by step what is typed after a refused tag, in other paragraphs and a table cell too', async () => {
    const page = 'One\n\nTwo\n\n| Head |\n| ---- |\n| cell |\n';
    const { editor, id, root } = await openPage(page, { mdxPageSource: 'native' });
    const replace = await openSource();
    replace(`${page}\n<OnlyInDocs />\n`);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('OnlyInDocs'));
    fireEvent.click(screen.getByLabelText('Rich text'));
    const cell = () => {
      const cells = root.querySelectorAll<HTMLElement>('td [contenteditable="true"]');
      const inCell = getNearestEditorFromDOMNode(cells[cells.length - 1] ?? null);
      if (!inCell) throw new Error('the cell is not open');
      return inCell;
    };
    await waitFor(cell);
    const held = (): string[] | null =>
      (heldFragmentEdit(`${id}:en`)?.markdown ?? body().toJSON()).match(/One\w*|Two\w*|cell\w*|<OnlyInDocs/g);
    const steps: (string[] | null)[] = [['One', 'Two', 'cell'], held()];
    for (const [at, typed] of ['OneA', 'TwoB'].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- a pause between two steps, as in typing.
      await act(() => Bun.sleep(600));
      act(() => editor.update(() => void $getRoot().getAllTextNodes().at(at)?.setTextContent(typed)));
      // oxlint-disable-next-line no-await-in-loop -- one step after another.
      await waitFor(() => expect(held()).toContain(typed));
      steps.push(held());
    }
    await act(() => Bun.sleep(600));
    act(() => {
      cell().getRootElement()?.focus();
      cell().update(() => $getRoot().selectEnd().insertText('C'), { discrete: true });
    });
    await waitFor(() => expect(held()).toContain('cellC'));
    steps.push(held());
    expect(steps.at(-1)).toEqual(['OneA', 'TwoB', 'cellC', '<OnlyInDocs']);

    const undone = [held()];
    for (let count = 1; count < steps.length; count++) {
      // oxlint-disable-next-line no-await-in-loop -- one key after another.
      await act(async () => void cell().dispatchCommand(UNDO_COMMAND, undefined));
      undone.push(held());
      // oxlint-disable-next-line no-await-in-loop -- the cell is still the one being edited, for the next key.
      await waitFor(() => expect(document.activeElement === cell().getRootElement()).toBe(true));
    }
    expect(undone).toEqual(steps.toReversed());
    expect(screen.queryByText(/Not saved/)).toBeNull();
    const redone = [held()];
    for (let count = 1; count < steps.length; count++) {
      // oxlint-disable-next-line no-await-in-loop -- one key after another.
      await act(async () => void editor.dispatchCommand(REDO_COMMAND, undefined));
      redone.push(held());
      // oxlint-disable-next-line no-await-in-loop -- each step is shown before the next.
      await act(nextFrame);
    }
    expect(redone).toEqual(steps);
    expect(root.textContent).toContain('OneATwoB');
    expect(cell().read(() => $getRoot().getTextContent())).toBe('cellC');
    expect(body().toJSON()).toBe(page);
  });
});

describe('text pasted into a document page', () => {
  it('is saved with what is typed after it, and undone and redone step by step', async () => {
    const { editor, root } = await openPage('', { mdxPageSource: 'native' });
    const told = pasteTable(
      editor,
      '<h2 style="text-align:center"><u>Terms</u></h2><p style="text-align:justify">On the 1<sup>st</sup>.</p>' +
        '<p><img alt="Cat" src="https://example.com/cat.png" width="40" height="20"></p>' +
        '<p><img alt="Lost" src="file:///C:/Temp/image001.png"></p><p>End</p>',
    );
    const pasted = '## Terms\n\nOn the 1st.\n\n![Cat](https://example.com/cat.png)\n\nEnd';
    await waitFor(() => expect(body().toJSON().trim()).toBe(pasted));
    await act(() => Bun.sleep(600));
    act(() => typeAtEnd(editor, ' typed'));
    await waitFor(() => expect(body().toJSON().trim()).toBe(`${pasted} typed`));

    const seen: string[] = [];
    for (const command of [UNDO_COMMAND, UNDO_COMMAND, REDO_COMMAND, REDO_COMMAND]) {
      // oxlint-disable-next-line no-await-in-loop -- one key after another.
      await act(async () => void editor.dispatchCommand(command, undefined));
      // oxlint-disable-next-line no-await-in-loop -- each step is shown before the next.
      await act(nextFrame);
      seen.push(body().toJSON().trim());
    }
    expect(seen).toEqual([pasted, '', pasted, `${pasted} typed`]);
    expect(root.textContent).toContain('End typed');
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(told).toEqual([
      'This page cannot hold everything you pasted. Not kept: alignment, underlined text, raised text, picture sizes, pictures missing from the clipboard. The text is still there.',
    ]);
  });
});

const unsent = () => screen.queryByLabelText<HTMLTextAreaElement>('Your unsent edit')?.value ?? null;

/** Opens the Source view of the document on screen; answers what replaces its whole text, as typing does. */
async function openSource(): Promise<(text: string) => void> {
  fireEvent.click(await screen.findByLabelText('Source mode'));
  const view = await waitFor(() => {
    const node = document.querySelector<HTMLElement>('.cm-content');
    const source = node && EditorView.findFromDOM(node);
    if (!source) throw new Error('Source editor not mounted');
    return source;
  });
  return (text) => act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
}

/** A discard replaces the open document; the screen is as it is right after, with nothing run in between. */
function replaceDocument(mdx: string): void {
  act(() => {
    docKey = fake.replace(docKey, { mdx });
  });
}

describe('a refused Source edit when the document is replaced', () => {
  const notice = 'Not saved: ';

  it.each(['before', 'after'] as const)('shows it instead of the new document, replaced %s its pause', async (when) => {
    await openPage('Hello\n', { mdxPageSource: 'native' });
    const type = await openSource();
    type('<OnlyInDocs />\n\nMy words\n');
    if (when === 'after') await waitFor(() => expect(fake.channel.held()).toStartWith(notice));
    else expect(fake.channel.held()).toBeNull();

    replaceDocument('Discarded\n');
    expect(unsent()).toBe('<OnlyInDocs />\n\nMy words\n');
    // The new document takes no edit yet, and leaving still asks.
    expect(document.querySelector('[contenteditable]') === null).toBe(true);
    expect(fake.channel.held()).toStartWith(notice);

    fireEvent.click(screen.getByRole('button', { name: 'Discard unsent edit' }));
    await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('Discarded'));
    expect(unsent()).toBeNull();
    expect(fake.channel.held()).toBeNull();
    expect(body().toJSON()).toBe('Discarded\n');
  });

  it('keeps each of two refused edits until it is copied, through a replacement while one is shown', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => void copied.push(text) },
      configurable: true,
    });
    await openPage('Hello\n', { mdxPageSource: 'native' });
    (await openSource())('<First />\n\nOne\n');
    replaceDocument('Second document\n');
    expect(unsent()).toBe('<First />\n\nOne\n');
    replaceDocument('Third document\n');
    expect(unsent()).toBe('<First />\n\nOne\n');
    fireEvent.click(screen.getByRole('button', { name: 'Copy changes' }));
    await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('Third document'));

    (await openSource())('<Second />\n\nTwo\n');
    replaceDocument('Fourth document\n');
    expect(unsent()).toBe('<Second />\n\nTwo\n');
    fireEvent.click(screen.getByRole('button', { name: 'Copy changes' }));
    await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('Fourth document'));
    expect(copied).toEqual(['<First />\n\nOne\n', '<Second />\n\nTwo\n']);
    expect(fake.channel.held()).toBeNull();
    expect(body().toJSON()).toBe('Fourth document\n');
  });

  describe('a copy that ends after its edit was discarded', () => {
    const FIRST = '<First />\n\nOne\n';

    /** Offers `FIRST`, starts a copy of it the clipboard has not answered yet, and discards it. */
    async function discardWhileCopying() {
      const late = Promise.withResolvers<void>();
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => late.promise },
        configurable: true,
      });
      await openPage('Hello\n', { mdxPageSource: 'native' });
      (await openSource())(FIRST);
      replaceDocument('Second document\n');
      expect(unsent()).toBe(FIRST);
      fireEvent.click(screen.getByRole('button', { name: 'Copy changes' }));
      fireEvent.click(screen.getByRole('button', { name: 'Discard unsent edit' }));
      expect(fake.channel.held()).toBeNull();
      return (end: string) =>
        act(async () => (end === 'succeeds' ? late.resolve() : late.reject(new Error('Clipboard denied'))));
    }

    it.each([
      ['succeeds', 'another text', '<Second />\n\nTwo\n'],
      ['succeeds', 'the same text', FIRST],
      ['fails', 'another text', '<Second />\n\nTwo\n'],
    ])('%s: keeps a newer refused edit with %s held and offered', async (end, _which, newer) => {
      const answer = await discardWhileCopying();
      (await openSource())(newer);
      await waitFor(() => expect(fake.channel.held()).toStartWith(notice));
      await answer(end);
      const heldAfter = fake.channel.held();
      replaceDocument('Third document\n');
      expect(unsent()).toBe(newer);
      expect(heldAfter).toStartWith(notice);
      expect(fake.channel.held()).toStartWith(notice);
    });

    it.each(['succeeds', 'fails'])('%s: keeps the newer edit held while it is the one offered', async (end) => {
      const answer = await discardWhileCopying();
      (await openSource())('<Second />\n\nTwo\n');
      replaceDocument('Third document\n');
      await answer(end);
      expect(unsent()).toBe('<Second />\n\nTwo\n');
      expect(screen.queryByText(/Copied|Copy failed/)).toBeNull();
      expect(fake.channel.held()).toStartWith(notice);
    });

    it.each(['succeeds', 'fails'])('%s: leaves the document open when nothing newer is held', async (end) => {
      const answer = await discardWhileCopying();
      await answer(end);
      await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('Second document'));
      expect(unsent()).toBeNull();
      expect(fake.channel.held()).toBeNull();
    });
  });

  it('lets go of an edit whose copy ends after the document it was offered over is replaced too', async () => {
    const late = Promise.withResolvers<void>();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => late.promise }, configurable: true });
    await openPage('Hello\n', { mdxPageSource: 'native' });
    (await openSource())('<First />\n\nOne\n');
    replaceDocument('Second document\n');
    fireEvent.click(screen.getByRole('button', { name: 'Copy changes' }));
    replaceDocument('Third document\n');
    await act(async () => late.resolve());
    expect(fake.channel.held()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discard unsent edit' }));
    await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('Third document'));
    expect(fake.channel.held()).toBeNull();
  });

  it('shows the latest text when typing went on after the refusal', async () => {
    await openPage('Hello\n', { mdxPageSource: 'native' });
    const type = await openSource();
    type('<OnlyInDocs />\n');
    await waitFor(() => expect(fake.channel.held()).toStartWith(notice));
    type('<OnlyInDocs />\n\nAnd more\n');
    replaceDocument('Discarded\n');
    expect(unsent()).toBe('<OnlyInDocs />\n\nAnd more\n');
  });

  it('opens the new document at once when the last edit was accepted, and sends that edit to the old one', async () => {
    await openPage('Hello\n', { mdxPageSource: 'native' });
    const type = await openSource();
    type('<OnlyInDocs />\n');
    await waitFor(() => expect(fake.channel.held()).toStartWith(notice));
    type('# Fixed\n');
    const oldKey = docKey;
    replaceDocument('Discarded\n');
    expect(unsent()).toBeNull();
    expect(fake.channel.held()).toBeNull();
    expect(fake.parent(oldKey).getText('body').toJSON()).toBe('# Fixed\n');
    await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('Discarded'));
  });
});

const Callout = ({ children }: { children?: ReactNode }) => <aside>{children}</aside>;

/** Offers a Callout whose preview comes at once, or, from `hold` until `release`, only then. */
function offerCallout() {
  setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout } }) });
  setMdxComponents([
    {
      name: 'Callout',
      kind: 'flow',
      hasChildren: true,
      import: { from: 'site' },
      props: [{ name: 'title', type: 'string' }],
    },
  ]);
  onTestFinished(() => {
    setSiteRender({});
    setMdxComponents([]);
  });
  const inner = global.fetch;
  let answered = Promise.resolve();
  let release: (() => void) | undefined;
  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (!url.endsWith('/api/render')) return inner(input, init);
    await answered;
    return new Response('<p>Callout</p><conloca-slot></conloca-slot>');
  };
  global.fetch = Object.assign(answer, { preconnect: inner.preconnect });
  return {
    hold: () => {
      const waiting = Promise.withResolvers<void>();
      answered = waiting.promise;
      release = waiting.resolve;
    },
    release: () => release?.(),
  };
}

/** From here on the page's frames run only on `run`, one at a time. */
function stepFrames() {
  const queued: FrameRequestCallback[] = [];
  const raf = spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => -queued.push(callback));
  onTestFinished(() => raf.mockRestore());
  return () => {
    for (const callback of queued.splice(0)) callback(performance.now());
  };
}

/** The Callout's body on screen, once it shows `content`. */
function calloutBody(content: string): Promise<LexicalEditor> {
  return waitFor(() => {
    const element = [...document.querySelectorAll<HTMLElement>('[contenteditable] [contenteditable="true"]')].find(
      (found) => found.textContent === content,
    );
    const nested = element && getNearestEditorFromDOMNode(element);
    if (!nested) throw new Error(`no Callout body showing ${content}`);
    return nested;
  });
}

// Previews are cached by title for the whole file, so each page's Callout has its own.
let callouts = 0;

/**
 * Opens a page, types `!` in its Callout's body, then types `keys` after a teammate's change rebuilt the Callout, whose
 * body is not back yet: the editor holds them, in no document.
 */
async function holdKeys(keys: string[], page?: PageOptions) {
  const previews = offerCallout();
  callouts += 1;
  const { id } = await openPage(`<Callout title="Note ${callouts}">\n\nHello\n\n</Callout>\n\nOther\n`, page);
  const nested = await calloutBody('Hello');
  act(() => {
    nested.getRootElement()?.focus();
    typeAtEnd(nested, '!');
  });
  await waitFor(() => expect(body().toJSON()).toContain('Hello!'));
  previews.hold();
  const runFrame = stepFrames();
  act(() =>
    fake.parentEdit(docKey, (doc) => {
      const text = doc.getText('body');
      text.insert(text.toJSON().indexOf('Hello'), 'Hey ');
      text.insert(text.toJSON().indexOf('Note'), 'A ');
    }),
  );
  act(runFrame);
  // A plain boolean: a failing toBe(element) makes bun's expect pretty-print both, which blocks for seconds.
  expect(document.activeElement === document.body).toBe(true);
  act(() => {
    for (const key of keys)
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  expect(hasHeldWork()).toBe(true);
  const oldKey = docKey;
  const sent = fake.updates().length;
  const text = body().toJSON();
  expect(text).toContain('\n\nHey Hello!\n\n');
  return {
    entry: `${id}:en`,
    previews,
    runFrame,
    typed: (added: string) => text.replace('Hey Hello!', `Hey Hello!${added}`),
    /** Nothing more was sent: the replaced document is as it was, and the open one holds `mdx`. */
    expectNothingSent: (mdx: string) => {
      expect(fake.updates()).toHaveLength(sent);
      expect(fake.parent(oldKey).getText('body').toJSON()).toBe(text);
      expect(body().toJSON()).toBe(mdx);
    },
  };
}

const shownText = () => document.querySelector('[contenteditable]')?.textContent;

describe('text typed while a component comes back, when the document is replaced', () => {
  it.each(['external', 'native'] as const)('is offered to copy, sent to no document (%s page)', async (source) => {
    const { entry, typed, expectNothingSent } = await holdKeys(['x'], { mdxPageSource: source });
    replaceDocument('Discarded\n');
    expect(unsent()).toBe(typed('x'));
    expect(heldFragmentEdit(entry)?.markdown).toBe(typed('x'));
    // The new document takes no edit yet, and leaving still asks.
    expect(document.querySelector('[contenteditable]') === null).toBe(true);
    expect(fake.channel.held()).toStartWith('Not saved: ');

    fireEvent.click(screen.getByRole('button', { name: 'Discard unsent edit' }));
    await waitFor(() => expect(shownText()).toBe('Discarded'));
    expect(unsent()).toBeNull();
    expect(fake.channel.held()).toBeNull();
    expect(hasHeldWork()).toBe(false);
    expectNothingSent('Discarded\n');
  });

  it.each(['before', 'after'] as const)(
    'stays offered until copied when a second replacement comes %s it is shown',
    async (when) => {
      const { typed, expectNothingSent } = await holdKeys(['x', 'y']);
      if (when === 'after') {
        replaceDocument('Second document\n');
        expect(unsent()).toBe(typed('xy'));
        replaceDocument('Third document\n');
      } else {
        act(() => {
          docKey = fake.replace(docKey, { mdx: 'Second document\n' });
          docKey = fake.replace(docKey, { mdx: 'Third document\n' });
        });
      }
      expect(unsent()).toBe(typed('xy'));
      expect(await offeredCopies()).toEqual({ 'Copy changes': typed('xy') });
      await waitFor(() => expect(shownText()).toBe('Third document'));
      expect(fake.channel.held()).toBeNull();
      expectNothingSent('Third document\n');
    },
  );

  it('is offered, not sent, when the component is back in a frame right after the replacement', async () => {
    const { previews, runFrame, typed, expectNothingSent } = await holdKeys(['x']);
    await act(async () => previews.release());
    await calloutBody('Hey Hello!');
    act(() => {
      docKey = fake.replace(docKey, { mdx: 'Discarded\n' });
      runFrame();
    });
    expect(unsent()).toBe(typed('x'));
    expectNothingSent('Discarded\n');
  });

  it("is offered, not sent, when a teammate's removal of the component shows right after the replacement", async () => {
    const { runFrame, typed } = await holdKeys(['x']);
    const sent = fake.updates().length;
    act(() => {
      fake.parentEdit(docKey, (doc) => {
        const text = doc.getText('body');
        text.delete(0, text.toJSON().indexOf('Other'));
      });
      docKey = fake.replace(docKey, { mdx: 'Discarded\n' });
      runFrame();
    });
    expect(unsent()).toBe(typed('x'));
    expect(fake.updates()).toHaveLength(sent);
    expect(body().toJSON()).toBe('Discarded\n');
  });

  it('is not offered when its keys took each other back', async () => {
    const { expectNothingSent } = await holdKeys(['x', 'Backspace']);
    replaceDocument('Discarded\n');
    expect(unsent()).toBeNull();
    await waitFor(() => expect(shownText()).toBe('Discarded'));
    expect(fake.channel.held()).toBeNull();
    expectNothingSent('Discarded\n');
  });

  it('goes into the component once it is back, and is not offered by a later replacement', async () => {
    const { previews, runFrame, typed } = await holdKeys(['x']);
    await act(async () => previews.release());
    await calloutBody('Hey Hello!');
    act(runFrame);
    expect(body().toJSON()).toBe(typed('x'));
    replaceDocument('Discarded\n');
    expect(unsent()).toBeNull();
    await waitFor(() => expect(shownText()).toBe('Discarded'));
  });
});

describe('MdxPageEditor bound to a shared doc', () => {
  it('shows no Save button when bound to a shared doc', async () => {
    const { root } = await openLive('Hello\n');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.keyDown(root, { key: 's', metaKey: true });
    fireEvent.keyDown(root, { key: 's', ctrlKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(puts).toBe(0);
  });

  it('writes a keystroke into the shared doc', async () => {
    const { editor } = await openLive('Hello\n');
    typeAtEnd(editor, '!');
    await waitFor(() => expect(body().toJSON()).toBe('Hello!\n'));
  });

  it('marks page content shown once the loaded page is in the editor', async () => {
    performance.clearMarks('cms:page-content-shown');
    await openLive('Hello\n');
    expect(performance.getEntriesByName('cms:page-content-shown').length).toBeGreaterThanOrEqual(1);
  });

  it('guards unload and navigation immediately when edits arrive and stops as soon as they sync', async () => {
    const { router, id } = await openLive('Hello\n');
    const leave = async (pending: boolean) => {
      const unload = new Event('beforeunload', { cancelable: true });
      await act(async () => {
        fake.channel.receive('live.status', { ...unsynced, pending });
        window.dispatchEvent(unload);
        await router.navigate('/pages');
      });
      return unload.defaultPrevented;
    };

    expect(await leave(true)).toBe(true);
    expect(router.state.location.pathname).toBe(`/pages/${id}`);
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(await leave(false)).toBe(false);
    expect(router.state.location.pathname).toBe('/pages');
  });

  it('asks before leaving while edits are not synced or kept on this device, and leaves anyway on request', async () => {
    const { editor, router } = await openLive('Hello\n');
    typeAtEnd(editor, '!');
    act(() => {
      fake.channel.receive('live.status', {
        connection: 'connected',
        pending: true,
        persisted: false,
        readOnly: null,
        deletedExport: null,
      });
    });
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await act(() => router.navigate('/pages'));
    // Exposed as a dialog named by its title, so assistive tech (and role queries) find the question.
    await screen.findByRole('dialog', { name: 'Changes not synced yet' });
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(router.state.location.pathname).not.toBe('/pages');
    await act(() => router.navigate('/pages'));
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pages'));
  });

  it('leaves without asking once the edits are kept on this device', async () => {
    const { editor, router } = await openLive('Hello\n');
    typeAtEnd(editor, '!');
    act(() => {
      fake.channel.receive('live.status', {
        connection: 'connected',
        pending: true,
        persisted: true,
        readOnly: null,
        deletedExport: null,
      });
    });
    await act(() => router.navigate('/pages'));
    expect(router.state.location.pathname).toBe('/pages');
    expect(screen.queryByText('Changes not synced yet')).toBeNull();
  });

  // An open that fails (a locale switch reopens) shows the failed screen; work the old doc owes must still ask.
  it("asks before the failed screen's Back button leaves unsynced work", async () => {
    const { router } = await mount('Hello\n', { refuseOpen: new Error('offline') });
    const back = await screen.findByRole('button', { name: 'Back to pages' });
    act(() => {
      fake.channel.receive('live.status', unsynced);
    });
    fireEvent.click(back);
    await screen.findByText('Changes not synced yet');
    expect(router.state.location.pathname).not.toBe('/pages');
  });

  it.each([false, true])('guards Back without exposing a refused dirty body (live: %s)', async (live) => {
    const { editor, root, router, client, id } = await openPage('Private text\n', { live });
    typeAtEnd(editor, ' draft');
    await waitFor(() => expect(root.textContent).toBe('Private text draft'));
    if (live) await act(() => fake.channel.receive('live.status', unsynced));

    const failure = new APIClientError('Body access refused', ErrorCodes.FETCH_ERROR, { status: 403 });
    const read = spyOn(getContentAPIClient(), 'getLocalized').mockRejectedValue(failure);
    onTestFinished(() => read.mockRestore());
    await act(() => client.invalidateQueries({ queryKey: ['content', id, 'en'], exact: true }));
    await screen.findByText('Body access refused');
    const back = screen.getByRole('button', { name: 'Back to pages' });
    fireEvent.click(back);
    const dialog = await screen.findByRole('dialog');
    expect(document.querySelector('[contenteditable]')).toBeNull();
    expect(document.body.textContent).not.toContain('Private text');
    fireEvent.click(within(dialog).getByRole('button', { name: live ? 'Stay' : 'Cancel' }));
    expect(router.state.location.pathname).toBe(`/pages/${id}`);
    fireEvent.click(back);
    fireEvent.click(await screen.findByRole('button', { name: live ? 'Leave anyway' : 'Discard changes' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pages'));
    expect(puts).toBe(0);
  });

  it('leaves on Sync and continue once the flush succeeds, and stays with the reason when it fails', async () => {
    let flush: EditorFlushResult = { ok: false, message: 'Still offline.' };
    const { editor, router } = await openLive('Hello\n', { flush: async () => flush });
    typeAtEnd(editor, '!');
    act(() => {
      fake.channel.receive('live.status', unsynced);
    });
    await act(() => router.navigate('/pages'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sync and continue' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Still offline.');
    expect(router.state.location.pathname).not.toBe('/pages');
    flush = { ok: true };
    fireEvent.click(screen.getByRole('button', { name: 'Sync and continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pages'));
  });

  it('asks before leaving a replica that holds a refused update, though its edits are kept on this device', async () => {
    const { editor, router } = await openLive('Hello\n');
    typeAtEnd(editor, ' big');
    act(() => {
      fake.channel.receive('live.status', {
        connection: 'read-only',
        pending: true,
        persisted: true,
        readOnly: { status: 413, code: 'update-too-large-unsaved' },
        deletedExport: null,
      });
    });
    expect((await screen.findByRole('alert')).textContent).toContain(HELD_TOO_LARGE);
    await act(() => router.navigate('/pages'));
    await screen.findByText('Changes not synced yet');
    expect(router.state.location.pathname).not.toBe('/pages');
  });

  it("sends the caret's top-level block to teammates as the selection", async () => {
    const { editor } = await openLive('a\n\nb\n');
    const selections = spyOn(fake.channel, 'setSelection');
    typeAtEnd(editor, 'c');
    await waitFor(() => expect(selections).toHaveBeenLastCalledWith(docKey, 'block:1'));
  });

  it("outlines a teammate's block in its own editor, not in another editor on the page", async () => {
    const other = document.createElement('div');
    other.className = 'conloca-prose--editor';
    other.innerHTML = '<p>x</p><p>y</p>';
    document.body.prepend(other);
    try {
      const { root } = await openLive('a\n\nb\n');
      const peer = { clientId: 7, user: { id: 'u2', name: 'Bo' }, selection: { blockId: 'block:1' } };
      fake.channel.receive('presence.peers', { docKey, peers: [peer] });
      await waitFor(() => expect(root.children.item(1)?.getAttribute('data-peer-name')).toBe('Bo'));
      expect(other.querySelector('[data-peer-name]')).toBeNull();
    } finally {
      other.remove();
    }
  });

  it('opens the Source view to fix a remote text that cannot be imported, and the hidden rich text writes nothing', async () => {
    const { editor } = await openLive('a\n\nb\n');
    typeAtEnd(editor, 'q');
    await waitFor(() => expect(body().toJSON()).toBe('a\n\nbq\n'));
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert(3, '<Unclosed>\n\n'));
    expect((await screen.findByRole('alert')).textContent).toContain('needs fixing');
    const source = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.cm-content');
      if (!found) throw new Error('Source view not shown');
      return found;
    });
    expect(source.getAttribute('contenteditable')).toBe('true');
    const updates = fake.updates().length;
    typeAtEnd(editor, 'z');
    // Undo would write the earlier `q` away from a rich text nobody sees.
    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await nextFrame();
    expect(fake.updates()).toHaveLength(updates);
    expect(body().toJSON()).toBe('a\n\n<Unclosed>\n\nbq\n');
  });

  it('opens a page with an HTML comment in the Source view and says how to fix it', async () => {
    await openLive('a\n\n<!-- note -->\n\nb');
    expect(await screen.findByText(HTML_COMMENT_NOTICE)).toBeTruthy();
    const source = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.cm-content');
      if (!found) throw new Error('Source view not shown');
      return found;
    });
    expect(source.getAttribute('contenteditable')).toBe('true');
    expect(fake.updates()).toHaveLength(0);
  });

  // The parent refused the replica's last update as too large to keep: the replica holds it and sends nothing more, so
  // typing on would be lost with no word. The editor stops taking it and offers what the replica holds to copy out.
  it('takes no more typing into a replica a refused update holds, and shows the copy-out notice', async () => {
    const { editor, root } = await openLive('Hello\n');
    typeAtEnd(editor, ' big');
    await waitFor(() => expect(body().toJSON()).toBe('Hello big\n'));
    const refused: LiveStatus = {
      connection: 'read-only',
      pending: true,
      persisted: true,
      readOnly: { status: 413, code: 'update-too-large-unsaved' },
      deletedExport: null,
    };
    act(() => {
      fake.channel.receive('live.status', refused);
    });
    expect((await screen.findByRole('alert')).textContent).toContain(HELD_TOO_LARGE);
    expect(root.getAttribute('contenteditable')).toBe('false');
    typeAtEnd(editor, ' lost');
    await nextFrame();
    expect(fake.channel.live(docKey)?.doc.getText('body').toJSON()).toBe('Hello big\n');

    let copied = '';
    const clipboard = {
      writeText: async (text: string) => {
        copied = text;
      },
    };
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    fireEvent.click(screen.getByRole('button', { name: 'Copy changes' }));
    await Promise.resolve();
    expect(copied).toBe('Hello big\n');
  });

  it('offers the copy-out on a page an unparseable body already locked once a refused update holds its replica', async () => {
    await openLive('a\n\n<!-- note -->\n\nb\n');
    expect(await screen.findByText(HTML_COMMENT_NOTICE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy changes' })).toBeNull();
    act(() => {
      fake.channel.receive('live.status', {
        connection: 'read-only',
        pending: true,
        persisted: true,
        readOnly: { status: 413, code: 'update-too-large-unsaved' },
        deletedExport: null,
      });
    });
    // Read at once: a later render for some other reason (site styles arriving) must not be what shows the button.
    const copy = screen.getByRole('button', { name: 'Copy changes' });
    let copied = '';
    const clipboard = {
      writeText: async (text: string) => {
        copied = text;
      },
    };
    Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
    fireEvent.click(copy);
    await Promise.resolve();
    expect(copied).toBe('a\n\n<!-- note -->\n\nb\n');
  });

  describe('locked by a refused update while Source text is not written', () => {
    const IMPORT = "import Bad from './Bad.astro'\n\n# Old\n";
    const REFUSED = '<OnlyInDocs />\n\nMy words\n';
    const peerRepair = () => fake.parentEdit(docKey, (doc) => doc.getText('body').delete(0, IMPORT.indexOf('#')));

    /** Opens a native document its import keeps in the Source view; `type` replaces its whole text, as typing does. */
    async function openNativeSource() {
      onTestFinished(dropHeldFragmentEdits);
      const { id } = await openPage(IMPORT, { mdxPageSource: 'native' });
      const view = await waitFor(() => {
        const node = document.querySelector<HTMLElement>('.cm-content');
        const source = node && EditorView.findFromDOM(node);
        if (!source || source.state.doc.toString() !== IMPORT) throw new Error('The stored source is not shown');
        return source;
      });
      const type = (text: string) =>
        act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }));
      const typeRefused = async () => {
        type(REFUSED);
        await screen.findByText(/^Not saved: .*OnlyInDocs/);
      };
      return { entry: `${id}:en`, type, typeRefused };
    }

    it.each([
      ['a correction that passes', '# Mine\n'],
      ['another refused text', `${REFUSED}\nAnd more\n`],
      ['text that does not parse yet', '# Mine\n\n<Cal'],
    ])('offers %s typed after the refusal, beside the page a teammate repaired', async (_, latest) => {
      const { entry, type, typeRefused } = await openNativeSource();
      await typeRefused();
      type(latest);
      peerRepair();
      lock();
      expect(await offeredCopies()).toEqual(both('# Old\n', latest));
      await expectNothingWritten('# Old\n');
      // Reopened, the held page offers the same text.
      expect(heldFragmentEdit(entry)?.markdown).toBe(latest);
    });

    it('offers the refused text itself when nothing was typed after it', async () => {
      const { typeRefused } = await openNativeSource();
      await typeRefused();
      peerRepair();
      lock();
      expect(await offeredCopies()).toEqual(both('# Old\n', REFUSED));
      await expectNothingWritten('# Old\n');
    });

    it('offers text still in its typing pause that no check refused', async () => {
      const { type } = await openNativeSource();
      type('# Mine\n');
      lock();
      expect(await offeredCopies()).toEqual(both(IMPORT, '# Mine\n'));
      await expectNothingWritten(IMPORT);
    });

    it.each([
      ['after the page', `${IMPORT}\nMy words\n`],
      ['on the last line', `${IMPORT.trimEnd()} and mine`],
      ['between two blocks', IMPORT.replace('# Old', '<Cal\n\n# Old')],
      ['before and after the page', `My words\n\n${IMPORT}\nMore\n`],
    ])('offers one copy of everything when the text was typed %s', async (_, latest) => {
      const { type } = await openNativeSource();
      type(latest);
      lock();
      expect(await offeredCopies()).toEqual({ 'Copy changes': latest });
      expect(screen.queryByText(/^Not saved/)).toBeNull();
      await expectNothingWritten(IMPORT);
    });

    // A file's blank line after its front matter is in the page, and the Source view does not show it.
    it('offers one copy of everything typed after a paste on a page that starts with a blank line', async () => {
      await openPage('\nAs published.\n', { mdxPageSource: 'native' });
      const type = await openSource();
      type('Pasted\n');
      await waitFor(() => expect(body().toJSON()).toBe('\nPasted\n'));
      type('Pasted\n<OnlyInDocs /> kept words');
      await screen.findByText(/^Not saved: .*OnlyInDocs/);
      const latest = 'Pasted\n<OnlyInDocs /> kept words and more';
      type(latest);
      lock();
      expect(await offeredCopies()).toEqual({ 'Copy changes': latest });
    });

    it('offers one copy of the page when text was only taken out of it', async () => {
      const { type } = await openNativeSource();
      type('# Old\n');
      lock();
      expect(await offeredCopies()).toEqual({ 'Copy changes': IMPORT });
    });

    it('offers both when the latest text only starts and ends with letters of the page', async () => {
      const { type } = await openNativeSource();
      const latest = IMPORT.replace('# Old', '# Own words, bold');
      type(latest);
      lock();
      expect(await offeredCopies()).toEqual(both(IMPORT, latest));
    });

    it('offers both once the locked page gets text the latest lacks, as a picture that ends its upload does', async () => {
      const { type } = await openNativeSource();
      const latest = `${IMPORT}\nMy words\n`;
      type(latest);
      lock();
      act(() => fake.channel.live(docKey)?.doc.getText('body').insert(IMPORT.length, '\n![Cat](cat.png)\n'));
      expect(await offeredCopies()).toEqual(both(`${IMPORT}\n![Cat](cat.png)\n`, latest));
    });

    it('offers a stale fix that has all of the page once', async () => {
      const { type } = await openNativeSource();
      type('# Old\n\nMine\n');
      peerRepair();
      await screen.findByText(/A teammate changed this page/);
      lock();
      expect(await offeredCopies()).toEqual({ 'Copy changes': '# Old\n\nMine\n' });
    });

    it('offers a fix a teammate change made stale once, not twice', async () => {
      const { type } = await openNativeSource();
      type('# Mine\n');
      peerRepair();
      await screen.findByText(/A teammate changed this page/);
      lock();
      expect(screen.getAllByRole('button', { name: /^Copy / })).toHaveLength(2);
      expect(await offeredCopies()).toEqual(both('# Old\n', '# Mine\n'));
    });

    it('offers only the page once the refused text was taken back to it', async () => {
      const { entry, type, typeRefused } = await openNativeSource();
      await typeRefused();
      type(IMPORT);
      peerRepair();
      lock();
      expect(await offeredCopies()).toEqual({ 'Copy changes': '# Old\n' });
      expect(heldFragmentEdit(entry)).toBeUndefined();
    });

    it('offers only the page when nothing was typed', async () => {
      await openNativeSource();
      lock();
      expect(await offeredCopies()).toEqual({ 'Copy changes': IMPORT });
    });
  });

  it('leaves the shadow alone after a remote text that differs only in trailing whitespace', async () => {
    const { editor } = await openLive('a');
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert(1, '\n\n'));
    await nextFrame();
    await nextFrame();
    const updates = fake.updates().length;
    typeAtEnd(editor, 'b');
    await waitFor(() => expect(fake.updates()).toHaveLength(updates + 1));
    expect(body().toJSON()).toBe('ab\n\n');
  });

  it('keeps two remote changes when a keystroke follows a remote apply that changed the block count', async () => {
    const { editor, root } = await openLive('a\n\nb\n');
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert(0, 'top\n\n'));
    await waitFor(() => expect(root.querySelectorAll('p')).toHaveLength(3));
    // Still pending when the user types: the next frame has not run.
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert('top\n\na'.length, 'A'));
    typeAtEnd(editor, 'z');
    await waitFor(() => expect(body().toJSON()).toBe('top\n\naA\n\nbz\n'));
  });

  it('keeps the caret after its own text when a teammate types before it in the same paragraph, with no notice', async () => {
    const { editor, root } = await openLive('hello world\n');
    typeAtEnd(editor, 'X');
    await waitFor(() => expect(body().toJSON()).toBe('hello worldX\n'));
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert('hello '.length, 'brave '));
    await waitFor(() => expect(root.textContent).toBe('hello brave worldX'));
    editor.update(
      () => {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertText('Y');
      },
      { discrete: true },
    );
    await waitFor(() => expect(body().toJSON()).toBe('hello brave worldXY\n'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Markdown has no indented paragraph, so an indent Tab made showed on screen only: nothing was written for Undo to
  // take back, and Undo took back the edit before it instead.
  it('Tab at the start of a paragraph shows nothing the shared doc lacks, and Undo then takes back the last edit', async () => {
    const { editor, root } = await openLive('a\n\nb\n');
    typeAtEnd(editor, 'z');
    await waitFor(() => expect(body().toJSON()).toBe('a\n\nbz\n'));
    editor.update(() => $getRoot().getFirstChild()?.selectStart(), { discrete: true });
    fireEvent.keyDown(root, { key: 'Tab' });
    await nextFrame();
    const indents = () => [...root.querySelectorAll('p')].map((p) => p.style.paddingInlineStart);
    expect(indents()).toEqual(['', '']);
    editor.dispatchCommand(UNDO_COMMAND, undefined);
    await waitFor(() => expect(body().toJSON()).toBe('a\n\nb\n'));
    expect(indents()).toEqual(['', '']);
  });

  // Undo and Redo run this user's history of the shared doc, not the editor's own, so the buttons must follow it: the
  // editor's own history never gains a redo step and still counts the edits an undo took back.
  it("enables the toolbar's Undo and Redo by this user's history of the shared doc", async () => {
    const { editor } = await openLive('a\n');
    const undo = screen.getByLabelText<HTMLButtonElement>(/^Undo/);
    const redo = screen.getByLabelText<HTMLButtonElement>(/^Redo/);
    expect([undo.disabled, redo.disabled]).toEqual([true, true]);
    typeAtEnd(editor, 'z');
    await waitFor(() => expect(body().toJSON()).toBe('az\n'));
    await waitFor(() => expect([undo.disabled, redo.disabled]).toEqual([false, true]));
    fireEvent.click(undo);
    await waitFor(() => expect(body().toJSON()).toBe('a\n'));
    await waitFor(() => expect([undo.disabled, redo.disabled]).toEqual([true, false]));
    fireEvent.click(redo);
    await waitFor(() => expect(body().toJSON()).toBe('az\n'));
    await waitFor(() => expect([undo.disabled, redo.disabled]).toEqual([false, true]));
  });

  // The history drops a step a teammate's change already erased without saying so: the click does nothing, and Undo
  // must not stay lit for a step that is gone.
  it("greys out Undo once a click finds the step a teammate's change already erased", async () => {
    const { editor, root } = await openLive('a\n');
    const undo = screen.getByLabelText<HTMLButtonElement>(/^Undo/);
    typeAtEnd(editor, 'z');
    await waitFor(() => expect(body().toJSON()).toBe('az\n'));
    fake.parentEdit(docKey, (doc) => doc.getText('body').delete(1, 1));
    await waitFor(() => expect(root.textContent).toBe('a'));
    expect(undo.disabled).toBe(false);
    fireEvent.click(undo);
    await waitFor(() => expect(undo.disabled).toBe(true));
    expect(body().toJSON()).toBe('a\n');
  });

  it("keeps a paragraph's source line endings through local and remote edits, still shown as spaces", async () => {
    const { editor, root } = await openLive('First line\nsecond line.\n\nb\n');
    typeAtEnd(editor, 'z');
    await waitFor(() => expect(body().toJSON()).toBe('First line\nsecond line.\n\nbz\n'));
    // A teammate's edit on either side of the line ending, which the editor shows with setMarkdown.
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert('First line'.length, ' one'));
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert('First line one\n'.length, 'the '));
    await waitFor(() => expect(root.textContent).toContain('First line one\nthe second line.'));
    const breaks = [...root.querySelectorAll<HTMLElement>('p span')].filter((span) => span.textContent === '\n');
    expect(breaks.map((span) => span.style.whiteSpace)).toEqual(['normal']);
    typeAtEnd(editor, 'y');
    await waitFor(() => expect(body().toJSON()).toBe('First line one\nthe second line.\n\nbzy\n'));
  });

  it.each(['focus', 'reconnect'])('keeps unsaved settings on %s while the page is fresh', async (event) => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 5 * 60_000, retry: 1, retryDelay: 0 } } });
    await openLive('Hello\n', undefined, { embeddedChrome: true, confirmVersions: true, client });
    await waitFor(() => expect(openEditorChrome().page?.settings).toBe(true));
    act(() => requestEditorChrome({ action: 'pageSettings' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByDisplayValue('Old'), { target: { value: 'Unsaved' } });
    expect(isOpenEditorDirty()).toBe(false);

    const failure = new APIClientError('Unavailable', ErrorCodes.FETCH_ERROR, { status: 503 });
    const read = spyOn(getContentAPIClient(), 'getLocalizedWithManifest').mockRejectedValue(failure);
    onTestFinished(() => {
      read.mockRestore();
      focusManager.setFocused(undefined);
      onlineManager.setOnline(true);
    });
    await act(async () => {
      if (event === 'focus') {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      } else {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      }
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(nextFrame);
    expect(dialog.isConnected).toBe(true);
    expect(within(dialog).getByDisplayValue('Unsaved')).toBeTruthy();
    expect(openEditorChrome().locale?.current).toBe('en');
    expect(read).not.toHaveBeenCalled();
  });

  // The shared doc holds the body only; the settings are the page's own (test/page-settings-live.test.tsx).
  it('applies page settings to the page, not the shared doc, with the URL path fixed', async () => {
    await openLive('Hello\n');
    fireEvent.click(screen.getByLabelText('Page settings'));
    const dialog = await screen.findByRole('dialog');
    const pathname = within(dialog).getByDisplayValue('/live');
    expect(pathname.closest('fieldset')?.disabled).toBe(true);
    expect(within(dialog).getByText("The URL path can't be changed while the page is edited live.")).toBeTruthy();
    fireEvent.change(within(dialog).getByDisplayValue('Old'), { target: { value: 'New' } });
    const write = spyOn(getContentAPIClient(), 'updateLocalized');
    onTestFinished(() => write.mockRestore());
    const updates = fake.updates().length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    // Not waitFor + expect(...).toBeNull(): each failed expect formats the open dialog, whose graph reaches the whole editor (seconds).
    await waitForElementToBeRemoved(dialog);
    expect(write.mock.calls.map(([input]) => input.data.meta?.title)).toEqual(['New']);
    expect(fake.updates()).toHaveLength(updates);
    expect(fake.parent(docKey).getMap('frontmatter').size).toBe(0);
  }, 30_000);
});

async function chooseLocale(locale: string): Promise<void> {
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Locale' }), { key: 'ArrowDown' });
  pressOption(await screen.findByTestId(`locale-option-${locale}`));
}

function markUnsynced(persisted = false): void {
  act(() => {
    fake.channel.receive('live.status', {
      connection: 'offline',
      pending: true,
      persisted,
      readOnly: null,
      deletedExport: null,
    });
  });
}

const tryAgain = () => fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

/**
 * Opens a page of three languages live, in English, repeating a failed read once as the editor does. `answer` sets what
 * the next German reads answer, first asked first (404: no such translation); later ones find the page.
 */
async function openEnglish(embeddedChrome = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: 1, retryDelay: 0 } },
  });
  const existingLocales = ['en', 'de', 'fr'];
  const page = await openLive('Hello\n', undefined, { embeddedChrome, existingLocales, confirmVersions: true, client });
  const { id } = page;
  const api = getContentAPIClient();
  const german = await testApi.getLocalized(id, 'de');
  await testApi.updateLocalized({
    id,
    locale: 'de',
    etag: german?.localized.etag ?? '',
    data: { meta: { title: 'Deutscher Titel' } },
  });
  const manifest = await api.getContentManifest(id);
  if (!manifest) throw new Error('Missing page versions');
  page.confirm(manifest);

  let answers: number[] = [];
  const readPage = api.getLocalized.bind(api);
  const read = spyOn(api, 'getLocalized').mockImplementation(async (...args) => {
    const status = args[1] === 'de' ? answers.shift() : undefined;
    if (status === undefined) return readPage(...args);
    if (status === 404) return null;
    throw new APIClientError(`Answered ${status}`, ErrorCodes.FETCH_ERROR, { status });
  });
  onTestFinished(() => read.mockRestore());

  return {
    id,
    answer: (...next: number[]) => {
      answers = next;
    },
    /** Waits until every answer set was given and nothing is being read. */
    answered: () =>
      waitFor(() => {
        expect(answers).toEqual([]);
        expect(client.isFetching()).toBe(0);
      }),
    readAgain: () => act(() => client.invalidateQueries({ queryKey: ['content', id, 'de'], exact: true })),
    pick: async (locale: string) => {
      if (embeddedChrome) act(() => requestEditorChrome({ action: 'locale', locale }));
      else await chooseLocale(locale);
    },
    /** What the toolbar says of the page; empty while an embedding shell has nothing to show. */
    toolbar: () => {
      if (!embeddedChrome) return document.querySelector('header')?.textContent ?? '';
      const { page: shown, locale, preview } = openEditorChrome();
      return shown ? `${locale?.current} ${shown.title} ${preview?.path}` : '';
    },
  };
}

/** Opens Page settings over an English page that also has a Georgian version, as the bar around the editor does. */
async function openSettings(live: boolean) {
  await mount('Hello\n', undefined, { live, embeddedChrome: true, existingLocales: ['ka'], confirmVersions: true });
  await waitFor(() => expect(openEditorChrome().page?.settings).toBe(true));
  act(() => requestEditorChrome({ action: 'pageSettings' }));
  return within(await screen.findByRole('dialog')).getByDisplayValue('Old');
}
const pickInBar = (locale: string) => act(() => requestEditorChrome({ action: 'locale', locale }));
const question = () => screen.queryByRole('dialog', { name: 'Leave without saving?' });

describe('MdxPageEditor locale navigation', () => {
  it.each([false, true])('refreshes the live toolbar on a warm locale return (Stay: %s)', async (stay) => {
    const { id } = await mount('Guten Tag\n', undefined, {
      embeddedChrome: true,
      initialLocale: 'de',
      existingLocales: ['de', 'en'],
      confirmVersions: true,
    });
    await waitFor(() => expect(openEditorChrome().locale?.current).toBe('de'));
    act(() => requestEditorChrome({ action: 'locale', locale: 'en' }));
    await waitFor(() => expect(openEditorChrome().locale?.current).toBe('en'));

    if (stay) {
      markUnsynced();
      act(() => requestEditorChrome({ action: 'locale', locale: 'de' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Stay' }));
      expect(openEditorChrome().locale?.current).toBe('en');
      await act(() => fake.channel.receive('live.status', { ...unsynced, pending: false }));
    }

    const german = await testApi.getLocalized(id, 'de');
    if (!german) throw new Error('Missing German fixture');
    await testApi.updateLocalized({
      id,
      locale: 'de',
      etag: german.localized.etag,
      data: { meta: { title: 'Neuer Titel' } },
    });
    act(() => requestEditorChrome({ action: 'locale', locale: 'de' }));
    await waitFor(() =>
      expect(openEditorChrome()).toMatchObject({
        page: { title: 'Neuer Titel', back: 'Back to pages' },
        locale: { current: 'de' },
        preview: { path: '/de/live' },
      }),
    );
  });

  describe('when a translation cannot be read', () => {
    const NOTICE = 'Could not check for changes to this translation. Your edits are still here.';
    const FAILED = { name: "This page didn't load" };
    const notices = () => screen.queryAllByText(NOTICE).length;

    it.each([
      ['shell toolbar', true],
      ['own header', false],
    ])('offers Try again over the open text, which brings the %s and keeps the text', async (_toolbar, embedded) => {
      const { id, pick, answer, answered, toolbar } = await openEnglish(embedded);
      const named = embedded ? 'de Deutscher Titel /de/live' : 'Edit: /de/live';
      answer(503, 503);
      await pick('de');
      expect(await screen.findByText(NOTICE)).toBeTruthy();
      expect(toolbar()).not.toContain(named);

      const root = document.querySelector<HTMLElement>('[contenteditable]');
      const editor = getNearestEditorFromDOMNode(root);
      if (!editor) throw new Error('The German text is not open');
      const german = fake.parent(`mdx:web:${id}:de#2`).getText('body');
      const caret = () =>
        editor.getEditorState().read(() => {
          const selection = $getSelection();
          return $isRangeSelection(selection) ? `${selection.anchor.key}:${selection.anchor.offset}` : null;
        });
      typeAtEnd(editor, ' before');
      await waitFor(() => expect(german.toJSON()).toBe('Hello before\n'));
      const typedAt = caret();
      expect(typedAt).toEndWith(':12');

      answer(503, 503);
      tryAgain();
      await answered();
      await waitFor(() => expect(notices()).toBe(1));
      expect(toolbar()).not.toContain(named);

      tryAgain();
      await waitFor(() => expect(toolbar()).toContain(named));
      expect(notices()).toBe(0);
      expect(document.querySelector('[contenteditable]') === root).toBe(true);
      expect(caret()).toBe(typedAt);
      expect(german.toJSON()).toBe('Hello before\n');

      act(() => void editor.dispatchCommand(UNDO_COMMAND, undefined));
      await waitFor(() => expect(german.toJSON()).toBe('Hello\n'));
      typeAtEnd(editor, ' after');
      await waitFor(() => expect(german.toJSON()).toBe('Hello after\n'));
    });

    it('says nothing when the automatic repeat succeeds', async () => {
      const { pick, answer, answered, toolbar } = await openEnglish();
      answer(503);
      await pick('de');
      await answered();
      await waitFor(() => expect(toolbar()).toContain('Edit: /de/live'));
      expect(notices()).toBe(0);
    });

    it.each([
      ['fr', 'Edit: /fr/live'],
      ['en', 'Edit: /live'],
    ])('takes the notice away when the author goes on to %s', async (next, title) => {
      const { pick, answer, toolbar } = await openEnglish();
      answer(503, 503);
      await pick('de');
      expect(await screen.findByText(NOTICE)).toBeTruthy();
      await pick(next);
      await waitFor(() => expect(toolbar()).toContain(title));
      expect(notices()).toBe(0);
    });

    it.each([401, 403])('shows the failure screen when the first read is refused with %p', async (status) => {
      const { pick, answer } = await openEnglish();
      answer(status, status);
      await pick('de');
      expect(await screen.findByRole('heading', FAILED)).toBeTruthy();
      expect(notices()).toBe(0);
    });

    it('shows the failure screen when Try again is refused', async () => {
      const { pick, answer } = await openEnglish();
      answer(503, 503, 403, 403);
      await pick('de');
      expect(await screen.findByText(NOTICE)).toBeTruthy();
      tryAgain();
      expect(await screen.findByRole('heading', FAILED)).toBeTruthy();
      expect(notices()).toBe(0);
    });

    it('shows one notice when a later read fails, and the failure screen once the translation is removed', async () => {
      const { pick, answer, readAgain, toolbar } = await openEnglish();
      await pick('de');
      await waitFor(() => expect(toolbar()).toContain('Edit: /de/live'));
      answer(503, 503);
      await readAgain();
      await waitFor(() => expect(notices()).toBe(1));
      expect(toolbar()).toContain('Edit: /de/live');

      answer(404);
      await readAgain();
      expect(await screen.findByRole('heading', FAILED)).toBeTruthy();
      expect(notices()).toBe(0);
    });
  });

  it.each([true, false])('asks before it drops text typed in the Page settings window (live: %s)', async (live) => {
    const title = await openSettings(live);
    fireEvent.change(title, { target: { value: 'Unsaved' } });
    pickInBar('en');
    expect(question() === null).toBe(true);

    pickInBar('ka');
    const keep = await screen.findByRole('button', { name: 'Keep editing' });
    expect(question()?.textContent).toContain("Leaving drops it, and any other change that isn't saved yet.");
    fireEvent.click(keep);
    await waitFor(() => expect(question() === null).toBe(true));
    expect(openEditorChrome().locale?.current).toBe('en');
    expect(title.isConnected).toBe(true);
    expect(title).toHaveValue('Unsaved');

    pickInBar('ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(openEditorChrome().locale?.current).toBe('ka'));
    await waitFor(() => expect(screen.queryByDisplayValue('Unsaved') === null).toBe(true));
    expect(question() === null).toBe(true);
  });

  it.each([true, false])('asks nothing over Page settings that were only opened (live: %s)', async (live) => {
    await openSettings(live);
    pickInBar('ka');
    await waitFor(() => expect(openEditorChrome().locale?.current).toBe('ka'));
    expect(question() === null).toBe(true);
  });

  it('reopens the switched-to locale on Try again, not the one the editor opened in', async () => {
    const { id } = await openLive('Hello\n', undefined, { existingLocales: ['nl'] });
    const open = spyOn(fake.channel, 'open').mockImplementationOnce(() => Promise.reject(new Error('No answer')));
    await chooseLocale('nl');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(document.querySelector('[contenteditable]')).not.toBeNull());
    expect(open.mock.calls.map(([req]) => req)).toEqual([
      { kind: 'mdx', id, locale: 'nl' },
      { kind: 'mdx', id, locale: 'nl' },
    ]);
    expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('nl');
  });

  it("says the server didn't answer, never the browser's words, when the page's open never reached it", async () => {
    await mount('Hello\n', { refuseOpen: new TypeError('Failed to fetch') });
    expect(await screen.findByRole('heading', { name: "This page didn't load" })).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.getByText("The server didn't answer. Check your connection, then try again.")).toBeTruthy();
  });

  it.each([false, true])(
    'reconciles the saved text and its write precondition unless edited (dirty: %s)',
    async (dirty) => {
      const { id, editor, confirm } = await openPage('First version\n', { live: false, confirmVersions: true });
      const api = getContentAPIClient();
      const first = await api.getLocalized(id, 'en');
      if (!first) throw new Error('Missing English fixture');
      const next = await testApi.updateLocalized({
        id,
        locale: 'en',
        etag: first.localized.etag,
        data: { content: { mdx: 'Second version\n' } },
      });
      const manifest = await api.getContentManifest(id);
      if (!next.success || !manifest) throw new Error('Remote edit failed');
      const pending = Promise.withResolvers<void>();
      const readBody = api.getLocalizedWithManifest.bind(api);
      const read = spyOn(api, 'getLocalizedWithManifest').mockImplementationOnce(async (...args) => {
        await pending.promise;
        return readBody(...args);
      });
      onTestFinished(() => {
        pending.resolve();
        read.mockRestore();
      });
      confirm(manifest);
      await waitFor(() => expect(read).toHaveBeenCalled());
      if (dirty) {
        typeAtEnd(editor, ' draft');
        await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
      }
      await act(async () => {
        pending.resolve();
        await read.mock.results[0].value;
      });
      const root = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[contenteditable]');
        if (!el) throw new Error('Editor did not remain open');
        expect(el.textContent).toBe(dirty ? 'First version draft' : 'Second version');
        return el;
      });
      if (!dirty) {
        const reconciledEditor = getNearestEditorFromDOMNode(root);
        if (!reconciledEditor) throw new Error('Missing editor on the second version');
        typeAtEnd(reconciledEditor, ' draft');
      }
      await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
      const write = spyOn(api, 'updateLocalized');
      onTestFinished(() => write.mockRestore());
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(write).toHaveBeenCalled());
      expect(write.mock.calls[0][0]).toMatchObject({
        etag: dirty ? first.localized.etag : next.etag,
        data: {
          content: { mdx: expect.stringMatching(dirty ? /^First version draft\n?$/ : /^Second version draft\n?$/) },
        },
      });
    },
  );

  it('keeps acknowledged settings and their write precondition alongside a dirty saved body', async () => {
    const { id, editor } = await openPage('English\n', { live: false });
    typeAtEnd(editor, ' draft');
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    const api = getContentAPIClient();
    const write = spyOn(api, 'updateLocalized');
    onTestFinished(() => write.mockRestore());

    fireEvent.click(screen.getByLabelText('Page settings'));
    let dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByDisplayValue('Old'), { target: { value: 'Renamed' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitForElementToBeRemoved(dialog);

    fireEvent.click(screen.getByLabelText('Page settings'));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText<HTMLInputElement>(/^Title/).value).toBe('Renamed');
    fireEvent.change(within(dialog).getByLabelText(/^Description/), { target: { value: 'Details' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitForElementToBeRemoved(dialog);
    const version = await api.getLocalized(id, 'en');
    expect(version?.localized.meta).toMatchObject({ title: 'Renamed', description: 'Details' });
    expect(version?.localized.content).toEqual({ mdx: 'English\n' });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(3));
    expect(write.mock.calls[2][0]).toMatchObject({
      etag: version?.localized.etag,
      data: { content: { mdx: expect.stringMatching(/^English draft\n?$/) } },
    });
  });

  it('opens the current translation after another author changes a cached locale', async () => {
    const { id, client } = await openPage('English\n', {
      live: false,
      existingLocales: ['fr'],
      confirmVersions: true,
    });
    const french = await getContentAPIClient().getLocalized(id, 'fr');
    if (!french) throw new Error('French fixture was not created');
    client.setQueryData(['content', id, 'fr'], french);
    await testApi.updateLocalized({
      id,
      locale: 'fr',
      etag: french.localized.etag,
      data: { content: { mdx: 'New translation\n' } },
    });

    await chooseLocale('fr');
    await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('New translation'));
  });

  it('keeps a saved-mode draft on Cancel and saves it before opening an existing unconfigured translation', async () => {
    const { editor, root, id } = await openPage('English text\n', { live: false, existingLocales: ['ka'] });
    typeAtEnd(editor, ' draft');
    await waitFor(() => expect(root.textContent).toBe('English text draft'));
    await chooseLocale('ka');
    await screen.findByRole('heading', { name: 'Save changes to Old?' });
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(root.isConnected).toBe(true);
    expect(root.textContent).toBe('English text draft');
    expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');
    expect((await testApi.getLocalized(id, 'en'))?.localized.content).toEqual({ mdx: 'English text\n' });

    await chooseLocale('ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));
    expect((await testApi.getLocalized(id, 'en'))?.localized.content).toEqual({
      mdx: expect.stringMatching(/^English text draft\n?$/),
    });
    await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('ka translation'));
  });

  it.each(['locale', 'route'] as const)(
    'does not resume a canceled %s save after another locale is requested',
    async (destination) => {
      const { editor, root, router, id } = await openPage('English text\n', {
        live: false,
        existingLocales: ['ka', 'nl'],
      });
      const reply = Promise.withResolvers<void>();
      const originalUpdate = testApi.updateLocalized.bind(testApi);
      const update = spyOn(testApi, 'updateLocalized').mockImplementation(async (input) => {
        await reply.promise;
        return originalUpdate(input);
      });
      try {
        typeAtEnd(editor, ' draft');
        await waitFor(() => expect(root.textContent).toBe('English text draft'));
        if (destination === 'locale') await chooseLocale('ka');
        else fireEvent.click(screen.getByRole('button', { name: 'Back to pages' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));
        await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', { name: 'Save & Continue' })).toHaveAttribute('aria-disabled', 'true');
        fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));

        await chooseLocale('nl');
        await screen.findByRole('heading', { name: 'Save changes to Old?' });
        await act(async () => reply.resolve());
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Save & Continue' })).not.toHaveAttribute('aria-disabled'),
        );
        await act(nextFrame);
        expect(router.state.location.pathname).toBe(`/pages/${id}`);
        expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');
        expect(root.textContent).toBe('English text draft');
        expect(screen.getByRole('heading', { name: 'Save changes to Old?' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('nl'));
        expect((await testApi.getLocalized(id, 'en'))?.localized.content).toEqual({
          mdx: expect.stringMatching(/^English text draft\n?$/),
        });
      } finally {
        reply.resolve();
        update.mockRestore();
      }
    },
  );

  it('resolves a late save conflict before returning to the newer locale choice', async () => {
    const { editor, root, id } = await openPage('English text\n', { live: false, existingLocales: ['ka', 'nl'] });
    const reply = Promise.withResolvers<void>();
    const update = spyOn(testApi, 'updateLocalized').mockImplementation(async (): Promise<UpdateResult> => {
      await reply.promise;
      return { success: false, reason: 'stale_write', currentEtag: 'changed' };
    });
    try {
      typeAtEnd(editor, ' draft');
      await waitFor(() => expect(root.textContent).toBe('English text draft'));
      await chooseLocale('ka');
      fireEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
      await chooseLocale('nl');
      await screen.findByRole('heading', { name: 'Save changes to Old?' });

      await act(async () => reply.resolve());
      const conflict = await screen.findByRole('dialog', { name: 'This page changed while you were editing' });
      expect(screen.getAllByRole('dialog')).toEqual([conflict]);
      expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');
      fireEvent.click(within(conflict).getByRole('button', { name: 'Cancel' }));
      await screen.findByRole('heading', { name: 'Save changes to Old?' });
      expect(root.textContent).toBe('English text draft');
      fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('nl'));
      expect((await testApi.getLocalized(id, 'en'))?.localized.content).toEqual({ mdx: 'English text\n' });
    } finally {
      reply.resolve();
      update.mockRestore();
    }
  });

  it('releases a canceled locale load when a route save is canceled', async () => {
    const { editor, root, router, id } = await openPage('English text\n', { live: false, existingLocales: ['ka'] });
    const firstSave = Promise.withResolvers<void>();
    const routeSave = Promise.withResolvers<void>();
    const localeRead = Promise.withResolvers<void>();
    const originalUpdate = testApi.updateLocalized.bind(testApi);
    const originalRead = testApi.getLocalized.bind(testApi);
    const pendingSaves: ReturnType<typeof originalUpdate>[] = [];
    const pendingReads: ReturnType<typeof originalRead>[] = [];
    let saves = 0;
    const update = spyOn(testApi, 'updateLocalized').mockImplementation((input) => {
      const gate = saves++ === 0 ? firstSave : routeSave;
      const request = gate.promise.then(() => originalUpdate(input));
      pendingSaves.push(request);
      return request;
    });
    const read = spyOn(testApi, 'getLocalized').mockImplementation((...args) => {
      const request = args[1] === 'ka' ? localeRead.promise.then(() => originalRead(...args)) : originalRead(...args);
      pendingReads.push(request);
      return request;
    });
    try {
      typeAtEnd(editor, ' draft');
      await waitFor(() => expect(root.textContent).toBe('English text draft'));
      fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));

      act(() => {
        editor.dispatchCommand(UNDO_COMMAND, undefined);
      });
      await waitFor(() => expect(root.textContent).toBe('English text'));
      await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
      await chooseLocale('ka');
      await waitFor(() =>
        expect(read.mock.calls.some(([contentId, locale]) => contentId === id && locale === 'ka')).toBe(true),
      );
      expect(screen.getByRole('combobox', { name: 'Locale' })).toBeDisabled();

      await act(async () => firstSave.resolve());
      await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
      fireEvent.click(screen.getByRole('button', { name: 'Back to pages' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
      fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }));
      await act(async () => {
        routeSave.resolve();
        localeRead.resolve();
        await Promise.allSettled([...pendingSaves, ...pendingReads]);
      });

      expect(router.state.location.pathname).toBe(`/pages/${id}`);
      expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');
      // A plain property: a failing toBeEnabled() makes bun's expect pretty-print the element, which blocks for seconds.
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' })).toHaveProperty('disabled', false));
      expect(root.getAttribute('contenteditable')).toBe('true');
      expect(root.textContent).toBe('English text');
      expect((await originalRead(id, 'en'))?.localized.content).toEqual({
        mdx: expect.stringMatching(/^English text\n?$/),
      });
      await chooseLocale('ka');
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));
      expect(update).toHaveBeenCalledTimes(2);
    } finally {
      firstSave.resolve();
      routeSave.resolve();
      localeRead.resolve();
      await Promise.allSettled([...pendingSaves, ...pendingReads]);
      update.mockRestore();
      read.mockRestore();
    }
  });

  it.each(['wait', 'back'] as const)('discards the draft before its next locale loads (%s)', async (nextAction) => {
    const { editor, root, router, id } = await openPage('English text\n', {
      live: false,
      existingLocales: ['ka'],
    });
    const reply = Promise.withResolvers<void>();
    const originalRead = testApi.getLocalized.bind(testApi);
    const read = spyOn(testApi, 'getLocalized').mockImplementation(async (...args) => {
      if (args[1] === 'ka') await reply.promise;
      return originalRead(...args);
    });
    const update = spyOn(testApi, 'updateLocalized');
    try {
      typeAtEnd(editor, ' draft');
      await waitFor(() => expect(root.textContent).toBe('English text draft'));
      await chooseLocale('ka');
      fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
      await waitFor(() =>
        expect(read.mock.calls.some(([contentId, locale]) => contentId === id && locale === 'ka')).toBe(true),
      );
      await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('English text'));
      expect(document.querySelector('[contenteditable]')?.getAttribute('contenteditable')).toBe('false');
      expect(screen.getByRole('button', { name: /^Save$/ }).getAttribute('aria-disabled')).toBe('true');
      expect(isOpenEditorDirty()).toBe(false);
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(false);

      if (nextAction === 'back') {
        fireEvent.click(screen.getByRole('button', { name: 'Back to pages' }));
        await waitFor(() => expect(router.state.location.pathname).toBe('/pages'));
        expect(screen.queryByRole('dialog')).toBeNull();
      }
      await act(async () => reply.resolve());
      if (nextAction === 'wait') {
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));
        await waitFor(() => expect(document.querySelector('[contenteditable]')?.textContent).toBe('ka translation'));
        expect(document.querySelector('[contenteditable]')?.getAttribute('contenteditable')).toBe('true');
      }
      expect(update).not.toHaveBeenCalled();
      expect((await testApi.getLocalized(id, 'en'))?.localized.content).toEqual({ mdx: 'English text\n' });
    } finally {
      reply.resolve();
      read.mockRestore();
      update.mockRestore();
    }
  });

  it('says why the next locale did not open after Discard, and stays on the saved text', async () => {
    const { editor, root } = await openPage('English text\n', { live: false, existingLocales: ['ka'] });
    const originalRead = testApi.getLocalized.bind(testApi);
    const read = spyOn(testApi, 'getLocalized').mockImplementation(async (...args) => {
      if (args[1] === 'ka') throw new Error('offline');
      return originalRead(...args);
    });
    try {
      typeAtEnd(editor, ' draft');
      await waitFor(() => expect(root.textContent).toBe('English text draft'));
      await chooseLocale('ka');
      fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
      expect((await screen.findByRole('alert')).textContent).toStartWith('Could not load ka: ');
      expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');
      expect(document.querySelector('[contenteditable]')?.textContent).toBe('English text');
    } finally {
      read.mockRestore();
    }
  });

  it('keeps a save refused after a clean locale switch away from the next locale', async () => {
    const { editor, root } = await openPage('English text\n', { live: false, existingLocales: ['ka'] });
    const reply = Promise.withResolvers<void>();
    const update = spyOn(testApi, 'updateLocalized').mockImplementation(async (): Promise<UpdateResult> => {
      await reply.promise;
      return { success: false, reason: 'stale_write', currentEtag: 'changed' };
    });
    try {
      typeAtEnd(editor, ' draft');
      await waitFor(() => expect(root.textContent).toBe('English text draft'));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      // Undo back to the saved text while the save runs, so the switch below needs no dialog.
      act(() => {
        editor.dispatchCommand(UNDO_COMMAND, undefined);
      });
      await waitFor(() => expect(root.textContent).toBe('English text'));
      await chooseLocale('ka');
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));

      await act(async () => reply.resolve());
      expect(screen.queryByRole('dialog', { name: 'This page changed while you were editing' })).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Save changes to Old?' })).toBeNull();
      expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('ka');
    } finally {
      reply.resolve();
      update.mockRestore();
    }
  });

  it('keeps the re-read text clean when a save ends after switching away and back to its locale', async () => {
    const { editor, root } = await openPage('English text\n', { live: false, existingLocales: ['ka'] });
    const reply = Promise.withResolvers<void>();
    const update = spyOn(testApi, 'updateLocalized').mockImplementation(async (): Promise<UpdateResult> => {
      await reply.promise;
      return { success: true, etag: 'en.saved' };
    });
    try {
      typeAtEnd(editor, ' draft');
      await waitFor(() => expect(root.textContent).toBe('English text draft'));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      // Undo while the save runs, then leave and come back: the en read predates the save.
      act(() => {
        editor.dispatchCommand(UNDO_COMMAND, undefined);
      });
      await waitFor(() => expect(root.textContent).toBe('English text'));
      await chooseLocale('ka');
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));
      await chooseLocale('en');
      await waitFor(() =>
        expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en'),
      );

      await act(async () => reply.resolve());
      // The save's baseline and etag belong to the text it saved, not to the re-read one on screen: marked as the
      // baseline, the re-read text would count as unsaved and its next save would overwrite the draft.
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('true'),
      );
      expect(document.querySelector('[contenteditable]')?.textContent).toBe('English text');
    } finally {
      reply.resolve();
      update.mockRestore();
    }
  });

  it('asks before switching languages when edits arrive as the language is selected', async () => {
    await openPage('English text\n', { existingLocales: ['nl'] });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Locale' }), { key: 'ArrowDown' });
    const dutch = await screen.findByTestId('locale-option-nl');
    act(() => {
      fake.channel.receive('live.status', unsynced);
      pressOption(dutch);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Stay' }));
    expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('en');
  });

  it('keeps an unsynced live translation on Stay and changes locale only after Leave anyway', async () => {
    const { editor, root } = await openPage('English text\n', { existingLocales: ['ka'] });
    typeAtEnd(editor, ' draft');
    await waitFor(() => expect(root.textContent).toBe('English text draft'));
    markUnsynced();
    await chooseLocale('ka');
    await screen.findByRole('heading', { name: 'Changes not synced yet' });
    expect(root.isConnected).toBe(true);
    expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(root.textContent).toBe('English text draft');
    expect(screen.queryByRole('heading', { name: 'Changes not synced yet' })).toBeNull();

    await chooseLocale('ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));
    expect(root.isConnected).toBe(false);
  });

  it('keeps the live document open after failed sync and switches locale after a successful retry', async () => {
    let canSync = false;
    const { root } = await openPage('Unsynced text\n', {
      existingLocales: ['ka'],
      channelOptions: {
        flush: async () => (canSync ? { ok: true } : { ok: false, message: 'Cannot sync while offline.' }),
      },
    });
    markUnsynced();
    await chooseLocale('ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Sync and continue' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Cannot sync while offline.');
    expect(root.isConnected).toBe(true);
    expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');

    canSync = true;
    fireEvent.click(screen.getByRole('button', { name: 'Sync and continue' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));
    expect(root.isConnected).toBe(false);
  });

  it('keeps the live locale when Stay cancels an in-flight sync', async () => {
    const reply = Promise.withResolvers<{ ok: true }>();
    const { root } = await openPage('Unsynced text\n', {
      existingLocales: ['ka'],
      channelOptions: { flush: () => reply.promise },
    });
    markUnsynced();
    await chooseLocale('ka');
    fireEvent.click(await screen.findByRole('button', { name: 'Sync and continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    await act(async () => reply.resolve({ ok: true }));
    expect(root.isConnected).toBe(true);
    expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('en');
    expect(screen.queryByRole('heading', { name: 'Changes not synced yet' })).toBeNull();
  });

  it('guards Back and browser unload while live edits cannot be kept on this device', async () => {
    const { root, router, id } = await openPage('Unsynced text\n');
    markUnsynced();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to pages' }));
    await screen.findByRole('heading', { name: 'Changes not synced yet' });
    expect(router.state.location.pathname).toBe(`/pages/${id}`);
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(root.isConnected).toBe(true);
    expect(router.state.location.pathname).toBe(`/pages/${id}`);
  });

  it('opens an existing unconfigured live translation without a warning once edits are kept locally', async () => {
    const { root, router } = await openPage('Locally retained text\n', { existingLocales: ['ka'] });
    markUnsynced(true);
    await chooseLocale('ka');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('ka'));
    expect(screen.queryByRole('heading', { name: 'Changes not synced yet' })).toBeNull();
    expect(root.isConnected).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back to pages' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pages'));
  });
});
