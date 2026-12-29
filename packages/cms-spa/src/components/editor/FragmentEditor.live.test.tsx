/// <reference lib="dom" />
/** The fragment editor inside a frame with a doc channel: its body is co-edited live, as an MDX page's is. */
import { afterEach, beforeEach, describe, expect, it, mock, onTestFinished, spyOn } from 'bun:test';
import { getContentAPIClient, type LocalizedEntry } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  BLUR_COMMAND,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  type LexicalNode,
  REDO_COMMAND,
  UNDO_COMMAND,
} from 'lexical';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider, useSearchParams } from 'react-router-dom';
import type * as Y from 'yjs';
import { createFakeDocChannel, type FakeDocChannel } from '../../../test/fake-doc-channel.js';
import { pressOption, setupTestAPI, testApi } from '../../../test/test-utils.js';
import { TABLE_MARKDOWN, TABLE_RUNS, tableRuns, WORD_TABLE } from '../../../test/word-table.js';
import type { DraftToolsHost } from '../../draft-tools.js';
import { openEditorChrome, requestEditorChrome } from '../../editor-chrome.js';
import { flushOpenEditor, isOpenEditorDirty } from '../../editor-flush.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { dropHeldFragmentEdits } from '../../live/held-fragment-edits.js';
import type { LiveStatus } from '../../live/messages.js';
import { setSiteRender } from '../../site-render.js';
import { configureUI } from '../../ui-config.js';
import { FragmentEditor } from './FragmentEditor.js';
import { FragmentContentWrapper } from './FragmentWrappers.js';

const Callout = ({ children }: { children?: ReactNode }) => <aside>{children}</aside>;
const UNKNOWN = "Not saved: Fragments can't use <Unknown> (line 1). Components this site offers in fragments: Callout.";
/** A component block with a body (a flow element: its tags on lines of their own), and that block before a paragraph. */
const CALLOUT = '<Callout>\n  Hi\n</Callout>\n';
const CALLOUT_INTRO = `${CALLOUT}\nIntro\n`;
const NOT_APPLIED = 'Your unsent edit was not applied: copy it before you leave.';

let fake: FakeDocChannel;
let docKey = '';
let puts = 0;

beforeEach(() => {
  setupTestAPI();
  puts = 0;
  const inner = global.fetch;
  const counting = async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET').toUpperCase() === 'PUT') puts++;
    return inner(input, init);
  };
  counting.preconnect = () => {};
  global.fetch = counting;
  setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout } }) });
});

afterEach(() => {
  cleanup();
  dropHeldFragmentEdits();
  mock.restore();
  configureUI({});
  setSiteRender({});
  testApi.clear();
});

const synced: LiveStatus = {
  connection: 'connected',
  pending: false,
  persisted: true,
  readOnly: null,
  deletedExport: null,
};

interface MountOptions {
  type?: 'mdx' | 'puck';
  /** The fragment's locales and their bodies; `en` alone by default. */
  locales?: Record<string, string>;
  entry?: (id: string) => string;
  channel?: boolean;
  /** A host around the editor shows its header in a bar of its own. */
  embeddedChrome?: boolean;
  draftTools?: DraftToolsHost;
}

/** The fragment as the page's canvas shows it, in the page's locale (`?locale=`, `en` by default). */
function FragmentOnPage({ id }: { id: string }) {
  const [search] = useSearchParams();
  return (
    <section aria-label="Canvas">
      <FragmentContentWrapper contentId={id} locale={search.get('locale') ?? 'en'} />
    </section>
  );
}

/** Renders a fragment with body `mdx` in the fragment editor; with `channel` (the default) through the doc channel `fake`. */
async function mount(mdx: string, options: MountOptions = {}) {
  const { type = 'mdx', locales = { en: mdx }, entry = (id) => `/fragments/${id}`, channel = true } = options;
  const created = await testApi.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type,
    name: 'footer',
    meta: { title: 'Footer' },
    locales: Object.fromEntries(
      Object.entries(locales).map(([locale, body]) => [locale, { meta: { title: 'Footer' }, content: { mdx: body } }]),
    ),
  });
  const id = created.id;
  if (!id) throw new Error('no fragment id');
  fake = createFakeDocChannel({ mdx });
  configureUI({
    locales: { list: ['en', 'nl'], defaultLocale: 'en' },
    ...(channel ? { docChannel: fake.channel } : {}),
    embeddedChrome: options.embeddedChrome,
    ...(options.draftTools ? { draftTools: options.draftTools, siteId: 'web' } : {}),
  });
  const router = createMemoryRouter(
    [
      { path: '/fragments/:id', element: <FragmentEditor /> },
      { path: '/fragments', element: <p>Fragments</p> },
      { path: '/pages/:id', element: <FragmentOnPage id={id} /> },
    ],
    { initialEntries: [entry(id)] },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { router, id, client };
}

/** The key of the replica open for `id` in `locale`: the fake numbers each open. */
function openKey(id: string, locale: string): string {
  const opened = [6, 5, 4, 3, 2, 1].map((generation) => `mdx:web:${id}:${locale}#${generation}`);
  return opened.find((key) => fake.channel.live(key) !== undefined) ?? '';
}

async function rootEditor(): Promise<{ editor: LexicalEditor; root: HTMLElement }> {
  const root = await waitFor(() => {
    const element = document.querySelector<HTMLElement>('.conloca-mdx-editor-surround [contenteditable]');
    if (!element) throw new Error('editor not mounted');
    return element;
  });
  const editor = getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no Lexical editor on the content root');
  return { editor, root };
}

async function openLive(mdx: string, options?: MountOptions) {
  const { router, id } = await mount(mdx, options);
  const { editor, root } = await rootEditor();
  docKey = openKey(id, 'en');
  return { editor, root, router, id };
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

/** A list item as the Word desktop app copies it: a paragraph, with its level only in Word's own `mso-list`. */
const wordItem = (level: number) =>
  `<p class=MsoListParagraph style='text-indent:-18.0pt;mso-list:l0 level${level} lfo1'><![if !supportLists]>` +
  `<span style='mso-list:Ignore'>·<span>&nbsp;&nbsp;</span></span><![endif]>Level ${level}<o:p></o:p></p>`;
const WORD_LIST = `${wordItem(1)}\n${wordItem(2)}`;

/** Pastes `html` at the end of `editor`. */
function pasteAtEnd(editor: LexicalEditor, html: string): void {
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/html', html);
  act(() => {
    editor.update(() => $getRoot().selectEnd(), { discrete: true });
    editor
      .getRootElement()
      ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
}

/** The text of the table cells below the headings. The test DOM's `innerText` leaves line breaks out. */
function bodyCells(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll('td:not([data-tool-cell]) [contenteditable="true"]'), (cell) =>
    cell.innerHTML
      .replace(/<br[^>]*>/g, '\n')
      .replace(/<[^>]*>/g, '')
      .trim(),
  );
}

interface JsxNode {
  getMdastNode(): { name: string | null };
  setMdastNode(node: { name: string | null }): void;
}

function isJsxNode(node: LexicalNode): node is LexicalNode & JsxNode {
  return node.getType() === 'jsx' && 'setMdastNode' in node;
}

/** Renames each top-level component `from` to `to`: an edit that makes the body name another component. */
function renameComponent(editor: LexicalEditor, from: string, to: string): void {
  editor.update(
    () => {
      for (const node of $getRoot().getChildren()) {
        if (!isJsxNode(node)) continue;
        const mdast = node.getMdastNode();
        if (mdast.name === from) node.setMdastNode({ ...mdast, name: to });
      }
    },
    { discrete: true },
  );
}

/** Whether the browser asks before the page is reloaded or closed. */
const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

const body = (): Y.Text => fake.parent(docKey).getText('body');

function nextFrame(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  requestAnimationFrame(() => resolve());
  return promise;
}

async function chooseLocale(locale: string): Promise<void> {
  // A locale switch reopens the editor behind its loading skeleton, which has no picker until the new doc opens.
  fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Locale' }), { key: 'ArrowDown' });
  pressOption(await screen.findByTestId(`locale-option-${locale}`));
}

/** The not-applied notice's held text, as its Copy button hands it to the clipboard, which answers `result`. */
async function copiedHeldText(reason: string, result = Promise.resolve()): Promise<string> {
  const notice = await screen.findByTestId('held-edit-not-applied');
  expect(notice.textContent).toContain(reason);
  const writeText = mock((_text: string) => result);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  fireEvent.click(within(notice).getByRole('button', { name: 'Copy changes' }));
  return writeText.mock.calls[0]?.[0] ?? '';
}

const SWITCHED = 'the locale was switched';

/** Makes an edit the check refuses in the open language, then opens `next` without it. */
async function refuseAndSwitch(next: string, component = 'Unknown'): Promise<void> {
  renameComponent((await rootEditor()).editor, 'Callout', component);
  await screen.findByText(new RegExp(`^Not saved: .*<${component}>`));
  await chooseLocale(next);
  await rootEditor();
}

/** Two refused edits, one per language, offered to copy: the English one, then the Dutch, by default the same text. */
async function offerTwoEdits(dutch?: string) {
  const opened = await openLive(CALLOUT_INTRO, {
    locales: { en: CALLOUT_INTRO, nl: CALLOUT_INTRO },
    entry: (id) => `/fragments/${id}?locale=en`,
  });
  await refuseAndSwitch('nl');
  await refuseAndSwitch('en', dutch);
  await chooseLocale('nl');
  await rootEditor();
  await screen.findByTestId('held-edit-not-applied');
  return opened;
}

const offeredText = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Your unsent edit' });
const offerCount = () => screen.queryAllByTestId('held-edit-not-applied').length;

function draftTools(): DraftToolsHost {
  return {
    listConflicts: async () => [],
    resolveConflict: async () => ({ ok: true }),
    discardPage: async () => ({ ok: true }),
    listVersions: async () => [],
    restoreVersion: async () => ({ ok: true, kept: [] }),
    listPageNotes: async () => [],
  };
}

/** Opens a fragment with a component body and returns the body's nested editor beside the root one. */
async function openBody() {
  const opened = await openLive(`Intro\n\n${CALLOUT}`);
  const nested = await waitFor(() => {
    const element = opened.root.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!element) throw new Error('component body not mounted');
    return element;
  });
  const inner = getNearestEditorFromDOMNode(nested);
  if (!inner || inner === opened.editor) throw new Error('no nested editor in the component body');
  return { ...opened, inner };
}

/** Types into a component body, then leaves it, which hands the text to the root editor. */
function typeInBody(inner: LexicalEditor, keys: string): void {
  typeAtEnd(inner, keys);
  act(() => {
    inner.dispatchCommand(BLUR_COMMAND, new FocusEvent('blur'));
  });
}

/** A code block above two paragraphs. */
const CODE = '```ts\nconst a = 1;\n```\n\nText\n\nLast\n';

/** A teammate puts `to` in place of `from`, and the editor has had the time to show it. */
async function teammate(from: string, to: string) {
  act(() =>
    fake.parentEdit(docKey, (doc) => {
      const shared = doc.getText('body');
      const at = shared.toJSON().indexOf(from);
      shared.delete(at, from.length);
      shared.insert(at, to);
    }),
  );
  await act(async () => {
    await nextFrame();
    await nextFrame();
  });
}

/** Types `text` in the name field of the code block, the caret then after its first letter. */
async function typeName(text: string) {
  const field = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Code block filename' });
  act(() => field.focus());
  fireEvent.input(field, { target: { value: text } });
  field.setSelectionRange(1, 1);
  return field;
}

async function typeAddress(editor: LexicalEditor, root: HTMLElement, text: string) {
  act(() => {
    root.focus();
    editor.update(() => void $getRoot().selectEnd(), { discrete: true });
  });
  fireEvent.click(screen.getByRole('button', { name: /^create link/i }));
  const field = await waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('form input[name="url"]');
    if (!input) throw new Error('the link dialog is not open');
    return input;
  });
  act(() => field.focus());
  fireEvent.input(field, { target: { value: text } });
  field.setSelectionRange(1, 1);
  return field;
}

/** What `field` holds, where its caret is, and that it has the focus. */
const typing = (field: HTMLInputElement) => [
  field.value,
  field.selectionStart,
  field.isConnected && document.activeElement === field,
];

describe('FragmentEditor bound to a shared doc', () => {
  it('opens the fragment as an MDX doc with no Save button and writes typing into the shared body', async () => {
    const { editor, root, id } = await openLive('Hello\n');
    expect(docKey).toBe(`mdx:web:${id}:en#1`);
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByTestId('fragment-editor-status')).toBeNull();
    fireEvent.keyDown(root, { key: 's', metaKey: true });
    typeAtEnd(editor, '!');
    await waitFor(() => expect(body().toJSON()).toBe('Hello!\n'));
    expect(puts).toBe(0);
  });

  it('writes a filename still being typed above a code block before the page is left', async () => {
    await openLive('```ts\nconst a = 1;\n```\n\nText\n');
    const field = await screen.findByRole('textbox', { name: 'Code block filename' });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: 'app.ts' } });
    expect(body().toJSON()).not.toContain('app.ts');
    act(() => void window.dispatchEvent(new Event('pagehide')));
    // Read at once: a page can end right after this event.
    expect(body().toJSON()).toContain('```ts title="app.ts"\nconst a = 1;');
  });

  it('calls a filename still being typed unsaved, and has it in the shared body once the host saves', async () => {
    await openLive('```ts\nconst a = 1;\n```\n\nText\n');
    const field = await screen.findByRole('textbox', { name: 'Code block filename' });
    act(() => field.focus());
    expect(isOpenEditorDirty()).toBe(false);
    fireEvent.input(field, { target: { value: 'app.ts' } });
    expect(isOpenEditorDirty()).toBe(true);
    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect(body().toJSON()).toContain('```ts title="app.ts"\nconst a = 1;');
    expect(isOpenEditorDirty()).toBe(false);
    expect(document.activeElement).toBe(field);
  });

  it('leaves without asking over a filename still being typed, which goes to the shared body, but asks for a link', async () => {
    const { editor, root } = await openLive('```ts\nconst a = 1;\n```\n\nText\n');
    fake.channel.receive('live.status', synced);
    const field = await screen.findByRole('textbox', { name: 'Code block filename' });
    act(() => field.focus());
    fireEvent.input(field, { target: { value: 'app.ts' } });
    expect(asks()).toBe(false);
    expect(body().toJSON()).toContain('title="app.ts"');

    act(() => {
      root.focus();
      editor.update(() => void $getRoot().selectEnd(), { discrete: true });
    });
    fireEvent.click(screen.getByRole('button', { name: /^create link/i }));
    const address = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('form input[name="url"]');
      if (!input) throw new Error('the link dialog is not open');
      return input;
    });
    expect(asks()).toBe(false);
    fireEvent.input(address, { target: { value: 'https://example.com/' } });
    expect(asks()).toBe(true);
    expect(body().toJSON()).not.toContain('example.com');
    expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
    expect(body().toJSON()).toContain('Text[https://example.com/](https://example.com/)');
    expect(asks()).toBe(false);
  });

  describe('text half typed in a field that writes it only once it is left', () => {
    it('keeps a file name and its caret while a teammate types, in its code too, and when a leave is called off', async () => {
      const { root } = await openLive(CODE);
      fake.channel.receive('live.status', synced);
      const field = await typeName('my ');
      await teammate('Last', 'Last one');
      expect(root.textContent).toContain('Last one');
      await teammate('a = 1', 'a = 12');
      expect(typing(field)).toEqual(['my ', 1, true]);
      // Asking whether to leave has it written; the user stays and types on.
      expect(asks()).toBe(false);
      expect(body().toJSON()).toContain('```ts title="my"\nconst a = 12;\n```');
      expect(typing(field)).toEqual(['my ', 1, true]);

      await typeName('my file.ts');
      await teammate('a = 12', 'a = 123');
      await teammate('Text', 'Texts');
      expect(typing(field)).toEqual(['my file.ts', 1, true]);
      act(() => root.focus());
      expect(body().toJSON()).toBe('```ts title="my file.ts"\nconst a = 123;\n```\n\nTexts\n\nLast one\n');
      await waitFor(() => expect(root.querySelector('.cm-content')?.textContent).toBe('const a = 123;'));
    });

    it.each([
      ['before any of it was written', false],
      ['after half of it was written', true],
    ])(
      'holds a file name to copy when a teammate removes its code block %s, and leaves none of it in the page',
      async (_, half) => {
        const { root } = await openLive(CODE);
        fake.channel.receive('live.status', synced);
        const field = await typeName('my ');
        if (half) expect(asks()).toBe(false);
        await teammate(body().toJSON().slice(0, body().toJSON().indexOf('Text')), '');
        expect(typing(field)).toEqual(['my ', 1, true]);
        await typeName('my file.ts');
        act(() => root.focus());
        expect((await screen.findByRole('alert')).textContent).toContain('Your text: my file.ts');
        await waitFor(() => expect(root.textContent).toBe('TextLast'));
        expect(body().toJSON()).toBe('Text\n\nLast\n');
        expect(asks()).toBe(true);
      },
    );

    it('keeps a link address and its caret while a teammate types, and shows their text once it is saved', async () => {
      const { editor, root } = await openLive('Text\n\nLast\n');
      const field = await typeAddress(editor, root, 'https://exa');
      await teammate('Text', 'Texts');
      await teammate('Texts', 'Texts!');
      expect(typing(field)).toEqual(['https://exa', 1, true]);
      expect(body().toJSON()).toBe('Texts!\n\nLast\n');
      fireEvent.input(field, { target: { value: 'https://example.com/' } });
      expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
      expect(body().toJSON()).toBe('Texts!\n\nLast[https://example.com/](https://example.com/)\n');
      await waitFor(() => expect(root.textContent).toContain('Texts!'));
    });

    it('holds a link address to copy when a teammate removes its paragraph, and leaves none of it in the page', async () => {
      const { editor, root } = await openLive('Text\n\nLast\n');
      const field = await typeAddress(editor, root, 'https://example.com/');
      await teammate('\nLast\n', '');
      expect(typing(field)).toEqual(['https://example.com/', 1, true]);
      expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
      expect(body().toJSON()).toBe('Text\n');
      expect((await screen.findByRole('alert')).textContent).toContain('Your text: [https://example.com/]');
      await waitFor(() => expect(root.textContent).toBe('Text'));
    });

    it("keeps a link address typed in a component's body while Undo and Redo are pressed in the toolbar", async () => {
      const { editor, root, inner } = await openBody();
      editor.update(() => $getRoot().getAllTextNodes()[0]?.select().insertText('!'), { discrete: true });
      await waitFor(() => expect(body().toJSON()).toContain('Intro!\n'));
      const field = await typeAddress(inner, inner.getRootElement() ?? root, 'https://example.com/');
      /* oxlint-disable no-await-in-loop -- one author's presses, each after what the last one showed. */
      for (const [step, shared] of [
        [/^Undo/, 'Intro\n'],
        [/^Redo/, 'Intro!\n'],
      ] as const) {
        const button = screen.getByLabelText<HTMLButtonElement>(step);
        await waitFor(() => expect(button.disabled).toBe(false));
        act(() => button.focus());
        fireEvent.click(button);
        await act(nextFrame);
        expect(body().toJSON()).toContain(shared);
        expect([field.isConnected, field.value]).toEqual([true, 'https://example.com/']);
      }
      /* oxlint-enable no-await-in-loop */
      expect(await act(() => flushOpenEditor())).toEqual({ ok: true });
      expect(body().toJSON()).toContain('Hi[https://example.com/](https://example.com/)');
    });
  });

  it("shows a teammate's change and keeps the caret in its block", async () => {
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
  });

  describe('an edit the published site would refuse', () => {
    it('is held unsent with its reason, and the flush answers not ok', async () => {
      const { editor, root } = await openLive(CALLOUT_INTRO);
      const before = body().toJSON();
      const updates = fake.updates().length;
      renameComponent(editor, 'Callout', 'Unknown');
      expect((await screen.findByRole('alert')).textContent).toContain(UNKNOWN);
      // Held, not locked: the user goes on editing to fix it.
      expect(root.getAttribute('contenteditable')).toBe('true');
      await nextFrame();
      expect(fake.updates()).toHaveLength(updates);
      expect(body().toJSON()).toBe(before);
      expect(fake.held().at(-1)).toEqual({ docKey, held: true, message: UNKNOWN });
      expect(await fake.channel.flush()).toEqual({ ok: false, message: UNKNOWN });
    });

    it("keeps a teammate's change unshown while held, then sends the fix as one change merged with it", async () => {
      const { editor, root } = await openLive(CALLOUT_INTRO);
      renameComponent(editor, 'Callout', 'Unknown');
      await screen.findByRole('alert');
      typeAtEnd(editor, '!');
      fake.parentEdit(docKey, (doc) => doc.getText('body').insert(doc.getText('body').length, '\nTeam\n'));
      await nextFrame();
      await nextFrame();
      expect(root.textContent).not.toContain('Team');
      const updates = fake.updates().length;
      renameComponent(editor, 'Unknown', 'Callout');
      await waitFor(() => expect(fake.updates()).toHaveLength(updates + 1));
      expect(body().toJSON()).toContain('Intro!');
      expect(body().toJSON()).toContain('Team');
      expect(body().toJSON()).not.toContain('Unknown');
      await waitFor(() => expect(root.textContent).toContain('Team'));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(fake.held().at(-1)).toEqual({ docKey, held: false, message: null });
      expect(fake.channel.held()).toBeNull();
    });

    it('is written when the body already failed before it, so a broken fragment can still be fixed', async () => {
      const { editor } = await openLive('<Unknown />\n\nIntro\n');
      typeAtEnd(editor, '!');
      await waitFor(() => expect(body().toJSON()).toContain('Intro!'));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(fake.channel.held()).toBeNull();
    });

    it('redo while held does nothing; undo shows the last sent text again, lets go of the hold and can be redone', async () => {
      const { editor, root } = await openLive(CALLOUT_INTRO);
      const before = body().toJSON();
      renameComponent(editor, 'Callout', 'Unknown');
      await screen.findByRole('alert');
      // The toolbar's buttons say the same: Undo takes the held edit back, and Redo has nothing to bring back.
      const undo = screen.getByLabelText<HTMLButtonElement>(/^Undo/);
      const redo = screen.getByLabelText<HTMLButtonElement>(/^Redo/);
      await waitFor(() => expect([undo.disabled, redo.disabled]).toEqual([false, true]));
      act(() => {
        editor.dispatchCommand(REDO_COMMAND, undefined);
      });
      await nextFrame();
      expect(fake.channel.held()).toBe(UNKNOWN);
      expect(body().toJSON()).toBe(before);
      act(() => {
        editor.dispatchCommand(UNDO_COMMAND, undefined);
      });
      // A plain boolean: a failing toBeNull() makes bun's expect pretty-print the element, which blocks for seconds.
      await waitFor(() => expect(screen.queryByRole('alert') === null).toBe(true));
      expect(fake.channel.held()).toBeNull();
      await waitFor(() => expect([undo.disabled, redo.disabled]).toEqual([true, false]));
      expect(root.textContent).toContain('Hi');
      const updates = fake.updates().length;
      typeAtEnd(editor, '!');
      await waitFor(() => expect(fake.updates()).toHaveLength(updates + 1));
      expect(body().toJSON()).toBe(before.replace('Intro', 'Intro!'));
    });

    it('asks before leaving while held, and gives the reason on Sync and continue', async () => {
      const { editor, router } = await openLive(CALLOUT_INTRO);
      act(() => {
        fake.channel.receive('live.status', synced);
      });
      renameComponent(editor, 'Callout', 'Unknown');
      await screen.findByRole('alert');
      await act(() => router.navigate('/fragments'));
      await screen.findByRole('dialog', { name: 'Changes not synced yet' });
      fireEvent.click(screen.getByRole('button', { name: 'Sync and continue' }));
      await waitFor(() => expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toContain(UNKNOWN));
      expect(router.state.location.pathname).not.toBe('/fragments');
      // Leaving anyway drops the held text, so the frame owes nothing once the editor is gone.
      fireEvent.click(screen.getByRole('button', { name: 'Leave anyway' }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/fragments'));
      await waitFor(() => expect(fake.channel.held()).toBeNull());
    });

    it('is not applied when a discard or restore replaces the doc: the new body shows, nothing is written, the edit is offered to copy', async () => {
      const { editor, id } = await openLive(CALLOUT_INTRO);
      const oldKey = docKey;
      renameComponent(editor, 'Callout', 'Unknown');
      await screen.findByRole('alert');
      act(() => {
        fake.replace(oldKey, { mdx: 'Discarded\n' });
      });
      await waitFor(() => expect(openKey(id, 'en')).not.toBe(oldKey));
      docKey = openKey(id, 'en');
      const { root } = await rootEditor();
      await waitFor(() => expect(root.textContent).toBe('Discarded'));
      // The text is in the notice only, so leaving still asks until it is copied.
      expect(fake.channel.held()).toBe(NOT_APPLIED);
      expect(await copiedHeldText('replaced')).toContain('Unknown');
      await waitFor(() => expect(fake.channel.held()).toBeNull());
      // The copy lets go of the held edit at once; the notice goes on the render after it.
      await waitFor(() => expect(screen.queryByTestId('held-edit-not-applied') === null).toBe(true));
      const updates = fake.updates().length;
      await nextFrame();
      await nextFrame();
      // The discard stays discarded: no write, nothing held.
      expect(fake.updates()).toHaveLength(updates);
      expect(body().toJSON()).toBe('Discarded\n');
      expect(fake.held()).toContainEqual({ docKey: oldKey, held: false, message: null });
      expect(root.getAttribute('contenteditable')).toBe('true');
    });

    it('not applied twice under different docs, stops asking only once both are dismissed', async () => {
      const { editor, id } = await openLive(CALLOUT_INTRO);
      renameComponent(editor, 'Callout', 'Unknown');
      await screen.findByRole('alert');
      const firstKey = docKey;
      act(() => {
        fake.replace(firstKey, { mdx: CALLOUT_INTRO });
      });
      await waitFor(() => expect(openKey(id, 'en')).not.toBe(firstKey));
      docKey = openKey(id, 'en');
      await screen.findByTestId('held-edit-not-applied');
      renameComponent((await rootEditor()).editor, 'Callout', 'Unknown');
      await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
      const secondKey = docKey;
      act(() => {
        fake.replace(secondKey, { mdx: 'Discarded\n' });
      });
      await waitFor(() => expect(openKey(id, 'en')).not.toBe(secondKey));
      docKey = openKey(id, 'en');
      await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      // The other notice is still owed: leaving keeps asking until it is dismissed too.
      await screen.findByTestId('held-edit-not-applied');
      expect(fake.channel.held()).toBe(NOT_APPLIED);
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      await waitFor(() => expect(fake.channel.held()).toBeNull());
      expect(screen.queryByTestId('held-edit-not-applied')).toBeNull();
    });

    it.each(['succeeds', 'fails'])(
      'leaves the next edit alone when the copy of a dismissed one %s late',
      async (end) => {
        await offerTwoEdits();
        const late = Promise.withResolvers<void>();
        const first = await copiedHeldText(SWITCHED, late.promise);
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        const next = offeredText();
        expect(next.value).toBe(first);
        next.focus();
        next.setSelectionRange(1, 4);

        await act(async () => (end === 'succeeds' ? late.resolve() : late.reject(new Error('Clipboard denied'))));

        expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();
        expect(screen.queryByText(/Copy failed/)).toBeNull();
        expect(document.activeElement === next).toBe(true);
        expect([next.selectionStart, next.selectionEnd]).toEqual([1, 4]);
        expect(fake.channel.held()).toBe(NOT_APPLIED);

        // Its own copy still says how it went, and lets go of it only once the clipboard took the text.
        const refused = Promise.withResolvers<void>();
        await copiedHeldText(SWITCHED, refused.promise);
        await act(async () => refused.reject(new Error('Clipboard denied')));
        expect(screen.getByText(/Copy failed/)).toBeTruthy();
        expect([next.selectionStart, next.selectionEnd]).toEqual([0, first.length]);
        expect(fake.channel.held()).toBe(NOT_APPLIED);
        expect(await copiedHeldText(SWITCHED)).toBe(first);
        await waitFor(() => expect(offerCount()).toBe(0));
        expect(fake.channel.held()).toBeNull();
      },
    );

    it('does not offer a copied edit again when the copy of the one dismissed before it ends last', async () => {
      await offerTwoEdits();
      const late = Promise.withResolvers<void>();
      await copiedHeldText(SWITCHED, late.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      await copiedHeldText(SWITCHED);
      await waitFor(() => expect(offerCount()).toBe(0));
      await act(async () => late.resolve());
      expect(offerCount()).toBe(0);
      expect(fake.channel.held()).toBeNull();
    });

    it('offers an edit refused while the one before it was being copied', async () => {
      await openLive(CALLOUT_INTRO, { locales: { en: CALLOUT_INTRO, nl: CALLOUT_INTRO } });
      await refuseAndSwitch('nl');
      await chooseLocale('en');
      const late = Promise.withResolvers<void>();
      const first = await copiedHeldText(SWITCHED, late.promise);
      await refuseAndSwitch('nl');
      await chooseLocale('en');
      await rootEditor();
      await act(async () => late.resolve());
      expect(offerCount()).toBe(1);
      expect(fake.channel.held()).toBe(NOT_APPLIED);
      expect(await copiedHeldText(SWITCHED)).toBe(first);
      await waitFor(() => expect(offerCount()).toBe(0));
      expect(fake.channel.held()).toBeNull();
    });

    it('once copied, offers the next edit under the same focused button, not yet copied', async () => {
      await offerTwoEdits('Other');
      const copy = screen.getByRole('button', { name: 'Copy changes' });
      copy.focus();
      expect(await copiedHeldText(SWITCHED)).toContain('<Unknown>');
      await waitFor(() => expect(offeredText().value).toContain('<Other>'));
      expect(copy.textContent).toBe('Copy changes');
      expect(document.activeElement === copy).toBe(true);
      expect(fake.channel.held()).toBe(NOT_APPLIED);
    });

    it('keeps both edits through a refused sync and Stay on the way to another address, and goes once they are copied', async () => {
      const { router, id } = await offerTwoEdits('Other');
      act(() => {
        fake.channel.receive('live.status', synced);
      });
      await act(() => router.navigate(`/fragments/${id}?locale=nl`));
      const dialog = await screen.findByRole('dialog', { name: 'Changes not synced yet' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Sync and continue' }));
      await waitFor(() => expect(dialog.textContent).toContain(NOT_APPLIED));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
      expect(router.state.location.search).toBe('?locale=en');
      expect(await copiedHeldText(SWITCHED)).toContain('<Unknown>');
      await waitFor(() => expect(offeredText().value).toContain('<Other>'));
      expect(await copiedHeldText(SWITCHED)).toContain('<Other>');
      await waitFor(() => expect(fake.channel.held()).toBeNull());
      await act(() => router.navigate(`/fragments/${id}?locale=nl`));
      await rootEditor();
      expect(router.state.location.search).toBe('?locale=nl');
      expect(offerCount()).toBe(0);
    });

    it('stays held across a locale switch, so leaving still asks, and is not applied on switching back', async () => {
      const { editor } = await openLive(CALLOUT_INTRO, { locales: { en: CALLOUT_INTRO, nl: 'Hoi\n' } });
      renameComponent(editor, 'Callout', 'Unknown');
      await screen.findByRole('alert');
      await chooseLocale('nl');
      // A boolean: a failed retry on the element itself formats the whole editor graph, which takes seconds.
      await waitFor(() => expect(document.querySelector('[role="alert"]') === null).toBe(true));
      expect(fake.channel.held()).toBe(UNKNOWN);
      await chooseLocale('en');
      await screen.findByTestId('held-edit-not-applied');
      expect(fake.channel.held()).toBe(NOT_APPLIED);
      const { root } = await rootEditor();
      expect(root.textContent).not.toContain('Unknown');
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      await waitFor(() => expect(fake.channel.held()).toBeNull());
    });

    it('turned into the not-applied notice, still asks before leaving until it is copied or dismissed', async () => {
      const { editor, router, id } = await openLive(CALLOUT_INTRO);
      act(() => {
        fake.channel.receive('live.status', synced);
      });
      renameComponent(editor, 'Callout', 'Unknown');
      await screen.findByRole('alert');
      const oldKey = docKey;
      act(() => {
        fake.replace(oldKey, { mdx: 'Discarded\n' });
      });
      await waitFor(() => expect(openKey(id, 'en')).not.toBe(oldKey));
      await screen.findByTestId('held-edit-not-applied');
      await act(() => router.navigate('/fragments'));
      await screen.findByRole('dialog', { name: 'Changes not synced yet' });
      expect(router.state.location.pathname).not.toBe('/fragments');
    });
  });

  it('leaves without asking once the edits are synced', async () => {
    const { editor, router } = await openLive('Hello\n');
    typeAtEnd(editor, '!');
    act(() => {
      fake.channel.receive('live.status', synced);
    });
    await act(() => router.navigate('/fragments'));
    expect(router.state.location.pathname).toBe('/fragments');
    expect(screen.queryByText('Changes not synced yet')).toBeNull();
  });

  it('reopens the doc in the chosen locale', async () => {
    const { id } = await openLive('Hello\n', { locales: { en: 'Hello\n', nl: 'Hoi\n' } });
    const open = spyOn(fake.channel, 'open');
    await chooseLocale('nl');
    await waitFor(() => expect(open).toHaveBeenCalledWith({ kind: 'mdx', id, locale: 'nl' }, expect.anything()));
    await waitFor(() => expect(fake.closes()).toContain(docKey));
  });

  it('says a missing locale has no version yet and opens no doc for it', async () => {
    const { id } = await openLive('Hello\n');
    const open = spyOn(fake.channel, 'open');
    await chooseLocale('nl');
    expect(await screen.findByText('No nl version of this fragment yet.')).toBeTruthy();
    expect(open.mock.calls.some(([req]) => req.locale === 'nl')).toBe(false);
    expect(puts).toBe(0);
    // The way back is the same locale menu.
    await chooseLocale('en');
    await rootEditor();
    expect(openKey(id, 'en')).not.toBe('');
  });

  it('does not open a fragment that is not MDX live', async () => {
    const { router } = await mount('', { type: 'puck' });
    const open = spyOn(fake.channel, 'open');
    expect(await screen.findByRole('heading', { name: "This fragment didn't load" })).toBeTruthy();
    expect(screen.getByText(/not MDX/)).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to fragments' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/fragments'));
  });

  // The QA finding: the servers did not answer, and the screen said only "offline" with no way to try again.
  it('names why the fragment did not open and offers Try again, which opens it again', async () => {
    const { id } = await mount('Hello\n');
    const reason = "Can't reach the servers right now.";
    const open = spyOn(fake.channel, 'open').mockImplementationOnce(() => Promise.reject(new Error(reason)));
    expect(await screen.findByRole('heading', { name: "This fragment didn't load" })).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await rootEditor();
    expect(open.mock.calls.filter(([req]) => req.id === id)).toHaveLength(2);
    expect(screen.queryByRole('heading', { name: "This fragment didn't load" })).toBeNull();
  });

  it('reopens the switched-to locale on Try again, not the one the editor opened in', async () => {
    const { id } = await openLive('Hello\n', { locales: { en: 'Hello\n', nl: 'Hoi\n' } });
    const open = spyOn(fake.channel, 'open').mockImplementationOnce(() => Promise.reject(new Error('No answer')));
    await chooseLocale('nl');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await rootEditor();
    expect(open.mock.calls.map(([req]) => req)).toEqual([
      { kind: 'mdx', id, locale: 'nl' },
      { kind: 'mdx', id, locale: 'nl' },
    ]);
    expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('nl');
  });

  it('keeps a not-applied edit to copy across Try again', async () => {
    const { editor } = await openLive(CALLOUT_INTRO, { locales: { en: CALLOUT_INTRO, nl: 'Hoi\n' } });
    renameComponent(editor, 'Callout', 'Unknown');
    await screen.findByRole('alert');
    await chooseLocale('nl');
    await waitFor(() => expect(document.querySelector('[role="alert"]') === null).toBe(true));
    await chooseLocale('en');
    await screen.findByTestId('held-edit-not-applied');
    spyOn(fake.channel, 'open').mockImplementationOnce(() => Promise.reject(new Error('No answer')));
    await chooseLocale('nl');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await rootEditor();
    expect(await copiedHeldText('the locale was switched')).toContain('Unknown');
  });

  it("says the server didn't answer, never the browser's words, when the fragment's read never reached it", async () => {
    await mount('Hello\n');
    spyOn(fake.channel, 'open').mockImplementationOnce(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await screen.findByRole('heading', { name: "This fragment didn't load" })).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.getByText("The server didn't answer. Check your connection, then try again.")).toBeTruthy();
  });

  // A locale switch reopens, so the missing and failed screens must still ask while the old doc owes work.
  it("asks before the missing locale screen's Back leaves unsynced work", async () => {
    const { router } = await openLive('Hello\n');
    await chooseLocale('nl');
    await screen.findByText('No nl version of this fragment yet.');
    act(() => {
      fake.channel.receive('live.status', { ...synced, pending: true, persisted: false });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Back to fragments' }));
    await screen.findByRole('dialog', { name: 'Changes not synced yet' });
    expect(router.state.location.pathname).not.toBe('/fragments');
  });

  it("offers the fragment's draft menu, whose Discard discards this fragment in this locale", async () => {
    const discardPage = mock(async () => ({ ok: true as const }));
    const { id } = await openLive('Hello\n', { draftTools: { ...draftTools(), discardPage } });
    const trigger = screen.getByRole('button', { name: 'Page draft' });
    fireEvent.click(trigger);
    expect(await screen.findByRole('menuitem', { name: 'Recent versions' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard changes' }));
    await waitFor(() => expect(discardPage).toHaveBeenCalledWith({ site: 'web', id, locale: 'en' }));
  });

  it('says on a fragment opened from a page that changes reach every page that uses it', async () => {
    await openLive('Hello\n', { entry: (id) => `/fragments/${id}?from=page&pageId=home` });
    expect(screen.getByTestId('shared-fragment-banner').textContent).toBe(
      'This is a shared fragment. Your changes reach every page that uses it.',
    );
  });

  it("outlines a teammate's block", async () => {
    const { root } = await openLive('a\n\nb\n');
    const peer = { clientId: 7, user: { id: 'u2', name: 'Bo' }, selection: { blockId: 'block:1' } };
    fake.channel.receive('presence.peers', { docKey, peers: [peer] });
    await waitFor(() => expect(root.children.item(1)?.getAttribute('data-peer-name')).toBe('Bo'));
  });

  // A component body writes through to the root editor on every change, as on live MDX pages.
  describe('inside a component body', () => {
    it('writes typing into the shared body before the body is left', async () => {
      const { inner } = await openBody();
      typeAtEnd(inner, '!');
      await waitFor(() => expect(body().toJSON()).toContain('Hi!'));
    });

    it('takes a list pasted from the Word desktop app', async () => {
      const { inner } = await openBody();
      pasteAtEnd(inner, `<p>there</p>${WORD_LIST}`);
      await waitFor(() => expect(body().toJSON()).toContain('  Hithere\n\n  - Level 1\n    - Level 2\n'));
    });

    it("takes a teammate's change elsewhere, and undo reverts only the local typing", async () => {
      const { editor, inner } = await openBody();
      typeInBody(inner, '!');
      await waitFor(() => expect(body().toJSON()).toContain('Hi!'));
      fake.parentEdit(docKey, (doc) => doc.getText('body').insert(0, 'Top\n\n'));
      await waitFor(() => expect(body().toJSON().startsWith('Top\n\n')).toBe(true));
      await nextFrame();
      await nextFrame();
      act(() => {
        editor.dispatchCommand(UNDO_COMMAND, undefined);
      });
      await waitFor(() => expect(body().toJSON()).not.toContain('Hi!'));
      expect(body().toJSON()).toContain('Top');
      expect(body().toJSON()).toContain('Hi');
    });
  });
});

/** Shows the fragment on a page, then opens it from there, as Open fragment editor does. */
async function openFromPage(mdx: string, shows: string, options?: MountOptions) {
  const mounted = await mount(mdx, { ...options, entry: () => '/pages/home' });
  await waitFor(() => expect(canvasText()).toBe(shows));
  await act(() => mounted.router.navigate(`/fragments/${mounted.id}?from=page&pageId=home`));
  return mounted;
}

async function openLiveFromPage(options?: MountOptions) {
  const mounted = await openFromPage('Starter\n', 'Starter', options);
  const { editor } = await rootEditor();
  docKey = openKey(mounted.id, 'en');
  return { ...mounted, editor };
}

const canvasText = () => screen.queryByRole('region', { name: 'Canvas' })?.textContent;

function goBackToPage(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Back to page' }));
}

const pickInBar = (locale: string) => act(() => requestEditorChrome({ action: 'locale', locale }));

describe('a language picked in the bar over an open window', () => {
  it.each([true, false])('asks before it drops the text typed in the window (live: %s)', async (channel) => {
    const locales = { en: 'Hello\n', nl: 'Hallo\n' };
    const { root } = await openLive(locales.en, { locales, channel, embeddedChrome: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Insert' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Picture' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'From URL' }));
    const alt = await screen.findByLabelText('Alt Text');
    fireEvent.change(alt, { target: { value: 'The team at work' } });

    // The language already open: nothing changes, so nothing is asked and nothing is lost.
    pickInBar('en');
    expect(screen.queryByRole('button', { name: 'Leave' }) === null).toBe(true);
    pickInBar('nl');
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Keep editing' }) === null).toBe(true));
    expect(openEditorChrome().locale?.current).toBe('en');
    expect(alt.isConnected).toBe(true);
    expect(alt).toHaveValue('The team at work');

    pickInBar('nl');
    fireEvent.click(await screen.findByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(openEditorChrome().locale?.current).toBe('nl'));
    await waitFor(() => expect(alt.isConnected || root.isConnected).toBe(false));
  });
});

describe('back on the page after editing its fragment live', () => {
  it('shows the edited text without a reload', async () => {
    const { editor } = await openLiveFromPage();
    typeAtEnd(editor, ', edited');
    goBackToPage();
    await waitFor(() => expect(canvasText()).toBe('Starter, edited'));
  });

  it("shows a teammate's change made while the fragment was open", async () => {
    await openLiveFromPage();
    fake.parentEdit(docKey, (doc) => doc.getText('body').insert(0, 'Their '));
    goBackToPage();
    await waitFor(() => expect(canvasText()).toBe('Their Starter'));
  });

  it('shows each locale as it was left', async () => {
    const { id, router, editor } = await openLiveFromPage({ locales: { en: 'Starter\n', nl: 'Begin\n' } });
    typeAtEnd(editor, ', edited');
    await chooseLocale('nl');
    await waitFor(() => expect(openKey(id, 'nl')).not.toBe(''));
    fake.parentEdit(openKey(id, 'nl'), (doc) => {
      const text = doc.getText('body');
      text.delete(0, text.length);
      text.insert(0, 'Begin, bewerkt\n');
    });
    await waitFor(async () => expect((await rootEditor()).root.textContent).toBe('Begin, bewerkt'));
    goBackToPage();
    await waitFor(() => expect(canvasText()).toBe('Starter, edited'));
    await act(() => router.navigate('/pages/home?locale=nl'));
    await waitFor(() => expect(canvasText()).toBe('Begin, bewerkt'));
  });

  it('keeps the edited text when a read sent before the last edit answers late', async () => {
    const { client, id, editor } = await openLiveFromPage();
    const before = await testApi.getLocalized(id, 'en');
    const { promise, resolve } = Promise.withResolvers<LocalizedEntry | null>();
    const read = spyOn(getContentAPIClient(), 'getLocalized').mockImplementationOnce(() => promise);
    void client.invalidateQueries({ queryKey: ['content'] });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    typeAtEnd(editor, ', edited');
    goBackToPage();
    await waitFor(() => expect(canvasText()).toBe('Starter, edited'));
    await act(async () => {
      resolve(before);
      // Long enough for the answer to reach the canvas, if it still could.
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(canvasText()).toBe('Starter, edited');
  });

  it('reads the stored text again when the last edits were refused', async () => {
    const { id, editor } = await openLiveFromPage();
    typeAtEnd(editor, ', refused');
    act(() => fake.channel.live(docKey)?.hold('Too large'));
    const etag = (await testApi.getLocalized(id, 'en'))?.localized.etag ?? '';
    await testApi.updateLocalized({ id, locale: 'en', etag, data: { content: { mdx: 'Stored\n' } } });
    goBackToPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));
    await waitFor(() => expect(canvasText()).toBe('Stored'));
  });

  it('does not show an edit the save check held back', async () => {
    await openFromPage(CALLOUT_INTRO, 'Hi\nIntro');
    renameComponent((await rootEditor()).editor, 'Callout', 'Unknown');
    await screen.findByRole('alert');
    goBackToPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Leave anyway' }));
    await waitFor(() => expect(canvasText()).toBe('Hi\nIntro'));
  });
});

describe('FragmentEditor without a doc channel', () => {
  it('saves with Save edits', async () => {
    await mount('Hello\n', { channel: false });
    expect(await screen.findByRole('button', { name: 'Save edits' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Page draft' })).toBeNull();
  });

  it('stores a list pasted from the Word desktop app and shows it on the page', async () => {
    const { id } = await openFromPage('Starter\n', 'Starter', { channel: false });
    pasteAtEnd((await rootEditor()).editor, `<p>, edited</p>${WORD_LIST}`);
    const save = await screen.findByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(async () =>
      expect((await testApi.getLocalized(id, 'en'))?.localized.content.mdx?.trim()).toBe(
        'Starter, edited\n\n- Level 1\n  - Level 2',
      ),
    );
    goBackToPage();
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Canvas' }).querySelector('ul ul li')?.textContent).toBe('Level 2'),
    );
  });

  // These hold a line of text, no list: its markers stay as text.
  it.each([
    [
      'at the end of a table cell',
      '| a | b |\n| - | - |\n| c | d |\n',
      'td',
      wordItem(1),
      '| a | b |\n| - | - |\n| c·\u00a0\u00a0Level 1 | d |',
    ],
    [
      'nested, in an empty table cell',
      '| a | b |\n| - | - |\n|  | d |\n| e | f |\n',
      'td',
      WORD_LIST,
      '| a | b |\n| - | - |\n| ·\u00a0\u00a0Level 1<br />·\u00a0\u00a0Level 2 | d |\n| e | f |',
    ],
    [
      'in a one-line component body',
      'Say <Callout>Hi</Callout> here\n',
      'aside',
      wordItem(1),
      'Say <Callout>Hi·\u00a0\u00a0Level 1</Callout> here',
    ],
  ])('stores the text of a Word desktop list pasted %s', async (_case, mdx, holder, html, stored) => {
    const { id } = await mount(mdx, { channel: false });
    const { root } = await rootEditor();
    const inner = await waitFor(() => {
      const editor = getNearestEditorFromDOMNode(root.querySelector(`${holder} [contenteditable="true"]`));
      if (!editor) throw new Error(`no editor in ${holder}`);
      return editor;
    });
    pasteAtEnd(inner, html);
    const save = await screen.findByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    let text = '';
    await waitFor(async () => {
      text = (await testApi.getLocalized(id, 'en'))?.localized.content.mdx ?? '';
      expect(text).not.toBe(mdx);
    });
    // Without what lines up a table's columns.
    expect(text.replace(/ +/g, ' ').replace(/-+/g, '-').trim()).toBe(stored);
  });

  it('stores a saved edit and shows it back on the page without a reload', async () => {
    const { id } = await openFromPage('Starter\n', 'Starter', { channel: false });
    typeAtEnd((await rootEditor()).editor, ', edited');
    const save = await screen.findByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(async () =>
      expect((await testApi.getLocalized(id, 'en'))?.localized.content.mdx?.trim()).toBe('Starter, edited'),
    );
    goBackToPage();
    await waitFor(() => expect(canvasText()).toBe('Starter, edited'));
  });

  it('saves and reopens bold Word table cells with the plain runs left plain', async () => {
    const { id, router, client } = await mount('', { channel: false });
    const { editor, root } = await rootEditor();
    const warnings: Event[] = [];
    const listen = (event: Event) => warnings.push(event);
    window.addEventListener('conloca:toast-error', listen);
    onTestFinished(() => window.removeEventListener('conloca:toast-error', listen));
    pasteAtEnd(editor, WORD_TABLE);
    await waitFor(() => expect(tableRuns(root)).toHaveLength(TABLE_RUNS.length));
    const pasted = tableRuns(root);
    const save = await screen.findByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    const stored = await waitFor(async () => {
      const mdx = (await testApi.getLocalized(id, 'en'))?.localized.content.mdx;
      expect(mdx).toContain('Whole');
      return mdx?.trim();
    });

    await act(() => router.navigate('/fragments'));
    await screen.findByText('Fragments');
    client.clear();
    await act(() => router.navigate(`/fragments/${id}`));
    const reopened = (await rootEditor()).root;
    await waitFor(() => expect(tableRuns(reopened)).toHaveLength(TABLE_RUNS.length));
    expect({ pasted, stored, reopened: tableRuns(reopened), warnings: warnings.length }).toEqual({
      pasted: TABLE_RUNS,
      stored: TABLE_MARKDOWN,
      reopened: TABLE_RUNS,
      warnings: 0,
    });
  });

  it.each([
    [
      'the values beside a cell merged over two rows under their headings',
      '<table><tr><td>Group</td><td>Item</td><td>Quantity</td></tr>' +
        '<tr><td rowspan="2">Fruit</td><td>plum</td><td>34</td></tr><tr><td>kiwi</td><td>45</td></tr></table>',
      '| Group | Item | Quantity |\n| ----- | ---- | -------- |\n| Fruit | plum | 34       |\n|       | kiwi | 45       |',
      ['Fruit', 'plum', '34', '', 'kiwi', '45'],
      'merged cells',
    ],
    [
      'both paragraphs around a divider in a cell on their own lines',
      '<table><tr><td>Notes</td></tr><tr><td><p>Above.</p><hr><p>Below.</p></td></tr></table>',
      '| Notes              |\n| ------------------ |\n| Above.<br />Below. |',
      ['Above.\nBelow.'],
      'dividers',
    ],
  ])('saves and reopens %s', async (_case, html, markdown, cells, lost) => {
    const { id, router, client } = await mount('', { channel: false });
    const { editor, root } = await rootEditor();
    const warnings: unknown[] = [];
    const listen = (event: Event) => warnings.push(event instanceof CustomEvent ? event.detail : event);
    window.addEventListener('conloca:toast-error', listen);
    onTestFinished(() => window.removeEventListener('conloca:toast-error', listen));
    pasteAtEnd(editor, html);
    await waitFor(() => expect(bodyCells(root)).toEqual(cells));
    const save = await screen.findByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(async () =>
      expect((await testApi.getLocalized(id, 'en'))?.localized.content.mdx?.trim()).toBe(markdown),
    );

    await act(() => router.navigate('/fragments'));
    await screen.findByText('Fragments');
    client.clear();
    await act(() => router.navigate(`/fragments/${id}`));
    const reopened = (await rootEditor()).root;
    await waitFor(() => expect(bodyCells(reopened)).toEqual(cells));
    expect(warnings).toEqual([
      `Table cells cannot hold everything you pasted. Not kept: ${lost}. The text is still there.`,
    ]);
  });

  it('stores the links, bold text and paragraphs of a table pasted from Word and shows them on the page', async () => {
    const { id } = await openFromPage('Starter\n', 'Starter', { channel: false });
    const { editor, root } = await rootEditor();
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      'text/html',
      '<table><tr><td><p>Plan</p></td><td><p>Notes</p></td></tr>' +
        '<tr><td><p><a href="https://example.com/guide">Guide</a></p></td>' +
        '<td><p><span style="font-weight: bold">First.</span></p><p>Second.</p></td></tr></table>',
    );
    act(() => {
      editor.update(() => $getRoot().selectEnd(), { discrete: true });
      root.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    const save = await screen.findByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(async () =>
      expect((await testApi.getLocalized(id, 'en'))?.localized.content.mdx).toMatch(
        /\| \[Guide\]\(https:\/\/example\.com\/guide\) \| \*\*First\.\*\*<br \/>Second\. +\|/,
      ),
    );
    goBackToPage();
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Canvas' }).querySelector('tbody')?.innerHTML).toBe(
        '<tr><td><a href="https://example.com/guide">Guide</a></td><td><strong>First.</strong><br>Second.</td></tr>',
      ),
    );
  });
});
