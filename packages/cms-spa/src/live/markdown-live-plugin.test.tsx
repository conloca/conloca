/// <reference lib="dom" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest, setSystemTime, spyOn } from 'bun:test';
import { Transaction } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import * as mdx from '@conloca/mdx';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  addExportVisitor$,
  addNestedEditorChild$,
  addTableCellEditorChild$,
  BoldItalicUnderlineToggles,
  diffSourcePlugin,
  jsxPlugin,
  MDXEditor,
  markdown$,
  markdownSourceEditorValue$,
  type Realm,
  type RealmPlugin,
  readOnly$,
  realmPlugin,
  rootEditor$,
  tablePlugin,
  toolbarPlugin,
  viewMode$,
} from '@mdxeditor/editor';
import { act, cleanup, fireEvent, type RenderResult, render, waitFor } from '@testing-library/react';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  type ElementNode,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  REDO_COMMAND,
  UNDO_COMMAND,
} from 'lexical';
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import * as Y from 'yjs';
import { $createBreakTagNode, breakTagPlugin } from '../components/editor/break-tag-plugin.js';
import { GenericBlock } from '../components/editor/GenericBlock.js';
import { JsxPropsPanel } from '../components/editor/JsxPropsPanel.js';
import { jsxLayoutPlugin } from '../components/editor/jsx-layout-plugin.js';
import { softBreakPlugin } from '../components/editor/soft-break-plugin.js';
import { type MdxComponentProp, setMdxComponents } from '../mdx-components.js';
import { isLiveEditing, setSelectedBlock } from '../selected-block.js';
import { configureUI } from '../ui-config.js';
import { LOCAL_ORIGIN } from './doc-channel.js';
import { hasHeldWork } from './held-work.js';
import { markdownLivePlugin } from './markdown-live-plugin.js';

const REMOTE = Symbol('remote');
const BODY = '<Callout>\n\nHello\n\n</Callout>\n\nOther\n';

// Each scenario runs on a page and again as the fragment editor runs it: with a save check (here passing) and #730's
// soft-break plugin, so a fragment keeps every guarantee a page has.
const scenarios: [string, () => Promise<void>][] = [];
// Collects; the describes at the end register each scenario per mode.
const test = (name: string, run: () => Promise<void>) => void scenarios.push([name, run]);
let fragmentCheck: ((markdown: string) => string | null) | undefined;
const livePlugin = (input: Parameters<typeof markdownLivePlugin>[0]) =>
  markdownLivePlugin(fragmentCheck ? { check: fragmentCheck, ...input } : input);

// A component the side panel can edit; with no import it renders its body in the editor's fallback block.
const CALLOUT_PROPS: MdxComponentProp[] = [
  { name: 'title', type: 'string' },
  { name: 'count', type: 'number' },
  { name: 'meta', type: 'object', fields: { note: { type: 'string', label: 'Note' } } },
];
beforeEach(() => setMdxComponents([{ name: 'Callout', kind: 'flow', hasChildren: true, props: CALLOUT_PROPS }]));
afterEach(() => {
  // Unmounted first, so clearing the shared selection re-renders nothing.
  cleanup();
  setSelectedBlock(null);
  setMdxComponents([]);
});

/** Writes a Markdown line break as one, as the page editor does; the stock editor writes a plain line ending. */
const lineBreakPlugin = realmPlugin({
  init: (realm) =>
    realm.pub(addExportVisitor$, {
      testLexicalNode: $isLineBreakNode,
      priority: 10,
      visitLexicalNode: ({ mdastParent, actions }) => actions.appendToParent(mdastParent, { type: 'break' }),
    }),
});

/**
 * The page editor's shape: an editor with a toolbar and the editor's own component layout, whose component blocks
 * publish to the side panel next to it.
 */
function LiveEditor({
  text,
  plugin,
  markdown,
  extra,
}: {
  text: Y.Text;
  plugin?: RealmPlugin;
  markdown?: string;
  extra?: RealmPlugin;
}) {
  const [plugins] = useState<RealmPlugin[]>(() => [
    jsxPlugin({
      jsxComponentDescriptors: [
        {
          name: 'Callout',
          kind: 'flow',
          props: [
            { name: 'title', type: 'string' },
            { name: 'count', type: 'number' },
            { name: 'meta', type: 'expression' },
          ],
          hasChildren: true,
          Editor: GenericBlock,
        },
      ],
    }),
    jsxLayoutPlugin(),
    breakTagPlugin(),
    lineBreakPlugin(),
    tablePlugin(),
    toolbarPlugin({ toolbarContents: () => <BoldItalicUnderlineToggles /> }),
    ...(fragmentCheck ? [softBreakPlugin()] : []),
    plugin ?? livePlugin({ text, undoScope: [text], onSelectionBlock: () => {} }),
    ...(extra ? [extra] : []),
  ]);
  return (
    <>
      <MDXEditor markdown={markdown ?? text.toJSON()} plugins={plugins} />
      <JsxPropsPanel />
    </>
  );
}

/** A body in a shared doc, bound to an editor, and a teammate who edits their own replica of the doc. */
interface Live extends RenderResult {
  text: Y.Text;
  /** Transactions this user's editor wrote to the doc so far. */
  writes(): number;
  /**
   * The teammate's edit to their replica, sent to this doc. `concurrent`: made before the teammate received what this
   * user wrote; otherwise the replica takes this user's writes first, as the doc channel would have sent them.
   */
  teammate(edit: (shared: Y.Text) => void, options?: { concurrent?: boolean }): void;
}

/** `extra`: a plugin published after the live one, so its nested-editor children come after the live plugin's. */
function openLive(body: string, extra?: RealmPlugin): Live {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, body);
  const remote = new Y.Doc();
  Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));
  let writes = 0;
  doc.on('afterTransaction', (transaction: Y.Transaction) => {
    if (transaction.origin === LOCAL_ORIGIN) writes++;
  });
  const view = render(<LiveEditor text={text} extra={extra} />);
  const teammate = (edit: (shared: Y.Text) => void, { concurrent = false } = {}) => {
    if (!concurrent) Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(remote)));
    const before = Y.encodeStateVector(remote);
    edit(remote.getText('body'));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, before), REMOTE);
  };
  return { ...view, text, teammate, writes: () => writes };
}

function nextFrame(): Promise<number> {
  const frame = Promise.withResolvers<number>();
  requestAnimationFrame(frame.resolve);
  return frame.promise;
}

async function frames(count = 3) {
  await act(async () => {
    // oxlint-disable-next-line no-await-in-loop -- in order: each frame lets the work the previous one scheduled run.
    for (let i = 0; i < count; i++) await nextFrame();
  });
}

function findBody(container: HTMLElement, content: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('.conloca-generic-block [contenteditable="true"]')].find(
    (el) => el.textContent === content,
  );
}

async function bodyWith(
  container: HTMLElement,
  content: string,
): Promise<{ body: HTMLElement; nested: LexicalEditor }> {
  const body = await waitFor(() => {
    const found = findBody(container, content);
    if (!found) throw new Error(`no component body showing ${JSON.stringify(content)}`);
    return found;
  });
  const nested = getNearestEditorFromDOMNode(body);
  if (!nested) throw new Error('no nested editor');
  return { body, nested };
}

function caretOffset(editor: LexicalEditor): number | null {
  return editor.getEditorState().read(() => {
    const selection = $getSelection();
    return $isRangeSelection(selection) ? selection.anchor.offset : null;
  });
}

/** Selects the body's `Hello` the way a user's drag does: the page selection changes, and the body reads it. */
function selectHello(body: HTMLElement) {
  const hello = body.querySelector('span')?.firstChild;
  if (!hello) throw new Error('no text in the body');
  act(() => {
    document.getSelection()?.setBaseAndExtent(hello, 0, hello, 'Hello'.length);
  });
}

/** Clicks into the Callout's body, which selects the block for the side panel, and types `!` at its end. */
async function typeInBody(live: Live) {
  const { body, nested } = await bodyWith(live.container, 'Hello');
  act(() => {
    fireEvent.mouseDown(body);
    body.focus();
    nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
  });
  return { body, nested };
}

test('text typed in a component body is in the shared text before the body is left', async () => {
  const live = openLive(BODY);
  await typeInBody(live);
  expect(live.text.toJSON()).toContain('Hello!');
});

test('a teammate edit to another block shows at once; the body being typed in keeps its element, focus and caret', async () => {
  const live = openLive(BODY);
  const { body, nested } = await typeInBody(live);
  live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
  await frames();
  expect(live.container.textContent).toContain('Intro');
  expect(body.isConnected).toBe(true);
  expect(document.activeElement).toBe(body);
  expect(body.textContent).toBe('Hello!');
  expect(caretOffset(nested)).toBe('Hello!'.length);
  expect(live.text.toJSON()).toBe('Intro\n\n<Callout>\n\nHello!\n\n</Callout>\n\nOther\n');
});

test('a teammate edit inside the body being typed in shows both edits and puts the caret back in the body', async () => {
  const live = openLive(BODY);
  await typeInBody(live);
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  const { body, nested } = await bodyWith(live.container, 'Hey Hello!');
  // Plain booleans in this file's polls: a failing toBe(body) makes bun's expect pretty-print both elements, which blocks for seconds.
  await waitFor(() => expect(document.activeElement === body).toBe(true));
  // The text after the caret did not change, so the caret stays after the user's `!`.
  expect(caretOffset(nested)).toBe('Hey Hello!'.length);
  expect(live.text.toJSON()).toContain('Hey Hello!');
});

test('a teammate edit inside the body being typed in that never saw the typing keeps both', async () => {
  const live = openLive(BODY);
  await typeInBody(live);
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '), { concurrent: true });
  await frames();
  await bodyWith(live.container, 'Hey Hello!');
  expect(live.text.toJSON()).toBe('<Callout>\n\nHey Hello!\n\n</Callout>\n\nOther\n');
});

/**
 * Types `typed` at the end of the nested editor showing `shows` (a body by default; a table cell with
 * `addTableCellEditorChild$`) from a layout effect, where its DOM is live but no passive effect has run yet (mdxeditor
 * registers the handler that writes it in one); `then` runs right after, and can ask whether this child's passive
 * effects ran since.
 */
function typeOnMount(
  then: (body: LexicalEditor, effectsRan: () => boolean) => void = () => {},
  { slot = addNestedEditorChild$, shows = 'Hello', typed: key = '!' } = {},
): RealmPlugin {
  let typed = false;
  function TypeOnMount() {
    const [body] = useLexicalComposerContext();
    const effectsRan = useRef(false);
    useLayoutEffect(() => {
      if (typed || body.getEditorState().read(() => $getRoot().getTextContent()) !== shows) return;
      typed = true;
      body.update(() => $getRoot().selectEnd().insertText(key), { discrete: true });
      then(body, () => effectsRan.current);
    }, [body]);
    useEffect(() => {
      effectsRan.current = true;
    }, []);
    return null;
  }
  return realmPlugin({ init: (realm) => realm.pub(slot, TypeOnMount) })();
}

const TABLE = '| Name  | Note |\n| ----- | ---- |\n| a     | b    |\n';
/** Every table cell is an editor that mounts with its table; this types into the one showing `shows` as it does. */
const typeInCellOnMount = (shows: string, then?: (cell: LexicalEditor, effectsRan: () => boolean) => void) =>
  typeOnMount(then, { slot: addTableCellEditorChild$, shows, typed: 'lpha' });

test('a key typed into a table cell the moment it mounts, before its effects run, survives a teammate edit to that table', async () => {
  const live = openLive(
    TABLE,
    typeInCellOnMount('a', (cell) => cell.getRootElement()?.focus()),
  );
  await waitFor(() => expect(live.container.textContent).toContain('alpha'));
  live.teammate((shared) => shared.insert(shared.toJSON().lastIndexOf('b    |'), 'B'));
  await frames();
  await waitFor(() => expect(live.container.textContent).toContain('Bb'));
  expect(live.container.textContent).toContain('alpha');
  expect(live.text.toJSON()).toContain('alpha');
});

test('a table cell runs its effects in the task that mounts it, so a key typed then is written when the page closes at once', async () => {
  const text = new Y.Doc().getText('body');
  text.insert(0, TABLE);
  const stepped = Promise.withResolvers<boolean>();
  const closed = Promise.withResolvers<string>();
  const cell = typeInCellOnMount('a', (_cell, effectsRan) =>
    betweenCommitAndEffects(() => {
      stepped.resolve(effectsRan());
      window.dispatchEvent(new Event('pagehide'));
      closed.resolve(text.toJSON());
    }),
  );
  // Opened outside `act`, as on the page, where a body's passive effects run in a task of their own.
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  try {
    root.render(<LiveEditor text={text} extra={cell} />);
    // Should a cell ever mount in a commit whose effects wait, page close needs the flushSync bodies get.
    expect(await stepped.promise).toBe(true);
    expect(await closed.promise).toContain('| alpha');
  } finally {
    root.unmount();
  }
});

test('a key typed into a body the moment it mounts, before its effects run, is written and survives a teammate edit to that body', async () => {
  const live = openLive(BODY, typeOnMount());
  await bodyWith(live.container, 'Hello!');
  await frames();
  expect(live.text.toJSON()).toBe('<Callout>\n\nHello!\n\n</Callout>\n\nOther\n');
  // The teammate's edit rebuilds the body from the doc.
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  await bodyWith(live.container, 'Hey Hello!');
  expect(live.text.toJSON()).toContain('Hey Hello!');
});

test('a key typed into a body nested in another body the moment it mounts is written, not swallowed by the outer body', async () => {
  const live = openLive(
    '<Callout>\n\nOuter\n\n<Callout>\n\nHello\n\n</Callout>\n\n</Callout>\n\nOther\n',
    typeOnMount(),
  );
  await bodyWith(live.container, 'Hello!');
  await frames();
  expect(live.text.toJSON()).toContain('<Callout>\n\nHello!\n\n</Callout>');
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  await bodyWith(live.container, 'Hey Hello!');
  expect(live.text.toJSON()).toContain('Hey Hello!');
});

test('a key typed into a body the moment it mounts is written when the editor closes before the body is', async () => {
  let live: Live | undefined;
  // Ahead of the write the body's passive effects queue: only the editor's teardown can write it.
  live = openLive(
    BODY,
    typeOnMount(() => queueMicrotask(() => live?.unmount())),
  );
  // A plain boolean: a failing toBeNull() makes bun's expect pretty-print the element, which blocks for seconds.
  await waitFor(() => expect(live?.container.querySelector('.conloca-generic-block') === null).toBe(true));
  expect(live.text.toJSON()).toBe('<Callout>\n\nHello!\n\n</Callout>\n\nOther\n');
});

/**
 * Runs `step` after the commit that mounts a body but before React runs that commit's passive effects: the commit
 * uses up the scheduler's time slice, so the scheduler yields to the event loop before it flushes them.
 */
function betweenCommitAndEffects(step: () => void) {
  const sliceUsedUp = performance.now() + 10;
  // oxlint-disable-next-line no-empty -- a busy wait: the time spent is the point.
  while (performance.now() < sliceUsedUp) {}
  queueMicrotask(step);
}

/**
 * Opens a Callout the site renders, whose body mounts once the render arrives, outside `act` as on the page; `then`
 * runs between that body's commit and its passive effects, right after the `!` is typed. A `title` of its own, as a
 * render cached by an earlier test mounts the body at once.
 */
async function typeAsTheSiteRenderMounts(
  title: string,
  then: (live: Live, body: LexicalEditor) => void,
): Promise<Live> {
  let live: Live | undefined;
  const stepped = Promise.withResolvers<boolean>();
  live = openLive(
    // Each mode runs the scenario, so the title differs per mode too.
    TITLED.replace('Note', fragmentCheck ? `${title} in a fragment` : title),
    typeOnMount((body, effectsRan) =>
      betweenCommitAndEffects(() => {
        stepped.resolve(!effectsRan());
        if (live) then(live, body);
      }),
    ),
  );
  // Ran before the body's passive effects, or the test proves nothing.
  expect(await stepped.promise).toBe(true);
  return live;
}

test('a key typed into a body the moment it mounts is written when the page is closed before its effects run', async () => {
  const site = renderedBySite();
  try {
    const closed = Promise.withResolvers<string>();
    await typeAsTheSiteRenderMounts('Closing', (opened) => {
      window.dispatchEvent(new Event('pagehide'));
      closed.resolve(opened.text.toJSON());
    });
    expect(await closed.promise).toContain('Hello!');
  } finally {
    site.mockRestore();
  }
});

test('a teammate edit to a focused body that shows the moment it mounts keeps the typing in it', async () => {
  const site = renderedBySite();
  try {
    const live = await typeAsTheSiteRenderMounts('Rebuilt', (opened, body) => {
      body.getRootElement()?.focus();
      // The teammate's change shows in a frame that comes before the body's passive effects.
      const queued: FrameRequestCallback[] = [];
      const raf = spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => queued.push(callback));
      opened.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
      raf.mockRestore();
      for (const callback of queued) callback(0);
    });
    await bodyWith(live.container, 'Hey Hello!');
    expect(live.text.toJSON()).toContain('Hey Hello!');
  } finally {
    site.mockRestore();
  }
});

test('opening the editor writes nothing to the page', async () => {
  const live = openLive(BODY);
  await bodyWith(live.container, 'Hello');
  await frames();
  expect(live.writes()).toBe(0);
});

test("showing a teammate's edit to a body writes nothing back, so undo has nothing of the teammate's to revert", async () => {
  const live = openLive(BODY);
  const { body } = await bodyWith(live.container, 'Hello');
  act(() => {
    fireEvent.mouseDown(body);
    body.focus();
  });
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  await bodyWith(live.container, 'Hey Hello');
  await frames();
  expect(live.writes()).toBe(0);
});

test("a teammate edit after the caret in the body being typed in leaves the caret after the user's text", async () => {
  const live = openLive(BODY);
  await typeInBody(live);
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello!') + 'Hello!'.length, ' there'));
  await frames();
  const { body, nested } = await bodyWith(live.container, 'Hello! there');
  await waitFor(() => expect(document.activeElement === body).toBe(true));
  expect(caretOffset(nested)).toBe('Hello!'.length);
});

test('undo in a component body reverts the typing and shows it at once', async () => {
  const live = openLive(BODY);
  const { nested } = await typeInBody(live);
  act(() => {
    nested.dispatchCommand(UNDO_COMMAND, undefined);
  });
  await frames();
  expect(live.text.toJSON()).toBe(BODY);
  const { body } = await bodyWith(live.container, 'Hello');
  await waitFor(() => expect(document.activeElement === body).toBe(true));
});

test('a toolbar action on a body still applies when a teammate edit lands between leaving the body and the click', async () => {
  const live = openLive(BODY);
  const { body } = await typeInBody(live);
  selectHello(body);
  const bold = live.getByLabelText('Bold');
  act(() => bold.focus());
  live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
  await frames();
  act(() => {
    fireEvent.click(bold);
  });
  await waitFor(() => expect(live.text.toJSON()).toContain('**Hello**!'));
  expect(live.text.toJSON()).toStartWith('Intro\n\n');
});

test('a toolbar action on a body the teammate also changed applies, and the teammate edit shows after it', async () => {
  const live = openLive(BODY);
  const { body } = await typeInBody(live);
  selectHello(body);
  const bold = live.getByLabelText('Bold');
  act(() => bold.focus());
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello!') + 'Hello!'.length, ' there'));
  await frames();
  act(() => {
    fireEvent.click(bold);
  });
  await waitFor(() => expect(live.text.toJSON()).toContain('**Hello**! there'));
  await waitFor(() => expect(live.container.textContent).toContain('Hello! there'));
});

test('a toolbar button pressed while focus stays in the body applies when a teammate edits that body before the release', async () => {
  const live = openLive(BODY);
  const { body } = await typeInBody(live);
  selectHello(body);
  const bold = live.getByLabelText('Bold');
  // The toolbar keeps focus in the body on press, as a browser does for a button that prevents its mousedown.
  fireEvent.pointerDown(bold);
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello!') + 'Hello!'.length, ' there'));
  await frames();
  expect(document.activeElement).toBe(body);
  act(() => {
    fireEvent.pointerUp(bold);
    fireEvent.click(bold);
  });
  await waitFor(() => expect(live.text.toJSON()).toContain('**Hello**! there'));
  await waitFor(() => expect(live.container.textContent).toContain('Hello! there'));
});

/** Selects the Callout, then types `value` into the side panel's title field without leaving it. */
async function typeInPanel(live: Live, value: string) {
  await typeInBody(live);
  const title = await waitFor(() => live.getByLabelText('title'));
  act(() => {
    title.focus();
    fireEvent.change(title, { target: { value } });
  });
  return title;
}

test('a prop typed in the side panel is kept when a teammate edit to another block lands before the field is left', async () => {
  const live = openLive(BODY);
  const title = await typeInPanel(live, 'Tip');
  live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
  await frames();
  act(() => title.blur());
  await waitFor(() => expect(live.text.toJSON()).toContain('<Callout title="Tip">'));
  expect(live.text.toJSON()).toStartWith('Intro\n\n');
});

test('a prop typed in the side panel is kept when a teammate edits the same block, and the panel stays bound to it', async () => {
  const live = openLive(BODY);
  const title = await typeInPanel(live, 'Tip');
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  await waitFor(() => expect(live.text.toJSON()).toContain('<Callout title="Tip">'));
  // The field is still the user's: typing on and leaving it writes to the same block.
  const field = live.getByLabelText('title');
  act(() => {
    field.focus();
    fireEvent.change(field, { target: { value: 'Tips' } });
  });
  act(() => field.blur());
  await waitFor(() => expect(live.text.toJSON()).toContain('<Callout title="Tips">'));
  expect(live.text.toJSON()).toContain('Hey Hello!');
  expect(title.isConnected).toBe(true);
});

test('a prop typed in the side panel is kept when a teammate who never saw the typing edits the same block', async () => {
  const live = openLive(BODY);
  const title = await typeInPanel(live, 'Tip');
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '), { concurrent: true });
  await frames();
  await waitFor(() => expect(live.text.toJSON()).toContain('<Callout title="Tip">'));
  expect(live.text.toJSON()).toContain('Hey Hello!');
  act(() => {
    title.focus();
    fireEvent.change(title, { target: { value: 'Tips' } });
  });
  act(() => title.blur());
  await waitFor(() => expect(live.text.toJSON()).toContain('<Callout title="Tips">'));
});

test('a prop typed in the side panel is written when the editor closes before the field is left', async () => {
  const live = openLive(BODY);
  await typeInPanel(live, 'Tip');
  live.unmount();
  expect(live.text.toJSON()).toContain('<Callout title="Tip">');
});

test('a prop typed in the side panel is written when the page is closed', async () => {
  const live = openLive(BODY);
  await typeInPanel(live, 'Tip');
  act(() => {
    window.dispatchEvent(new Event('pagehide'));
  });
  expect(live.text.toJSON()).toContain('<Callout title="Tip">');
});

test('a prop typed in the side panel is written when the tab is hidden', async () => {
  const live = openLive(BODY);
  await typeInPanel(live, 'Tip');
  // An own property shadows the document's getter until it is deleted again.
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  try {
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  } finally {
    Reflect.deleteProperty(document, 'visibilityState');
  }
  expect(live.text.toJSON()).toContain('<Callout title="Tip">');
});

test('a number typed in the side panel is kept when a teammate edits the same block', async () => {
  const live = openLive(BODY);
  await typeInBody(live);
  const count = await waitFor(() => live.getByLabelText('count'));
  act(() => {
    count.focus();
    fireEvent.change(count, { target: { value: '3' } });
  });
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  await waitFor(() => expect(live.text.toJSON()).toContain('<Callout count={3}>'));
  expect(live.text.toJSON()).toContain('Hey Hello!');
});

test('the side panel lets go of a component a teammate replaced with something else', async () => {
  const live = openLive(BODY);
  await typeInPanel(live, '');
  live.teammate((shared) => {
    const end = shared.toJSON().indexOf('</Callout>') + '</Callout>'.length;
    shared.delete(0, end);
    shared.insert(0, 'Gone');
  });
  await frames();
  await waitFor(() => expect(live.container.textContent).toContain('Gone'));
  await waitFor(() => expect(live.queryByLabelText('title') === null).toBe(true));
});

// The editor puts an empty paragraph after a last component, which writes no block of the text: it is no misalignment.
test("a side-panel field of the last component is written after a teammate's edit to its body", async () => {
  const live = openLive('<Callout>\n\nHello\n\n</Callout>\n');
  const title = await typeInPanel(live, 'Tip');
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  act(() => {
    fireEvent.change(title, { target: { value: 'Tips' } });
  });
  await frames();
  expect(live.text.toJSON()).toBe('<Callout title="Tips">\n\nHey Hello!\n\n</Callout>\n');
  expect(live.queryByRole('alert')).toBeNull();
});

// The Callout's props with a field of every kind the side panel has.
const PANEL_PROPS: MdxComponentProp[] = [
  ...CALLOUT_PROPS,
  { name: 'tone', type: 'string', options: ['info', 'warn', 'tip'].map((v) => ({ value: v, label: v })) },
  { name: 'tags', type: 'list', of: { type: 'string' } },
];
// Each kind's field and the values typed into it, key by key; a list shows a field per item (the Callout has one).
const PANEL_FIELDS = [
  { name: 'text', selector: 'input[aria-label="title"]', keys: ['Tip', 'Tip {', 'Tip {x<'] },
  { name: 'number', selector: 'input[aria-label="count"]', keys: ['7', '73', '734'] },
  { name: 'object', selector: 'fieldset[aria-label="meta"] input', keys: ['ke', 'ke{', 'ke{x<'] },
  { name: 'list', selector: 'fieldset[aria-label="tags"] input', keys: ['ab', 'ab{', 'ab{x<'] },
  { name: 'select', selector: 'select[aria-label="tone"]', keys: ['info', 'warn', 'tip'] },
];

// Keys written into a component a teammate removed would land in the doc as stray text where it was, or in a copy of it.
for (const { change, name: changeName } of [
  { name: 'deletes', change: (shared: Y.Text) => shared.delete(0, shared.toJSON().indexOf('Other')) },
  {
    name: 'replaces with an identical one',
    change: (shared: Y.Text) => {
      const end = shared.toJSON().indexOf('Other');
      const same = shared.toJSON().slice(0, end);
      shared.delete(0, end);
      shared.insert(0, same);
    },
  },
]) {
  for (const { name, selector, keys } of PANEL_FIELDS) {
    test(`a side-panel ${name} field typed in a component a teammate ${changeName} writes no further key, and holds the text to copy`, async () => {
      setMdxComponents([{ name: 'Callout', kind: 'flow', hasChildren: true, props: PANEL_PROPS }]);
      const copied: string[] = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (value: string) => void copied.push(value) },
      });
      try {
        // A list shows a field per item: the Callout has one.
        const live = openLive('<Callout tags={["a"]}>\n\nHello\n\n</Callout>\n\nOther\n');
        const field = await panelField(live, selector);
        const [first = '', ...rest] = keys;
        act(() => {
          field.focus();
          fireEvent.change(field, { target: { value: first } });
        });
        expect(live.text.toJSON()).toContain(first);
        live.teammate(change);
        const left = live.text.toJSON();
        for (const typed of rest) {
          act(() => {
            fireEvent.change(field, { target: { value: typed } });
          });
          // oxlint-disable-next-line eslint/no-await-in-loop -- each key's hold shows before the next key
          await frames();
          expect(live.text.toJSON()).toBe(left);
        }
        const last = rest.at(-1) ?? '';
        expect(field.isConnected).toBe(true);
        expect(document.activeElement).toBe(field);
        if (name !== 'select') expect(field.value).toBe(last);
        await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Not saved'));
        expect(live.getByRole('alert').textContent).toContain(last);
        expect(hasHeldWork()).toBe(true);
        act(() => field.blur());
        await frames();
        expect(live.text.toJSON()).toBe(left);
        // Back on the page, the panel of the gone component closes; the notice stays, with the text to copy.
        act(() => live.container.querySelector<HTMLElement>('[contenteditable="true"]')?.focus());
        await waitFor(() => expect(document.querySelector(selector) === null).toBe(true));
        expect(live.getByRole('alert').textContent).toContain(last);
        expect(hasHeldWork()).toBe(true);
        await act(async () => {
          fireEvent.click(live.getByRole('button', { name: 'Copy text' }));
        });
        expect(copied.join()).toContain(last);
        await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
        expect(hasHeldWork()).toBe(false);
        live.unmount();
        expect(live.text.toJSON()).toBe(left);
      } finally {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });
  }
}

// A list or object prop's fields share one value: a held prop is one line, the latest, whichever of its fields changed it.
test('a held side-panel list prop holds its latest value once, whichever of its fields changes it', async () => {
  setMdxComponents([{ name: 'Callout', kind: 'flow', hasChildren: true, props: PANEL_PROPS }]);
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (value: string) => void copied.push(value) },
  });
  try {
    const live = openLive('<Callout tags={["a", "b"]}>\n\nHello\n\n</Callout>\n\nOther\n');
    await panelField(live, 'fieldset[aria-label="tags"] input');
    const [first, second] = document.querySelectorAll<HTMLInputElement>('fieldset[aria-label="tags"] input');
    if (!first || !second) throw new Error('no two list items');
    act(() => {
      first.focus();
      fireEvent.change(first, { target: { value: 'ab' } });
    });
    live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('Other')));
    act(() => {
      fireEvent.change(first, { target: { value: 'ab{' } });
    });
    await frames();
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('ab{'));
    // The prop's other item, then a control that leaves focus on the page (as Safari does for a button click).
    act(() => {
      second.focus();
      fireEvent.change(second, { target: { value: 'bc' } });
    });
    await frames();
    act(() => second.blur());
    act(() => {
      fireEvent.click(live.getByRole('button', { name: /Add item/ }));
    });
    await frames();
    expect(live.text.toJSON()).toBe('Other\n');
    await act(async () => {
      fireEvent.click(live.getByRole('button', { name: 'Copy text' }));
    });
    expect(copied).toHaveLength(1);
    expect(copied[0]).not.toContain('\n');
    expect(copied[0]).toContain('"ab{","bc"');
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

/** The text the "Not saved" notice holds, one line per field. */
function heldSaid(live: { getByRole: (role: string) => HTMLElement }): string {
  return (live.getByRole('alert').querySelector('span')?.textContent ?? '').split('Your text: ')[1] ?? '';
}

// The side panel shows one field per prop name for whichever component is selected, the same element for each: what
// is held is told apart by component, so a second component's same prop never replaces the first one's.
test('a side-panel prop typed in two components a teammate each removes holds both, the first not replaced', async () => {
  setMdxComponents([{ name: 'Callout', kind: 'flow', hasChildren: true, props: PANEL_PROPS }]);
  const live = openLive(
    '<Callout title="One">\n\nHello\n\n</Callout>\n\n<Callout title="Two">\n\nWorld\n\n</Callout>\n\nOther\n',
  );
  const pick = async (content: string, value: string) => {
    const { body } = await bodyWith(live.container, content);
    act(() => {
      fireEvent.mouseDown(body);
      body.focus();
    });
    return waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('input[aria-label="title"]');
      if (!found?.value.startsWith(value)) throw new Error(`no title ${value}`);
      return found;
    });
  };
  const one = await pick('Hello', 'One');
  act(() => one.focus());
  act(() => {
    fireEvent.change(one, { target: { value: 'OneX' } });
  });
  live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('<Callout title="Two">')), { concurrent: true });
  act(() => {
    fireEvent.change(one, { target: { value: 'OneXy' } });
  });
  await frames();
  await waitFor(() => expect(heldSaid(live)).toBe('OneXy'));
  const two = await pick('World', 'Two');
  act(() => two.focus());
  act(() => {
    fireEvent.change(two, { target: { value: 'TwoZ' } });
  });
  live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('Other')), { concurrent: true });
  act(() => {
    fireEvent.change(two, { target: { value: 'TwoZw' } });
  });
  await frames();
  expect(live.text.toJSON()).toBe('Other\n');
  await waitFor(() => expect(heldSaid(live)).toBe('OneXy\nTwoZw'));
});

// A checkbox changes with focus on it (the keyboard) or on the page (a click in Safari): one prop, one line.
test('a held side-panel checkbox holds one line however it is changed', async () => {
  setMdxComponents([
    {
      name: 'Callout',
      kind: 'flow',
      hasChildren: true,
      props: [...PANEL_PROPS, { name: 'flag', type: 'boolean' }],
    },
  ]);
  const live = openLive('<Callout title="Note">\n\nHello\n\n</Callout>\n\nOther\n');
  const title = await panelField(live, 'input[aria-label="title"]');
  act(() => {
    title.focus();
    fireEvent.change(title, { target: { value: 'Tip' } });
  });
  live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('Other')));
  act(() => {
    fireEvent.change(title, { target: { value: 'Tip {' } });
  });
  await frames();
  await waitFor(() => expect(heldSaid(live)).toBe('Tip {'));
  const flag = document.querySelector<HTMLInputElement>('input[aria-label="flag"]');
  if (!flag) throw new Error('no flag checkbox');
  act(() => {
    flag.focus();
    fireEvent.click(flag);
  });
  act(() => flag.blur());
  act(() => {
    fireEvent.click(flag);
  });
  await frames();
  expect(live.text.toJSON()).toBe('Other\n');
  expect(heldSaid(live).split('\n')).toHaveLength(2);
});

// Copy text lets go of what it copied only: a line held, or changed, while the copy is under way stays.
test('a line held while Copy text is under way stays held', async () => {
  const copy = Promise.withResolvers<void>();
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: (value: string) => {
        copied.push(value);
        return copy.promise;
      },
    },
  });
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes');
    live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('Other')));
    typeInPlace(title, 'Notes {x<');
    await frames();
    await waitFor(() => expect(heldSaid(live)).toBe('Notes {x<'));
    act(() => {
      fireEvent.click(live.getByRole('button', { name: 'Copy text' }));
    });
    typeInPlace(title, 'Notes {x<!');
    await frames();
    await act(async () => {
      copy.resolve();
      await copy.promise;
    });
    await frames();
    expect(copied).toEqual(['Notes {x<']);
    expect(heldSaid(live)).toBe('Notes {x<!');
    expect(live.text.toJSON()).toBe('Other\n');
  } finally {
    site.mockRestore();
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

/**
 * Opens `body` for this user, after a teammate removed its Callout with the side panel's Remove in their own editor on
 * a copy of the same doc. As the doc channel batches each side's updates, the removal reaches this user's doc only when
 * `deliver` runs, after what this user typed meanwhile, in one update with `also` (other teammates' edits made on
 * `opened`, the doc as opened); `sync` then sends this user's writes to the teammate. `left` is the teammate's text
 * after the removal.
 */
async function openBeforeTeammateRemove(body: string) {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, body);
  const opened = Y.encodeStateAsUpdate(doc);
  const teammate = new Y.Doc();
  Y.applyUpdate(teammate, opened);
  const before = Y.encodeStateVector(teammate);
  const theirs = render(<LiveEditor text={teammate.getText('body')} />);
  const { body: theirBody } = await bodyWith(theirs.container, 'Hello');
  act(() => {
    fireEvent.mouseDown(theirBody);
  });
  const remove = await waitFor(() => theirs.getByRole('button', { name: 'Remove Callout' }));
  act(() => {
    fireEvent.click(remove);
  });
  await waitFor(() => expect(teammate.getText('body').toJSON()).not.toContain('Hello'));
  const left = teammate.getText('body').toJSON();
  theirs.unmount();
  setSelectedBlock(null);
  const removal = Y.encodeStateAsUpdate(teammate, before);
  const view = render(<LiveEditor text={text} />);
  return {
    ...view,
    text,
    left,
    opened,
    theirs: teammate.getText('body'),
    deliver: (...also: Uint8Array[]) => Y.applyUpdate(doc, Y.mergeUpdates([removal, ...also]), REMOTE),
    sync: () => Y.applyUpdate(teammate, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(teammate))),
  };
}

// The real order: keys typed after a teammate's Remove but before it arrives are in the doc already, and Yjs keeps keys
// inserted concurrently into text a delete took out, so unless taken back they land as stray text where it was.
for (const { name, selector, keys } of PANEL_FIELDS) {
  test(`a side-panel ${name} field typed on before a teammate's Remove arrives leaves none of its keys in the page`, async () => {
    setMdxComponents([{ name: 'Callout', kind: 'flow', hasChildren: true, props: PANEL_PROPS }]);
    const live = await openBeforeTeammateRemove('<Callout tags={["a"]}>\n\nHello\n\n</Callout>\n\nOther\n');
    const { body } = await bodyWith(live.container, 'Hello');
    act(() => {
      fireEvent.mouseDown(body);
      body.focus();
    });
    const field = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>(selector);
      if (!found) throw new Error(`no side-panel field ${selector}`);
      return found;
    });
    const last = keys.at(-1) ?? '';
    act(() => field.focus());
    for (const typed of keys) {
      act(() => {
        fireEvent.change(field, { target: { value: typed } });
      });
    }
    expect(live.text.toJSON()).toContain(name === 'select' ? `"${last}"` : last);
    live.deliver();
    await frames();
    expect(live.text.toJSON()).toBe(live.left);
    live.sync();
    expect(live.theirs.toJSON()).toBe(live.left);
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Not saved'));
    expect(live.getByRole('alert').textContent).toContain(last);
    // Anywhere but a side-panel field (here the toolbar), the panel of the gone component closes; the notice stays.
    act(() => live.getByLabelText('Bold').focus());
    await waitFor(() => expect(document.querySelector(selector) === null).toBe(true));
    expect(live.getByRole('alert').textContent).toContain(last);
  });
}

test("a prop typed in place before a teammate's Remove arrives leaves none of its keys in the page", async () => {
  const site = renderedBySite();
  try {
    const live = await openBeforeTeammateRemove(TITLED);
    const title = await inlineTitle(live, 1);
    for (const typed of ['Notes', 'Notes {', 'Notes {x<']) typeInPlace(title, typed);
    expect(live.text.toJSON()).toContain('title="Notes {x<"');
    live.deliver();
    await frames();
    expect(live.text.toJSON()).toBe(live.left);
    typeInPlace(title, 'Notes {x<!');
    await frames();
    expect(live.text.toJSON()).toBe(live.left);
    live.sync();
    expect(live.theirs.toJSON()).toBe(live.left);
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Notes {x<!'));
  } finally {
    site.mockRestore();
  }
});

// Another teammate's key next to this user's, arriving with the Remove, is no text this user saw: it is passed over.
test("a prop typed in place before a teammate's Remove arrives is taken back with another teammate's key next to it", async () => {
  const site = renderedBySite();
  try {
    const live = await openBeforeTeammateRemove(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'NoteX');
    const other = new Y.Doc();
    Y.applyUpdate(other, live.opened);
    const before = Y.encodeStateVector(other);
    const theirs = other.getText('body');
    theirs.insert(theirs.toJSON().indexOf('Note') + 'Note'.length, 'Y');
    live.deliver(Y.encodeStateAsUpdate(other, before));
    await frames();
    // The other teammate's key is theirs to take back.
    expect(live.text.toJSON()).toBe(`Y${live.left}`);
  } finally {
    site.mockRestore();
  }
});

// Undo puts back what a step erased: the erased value would come back where the component was.
test("undo after a teammate's Remove took back a prop typed in place puts nothing back where it was", async () => {
  const site = renderedBySite();
  try {
    const live = await openBeforeTeammateRemove(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Tip');
    expect(live.text.toJSON()).toContain('title="Tip"');
    live.deliver();
    await frames();
    act(() => title.blur());
    await frames();
    expect(live.text.toJSON()).toBe(live.left);
    const root = getNearestEditorFromDOMNode(live.container.querySelector('[contenteditable="true"]'));
    if (!root) throw new Error('no root editor');
    act(() => void root.dispatchCommand(UNDO_COMMAND, undefined));
    await frames();
    expect(live.text.toJSON()).toBe(live.left);
  } finally {
    site.mockRestore();
  }
});

// With an earlier take-back's notice still up, a later take-back changes no notice: undo is let go all the same.
test("undo after a second take-back, while the first one's notice is up, puts nothing back", async () => {
  const live = openLive(
    '<Callout title="Note">\n\nHello\n\n</Callout>\n\n<Callout title="Memo">\n\nWorld\n\n</Callout>\n\nOther\n',
  );
  const retitle = async (inBody: string, from: string, to: string) => {
    const { body } = await bodyWith(live.container, inBody);
    act(() => {
      fireEvent.mouseDown(body);
      body.focus();
    });
    const field = await waitFor(() => {
      const found = document.querySelector<HTMLInputElement>('input[aria-label="title"]');
      if (found?.value !== from) throw new Error(`no side-panel title showing ${from}`);
      return found;
    });
    act(() => {
      field.focus();
      fireEvent.change(field, { target: { value: to } });
    });
  };
  await retitle('Hello', 'Note', 'Tip');
  live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('<Callout title="Memo">')), { concurrent: true });
  await frames();
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Tip'));
  await retitle('World', 'Memo', 'Pad');
  // Left before the second removal arrives, so no field holds it: only the take-back sees it.
  act(() => live.container.querySelector<HTMLElement>('[contenteditable="true"]')?.focus());
  live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('Other')), { concurrent: true });
  await frames();
  expect(live.text.toJSON()).toBe('Other\n');
  const root = getNearestEditorFromDOMNode(live.container.querySelector('[contenteditable="true"]'));
  if (!root) throw new Error('no root editor');
  act(() => void root.dispatchCommand(UNDO_COMMAND, undefined));
  await frames();
  expect(live.text.toJSON()).toBe('Other\n');
});

/** A teammate's replace in the Source view: the same text put over the component in one change. */
function replaceWithSame(shared: Y.Text) {
  const end = shared.toJSON().indexOf('Other');
  const same = shared.toJSON().slice(0, end);
  shared.delete(0, end);
  shared.insert(0, same);
}

test("a side-panel field typed on before a teammate's same-text replace arrives leaves none of its keys in the page", async () => {
  const live = openLive(BODY);
  const { body } = await bodyWith(live.container, 'Hello');
  act(() => {
    fireEvent.mouseDown(body);
    body.focus();
  });
  const field = await waitFor(() => {
    const found = document.querySelector<HTMLInputElement>('input[aria-label="title"]');
    if (!found) throw new Error('no side-panel title field');
    return found;
  });
  act(() => {
    field.focus();
    fireEvent.change(field, { target: { value: 'Tip {x<' } });
  });
  expect(live.text.toJSON()).toContain('title="Tip {x<"');
  live.teammate(replaceWithSame, { concurrent: true });
  await frames();
  expect(live.text.toJSON()).toBe(BODY);
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Tip {x<'));
});

test("a prop typed in place before a teammate's same-text replace arrives leaves none of its keys in the page", async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes {x<');
    expect(live.text.toJSON()).toContain('title="Notes {x<"');
    live.teammate(replaceWithSame, { concurrent: true });
    await frames();
    expect(live.text.toJSON()).toBe(TITLED);
    // The notice holds the field's whole value at once, as the side panel does, not only the keys taken back.
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('s {x<'));
    expect(live.getByRole('alert').textContent).toContain('Your text: Notes {x<');
    // The copy is another component: a further key is held, never written into it.
    typeInPlace(title, 'Notes {x<!');
    await frames();
    expect(live.text.toJSON()).toBe(TITLED);
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Notes {x<!'));
  } finally {
    site.mockRestore();
  }
});

test("a side-panel key typed after a teammate's Remove arrives, before it shows, is taken back and held", async () => {
  const live = await openBeforeTeammateRemove(BODY);
  const { body } = await bodyWith(live.container, 'Hello');
  act(() => {
    fireEvent.mouseDown(body);
    body.focus();
  });
  const field = await waitFor(() => {
    const found = document.querySelector<HTMLInputElement>('input[aria-label="title"]');
    if (!found) throw new Error('no side-panel title field');
    return found;
  });
  // With focus in the body, the change shows on the next frame: the key comes before.
  act(() => {
    live.deliver();
    field.focus();
    fireEvent.change(field, { target: { value: 'Tip {x<' } });
  });
  expect(live.text.toJSON()).toBe(live.left);
  await frames();
  expect(live.text.toJSON()).toBe(live.left);
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Tip {x<'));
});

// A key is taken back only when the text on both sides of it as typed went in a change not shown yet.
test('a prop typed in place keeps a key whose text on both sides this user deleted', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'NoXte', 3);
    typeInPlace(title, 'Xte', 1);
    typeInPlace(title, 'X', 1);
    expect(live.text.toJSON()).toContain('title="X"');
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    expect(live.text.toJSON()).toContain('title="X"');
  } finally {
    site.mockRestore();
  }
});

test('a prop typed in place keeps a key when a teammate who never saw it deletes the text on one side of it', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'NoteX');
    live.teammate((shared) => shared.delete(shared.toJSON().indexOf('Note'), 'Note'.length), { concurrent: true });
    await frames();
    expect(live.text.toJSON()).toContain('title="X"');
  } finally {
    site.mockRestore();
  }
});

test('a key typed in the page, not in a prop, stays where a teammate who never saw it deleted the text around it', async () => {
  const live = openLive(BODY);
  const field = await panelField(live, 'input[aria-label="title"]');
  act(() => {
    field.focus();
    fireEvent.change(field, { target: { value: 'Tip' } });
  });
  const page = live.container.querySelector<HTMLElement>('[contenteditable="true"]');
  const root = getNearestEditorFromDOMNode(page);
  if (!page || !root) throw new Error('no root editor');
  act(() => {
    page.focus();
    root.update(() => $getRoot().selectEnd().insertText('?'), { discrete: true });
  });
  expect(live.text.toJSON()).toContain('Other?');
  live.teammate((shared) => shared.delete(shared.toJSON().indexOf('Other'), 'Other\n'.length), { concurrent: true });
  await frames();
  expect(live.text.toJSON()).toContain('?');
  expect(live.text.toJSON()).toContain('title="Tip"');
});

// Nothing is left to take back keys whose editor closed before a teammate's Remove reached it: they stay where it was.
test("keys typed before a teammate's Remove arrives stay as stray text when their editor closes before it arrives", async () => {
  const site = renderedBySite();
  try {
    const live = await openBeforeTeammateRemove(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes {x<');
    live.unmount();
    live.deliver();
    live.sync();
    expect(live.theirs.toJSON()).toBe(`s {x<${live.left}`);
  } finally {
    site.mockRestore();
  }
});

test('text typed in a table cell is kept when a teammate edits the same table', async () => {
  // Laid out as the editor writes it, so the cell's write changes only the cell.
  const live = openLive('| Name  | Note |\n| ----- | ---- |\n| a     | b    |\n');
  const cell = await waitFor(() => {
    const found = [...live.container.querySelectorAll<HTMLElement>('td')].find((td) => td.textContent === 'a');
    if (!found) throw new Error('no cell');
    return found;
  });
  act(() => {
    fireEvent.click(cell);
  });
  const editable = await waitFor(() => {
    const found = cell.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!found) throw new Error('cell editor not mounted');
    return found;
  });
  const cellEditor = getNearestEditorFromDOMNode(editable);
  if (!cellEditor) throw new Error('no cell editor');
  act(() => {
    editable.focus();
    cellEditor.update(() => $getRoot().selectEnd().insertText('lpha'), { discrete: true });
  });
  live.teammate((shared) => shared.insert(shared.toJSON().lastIndexOf('b    |'), 'B'));
  await frames();
  await waitFor(() => expect(live.text.toJSON()).toContain('alpha'));
  expect(live.text.toJSON()).toContain('Bb');
  await waitFor(() => expect(live.container.textContent).toContain('Bb'));
  expect(live.container.textContent).toContain('alpha');
});

/** Clicks into the table cell showing `a` and types `lpha` at its end, staying in the cell. */
async function typeInCell(live: Live) {
  const cell = await waitFor(() => {
    const found = [...live.container.querySelectorAll<HTMLElement>('td')].find((td) => td.textContent === 'a');
    if (!found) throw new Error('no cell');
    return found;
  });
  act(() => {
    fireEvent.click(cell);
  });
  const editable = await waitFor(() => {
    const found = cell.querySelector<HTMLElement>('[contenteditable="true"]');
    if (!found) throw new Error('cell editor not mounted');
    return found;
  });
  const cellEditor = getNearestEditorFromDOMNode(editable);
  if (!cellEditor) throw new Error('no cell editor');
  act(() => {
    editable.focus();
    cellEditor.update(() => $getRoot().selectEnd().insertText('lpha'), { discrete: true });
  });
  return { cell, editable };
}

test('text typed in a table cell is in the shared text before the cell is left, and the cell stays active', async () => {
  const live = openLive(TABLE);
  const { cell, editable } = await typeInCell(live);
  expect(live.text.toJSON()).toContain('| alpha');
  expect(document.activeElement).toBe(editable);
  expect(cell.dataset.active).toBe('true');
});

test('leaving the page with a table cell still focused keeps its text, written before anything of the leave runs', async () => {
  const live = openLive(TABLE);
  await typeInCell(live);
  // A page unload can end before what its teardown or pagehide writes leaves the editor's frame: it must be out already.
  expect(live.text.toJSON()).toContain('| alpha');
  live.unmount();
  expect(live.text.toJSON()).toContain('| alpha');
});

/** Opens `body` with a handle on the editor's realm, to switch views and type in the Source view as CodeMirror does. */
async function openWithRealm(body: string): Promise<{ live: Live; realm: Realm }> {
  let realm: Realm | undefined;
  const live = openLive(
    body,
    realmPlugin({
      init: (r) => {
        realm = r;
      },
    })(),
  );
  await waitFor(() => expect(live.container.textContent).toContain(body.trim()));
  if (!realm) throw new Error('no realm');
  return { live, realm };
}

/**
 * Runs `step` with the clock held, then moves it past the pause after the last key: whatever of the Source view `step`
 * left to be written is written by then. For a test that expects no write; one that expects a write waits for its text.
 * A `waitFor` in `step` would wait on the held clock.
 */
async function pastSourcePause(step: () => void | Promise<void>) {
  jest.useFakeTimers();
  try {
    await step();
    act(() => void jest.advanceTimersByTime(1000));
  } finally {
    jest.useRealTimers();
  }
}

test('text typed in the Source view is in the shared text once typing pauses', async () => {
  const { live, realm } = await openWithRealm('Hello\n');
  act(() => {
    realm.pub(viewMode$, 'source');
    realm.pub(markdownSourceEditorValue$, 'Hello there');
  });
  await waitFor(() => expect(live.text.toJSON()).toBe('Hello there\n'));
});

test('typing in the Source view of a large page reads the page once typing pauses, not on every key', async () => {
  const { live, realm } = await openWithRealm('Hello\n');
  // About 300 KB: reading it as MDX takes about 200 ms, so thirty keys each read would take seconds.
  const page = `Hello\n\n${'A paragraph of a large page, with enough words in it to count.\n\n'.repeat(4700)}`;
  act(() => realm.pub(viewMode$, 'source'));
  const reads = spyOn(mdx, 'parseMdx');
  try {
    act(() => {
      for (let typed = 1; typed <= 30; typed++) realm.pub(markdownSourceEditorValue$, `${page}${'x'.repeat(typed)}`);
    });
    expect(reads).toHaveBeenCalledTimes(0);
    expect(live.writes()).toBe(0);
    await waitFor(() => expect(live.writes()).toBe(1));
    // The same count sees the read once typing paused, so none during the keys is none.
    expect(reads.mock.calls.length).toBeGreaterThan(0);
  } finally {
    reads.mockRestore();
  }
  expect(live.text.toJSON()).toBe(`${page}${'x'.repeat(30)}\n`);
});

test('a teammate edit made while in the Source view shows there at once and in rich text once back, with both edits kept', async () => {
  const { live, realm } = await openWithRealm('Hello\n');
  act(() => {
    realm.pub(viewMode$, 'source');
    realm.pub(markdownSourceEditorValue$, 'Hello there');
  });
  await waitFor(() => expect(live.text.toJSON()).toBe('Hello there\n'));
  live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
  await frames();
  // The Source view takes it as it comes, so what the user types there next is diffed against it.
  expect(realm.getValue(markdownSourceEditorValue$)).toBe('Intro\n\nHello there');
  expect(live.text.toJSON()).toBe('Intro\n\nHello there\n');
  act(() => realm.pub(viewMode$, 'rich-text'));
  await frames();
  await waitFor(() => expect(live.container.textContent).toContain('Intro'));
  expect(live.container.textContent).toContain('Hello there');
  expect(live.text.toJSON()).toBe('Intro\n\nHello there\n');
});

test("a teammate's change shows in the open Source view, in the same view, so a connected editor never goes stale there", async () => {
  const live = openLive(TITLED, diffSourcePlugin({ viewMode: 'source' }));
  const source = await waitFor(() => {
    const found = live.container.querySelector<HTMLElement>('.cm-content');
    if (!found?.textContent?.includes('title="Note"')) throw new Error('Source view not shown');
    return found;
  });
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Note"') + 'Note'.length, 's'));
  await frames();
  expect(live.text.toJSON()).toContain('title="Notes"');
  // Nothing of this user's waits to be written. A rebuilt view would lose its caret and history, so it is the same one.
  await waitFor(() => expect(source.textContent).toContain('title="Notes"'));
  expect(source.isConnected).toBe(true);
});

test("a component deleted in the open Source view takes with it a teammate's key typed into it while the view was open", async () => {
  let realm: Realm | undefined;
  const live = openLive(
    TITLED,
    realmPlugin({
      init: (r) => {
        realm = r;
      },
    })(),
  );
  await waitFor(() => expect(live.container.textContent).toContain('Other'));
  if (!realm) throw new Error('no realm');
  const view = realm;
  act(() => view.pub(viewMode$, 'source'));
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Note"') + 'Note'.length, 's'));
  await frames();
  // The view still shows "Note": the user deletes the component it shows, with the key the teammate typed in it.
  act(() => view.pub(markdownSourceEditorValue$, 'Other\n'));
  await waitFor(() => expect(live.text.toJSON()).toBe('Other\n'));
});

/** The open Source view's CodeMirror, once its text has `shown`, and its content element. */
async function sourceView(live: Live, shown: string): Promise<{ view: EditorView; content: HTMLElement }> {
  return waitFor(() => {
    const content = live.container.querySelector<HTMLElement>('.mdxeditor-source-editor .cm-content');
    const view = content && EditorView.findFromDOM(content);
    if (!content || !view?.state.doc.toString().includes(shown)) throw new Error(`Source view not showing ${shown}`);
    return { view, content };
  });
}

for (const [where, at, typed, selected] of [
  ['before', 'title="Note', 's', 'ell'],
  ['inside', '\n\nHe', 'X', 'eXll'],
  ['after', 'Other', '!', 'ell'],
] as const) {
  test(`a teammate's change ${where} the selection in the open Source view leaves it on the same text, in the same view`, async () => {
    const live = openLive(TITLED, diffSourcePlugin({ viewMode: 'source' }));
    const { view, content } = await sourceView(live, 'Hello');
    const hello = view.state.doc.toString().indexOf('Hello');
    act(() => view.dispatch({ selection: { anchor: hello + 1, head: hello + 4 } }));
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf(at) + at.length, typed));
    await frames();
    await waitFor(() => expect(view.state.doc.toString()).toContain(`${at}${typed}`));
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe(selected);
    expect(content.isConnected).toBe(true);
  });
}

test("a teammate's insert exactly at the caret in the open Source view leaves the caret where it was, before their text", async () => {
  const live = openLive(TITLED, diffSourcePlugin({ viewMode: 'source' }));
  const { view, content } = await sourceView(live, 'Hello');
  act(() => view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('Hello') + 'He'.length } }));
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello') + 'He'.length, 'X'));
  await frames();
  await waitFor(() => expect(view.state.doc.toString()).toContain('HeXllo'));
  const { head, empty } = view.state.selection.main;
  expect(empty).toBe(true);
  expect(view.state.sliceDoc(head - 'He'.length, head + 1)).toBe('HeX');
  expect(content.isConnected).toBe(true);
});

/** A page of about 50 KB, every paragraph starting with `word`. */
const largePage = (word: string) =>
  Array.from({ length: 1400 }, (_, i) => `${word} ${i} with some words in it.`).join('\n\n');

test("a teammate's replace of a large page shows in the open Source view as one change, keeping the caret after it", async () => {
  // The changed stretches of each teammate change the view took.
  const taken: number[] = [];
  const live = openLive(
    `${largePage('Paragraph')}\n\nOther\n`,
    diffSourcePlugin({
      viewMode: 'source',
      codeMirrorExtensions: [
        EditorView.updateListener.of((update) => {
          if (!update.docChanged || update.transactions.every((t) => !t.annotation(Transaction.remote))) return;
          let ranges = 0;
          update.changes.iterChangedRanges(() => ranges++);
          taken.push(ranges);
        }),
      ],
    }),
  );
  const { view, content } = await sourceView(live, 'Other');
  expect(view.state.doc.length).toBeGreaterThan(50_000);
  act(() => view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('Other') + 'Ot'.length } }));
  live.teammate((shared) => {
    shared.delete(0, shared.toJSON().indexOf('\n\nOther'));
    shared.insert(0, largePage('Line'));
  });
  await frames();
  await waitFor(() => expect(view.state.doc.toString()).toBe(`${largePage('Line')}\n\nOther`));
  // Diffed character by character, a page this size takes minutes and comes as hundreds of stretches.
  expect(taken).toEqual([1]);
  const { head } = view.state.selection.main;
  expect(view.state.sliceDoc(head - 'Ot'.length, head)).toBe('Ot');
  expect(content.isConnected).toBe(true);
});

test("a teammate's two changes far apart on a large page leave the caret between them on the same text", async () => {
  const live = openLive(`${largePage('Paragraph')}\n`, diffSourcePlugin({ viewMode: 'source' }));
  const { view } = await sourceView(live, 'Paragraph 1399');
  act(() =>
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('Paragraph 700 ') + 'Para'.length } }),
  );
  live.teammate((shared) => {
    shared.insert(shared.toJSON().indexOf('Paragraph 1300 '), 'New ');
    shared.insert(shared.toJSON().indexOf('Paragraph 10 '), 'New ');
  });
  await frames();
  await waitFor(() => expect(view.state.doc.toString()).toContain('New Paragraph 10 '));
  const { head } = view.state.selection.main;
  expect(view.state.sliceDoc(head - 'Para'.length, head + 'graph 700'.length)).toBe('Paragraph 700');
});

test("a teammate's change during an input-method composition in the open Source view shows once it ends, with the composed text", async () => {
  const live = openLive('Hello\n', diffSourcePlugin({ viewMode: 'source' }));
  const { view } = await sourceView(live, 'Hello');
  // happy-dom has no input method: the view reports a composition with a change in it, as CodeMirror tracks one.
  let composing = true;
  Object.defineProperty(view, 'composing', { configurable: true, get: () => composing });
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: 'に' }, userEvent: 'input.type.compose' }));
  live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
  await frames();
  // Changing the view's text now would end the composition.
  expect(view.state.doc.toString()).toBe('Helloに');
  composing = false;
  act(() => {
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend'));
  });
  await frames();
  expect(view.state.doc.toString()).toBe('Intro\n\nHelloに');
  await waitFor(() => expect(live.text.toJSON()).toBe('Intro\n\nHelloに\n'));
});

test("undo in the open Source view takes back this user's keys, never a teammate's change shown there", async () => {
  const live = openLive('Hello\n', diffSourcePlugin({ viewMode: 'source' }));
  const { view } = await sourceView(live, 'Hello');
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: 'XY' }, userEvent: 'input.type' }));
  live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
  await frames();
  await waitFor(() => expect(live.text.toJSON()).toBe('Intro\n\nHelloXY\n'));
  // The view's own undo key, as the user presses it.
  act(() => {
    expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }), 'editor')).toBe(true);
  });
  await waitFor(() => expect(live.text.toJSON()).toBe('Intro\n\nHello\n'));
  expect(view.state.doc.toString()).toBe('Intro\n\nHello');
});

test("a teammate's change shows in the open Diff view's editable side, in the same view", async () => {
  const live = openLive(TITLED, diffSourcePlugin({ viewMode: 'diff' }));
  const content = await waitFor(() => {
    const found = live.container.querySelector<HTMLElement>('.cm-merge-b .cm-content');
    if (!found?.textContent?.includes('title="Note"')) throw new Error('Diff view not shown');
    return found;
  });
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Note"') + 'Note'.length, 's'));
  await frames();
  await waitFor(() => expect(content.textContent).toContain('title="Notes"'));
  expect(content.isConnected).toBe(true);
});

/** Opens `body` in rich text with the Source and Diff views on hand and a handle on the editor's realm. */
async function openWithSourceRealm(body: string): Promise<{ live: Live; realm: Realm }> {
  let realm: Realm | undefined;
  const views = diffSourcePlugin({ viewMode: 'rich-text' });
  const live = openLive(body, {
    ...views,
    init: (r, ...rest) => {
      realm = r;
      views.init?.(r, ...rest);
    },
  });
  await waitFor(() => expect(live.container.textContent).toContain('Hello'));
  if (!realm) throw new Error('no realm');
  return { live, realm };
}

for (const [mode, editable] of [
  ['source', '.mdxeditor-source-editor .cm-content'],
  ['diff', '.cm-merge-b .cm-content'],
] as const) {
  /** The open view's editable CodeMirror, once its text has `shown`. */
  const shownIn = (live: Live, shown: string) =>
    waitFor(() => {
      const content = live.container.querySelector<HTMLElement>(editable);
      const view = content && EditorView.findFromDOM(content);
      if (!view?.state.doc.toString().includes(shown)) throw new Error(`${mode} view not showing ${shown}`);
      return view;
    });

  test(`a side-panel prop typed while the ${mode} view shows a teammate's change keeps it, and the text typed there`, async () => {
    const { live, realm } = await openWithSourceRealm(BODY);
    await typeInBody(live);
    act(() => realm.pub(viewMode$, mode));
    await shownIn(live, 'Hello');
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    const typedIn = await shownIn(live, 'Intro');
    const title = await waitFor(() => live.getByLabelText('title'));
    await pastSourcePause(async () => {
      // Typed there and not written yet when the panel's key rebuilds the view.
      act(() =>
        typedIn.dispatch({ changes: { from: typedIn.state.doc.length, insert: 'Y' }, userEvent: 'input.type' }),
      );
      act(() => {
        title.focus();
        fireEvent.change(title, { target: { value: 'Tip' } });
      });
      await frames();
      act(() => title.blur());
    });
    expect(live.text.toJSON()).toBe('Intro\n\n<Callout title="Tip">\n\nHello!\n\n</Callout>\n\nOtherY\n');
    // The view shows the page, so a key typed there next keeps all of it.
    const view = await shownIn(live, 'title="Tip"');
    expect(view.state.doc.toString()).toBe('Intro\n\n<Callout title="Tip">\n\nHello!\n\n</Callout>\n\nOtherY');
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: 'Z' }, userEvent: 'input.type' }));
    await waitFor(() =>
      expect(live.text.toJSON()).toBe('Intro\n\n<Callout title="Tip">\n\nHello!\n\n</Callout>\n\nOtherYZ\n'),
    );
  });
}

test('a side-panel prop typed in a component a teammate removed in the open Source view is held, not written', async () => {
  const { live, realm } = await openWithSourceRealm(BODY);
  await typeInBody(live);
  act(() => realm.pub(viewMode$, 'source'));
  await sourceView(live, 'Hello');
  live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('Other')));
  await frames();
  await waitFor(() => expect(realm.getValue(markdownSourceEditorValue$)).toBe('Other'));
  const title = await waitFor(() => live.getByLabelText('title'));
  await pastSourcePause(async () => {
    act(() => {
      title.focus();
      fireEvent.change(title, { target: { value: 'Tip' } });
    });
    await frames();
    act(() => title.blur());
  });
  expect(live.text.toJSON()).toBe('Other\n');
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Not saved'));
  expect(live.getByRole('alert').textContent).toContain('title="Tip"');
});

test('a side-panel prop typed after text written from the Source view keeps that text', async () => {
  const { live, realm } = await openWithSourceRealm(BODY);
  await typeInBody(live);
  act(() => realm.pub(viewMode$, 'source'));
  const { view } = await sourceView(live, 'Hello');
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: 'Y' }, userEvent: 'input.type' }));
  await waitFor(() => expect(live.text.toJSON()).toBe('<Callout>\n\nHello!\n\n</Callout>\n\nOtherY\n'));
  const title = await waitFor(() => live.getByLabelText('title'));
  await pastSourcePause(() => {
    act(() => {
      title.focus();
      fireEvent.change(title, { target: { value: 'Tip' } });
    });
    act(() => title.blur());
  });
  expect(live.text.toJSON()).toBe('<Callout title="Tip">\n\nHello!\n\n</Callout>\n\nOtherY\n');
});

test("back in rich text after the Source view showed a teammate's change, a side-panel prop typed keeps it", async () => {
  const { live, realm } = await openWithSourceRealm(BODY);
  await typeInBody(live);
  act(() => realm.pub(viewMode$, 'source'));
  await sourceView(live, 'Hello');
  live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
  await frames();
  await sourceView(live, 'Intro');
  act(() => realm.pub(viewMode$, 'rich-text'));
  await waitFor(() => expect(live.container.textContent).toContain('Intro'));
  const { body } = await bodyWith(live.container, 'Hello!');
  act(() => {
    fireEvent.mouseDown(body);
  });
  const title = await waitFor(() => live.getByLabelText('title'));
  act(() => {
    title.focus();
    fireEvent.change(title, { target: { value: 'Tip' } });
  });
  await frames();
  expect(live.text.toJSON()).toBe('Intro\n\n<Callout title="Tip">\n\nHello!\n\n</Callout>\n\nOther\n');
});

/** Shows a teammate's `insert` in the Source view, then switches back to rich text and runs `edit` in the same task. */
async function editAsTheSwitchBackLands(edit: () => void, insert = 'Intro\n\n'): Promise<Live> {
  const { live, realm } = await openWithSourceRealm(BODY);
  await typeInBody(live);
  act(() => realm.pub(viewMode$, 'source'));
  await sourceView(live, 'Hello');
  await pastSourcePause(async () => {
    live.teammate((shared) => shared.insert(0, insert));
    await frames();
  });
  const editor = realm.getValue(rootEditor$);
  if (!editor) throw new Error('no editor');
  await pastSourcePause(() =>
    act(() => {
      realm.pub(viewMode$, 'rich-text');
      // A rich-text edit in the same task as the switch, as a side-panel field committing on it would make.
      editor.update(edit, { discrete: true });
    }),
  );
  await frames();
  return live;
}

test("a rich-text edit made as the switch back from the Source view lands is written, with a teammate's change shown there", async () => {
  const live = await editAsTheSwitchBackLands(() =>
    $getRoot().append($createParagraphNode().append($createTextNode('New'))),
  );
  expect(live.text.toJSON()).toBe('Intro\n\n<Callout>\n\nHello!\n\n</Callout>\n\nOther\n\nNew\n');
  await waitFor(() => expect(live.container.textContent).toContain('Intro'));
  expect(live.container.textContent).toContain('New');
});

test("a rich-text edit made as the switch back lands is written alone, with a teammate's change the editor writes in its own form", async () => {
  // The editor writes `__b__` as `**b**`: it imports the Source text again on the switch, and the edit goes into that.
  const live = await editAsTheSwitchBackLands(
    () => $getRoot().append($createParagraphNode().append($createTextNode('New'))),
    'Intro __b__\n\n',
  );
  expect(live.text.toJSON()).toBe('Intro __b__\n\n<Callout>\n\nHello!\n\n</Callout>\n\nOther\n\nNew\n');
  // Once that import has landed, a teammate's change shows and nothing of it is written back.
  await pastSourcePause(async () => {
    live.teammate((shared) => shared.insert(shared.length, '\nTail\n'));
    await frames();
  });
  await waitFor(() => expect(live.container.textContent).toContain('Tail'));
  expect(live.text.toJSON()).toBe('Intro __b__\n\n<Callout>\n\nHello!\n\n</Callout>\n\nOther\n\nNew\n\nTail\n');
});

test("a rich-text edit made as the switch back lands, in the text a teammate's change put in the Source view, is written once", async () => {
  const live = await editAsTheSwitchBackLands(() => $getRoot().selectStart().insertText('Now '));
  expect(live.text.toJSON()).toBe('Now Intro\n\n<Callout>\n\nHello!\n\n</Callout>\n\nOther\n');
});

test("text typed in the Source view and not written yet keeps its place when a teammate's change to its line shows there", async () => {
  const { live, realm } = await openWithRealm('Hello\n');
  act(() => {
    realm.pub(viewMode$, 'source');
    // Does not parse yet, so it waits unwritten.
    realm.pub(markdownSourceEditorValue$, 'Hello <Cal');
  });
  live.teammate((shared) => shared.insert(0, 'Oh '));
  await frames();
  expect(realm.getValue(markdownSourceEditorValue$)).toBe('Oh Hello <Cal');
  expect(live.text.toJSON()).toBe('Oh Hello\n');
  act(() => realm.pub(markdownSourceEditorValue$, 'Oh Hello there'));
  await waitFor(() => expect(live.text.toJSON()).toBe('Oh Hello there\n'));
});

test('text typed in the Source view that does not parse yet is written once it parses, so no teammate gets a page their editor cannot read', async () => {
  const { live, realm } = await openWithRealm('Hello\n');
  act(() => realm.pub(viewMode$, 'source'));
  await pastSourcePause(() => act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Cal')));
  expect(live.text.toJSON()).toBe('Hello\n');
  await pastSourcePause(() => act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callout>')));
  expect(live.text.toJSON()).toBe('Hello\n');
  act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callout />'));
  await waitFor(() => expect(live.text.toJSON()).toBe('Hello\n\n<Callout />\n'));
});

/** The tab is hidden (switched away from, the window minimised), as the browser says it. */
function hideTab() {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
  try {
    document.dispatchEvent(new Event('visibilitychange'));
  } finally {
    Reflect.deleteProperty(document, 'visibilityState');
  }
}

for (const { leave, how } of [
  { leave: 'the switch back to rich text', how: (_live: Live, realm: Realm) => realm.pub(viewMode$, 'rich-text') },
  { leave: 'closing the editor', how: (live: Live) => live.unmount() },
  { leave: 'leaving the page', how: () => window.dispatchEvent(new Event('pagehide')) },
  { leave: 'hiding the tab', how: hideTab },
]) {
  test(`text typed in the Source view that does not parse is written on ${leave}`, async () => {
    const { live, realm } = await openWithRealm('Hello\n');
    act(() => {
      realm.pub(viewMode$, 'source');
      realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Cal');
    });
    act(() => how(live, realm));
    expect(live.text.toJSON()).toBe('Hello\n\n<Cal\n');
  });

  test(`text typed in the Source view that parses is written on ${leave}, without waiting for a pause`, async () => {
    const { live, realm } = await openWithRealm('Hello\n');
    act(() => {
      realm.pub(viewMode$, 'source');
      realm.pub(markdownSourceEditorValue$, 'Hello there');
    });
    act(() => how(live, realm));
    expect(live.text.toJSON()).toBe('Hello there\n');
  });
}

test('switching back to rich text with text that does not parse keeps it, and the Source view stays open to fix it', async () => {
  const { live, realm } = await openWithRealm('Hello\n');
  act(() => {
    realm.pub(viewMode$, 'source');
    realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Cal');
  });
  act(() => realm.pub(viewMode$, 'rich-text'));
  await frames();
  expect(live.text.toJSON()).toBe('Hello\n\n<Cal\n');
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('needs fixing'));
  expect(realm.getValue(viewMode$)).toBe('source');
  expect(realm.getValue(readOnly$)).toBe(false);
});

test('a teammate text the editor cannot read opens the Source view, editable, so anyone can fix it there', async () => {
  const { live, realm } = await openWithRealm('Hello\n');
  live.teammate((shared) => shared.insert(shared.length, '\n<Cal'));
  await frames();
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('needs fixing'));
  expect(realm.getValue(viewMode$)).toBe('source');
  expect(realm.getValue(readOnly$)).toBe(false);
  act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callout />'));
  await waitFor(() => expect(live.text.toJSON()).toBe('Hello\n\n<Callout />'));
  act(() => realm.pub(viewMode$, 'rich-text'));
  await frames();
  await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
  const root = live.container.querySelector<HTMLElement>('[contenteditable]');
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no editor');
  act(() => editor.update(() => $getRoot().getFirstChildOrThrow().selectEnd().insertText('!'), { discrete: true }));
  await waitFor(() => expect(live.text.toJSON()).toContain('Hello!'));
});

test('an editor opened on a text it cannot read opens in the Source view, editable', async () => {
  const live = openLive('Hello\n\n<Cal\n', diffSourcePlugin());
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('needs fixing'));
  const source = await waitFor(() => {
    const found = live.container.querySelector<HTMLElement>('.cm-content');
    if (!found) throw new Error('Source view not shown');
    return found;
  });
  expect(source.textContent).toContain('<Cal');
  expect(source.getAttribute('contenteditable')).toBe('true');
});

test('an editor held from its open on a text it cannot read opens the Source view read-only', async () => {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, 'Hello\n\n<Cal\n');
  const plugin = markdownLivePlugin({
    text,
    undoScope: [text],
    onSelectionBlock: () => {},
    held: { notice: () => 'Held', content: () => text.toJSON(), subscribe: () => () => {} },
  });
  const { container } = render(<LiveEditor text={text} plugin={plugin} extra={diffSourcePlugin()} />);
  await waitFor(() => {
    const source = container.querySelector<HTMLElement>('.cm-content');
    if (!source) throw new Error('Source view not shown');
    expect(source.textContent).toContain('<Cal');
    expect(source.getAttribute('aria-readonly')).toBe('true');
  });
});

/** Opens `body`, which the editor cannot read, in the Source view with its "needs fixing" alert. */
async function openToFix(body: string): Promise<{ live: Live; realm: Realm }> {
  let realm: Realm | undefined;
  const live = openLive(
    body,
    realmPlugin({
      init: (r) => {
        realm = r;
      },
    })(),
  );
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('needs fixing'));
  if (!realm) throw new Error('no realm');
  return { live, realm };
}

test('fixing in the Source view with nothing typed yet, a teammate fix shows there, and a fix of the same spot replaces it cleanly', async () => {
  const { live, realm } = await openToFix('Hello\n\n<Cal\n');
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('<Cal') + 4, 'lout />'));
  await frames();
  await waitFor(() => expect(realm.getValue(markdown$)).toContain('<Callout />'));
  await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
  act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callout title="a" />'));
  await waitFor(() => expect(live.text.toJSON()).toBe('Hello\n\n<Callout title="a" />\n'));
});

test('fixed from the Source view and shown by a teammate change, an edit in the rich-text editor is written against the page', async () => {
  const { live, realm } = await openToFix('Hello\n\n<Cal\n');
  act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callout />'));
  await waitFor(() => expect(live.text.toJSON()).toBe('Hello\n\n<Callout />\n'));
  live.teammate((shared) => shared.insert(shared.length, '\nMore\n'));
  await frames();
  await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
  expect(live.text.toJSON()).toBe('Hello\n\n<Callout />\n\nMore\n');
  // An edit the rich-text editor makes while the Source view stays open, as a side-panel field's.
  const editor = realm.getValue(rootEditor$);
  if (!editor) throw new Error('no editor');
  await pastSourcePause(() =>
    act(() =>
      editor.update(() => $getRoot().append($createParagraphNode().append($createTextNode('New'))), { discrete: true }),
    ),
  );
  expect(live.text.toJSON()).toBe('Hello\n\n<Callout />\n\nMore\n\nNew\n');
});

test('fixing in the Source view with text not written yet, a teammate change is said, the stale fix is never merged into it, and it stays held to copy until copied', async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (value: string) => void copied.push(value) },
  });
  try {
    const { live, realm } = await openToFix('Hello\n\n<Cal\n');
    act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callo'));
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('<Cal') + 4, 'lout />'));
    await frames();
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('changed this page'));
    expect(hasHeldWork()).toBe(true);
    await pastSourcePause(() => act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callout title="a" />')));
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(live.text.toJSON()).toBe('Hello\n\n<Callout />\n');
    act(() => realm.pub(viewMode$, 'rich-text'));
    await frames();
    // The teammate's text shows; what this user typed is still held, to copy, and a leave still asks.
    await waitFor(() => expect(realm.getValue(markdown$)).toContain('<Callout />'));
    expect(live.text.toJSON()).toBe('Hello\n\n<Callout />\n');
    expect(live.getByRole('alert').textContent).toContain('changed this page');
    expect(hasHeldWork()).toBe(true);
    await act(async () => {
      fireEvent.click(live.getByRole('button', { name: 'Copy text' }));
    });
    expect(copied).toEqual(['Hello\n\n<Callout title="a" />']);
    await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
    expect(hasHeldWork()).toBe(false);
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

test('a stale fix held to copy is let go by dismissing it', async () => {
  const { live, realm } = await openToFix('Hello\n\n<Cal\n');
  act(() => realm.pub(markdownSourceEditorValue$, 'Hello\n\n<Callo'));
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('<Cal') + 4, 'lout />'));
  await frames();
  await waitFor(() => expect(live.getByRole('alert').textContent).toContain('changed this page'));
  expect(hasHeldWork()).toBe(true);
  act(() => {
    fireEvent.click(live.getByRole('button', { name: 'Dismiss' }));
  });
  expect(hasHeldWork()).toBe(false);
  expect(live.queryByText(/changed this page/)).toBeNull();
});

test('the editor counts as co-edited only while it is open', async () => {
  expect(isLiveEditing()).toBe(false);
  const live = openLive('Hello\n');
  await waitFor(() => expect(live.container.textContent).toContain('Hello'));
  expect(isLiveEditing()).toBe(true);
  live.unmount();
  expect(isLiveEditing()).toBe(false);
});

test('an editor a hold made read-only shows no teammate change, so nothing is typed into a held replica', async () => {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, 'Hello\n');
  let notice: string | null = null;
  const listeners = new Set<() => void>();
  const plugin = markdownLivePlugin({
    text,
    undoScope: [text],
    onSelectionBlock: () => {},
    held: {
      notice: () => notice,
      content: () => text.toJSON(),
      subscribe: (onChange) => {
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
        };
      },
    },
  });
  const { container } = render(<LiveEditor text={text} plugin={plugin} />);
  await waitFor(() => expect(container.textContent).toContain('Hello'));
  act(() => {
    notice = 'Held';
    for (const onChange of listeners) onChange();
  });
  const root = container.querySelector<HTMLElement>('[contenteditable]');
  await waitFor(() => expect(root?.getAttribute('contenteditable')).toBe('false'));
  act(() => text.insert(0, 'Intro\n\n'));
  await frames();
  expect(container.textContent).not.toContain('Intro');
  expect(root?.getAttribute('contenteditable')).toBe('false');
});

/**
 * The Callout as a site renders it: the preview comes from the render endpoint, its title is text the author edits in
 * place, and the markup carries the block's place in the page, so a teammate's insert above re-renders it.
 */
function renderedBySite({ inFlightFor }: { inFlightFor?: string } = {}) {
  setMdxComponents([
    { name: 'Callout', kind: 'flow', hasChildren: true, import: { from: 'site' }, props: CALLOUT_PROPS },
  ]);
  const answer = (_url: URL | RequestInfo, init?: RequestInit) => {
    if (typeof init?.body !== 'string') throw new Error('the render request has no JSON body');
    const request: { documentIndex: number; tree: { props: { title?: string }; bodyHtml?: string } } = JSON.parse(
      init.body,
    );
    // The render for this title never answers while the test runs.
    if (inFlightFor !== undefined && request.tree.props.title === inFlightFor) return new Promise<Response>(() => {});
    // A list body comes as its items, which the site's list component wraps; any other body goes into the slot.
    const body = request.tree.bodyHtml ? `<ol>${request.tree.bodyHtml}</ol>` : '<conloca-slot></conloca-slot>';
    return Promise.resolve(
      new Response(`<p>${request.tree.props.title ?? ''}</p><small>block ${request.documentIndex}</small>${body}`),
    );
  };
  // Bun's `typeof fetch` carries `preconnect`; the render never calls it.
  return spyOn(globalThis, 'fetch').mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
}

const TITLED = '<Callout title="Note">\n\nHello\n\n</Callout>\n\nOther\n';

test('shows the editable component fallback immediately without a render endpoint', async () => {
  const site = renderedBySite({ inFlightFor: 'Offline' });
  try {
    configureUI({ renderEndpoint: false });
    const live = openLive('<Callout title="Offline">\n\nHello\n\n</Callout>');
    const fallback = live.container.querySelector('.conloca-generic-block__fallback[data-mdx-block="Callout"]');
    expect(fallback?.textContent).toContain('Hello');
    expect(site).not.toHaveBeenCalled();
  } finally {
    site.mockRestore();
    configureUI({});
  }
});

/** The block's inline title field, once the block shows the render for its place `index` in the page. */
async function inlineTitle(live: { container: HTMLElement }, index: number): Promise<HTMLElement> {
  return waitFor(() => {
    const block = live.container.querySelector<HTMLElement>('.conloca-generic-block');
    const found = block?.querySelector<HTMLElement>('[data-conloca-prop="title"]');
    if (!found || !block?.textContent?.includes(`block ${index}`))
      throw new Error(`no inline title rendered at ${index}`);
    return found;
  });
}

test('a rendered component re-rendered by a teammate insert above keeps the body being typed in, with focus and caret', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    await inlineTitle(live, 1);
    const { body, nested } = await typeInBody(live);
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    await inlineTitle(live, 2);
    expect(body.isConnected).toBe(true);
    expect(document.activeElement).toBe(body);
    expect(caretOffset(nested)).toBe('Hello!'.length);
    expect(live.text.toJSON()).toContain('Hello!');
  } finally {
    site.mockRestore();
  }
});

test('a prop typed in place keeps its text and focus when a teammate insert above re-renders the component', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    act(() => {
      title.focus();
      title.textContent = 'Notes';
    });
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    await waitFor(() => expect(live.text.toJSON()).toContain('title="Notes"'));
    const field = await inlineTitle(live, 2);
    expect(field.textContent).toBe('Notes');
    expect(document.activeElement).toBe(field);
  } finally {
    site.mockRestore();
  }
});

test('a prop typed in place is written when a teammate edits the same component', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    act(() => {
      title.focus();
      title.textContent = 'Notes';
      fireEvent.input(title);
    });
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
    await frames();
    await waitFor(() => expect(live.text.toJSON()).toContain('title="Notes"'));
    expect(live.text.toJSON()).toContain('Hey Hello');
  } finally {
    site.mockRestore();
  }
});

test('a prop typed in place keeps its text while the render that shows it is still on its way', async () => {
  // A title no other test renders: the block's render cache lives as long as the module.
  const site = renderedBySite({ inFlightFor: 'Noted' });
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    act(() => {
      title.focus();
      title.textContent = 'Noted';
    });
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    const field = await inlineTitle(live, 2);
    expect(field.textContent).toBe('Noted');
    expect(live.text.toJSON()).toContain('title="Noted"');
  } finally {
    site.mockRestore();
  }
});

test('a list item typed in place is written when a teammate edits the same component', async () => {
  const site = renderedBySite();
  try {
    const live = openLive('<Callout title="Note">\n\n- one\n- two\n\n</Callout>\n\nOther\n');
    const item = await waitFor(() => {
      const found = [...live.container.querySelectorAll<HTMLElement>('li')].find((li) => li.textContent === 'one');
      if (!found) throw new Error('no editable list item');
      return found;
    });
    act(() => {
      item.focus();
      item.textContent = 'uno';
    });
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('two'), 'and '));
    await frames();
    await waitFor(() => expect(live.text.toJSON()).toContain('uno'));
    expect(live.text.toJSON()).toContain('and two');
  } finally {
    site.mockRestore();
  }
});

test('a list item typed in place is written when a teammate insert above re-renders the component, and never written again later', async () => {
  const site = renderedBySite();
  try {
    const live = openLive('<Callout title="Note">\n\n- one\n- two\n\n</Callout>\n\nOther\n');
    const item = (content: string) =>
      waitFor(() => {
        const found = [...live.container.querySelectorAll<HTMLElement>('li[data-conloca-listitem]')].find(
          (li) => li.textContent === content,
        );
        if (!found) throw new Error(`no editable list item ${content}`);
        return found;
      });
    const first = await item('one');
    act(() => {
      first.focus();
      first.textContent = 'uno';
    });
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    await waitFor(() => expect(live.text.toJSON()).toContain('uno'));
    const again = await item('uno');
    act(() => {
      again.focus();
      again.textContent = 'eins';
      again.blur();
    });
    await waitFor(() => expect(live.text.toJSON()).toContain('eins'));
    // Drafts are written when a teammate's change shows and when the editor closes: the first item's must be gone.
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Other'), 'Teammate '));
    await frames();
    live.unmount();
    expect(live.text.toJSON()).toContain('eins');
    expect(live.text.toJSON()).not.toContain('uno');
  } finally {
    site.mockRestore();
  }
});

test('a list item that leaves the page without a blur writes nothing afterwards', async () => {
  const site = renderedBySite();
  try {
    const live = openLive('<Callout title="Note">\n\n- one\n- two\n\n</Callout>\n\nOther\n');
    const first = await waitFor(() => {
      const found = [...live.container.querySelectorAll<HTMLElement>('li[data-conloca-listitem]')].find(
        (li) => li.textContent === 'one',
      );
      if (!found) throw new Error('no editable list item');
      return found;
    });
    act(() => {
      first.focus();
      first.textContent = 'uno';
      // Some browsers detach a focused element without a blur.
      first.remove();
    });
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Other'), 'Teammate '));
    await frames();
    live.unmount();
    expect(live.text.toJSON()).toContain('Teammate Other');
    expect(live.text.toJSON()).not.toContain('uno');
  } finally {
    site.mockRestore();
  }
});

/** Types `typed` into list item `li` as the browser does: the item's text changes and an input event follows. */
function typeInItem(li: HTMLElement, typed: string) {
  act(() => {
    li.focus();
    li.textContent = typed;
    fireEvent.input(li);
  });
}

test('a list item typed in place writes as it is typed, keeping its item, focus and text, so leaving the page keeps it', async () => {
  const site = renderedBySite();
  try {
    const live = openLive('<Callout title="Note">\n\n- one\n- two\n\n</Callout>\n\nOther\n');
    const item = await waitFor(() => {
      const found = [...live.container.querySelectorAll<HTMLElement>('li[data-conloca-listitem]')].find(
        (li) => li.textContent === 'one',
      );
      if (!found) throw new Error('no editable list item');
      return found;
    });
    for (const typed of ['on', 'o', 'uno']) {
      typeInItem(item, typed);
      expect(live.text.toJSON()).toContain(`* ${typed}\n\n* two`);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each key's render, if any, lands before the next key
      await frames();
      expect(item.isConnected).toBe(true);
      expect(document.activeElement).toBe(item);
      expect(item.textContent).toBe(typed);
    }
    // A reload with focus still in the item: nothing of the leave runs, so the text must be out already.
    live.unmount();
    expect(live.text.toJSON()).toContain('* uno\n\n* two');
  } finally {
    site.mockRestore();
  }
});

test('a list item typed in place keeps a teammate edit to another item, with the keys typed after it', async () => {
  const site = renderedBySite();
  try {
    const live = openLive('<Callout title="Note">\n\n- one\n- two\n\n</Callout>\n\nOther\n');
    const item = (content: string) =>
      waitFor(() => {
        const found = [...live.container.querySelectorAll<HTMLElement>('li[data-conloca-listitem]')].find(
          (li) => li.textContent === content,
        );
        if (!found) throw new Error(`no editable list item ${content}`);
        return found;
      });
    typeInItem(await item('one'), 'uno');
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('two') + 'two'.length, '!'));
    await frames();
    typeInItem(await item('uno'), 'unos');
    await frames();
    expect(live.text.toJSON()).toContain('* unos\n\n* two!');
  } finally {
    site.mockRestore();
  }
});

test('an object field typed in the side panel is kept when a teammate edits the same block', async () => {
  const live = openLive(BODY);
  await typeInBody(live);
  const note = await waitFor(() => {
    const found = document.querySelector<HTMLInputElement>('fieldset[aria-label="meta"] input');
    if (!found) throw new Error('no object field');
    return found;
  });
  act(() => {
    note.focus();
    fireEvent.change(note, { target: { value: 'kept' } });
  });
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  await waitFor(() => expect(live.text.toJSON()).toContain('kept'));
  expect(live.text.toJSON()).toContain('Hey Hello!');
});

/** The side panel's field for the selected Callout's `selector`, once the panel shows it. */
async function panelField(live: Live, selector: string): Promise<HTMLInputElement> {
  await typeInBody(live);
  return waitFor(() => {
    const found = document.querySelector<HTMLInputElement>(selector);
    if (!found) throw new Error(`no side-panel field ${selector}`);
    return found;
  });
}

// A page unload can end before what its teardown or pagehide writes leaves the editor's frame: it must be out already.
for (const { name, selector, keys, written } of [
  {
    name: 'text',
    selector: 'input[aria-label="title"]',
    keys: ['T', 'Ti', 'Tip'],
    written: (v: string) => `title="${v}"`,
  },
  { name: 'number', selector: 'input[aria-label="count"]', keys: ['7', '73'], written: (v: string) => `count={${v}}` },
  {
    name: 'object',
    selector: 'fieldset[aria-label="meta"] input',
    keys: ['ke', 'kep'],
    written: (v: string) => `"${v}"`,
  },
]) {
  test(`a side-panel ${name} field writes each key as it is typed, keeping its element and focus, so leaving the page with focus in it keeps the text`, async () => {
    const live = openLive(BODY);
    const field = await panelField(live, selector);
    act(() => field.focus());
    for (const typed of keys) {
      act(() => {
        fireEvent.change(field, { target: { value: typed } });
      });
      expect(live.text.toJSON()).toContain(written(typed));
      // oxlint-disable-next-line eslint/no-await-in-loop -- each key's write shows before the next key
      await frames();
      expect(document.querySelector(selector)).toBe(field);
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe(typed);
    }
    live.unmount();
    expect(live.text.toJSON()).toContain(written(keys.at(-1) ?? ''));
  });
}

test("a teammate's edit to the side-panel prop being typed merges with the typing, keeping the field's element, focus and caret", async () => {
  const live = openLive(TITLED);
  const field = await panelField(live, 'input[aria-label="title"]');
  act(() => {
    field.focus();
    fireEvent.change(field, { target: { value: 'NoXte' } });
    field.setSelectionRange(3, 3);
  });
  expect(live.text.toJSON()).toContain('title="NoXte"');
  // Made before the teammate saw the typing: the doc merges both into the title.
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Note'), 'My '), { concurrent: true });
  await frames();
  await waitFor(() => expect(field.value).toBe('My NoXte'));
  expect(live.text.toJSON()).toContain('title="My NoXte"');
  expect(document.querySelector('input[aria-label="title"]')).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(field.selectionStart).toBe('My NoX'.length);
  act(() => {
    fireEvent.change(field, { target: { value: 'My NoXYte' } });
  });
  expect(live.text.toJSON()).toContain('title="My NoXYte"');
});

test("a side-panel field typed on after a teammate edits its block's body writes each key to that block", async () => {
  const live = openLive(TITLED);
  const field = await panelField(live, 'input[aria-label="title"]');
  act(() => {
    field.focus();
    fireEvent.change(field, { target: { value: 'Notes' } });
  });
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
  await frames();
  await waitFor(() => expect(live.container.textContent).toContain('Hey Hello!'));
  act(() => {
    fireEvent.change(field, { target: { value: 'Notes!' } });
  });
  expect(live.text.toJSON()).toContain('<Callout title="Notes!">');
  expect(live.text.toJSON()).toContain('Hey Hello!');
  expect(document.activeElement).toBe(field);
});

test('Escape in a side-panel text field puts back, and writes, the value it had when focused', async () => {
  const live = openLive(TITLED);
  const field = await panelField(live, 'input[aria-label="title"]');
  act(() => {
    field.focus();
    fireEvent.change(field, { target: { value: 'Notes' } });
  });
  expect(live.text.toJSON()).toContain('title="Notes"');
  act(() => {
    fireEvent.keyDown(field, { key: 'Escape' });
  });
  await frames();
  expect(field.value).toBe('Note');
  expect(live.text.toJSON()).toContain('title="Note"');
});

/** Types `typed` into a prop edited in place as the browser does, the caret at `caret` (its end by default). */
function typeInPlace(field: HTMLElement, typed: string, caret = typed.length) {
  act(() => {
    field.focus();
    field.textContent = typed;
    document.getSelection()?.collapse(field.firstChild, caret);
    fireEvent.input(field);
  });
}

test('a prop typed in place writes each key as it is typed, keeping its field, focus and caret, so leaving the page keeps it', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    // Down to a value too short to find in a render, and back: the field must stay the one typed in.
    for (const typed of ['Not', 'No', 'Now']) {
      typeInPlace(title, typed, typed.length - 1);
      expect(live.text.toJSON()).toContain(`title="${typed}"`);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each key's render, if any, lands before the next key
      await frames();
      expect(title.isConnected).toBe(true);
      expect(document.activeElement).toBe(title);
      expect(title.textContent).toBe(typed);
      expect(document.getSelection()?.anchorOffset).toBe(typed.length - 1);
    }
    live.unmount();
    expect(live.text.toJSON()).toContain('title="Now"');
  } finally {
    site.mockRestore();
  }
});

test("a teammate's edit to the prop typed in place merges with the typing, keeping the field's element, focus and caret", async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'NoXte', 3);
    expect(live.text.toJSON()).toContain('title="NoXte"');
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Note'), 'My '), { concurrent: true });
    await frames();
    await waitFor(() => expect(title.textContent).toBe('My NoXte'));
    expect(live.text.toJSON()).toContain('title="My NoXte"');
    expect(title.isConnected).toBe(true);
    expect(document.activeElement).toBe(title);
    expect(document.getSelection()?.anchorOffset).toBe('My NoX'.length);
    typeInPlace(title, 'My NoXYte', 'My NoXY'.length);
    expect(live.text.toJSON()).toContain('title="My NoXYte"');
  } finally {
    site.mockRestore();
  }
});

test("a teammate's edit to the body of the component a prop is typed in place in keeps the field, its focus and caret, and shows once the field is left", async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'NoXte', 3);
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '), { concurrent: true });
    await frames();
    expect(live.text.toJSON()).toContain('title="NoXte"');
    expect(live.text.toJSON()).toContain('Hey Hello');
    expect(title.isConnected).toBe(true);
    expect(document.activeElement).toBe(title);
    expect(document.getSelection()?.anchorOffset).toBe(3);
    typeInPlace(title, 'NoXYte', 4);
    expect(live.text.toJSON()).toContain('<Callout title="NoXYte">\n\nHey Hello');
    act(() => title.blur());
    await frames();
    await waitFor(() => expect(live.container.textContent).toContain('Hey Hello'));
    expect(live.text.toJSON()).toContain('<Callout title="NoXYte">\n\nHey Hello');
  } finally {
    site.mockRestore();
  }
});

// The editor puts an empty paragraph after a last component, which writes no block of the text: it is no misalignment.
test("a prop typed in place in the last component is written after a teammate's edit to its body", async () => {
  const site = renderedBySite();
  try {
    const live = openLive('<Callout title="Note">\n\nHello\n\n</Callout>\n');
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'NoXte', 3);
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
    await frames();
    typeInPlace(title, 'NoXYte', 4);
    await frames();
    expect(live.text.toJSON()).toBe('<Callout title="NoXYte">\n\nHey Hello\n\n</Callout>\n');
    expect(live.queryByRole('alert')).toBeNull();
  } finally {
    site.mockRestore();
  }
});

// Keys written into a component a teammate removed would land in the doc as stray text where it was.
for (const { name, change, left } of [
  { name: 'deletes', change: (shared: Y.Text) => shared.delete(0, shared.toJSON().indexOf('Other')), left: 'Other\n' },
  {
    name: 'replaces',
    change: (shared: Y.Text) => {
      const end = shared.toJSON().indexOf('Other');
      shared.delete(0, end);
      shared.insert(0, 'Gone\n\n');
    },
    left: 'Gone\n\nOther\n',
  },
  {
    name: 'replaces with another of its kind',
    change: (shared: Y.Text) => {
      shared.delete(0, shared.toJSON().indexOf('Other'));
      shared.insert(0, '<Callout title="Tip">\n\nNew\n\n</Callout>\n\n');
    },
    left: '<Callout title="Tip">\n\nNew\n\n</Callout>\n\nOther\n',
  },
  // A whole-block rewrite (a source paste) that carries exactly the value typed so far is still another component.
  {
    name: 'replaces with one of its kind and the same value',
    change: (shared: Y.Text) => {
      shared.delete(0, shared.toJSON().indexOf('Other'));
      shared.insert(0, '<Callout title="Notes">\n\nNew\n\n</Callout>\n\n');
    },
    left: '<Callout title="Notes">\n\nNew\n\n</Callout>\n\nOther\n',
  },
]) {
  test(`a prop typed in place in a component a teammate ${name} writes no further key, and holds the text to copy`, async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (value: string) => void copied.push(value) },
    });
    const site = renderedBySite();
    try {
      const live = openLive(TITLED);
      const title = await inlineTitle(live, 1);
      typeInPlace(title, 'Notes');
      expect(live.text.toJSON()).toContain('title="Notes"');
      live.teammate(change);
      // A key typed before the change shows is not written into the gone component either.
      typeInPlace(title, 'Notes {');
      expect(live.text.toJSON()).toBe(left);
      await frames();
      typeInPlace(title, 'Notes {x<');
      await frames();
      expect(live.text.toJSON()).toBe(left);
      expect(title.isConnected).toBe(true);
      expect(document.activeElement).toBe(title);
      expect(title.textContent).toBe('Notes {x<');
      await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Not saved'));
      expect(live.getByRole('alert').textContent).toContain('Notes {x<');
      expect(hasHeldWork()).toBe(true);
      act(() => title.blur());
      await frames();
      await waitFor(() => expect(live.container.textContent).not.toContain('Hello'));
      expect(live.text.toJSON()).toBe(left);
      await act(async () => {
        fireEvent.click(live.getByRole('button', { name: 'Copy text' }));
      });
      expect(copied).toEqual(['Notes {x<']);
      await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
      expect(hasHeldWork()).toBe(false);
      live.unmount();
      expect(live.text.toJSON()).toBe(left);
    } finally {
      site.mockRestore();
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
}

// The review's probe: a one-line rewrite with the title typed so far. Its items are new, so it is not the one typed in.
test('a prop typed in place, after a teammate rewrites its component as one line with the same title, writes no key', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes');
    live.teammate((shared) => {
      shared.delete(0, shared.toJSON().indexOf('Other'));
      shared.insert(0, '<Callout title="Notes">New</Callout>\n\n');
    });
    const left = live.text.toJSON();
    expect(left).toBe('<Callout title="Notes">New</Callout>\n\nOther\n');
    typeInPlace(title, 'Notes!?');
    await frames();
    typeInPlace(title, 'Notes!?{<');
    await frames();
    expect(live.text.toJSON()).toBe(left);
    expect(title.textContent).toBe('Notes!?{<');
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Notes!?{<'));
    expect(hasHeldWork()).toBe(true);
    act(() => title.blur());
    await frames();
    expect(live.text.toJSON()).toBe(left);
  } finally {
    site.mockRestore();
  }
});

// Deleting the child typed in, or a sibling before it (which moves it): no key lands in the doc, in no child.
for (const deleted of ['Seconds', 'First']) {
  test(`a prop typed in place in a nested component, after a teammate deletes the child "${deleted}", writes no further key`, async () => {
    setMdxComponents([
      { name: 'Callout', kind: 'flow', hasChildren: true, import: { from: 'site' }, props: CALLOUT_PROPS },
    ]);
    type Tree = { props: { title?: string }; slotId: string; children?: Tree[] };
    // Each child renders its title and slot in a region of its own, so its title is editable in place.
    const site = spyOn(globalThis, 'fetch').mockImplementation(
      Object.assign(
        (_url: URL | RequestInfo, init?: RequestInit) => {
          if (typeof init?.body !== 'string') throw new Error('the render request has no JSON body');
          const { tree }: { tree: Tree } = JSON.parse(init.body);
          const kids = (tree.children ?? [])
            .map(
              (kid) =>
                `<div><p>${kid.props.title ?? ''}</p><conloca-slot data-slot-id="${kid.slotId}"></conloca-slot></div>`,
            )
            .join('');
          return Promise.resolve(new Response(`<section>${kids}</section>`));
        },
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const nested =
        '<Callout>\n\n<Callout title="First">\n\nOne\n\n</Callout>\n\n<Callout title="Second">\n\nTwo\n\n</Callout>\n\n</Callout>\n\nOther\n';
      const live = openLive(nested);
      const title = await waitFor(() => {
        const found = live.container.querySelector<HTMLElement>(
          '[data-conloca-child-path] [data-conloca-prop="title"]',
        );
        const second = [...live.container.querySelectorAll<HTMLElement>('[data-conloca-prop="title"]')].find(
          (el) => el.textContent === 'Second',
        );
        if (!found || !second) throw new Error('no inline child title');
        return second;
      });
      typeInPlace(title, 'Seconds');
      expect(live.text.toJSON()).toContain('title="Seconds"');
      live.teammate((shared) => {
        const doc = shared.toJSON();
        const from = doc.indexOf(`<Callout title="${deleted}">`);
        const end = doc.indexOf('</Callout>\n\n', from) + '</Callout>\n\n'.length;
        shared.delete(from, end - from);
      });
      const left = live.text.toJSON();
      expect(left).not.toContain(`title="${deleted}"`);
      typeInPlace(title, 'Seconds {x<');
      await frames();
      expect(live.text.toJSON()).toBe(left);
      expect(document.activeElement).toBe(title);
      await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Seconds {x<'));
      act(() => title.blur());
      await frames();
      expect(live.text.toJSON()).toBe(left);
      // The sibling left in place keeps its own title.
      expect(live.text.toJSON()).toContain(deleted === 'First' ? 'title="Seconds"' : 'title="First"');
    } finally {
      site.mockRestore();
    }
  });
}

test("keys typed in place in a component a teammate removes are held as typed while another component's title has focus", async () => {
  const site = renderedBySite();
  try {
    const live = openLive(
      '<Callout title="First">\n\nOne\n\n</Callout>\n\n<Callout title="Second">\n\nTwo\n\n</Callout>\n\nOther\n',
    );
    const titled = (value: string) =>
      waitFor(() => {
        const found = [...live.container.querySelectorAll<HTMLElement>('[data-conloca-prop="title"]')].find(
          (el) => el.textContent === value,
        );
        if (!found) throw new Error(`no inline title ${value}`);
        return found;
      });
    typeInPlace(await titled('First'), 'Firsts {x<');
    expect(live.text.toJSON()).toContain('title="Firsts {x<"');
    const second = await titled('Second');
    act(() => second.focus());
    live.teammate(
      (shared) => {
        const doc = shared.toJSON();
        const from = doc.indexOf('<Callout title="First">');
        const end = doc.indexOf('</Callout>\n\n', from) + '</Callout>\n\n'.length;
        shared.delete(from, end - from);
      },
      { concurrent: true },
    );
    await frames();
    expect(live.text.toJSON()).not.toContain('{x<');
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('s {x<'));
    expect(live.getByRole('alert').textContent).not.toContain('Second');
  } finally {
    site.mockRestore();
  }
});

test("keys typed in place in a child a teammate removes are held as typed while a sibling child's title has focus", async () => {
  setMdxComponents([
    { name: 'Callout', kind: 'flow', hasChildren: true, import: { from: 'site' }, props: CALLOUT_PROPS },
  ]);
  type Tree = { props: { title?: string }; slotId: string; children?: Tree[] };
  // Each child renders its title and slot in a region of its own, so its title is editable in place.
  const site = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (_url: URL | RequestInfo, init?: RequestInit) => {
        if (typeof init?.body !== 'string') throw new Error('the render request has no JSON body');
        const { tree }: { tree: Tree } = JSON.parse(init.body);
        const kids = (tree.children ?? [])
          .map(
            (kid) =>
              `<div><p>${kid.props.title ?? ''}</p><conloca-slot data-slot-id="${kid.slotId}"></conloca-slot></div>`,
          )
          .join('');
        return Promise.resolve(new Response(`<section>${kids}</section>`));
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    const live = openLive(
      '<Callout>\n\n<Callout title="First">\n\nOne\n\n</Callout>\n\n<Callout title="Second">\n\nTwo\n\n</Callout>\n\n</Callout>\n\nOther\n',
    );
    const titled = (value: string) =>
      waitFor(() => {
        const found = [...live.container.querySelectorAll<HTMLElement>('[data-conloca-prop="title"]')].find(
          (el) => el.textContent === value,
        );
        if (!found) throw new Error(`no inline title ${value}`);
        return found;
      });
    typeInPlace(await titled('First'), 'Firsts {x<');
    expect(live.text.toJSON()).toContain('title="Firsts {x<"');
    const second = await titled('Second');
    act(() => second.focus());
    live.teammate(
      (shared) => {
        const doc = shared.toJSON();
        const from = doc.indexOf('<Callout title="First">');
        const end = doc.indexOf('</Callout>\n\n', from) + '</Callout>\n\n'.length;
        shared.delete(from, end - from);
      },
      { concurrent: true },
    );
    await frames();
    expect(live.text.toJSON()).not.toContain('{x<');
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('s {x<'));
    expect(live.getByRole('alert').textContent).not.toContain('Second');
  } finally {
    site.mockRestore();
  }
});

test('a component a teammate removes while its title only has focus holds no text typed in another component', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(
      '<Callout title="First">\n\nOne\n\n</Callout>\n\n<Callout title="Second">\n\nTwo\n\n</Callout>\n\nOther\n',
    );
    const titled = (value: string) =>
      waitFor(() => {
        const found = [...live.container.querySelectorAll<HTMLElement>('[data-conloca-prop="title"]')].find(
          (el) => el.textContent === value,
        );
        if (!found) throw new Error(`no inline title ${value}`);
        return found;
      });
    typeInPlace(await titled('First'), 'Firsts');
    expect(live.text.toJSON()).toContain('title="Firsts"');
    const second = await titled('Second');
    act(() => second.focus());
    live.teammate((shared) => {
      const doc = shared.toJSON();
      const from = doc.indexOf('<Callout title="Second">');
      const end = doc.indexOf('</Callout>\n\n', from) + '</Callout>\n\n'.length;
      shared.delete(from, end - from);
    });
    await frames();
    expect(live.text.toJSON()).toContain('title="Firsts"');
    expect(live.queryByRole('alert')).toBeNull();
  } finally {
    site.mockRestore();
  }
});

test("keys typed in place in two children of a component a teammate removes are both held, the first child's not replaced", async () => {
  setMdxComponents([
    { name: 'Callout', kind: 'flow', hasChildren: true, import: { from: 'site' }, props: CALLOUT_PROPS },
  ]);
  type Tree = { props: { title?: string }; slotId: string; children?: Tree[] };
  // Each child renders its title and slot in a region of its own, so its title is editable in place.
  const site = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (_url: URL | RequestInfo, init?: RequestInit) => {
        if (typeof init?.body !== 'string') throw new Error('the render request has no JSON body');
        const { tree }: { tree: Tree } = JSON.parse(init.body);
        const kids = (tree.children ?? [])
          .map(
            (kid) =>
              `<div><p>${kid.props.title ?? ''}</p><conloca-slot data-slot-id="${kid.slotId}"></conloca-slot></div>`,
          )
          .join('');
        return Promise.resolve(new Response(`<section>${kids}</section>`));
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    const live = openLive(
      '<Callout>\n\n<Callout title="First">\n\nOne\n\n</Callout>\n\n<Callout title="Second">\n\nTwo\n\n</Callout>\n\n</Callout>\n\nOther\n',
    );
    const titled = (value: string) =>
      waitFor(() => {
        const found = [...live.container.querySelectorAll<HTMLElement>('[data-conloca-prop="title"]')].find(
          (el) => el.textContent === value,
        );
        if (!found) throw new Error(`no inline title ${value}`);
        return found;
      });
    const first = await titled('First');
    const second = await titled('Second');
    typeInPlace(first, 'Firsts {x<');
    // A teammate who never saw the typing removes the whole component: the keys typed in it are taken back.
    live.teammate((shared) => shared.delete(0, shared.toJSON().indexOf('Other')), { concurrent: true });
    await frames();
    expect(live.text.toJSON()).toBe('Other\n');
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Firsts {x<'));
    // The component is still shown while a field of it has focus: keys typed in its other child go too.
    act(() => second.focus());
    typeInPlace(second, 'Seconds {y<');
    await frames();
    expect(live.text.toJSON()).toBe('Other\n');
    const alert = live.getByRole('alert').textContent ?? '';
    expect(alert).toContain('Firsts {x<');
    expect(alert).toContain('Seconds {y<');
    // Copy text takes both and lets go of both: the field still focused is held again, alone.
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (value: string) => void copied.push(value) },
    });
    try {
      await act(async () => {
        fireEvent.click(live.getByRole('button', { name: 'Copy text' }));
      });
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
    expect(copied).toEqual(['Firsts {x<\nSeconds {y<']);
    typeInPlace(second, 'Seconds {y<!');
    await frames();
    expect(live.text.toJSON()).toBe('Other\n');
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Seconds {y<!'));
    expect(live.getByRole('alert').textContent).not.toContain('Firsts');
    // Dismissing lets go of what is held, once the field is left.
    act(() => second.blur());
    await frames();
    act(() => {
      fireEvent.click(live.getByRole('button', { name: 'Dismiss' }));
    });
    await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
  } finally {
    site.mockRestore();
  }
});

test("a teammate's edit elsewhere on the page shows while a prop is typed in place in a block whose body a teammate changed", async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes');
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Hello'), 'Hey '));
    await frames();
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Other'), 'An '));
    await frames();
    await waitFor(() => expect(live.container.textContent).toContain('An Other'));
    expect(title.isConnected).toBe(true);
    expect(document.activeElement).toBe(title);
    typeInPlace(title, 'Notes!');
    expect(live.text.toJSON()).toBe('<Callout title="Notes!">\n\nHey Hello\n\n</Callout>\n\nAn Other\n');
    act(() => title.blur());
    await frames();
    await waitFor(() => expect(live.container.textContent).toContain('Hey Hello'));
    expect(live.text.toJSON()).toBe('<Callout title="Notes!">\n\nHey Hello\n\n</Callout>\n\nAn Other\n');
  } finally {
    site.mockRestore();
  }
});

// An input method's text is not the value until it is picked; the Enter that picks it is the input method's own.
for (const { name, open, type } of [
  {
    name: 'a side-panel field',
    open: (live: Live) => panelField(live, 'input[aria-label="title"]'),
    type: (field: HTMLElement, typed: string) =>
      act(() => {
        fireEvent.change(field, { target: { value: typed } });
      }),
  },
  { name: 'a prop typed in place', open: (live: Live) => inlineTitle(live, 1), type: typeInPlace },
]) {
  test(`${name} typed with an input method is written once the composition ends, and Enter picking its text stays in the field`, async () => {
    const site = renderedBySite();
    try {
      const live = openLive(TITLED);
      const field = await open(live);
      act(() => {
        field.focus();
        fireEvent.compositionStart(field);
      });
      type(field, 'Noteに');
      expect(live.text.toJSON()).toContain('title="Note"');
      act(() => {
        fireEvent.keyDown(field, { key: 'Enter', isComposing: true, keyCode: 229 });
      });
      expect(document.activeElement).toBe(field);
      expect(live.text.toJSON()).toContain('title="Note"');
      // Escape closing the input method's candidates puts nothing back.
      act(() => {
        fireEvent.keyDown(field, { key: 'Escape', isComposing: true, keyCode: 229 });
      });
      expect(document.activeElement).toBe(field);
      expect(field instanceof HTMLInputElement ? field.value : field.textContent).toBe('Noteに');
      act(() => {
        fireEvent.compositionEnd(field);
      });
      expect(live.text.toJSON()).toContain('title="Noteに"');
      await frames();
      expect(document.activeElement).toBe(field);
    } finally {
      site.mockRestore();
    }
  });
}

test("a space typed at the end of a prop typed in place, not written yet, stays when a teammate's edit to the prop shows", async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    // What is written is trimmed: the doc has `Notes`, the field `Notes `.
    typeInPlace(title, 'Notes ');
    live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Note'), 'My '), { concurrent: true });
    await frames();
    await waitFor(() => expect(title.textContent).toBe('My Notes '));
    expect(document.getSelection()?.anchorOffset).toBe('My Notes '.length);
    typeInPlace(title, 'My Notes A');
    expect(live.text.toJSON()).toContain('title="My Notes A"');
  } finally {
    site.mockRestore();
  }
});

test('a prop typed in place keeps its field element, focus and caret when a teammate insert above would re-render the component', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes', 2);
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    await waitFor(() => expect(live.container.textContent).toContain('Intro'));
    await frames();
    expect(title.isConnected).toBe(true);
    expect(document.activeElement).toBe(title);
    expect(title.textContent).toBe('Notes');
    expect(document.getSelection()?.anchorOffset).toBe(2);
    expect(live.text.toJSON()).toContain('title="Notes"');
    // Leaving the field renders the component at its new place.
    act(() => title.blur());
    expect((await inlineTitle(live, 2)).textContent).toBe('Notes');
  } finally {
    site.mockRestore();
  }
});

test('a prop typed in place keeps its field when the window loses focus and a teammate insert above would re-render it', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes', 2);
    // The window losing focus: a blur that leaves the field the document's active element.
    act(() => {
      fireEvent.blur(title);
    });
    expect(document.activeElement).toBe(title);
    live.teammate((shared) => shared.insert(0, 'Intro\n\n'));
    await frames();
    await waitFor(() => expect(live.container.textContent).toContain('Intro'));
    await frames();
    expect(title.isConnected).toBe(true);
    expect(title.textContent).toBe('Notes');
    expect(live.text.toJSON()).toContain('title="Notes"');
  } finally {
    site.mockRestore();
  }
});

// The keys typed after a teammate's change write to the block as it is now, not as it was when the field was focused.
for (const { name, open, type } of [
  {
    name: 'a side-panel field',
    open: (live: Live) => panelField(live, 'input[aria-label="title"]'),
    type: (field: HTMLElement, typed: string) =>
      act(() => {
        field.focus();
        fireEvent.change(field, { target: { value: typed } });
      }),
  },
  { name: 'a prop typed in place', open: (live: Live) => inlineTitle(live, 1), type: typeInPlace },
]) {
  test(`${name} typed on after a teammate sets another prop of its block keeps that prop, with the field and focus`, async () => {
    const site = renderedBySite();
    try {
      const live = openLive(TITLED);
      const field = await open(live);
      type(field, 'Notes');
      live.teammate((shared) => shared.insert(shared.toJSON().indexOf('title='), 'count={3} '));
      await frames();
      type(field, 'Notes!');
      expect(live.text.toJSON()).toContain('<Callout count={3} title="Notes!">');
      expect(field.isConnected).toBe(true);
      expect(document.activeElement).toBe(field);
    } finally {
      site.mockRestore();
    }
  });
}

test('Escape in a prop typed in place puts back, and writes, the value it had when focused', async () => {
  const site = renderedBySite();
  try {
    const live = openLive(TITLED);
    const title = await inlineTitle(live, 1);
    typeInPlace(title, 'Notes');
    expect(live.text.toJSON()).toContain('title="Notes"');
    act(() => {
      fireEvent.keyDown(title, { key: 'Escape' });
    });
    await frames();
    expect(live.text.toJSON()).toContain('title="Note"');
    expect((await inlineTitle(live, 1)).textContent).toBe('Note');
  } finally {
    site.mockRestore();
  }
});

// Each key written as typed would otherwise be an undo step of its own once typing pauses past the merge window.
for (const { name, field } of [
  { name: 'a side-panel field', field: (live: Live) => panelField(live, 'input[aria-label="title"]') },
  {
    name: 'a prop typed in place',
    field: async (live: Live) => {
      const title = await inlineTitle(live, 1);
      await typeInBody(live);
      return title;
    },
  },
]) {
  test(`a visit to ${name} is one undo step however slowly it is typed, apart from the edit just before it`, async () => {
    const site = renderedBySite();
    // The clock stands still from the open, so the first key comes at once after the body edit; the next ones each
    // come a second apart.
    let now = Date.now();
    setSystemTime(now);
    try {
      const live = openLive(TITLED);
      const title = await field(live);
      expect(live.text.toJSON()).toContain('Hello!');
      const root = getNearestEditorFromDOMNode(live.container.querySelector('[contenteditable="true"]'));
      if (!root) throw new Error('no root editor');
      for (const typed of ['NoteX', 'NoteXY', 'NoteXYZ']) {
        if (title instanceof HTMLInputElement)
          act(() => {
            title.focus();
            fireEvent.change(title, { target: { value: typed } });
          });
        else typeInPlace(title, typed);
        now += 1000;
        setSystemTime(now);
      }
      expect(live.text.toJSON()).toContain('title="NoteXYZ"');
      act(() => {
        title.blur();
        root.dispatchCommand(UNDO_COMMAND, undefined);
      });
      expect(live.text.toJSON()).toContain('title="Note"');
      expect(live.text.toJSON()).toContain('Hello!');
      act(() => {
        root.dispatchCommand(UNDO_COMMAND, undefined);
      });
      expect(live.text.toJSON()).not.toContain('Hello!');
    } finally {
      setSystemTime();
      site.mockRestore();
    }
  });
}

test('a component selected inside a body a teammate rebuilds leaves the side panel instead of staying bound to nothing', async () => {
  const live = openLive('<Callout>\n\nOuter\n\n<Callout title="Inner">\n\nHello\n\n</Callout>\n\n</Callout>\n');
  const { body } = await bodyWith(live.container, 'Hello');
  act(() => {
    fireEvent.mouseDown(body);
  });
  await waitFor(() => expect(live.getByLabelText('title')).toHaveValue('Inner'));
  live.teammate((shared) => shared.insert(shared.toJSON().indexOf('Outer'), 'The '));
  await frames();
  await waitFor(() => expect(live.container.textContent).toContain('The Outer'));
  await waitFor(() => expect(live.queryByLabelText('title') === null).toBe(true));
});

test('unmounting the editor stops observing the shared text and releases its undo and hold subscriptions', async () => {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, 'Hello\n');
  const observe = spyOn(text, 'observe');
  const unobserve = spyOn(text, 'unobserve');
  const destroyUndo = spyOn(Y.UndoManager.prototype, 'destroy');
  // The notice watches the hold too; every subscription made is released.
  let subscribed = 0;
  let unsubscribed = 0;
  const plugin = livePlugin({
    text,
    undoScope: [text],
    onSelectionBlock: () => {},
    held: {
      notice: () => null,
      content: () => '',
      subscribe: () => {
        subscribed++;
        return () => {
          unsubscribed++;
        };
      },
    },
  });
  const { unmount } = render(<LiveEditor text={text} plugin={plugin} />);
  await waitFor(() => expect(observe).toHaveBeenCalledTimes(1));
  const [observer] = observe.mock.calls[0];
  const destroyedBefore = destroyUndo.mock.calls.length;

  unmount();

  expect(unobserve).toHaveBeenCalledWith(observer);
  expect(subscribed).toBeGreaterThan(0);
  expect(unsubscribed).toBe(subscribed);
  expect(destroyUndo.mock.calls.length).toBe(destroyedBefore + 1);
  destroyUndo.mockRestore();
});

test('a teammate edit that lands while the editor starts is shown', async () => {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, 'Hello\n');
  // Set up after the binding's plugin, before the editor mounts: the binding is not observing the text yet.
  const arrives = realmPlugin({ init: () => text.insert(0, 'Intro\n\n') })();
  const plugins = [livePlugin({ text, undoScope: [text], onSelectionBlock: () => {} }), arrives];
  const { container } = render(<MDXEditor markdown={text.toJSON()} plugins={plugins} />);
  await waitFor(() => expect(container.textContent).toContain('Intro'));
});

test('a teammate edit that lands between the host reading the text and the editor starting is shown', async () => {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, 'Hello\n');
  // The host reads the text and builds the plugin in one render; the editor starts in a later effect.
  const shown = text.toJSON();
  const plugin = livePlugin({ text, undoScope: [text], onSelectionBlock: () => {} });
  text.insert(0, 'Intro\n\n');
  const { container } = render(<LiveEditor text={text} plugin={plugin} markdown={shown} />);
  await waitFor(() => expect(container.textContent).toContain('Intro'));
});

test('under StrictMode the editor still shows teammate edits, writes a local edit once, and leaves no observer', async () => {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, 'Hello\n');
  const observe = spyOn(text, 'observe');
  const unobserve = spyOn(text, 'unobserve');
  const { container, unmount } = render(
    <StrictMode>
      <LiveEditor text={text} />
    </StrictMode>,
  );
  await waitFor(() => expect(container.textContent).toContain('Hello'));
  await frames(1);
  text.insert(0, 'Intro\n\n');
  await waitFor(() => expect(container.textContent).toContain('Intro'));

  const root = container.querySelector<HTMLElement>('[contenteditable="true"]');
  const editor = root && getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('no editor');
  let writes = 0;
  doc.on('afterTransaction', (transaction: Y.Transaction) => {
    if (transaction.origin === LOCAL_ORIGIN) writes++;
  });
  act(() => editor.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true }));
  await waitFor(() => expect(text.toJSON()).toContain('Hello!'));
  expect(writes).toBe(1);

  unmount();

  expect(unobserve).toHaveBeenCalledTimes(observe.mock.calls.length);
  for (const [observer] of observe.mock.calls) expect(unobserve).toHaveBeenCalledWith(observer);
});

describe('on a page', () => {
  for (const [name, run] of scenarios) it(name, run);
});

describe('in a fragment, with a save check that passes', () => {
  beforeAll(() => {
    fragmentCheck = () => null;
  });
  afterAll(() => {
    fragmentCheck = undefined;
  });
  for (const [name, run] of scenarios) it(name, run);
});

/**
 * Opens BODY bound with save check `check`; `held` collects what the editor reports held; `realm` is the editor's;
 * `writes` counts the editor's writes to the shared text.
 */
function openChecked(check: (markdown: string) => string | null, body = BODY) {
  const doc = new Y.Doc();
  const text = doc.getText('body');
  text.insert(0, body);
  let writes = 0;
  doc.on('afterTransaction', (transaction: Y.Transaction) => {
    if (transaction.origin === LOCAL_ORIGIN) writes++;
  });
  const held: [string | null, string | null][] = [];
  const plugin = markdownLivePlugin({
    text,
    undoScope: [text],
    onSelectionBlock: () => {},
    check,
    onHeld: (notice, markdown) => held.push([notice, markdown]),
  });
  let grabbed: Realm | undefined;
  const extra = realmPlugin({
    init: (r) => {
      grabbed = r;
    },
  })();
  const view = render(<LiveEditor text={text} plugin={plugin} extra={extra} />);
  const realm = () => {
    if (!grabbed) throw new Error('no realm');
    return grabbed;
  };
  return { ...view, text, held, realm, writes: () => writes };
}

/** Types '!' at the end of BODY's component body, which `openChecked`'s check is to refuse. */
async function holdShout(live: { container: HTMLElement }) {
  const { body, nested } = await bodyWith(live.container, 'Hello');
  act(() => {
    body.focus();
    nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
  });
  await waitFor(() => expect(live.container.textContent).toContain('Not saved: no shouting'));
  return nested;
}

/** The editor of the whole text. */
function lexicalRoot(container: HTMLElement): LexicalEditor {
  const editor = getNearestEditorFromDOMNode(container.querySelector('[contenteditable="true"]'));
  if (!editor) throw new Error('no editor');
  return editor;
}

/** Types `keys` at the end of the paragraph after the component, a step of its own, as a pause between words makes it. */
async function typeInOther(root: LexicalEditor, keys: string) {
  await act(() => Bun.sleep(600));
  act(() =>
    root.update(() => $getRoot().getLastChildOrThrow<ElementNode>().selectEnd().insertText(keys), { discrete: true }),
  );
}
const press = (editor: LexicalEditor, command: typeof UNDO_COMMAND) =>
  act(async () => void editor.dispatchCommand(command, undefined));

const bogus = (markdown: string) => (markdown.includes('<Bogus731') ? 'unknown component Bogus731' : null);
const refusedSource = '<Callout>\n\nHello\n\n</Callout>\n\n<Bogus731 />\n';

describe('in a fragment, an edit the save check refuses', () => {
  it('typed in a component body is held with its reason, kept in the body with its caret, and sent once it passes', async () => {
    let refuse = true;
    const live = openChecked((markdown) => (refuse && markdown.includes('Hello!') ? 'no shouting' : null));
    const { body, nested } = await bodyWith(live.container, 'Hello');
    act(() => {
      body.focus();
      nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
    });
    await waitFor(() => expect(live.container.textContent).toContain('Not saved: no shouting'));
    expect(live.text.toJSON()).toBe(BODY);
    expect(live.held.at(-1)?.[1]).toContain('Hello!');
    // A teammate edit waits while held: showing it would rebuild the body and drop the held text.
    live.text.doc?.transact(() => live.text.insert(0, 'Intro\n\n'), REMOTE);
    await frames();
    expect(live.container.textContent).not.toContain('Intro');
    expect(body.textContent).toBe('Hello!');
    expect(document.activeElement).toBe(body);
    expect(caretOffset(nested)).toBe('Hello!'.length);
    refuse = false;
    act(() => nested.update(() => $getRoot().selectEnd().insertText('?'), { discrete: true }));
    await waitFor(() => expect(live.text.toJSON()).toContain('Hello!?'));
    expect(live.text.toJSON()).toContain('Intro');
    expect(live.held.at(-1)).toEqual([null, null]);
    await waitFor(() => expect(live.container.textContent).toContain('Intro'));
    expect(live.container.textContent).not.toContain('Not saved');
  });

  it('typed in a side-panel field is held with its reason, never written, and sent once it passes', async () => {
    const live = openChecked((markdown) => (markdown.includes('title="Bad') ? 'no bad titles' : null));
    const { body } = await bodyWith(live.container, 'Hello');
    act(() => {
      fireEvent.mouseDown(body);
    });
    const field = await waitFor(() => live.getByLabelText('title'));
    act(() => {
      field.focus();
      fireEvent.change(field, { target: { value: 'Bad' } });
    });
    await waitFor(() => expect(live.container.textContent).toContain('Not saved: no bad titles'));
    expect(live.text.toJSON()).toBe(BODY);
    expect(live.held.at(-1)?.[1]).toContain('title="Bad"');
    expect(field).toHaveValue('Bad');
    expect(document.activeElement).toBe(field);
    act(() => {
      fireEvent.change(field, { target: { value: 'Good' } });
    });
    await waitFor(() => expect(live.text.toJSON()).toContain('<Callout title="Good">'));
    expect(live.held.at(-1)).toEqual([null, null]);
    await waitFor(() => expect(live.container.textContent).not.toContain('Not saved'));
    expect(document.activeElement).toBe(field);
  });

  it('typed in place in a prop is held with its reason, never written, and sent once it passes', async () => {
    const site = renderedBySite();
    try {
      const live = openChecked((markdown) => (markdown.includes('title="Bad') ? 'no bad titles' : null), TITLED);
      const title = await inlineTitle(live, 1);
      typeInPlace(title, 'Bad');
      await waitFor(() => expect(live.container.textContent).toContain('Not saved: no bad titles'));
      expect(live.text.toJSON()).toBe(TITLED);
      expect(title.textContent).toBe('Bad');
      expect(document.activeElement).toBe(title);
      typeInPlace(title, 'Good');
      await waitFor(() => expect(live.text.toJSON()).toContain('<Callout title="Good">'));
      await waitFor(() => expect(live.container.textContent).not.toContain('Not saved'));
      expect(document.activeElement).toBe(title);
    } finally {
      site.mockRestore();
    }
  });

  it('a check that throws holds the edit and says so, rather than sending it unchecked', async () => {
    const live = openChecked((markdown) => {
      if (markdown.includes('Hello!')) throw new Error('parser crashed');
      return null;
    });
    const { body, nested } = await bodyWith(live.container, 'Hello');
    act(() => {
      body.focus();
      nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
    });
    await waitFor(() => expect(live.container.textContent).toContain('Not saved: the check failed'));
    await frames();
    expect(live.text.toJSON()).toBe(BODY);
    expect(live.held.at(-1)).toEqual(['Not saved: the check failed', expect.stringContaining('Hello!')]);
  });

  it('a check that throws on every text, the base too, still holds the edit rather than sending it unchecked', async () => {
    const live = openChecked(() => {
      throw new Error('parser crashed');
    });
    const { body, nested } = await bodyWith(live.container, 'Hello');
    act(() => {
      body.focus();
      nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
    });
    await waitFor(() => expect(live.container.textContent).toContain('Not saved: the check failed'));
    await frames();
    expect(live.text.toJSON()).toBe(BODY);
  });

  it("held while the Source view is open, a teammate's text is not shown or merged until the hold ends, then shows", async () => {
    let refuse = true;
    const live = openChecked((markdown) => (refuse && markdown.includes('Hello!') ? 'no shouting' : null));
    await holdShout(live);
    const realm = live.realm();
    await pastSourcePause(async () => {
      act(() => realm.pub(viewMode$, 'source'));
      live.text.doc?.transact(() => live.text.insert(0, 'Intro\n\n'), REMOTE);
      await frames();
    });
    // Neither the Source view nor its write takes the teammate's text in, and the held edit is not sent by it.
    expect(realm.getValue(markdownSourceEditorValue$)).not.toContain('Intro');
    expect(live.text.toJSON()).toBe(`Intro\n\n${BODY}`);
    expect(live.getByRole('alert').textContent).toContain('Not saved: no shouting');
    act(() => realm.pub(viewMode$, 'rich-text'));
    await frames();
    expect(live.container.textContent).not.toContain('Intro');
    const { nested } = await bodyWith(live.container, 'Hello!');
    refuse = false;
    act(() => nested.update(() => $getRoot().selectEnd().insertText('?'), { discrete: true }));
    await waitFor(() => expect(live.text.toJSON()).toContain('Hello!?'));
    expect(live.text.toJSON()).toContain('Intro');
    await waitFor(() => expect(live.container.textContent).toContain('Intro'));
    expect(live.queryByRole('alert')).toBeNull();
  });

  it('held when a teammate makes the page unreadable, the edit stays held, then is sent and the Source view opens to fix it', async () => {
    let refuse = true;
    const live = openChecked((markdown) => (refuse && markdown.includes('Hello!') ? 'no shouting' : null));
    const nested = await holdShout(live);
    const realm = live.realm();
    live.text.doc?.transact(() => live.text.insert(live.text.length, '\n<Cal'), REMOTE);
    await frames();
    // One notice at a time: the held edit's, not the fix one.
    expect(live.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      expect.stringContaining('Not saved: no shouting'),
    ]);
    expect(realm.getValue(viewMode$)).toBe('rich-text');
    refuse = false;
    act(() => nested.update(() => $getRoot().selectEnd().insertText('?'), { discrete: true }));
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('needs fixing'));
    expect(realm.getValue(viewMode$)).toBe('source');
    expect(live.text.toJSON()).toContain('Hello!?');
    expect(live.text.toJSON()).toContain('<Cal');
    expect(realm.getValue(markdownSourceEditorValue$)).toContain('Hello!?');
  });

  it('held, text typed in the Source view passes the same check: refused it stays held, passing it is written once', async () => {
    const checked: string[] = [];
    const live = openChecked((markdown) => {
      checked.push(markdown);
      return markdown.includes('Hello!') ? 'no shouting' : null;
    });
    await holdShout(live);
    const realm = live.realm();
    act(() => realm.pub(viewMode$, 'source'));
    act(() => realm.pub(markdownSourceEditorValue$, '<Callout>\n\nHello!!\n\n</Callout>\n\nOther\n'));
    await waitFor(() => expect(checked.at(-1)).toContain('Hello!!'));
    expect(live.writes()).toBe(0);
    expect(live.getByRole('alert').textContent).toContain('Not saved: no shouting');
    act(() => realm.pub(markdownSourceEditorValue$, '<Callout>\n\nHello.\n\n</Callout>\n\nOther\n'));
    await waitFor(() => expect(live.text.toJSON()).toContain('Hello.'));
    expect(live.writes()).toBe(1);
    await waitFor(() => expect(live.queryByRole('alert') === null).toBe(true));
    act(() => realm.pub(viewMode$, 'rich-text'));
    await frames();
    expect(live.writes()).toBe(1);
    expect(live.held.at(-1)).toEqual([null, null]);
  });

  it('typed in the Source view with nothing held, a refused tag never reaches the shared text and its reason shows', async () => {
    const live = openChecked(bogus);
    await bodyWith(live.container, 'Hello');
    const realm = live.realm();
    act(() => realm.pub(viewMode$, 'source'));
    act(() => realm.pub(markdownSourceEditorValue$, refusedSource));
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('Not saved: unknown component Bogus731'));
    expect(live.text.toJSON()).toBe(BODY);
    expect(live.writes()).toBe(0);
    expect(live.held.at(-1)).toEqual(['Not saved: unknown component Bogus731', refusedSource]);
  });

  it("in the Source view, a teammate's change shows there and is never checked or held as this user's edit", async () => {
    const live = openChecked((markdown) => {
      if (markdown.includes('Intro')) throw new Error('check down');
      return null;
    });
    await bodyWith(live.container, 'Hello');
    const realm = live.realm();
    await pastSourcePause(async () => {
      act(() => realm.pub(viewMode$, 'source'));
      live.text.doc?.transact(() => live.text.insert(0, 'Intro\n\n'), REMOTE);
      await frames();
      expect(realm.getValue(markdownSourceEditorValue$)).toContain('Intro');
    });
    expect(live.queryByRole('alert')).toBeNull();
    expect(live.held).toEqual([]);
    expect(live.writes()).toBe(0);
  });

  for (const { leave, how } of [
    {
      leave: 'the switch back to rich text',
      how: (_live: RenderResult, realm: Realm) => realm.pub(viewMode$, 'rich-text'),
    },
    { leave: 'closing the editor', how: (live: RenderResult) => live.unmount() },
    { leave: 'leaving the page', how: () => window.dispatchEvent(new Event('pagehide')) },
    { leave: 'hiding the tab', how: hideTab },
  ]) {
    it(`typed in the Source view, a refused tag is held, not written, on ${leave}`, async () => {
      const live = openChecked(bogus);
      await bodyWith(live.container, 'Hello');
      const realm = live.realm();
      act(() => {
        realm.pub(viewMode$, 'source');
        realm.pub(markdownSourceEditorValue$, refusedSource);
      });
      act(() => how(live, realm));
      expect(live.text.toJSON()).toBe(BODY);
      expect(live.writes()).toBe(0);
      expect(live.held.at(-1)).toEqual(['Not saved: unknown component Bogus731', refusedSource]);
    });
  }

  it('undo while held takes back one step at a time, and redo brings each back', async () => {
    const live = openChecked((markdown) => (markdown.includes('Hello!') ? 'no shouting' : null));
    await holdShout(live);
    const root = lexicalRoot(live.container);
    await typeInOther(root, ' one');
    await typeInOther(root, ' two');
    const states = ['Hello!Other one two', 'Hello!Other one', 'Hello!Other', 'HelloOther'].map(
      (text) => `Callout${text}`,
    );
    const shown = () => live.container.querySelector('[contenteditable="true"]')?.textContent;
    const seen = [shown()];
    for (let i = 0; i < 3; i++) {
      // oxlint-disable-next-line no-await-in-loop -- one step after another.
      await press(root, UNDO_COMMAND);
      // oxlint-disable-next-line no-await-in-loop -- one step after another.
      await frames();
      seen.push(shown());
    }
    expect(seen).toEqual(states);
    expect(live.queryByRole('alert')).toBeNull();
    expect(live.held.at(-1)).toEqual([null, null]);
    const again = [shown()];
    for (let i = 0; i < 3; i++) {
      // oxlint-disable-next-line no-await-in-loop -- one step after another.
      await press(root, REDO_COMMAND);
      // oxlint-disable-next-line no-await-in-loop -- one step after another.
      await frames();
      again.push(shown());
    }
    expect(again).toEqual(states.toReversed());
    expect(live.getByRole('alert').textContent).toContain('Not saved: no shouting');
    expect(live.held.at(-1)?.[1]).toContain('Other one two');
    expect(live.text.toJSON()).toBe(BODY);
    expect(live.writes()).toBe(0);
  });

  it('an edit after an undo while held ends what redo could bring back, and undo goes on from there', async () => {
    const live = openChecked((markdown) => (markdown.includes('Hello!') ? 'no shouting' : null));
    await holdShout(live);
    const root = lexicalRoot(live.container);
    const buttons = () => live.realm().getValue(mdx.externalHistory$);
    await typeInOther(root, ' one');
    expect(buttons()).toEqual({ canUndo: true, canRedo: false });
    await press(root, UNDO_COMMAND);
    expect(buttons()).toEqual({ canUndo: true, canRedo: true });
    await typeInOther(root, ' new');
    expect(buttons()).toEqual({ canUndo: true, canRedo: false });
    await press(root, REDO_COMMAND);
    expect(live.held.at(-1)?.[1]).toContain('Other new');
    await press(root, UNDO_COMMAND);
    expect(live.held.at(-1)?.[1]).toContain('Hello!');
    expect(live.held.at(-1)?.[1]).not.toContain('new');
  });

  it('text typed right after a redo while held is a step of its own', async () => {
    const live = openChecked((markdown) => (markdown.includes('Hello!') ? 'no shouting' : null));
    await holdShout(live);
    const root = lexicalRoot(live.container);
    await press(root, UNDO_COMMAND);
    await press(root, REDO_COMMAND);
    act(() => root.update(() => $getRoot().selectEnd().insertText(' one'), { discrete: true }));
    await press(root, UNDO_COMMAND);
    expect(live.held.at(-1)?.[1]?.trim()).toBe(BODY.replace('Hello', 'Hello!').trim());
    await press(root, REDO_COMMAND);
    expect(live.held.at(-1)?.[1]).toContain('Other one');
  });

  it('redo of a held edit keeps what a teammate wrote since it was undone', async () => {
    const live = openChecked((markdown) => (markdown.includes('Hello!') ? 'no shouting' : null));
    const nested = await holdShout(live);
    await press(nested, UNDO_COMMAND);
    await waitFor(() => expect(live.queryByRole('alert')).toBeNull());
    live.text.doc?.transact(() => live.text.insert(0, 'Intro\n\n'), REMOTE);
    await waitFor(() => expect(live.container.textContent).toContain('Intro'));
    await press(lexicalRoot(live.container), REDO_COMMAND);
    await waitFor(() => expect(live.getByRole('alert').textContent).toContain('no shouting'));
    expect(live.held.at(-1)?.[1]).toBe(`Intro\n\n${BODY.replace('Hello', 'Hello!')}`);
    expect(live.text.toJSON()).toBe(`Intro\n\n${BODY}`);
  });

  it('undo while held keeps the caret in the text it was in, so typing goes on there', async () => {
    const live = openChecked((markdown) => (markdown.includes('Hello!') ? 'no shouting' : null));
    const nested = await holdShout(live);
    await act(() => Bun.sleep(600));
    act(() => nested.update(() => $getRoot().selectEnd().insertText('?'), { discrete: true }));
    await press(nested, UNDO_COMMAND);
    const { body, nested: rebuilt } = await bodyWith(live.container, 'Hello!');
    await waitFor(() => expect(document.activeElement === body).toBe(true));
    expect(caretOffset(rebuilt)).toBe('Hello!'.length);
    await press(rebuilt, UNDO_COMMAND);
    await waitFor(() => expect(live.queryByRole('alert')).toBeNull());
    expect(live.text.toJSON()).toBe(BODY);
  });

  it('a sent edit undone before a refused one is not what redo brings back', async () => {
    const live = openChecked((markdown) => (markdown.includes('Hello!') ? 'no shouting' : null));
    await bodyWith(live.container, 'Hello');
    const root = lexicalRoot(live.container);
    await typeInOther(root, ' sent');
    await press(root, UNDO_COMMAND);
    await waitFor(() => expect(live.text.toJSON()).toBe(BODY));
    await frames();
    await holdShout(live);
    await press(root, UNDO_COMMAND);
    await press(root, REDO_COMMAND);
    expect(live.held.at(-1)?.[1]).toContain('Hello!');
    expect(live.held.at(-1)?.[1]).not.toContain('sent');
  });

  for (const step of ['undo', 'redo'] as const) {
    it(`an ${step} whose text the check refuses is held with its reason, never written`, async () => {
      // Refuses the page once a teammate's Intro is in it without this user's '!': only undoing the '!' fails.
      const live = openChecked((markdown) =>
        markdown.includes('Intro') && !markdown.includes('Hello!') ? 'no quiet intro' : null,
      );
      const { body, nested } = await bodyWith(live.container, 'Hello');
      if (step === 'redo') {
        // Redo re-applies a '!' removal: type '!' and then erase it, undo the erase, then redo it with Intro in.
        act(() => {
          body.focus();
          nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
        });
        await waitFor(() => expect(live.text.toJSON()).toContain('Hello!'));
        await act(() => Bun.sleep(600));
        act(() =>
          nested.update(() => $getRoot().getAllTextNodes()[0]?.setTextContent('Hello').selectEnd(), { discrete: true }),
        );
        await waitFor(() => expect(live.text.toJSON()).toBe(BODY));
        act(() => void nested.dispatchCommand(UNDO_COMMAND, undefined));
        await waitFor(() => expect(live.text.toJSON()).toContain('Hello!'));
      } else {
        act(() => {
          body.focus();
          nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
        });
        await waitFor(() => expect(live.text.toJSON()).toContain('Hello!'));
      }
      live.text.doc?.transact(() => live.text.insert(live.text.length, '\nIntro\n'), REMOTE);
      await frames();
      const before = live.text.toJSON();
      let updates = 0;
      live.text.doc?.on('update', () => updates++);
      act(() => void nested.dispatchCommand(step === 'undo' ? UNDO_COMMAND : REDO_COMMAND, undefined));
      await frames();
      // Not even a write put back: no update the provider could send went out.
      expect(updates).toBe(0);
      expect(live.text.toJSON()).toBe(before);
      await waitFor(() => expect(live.container.textContent).toContain('Not saved: no quiet intro'));
      expect(live.held.at(-1)?.[0]).toBe('Not saved: no quiet intro');
    });
  }

  it('an undo that restores erased text the check refuses is held with its reason, never written', async () => {
    // Refuses the page once it has both a teammate's Intro and this user's '!': only restoring the erased '!' fails.
    const live = openChecked((markdown) =>
      markdown.includes('Intro') && markdown.includes('Hello!') ? 'no loud intro' : null,
    );
    const { body, nested } = await bodyWith(live.container, 'Hello');
    act(() => {
      body.focus();
      nested.update(() => $getRoot().selectEnd().insertText('!'), { discrete: true });
    });
    await waitFor(() => expect(live.text.toJSON()).toContain('Hello!'));
    await act(() => Bun.sleep(600));
    act(() =>
      nested.update(() => $getRoot().getAllTextNodes()[0]?.setTextContent('Hello').selectEnd(), { discrete: true }),
    );
    await waitFor(() => expect(live.text.toJSON()).toBe(BODY));
    live.text.doc?.transact(() => live.text.insert(live.text.length, '\nIntro\n'), REMOTE);
    await frames();
    const before = live.text.toJSON();
    let updates = 0;
    live.text.doc?.on('update', () => updates++);
    act(() => void nested.dispatchCommand(UNDO_COMMAND, undefined));
    await frames();
    expect(updates).toBe(0);
    expect(live.text.toJSON()).toBe(before);
    await waitFor(() => expect(live.container.textContent).toContain('Not saved: no loud intro'));
    expect(live.held.at(-1)).toEqual(['Not saved: no loud intro', expect.stringContaining('Hello!')]);
  });
});

/** Texts of several lines: `/` is a line break, `|` the caret. */
const withLines = (marked: string, typed: string, separator: string) =>
  marked.replaceAll('/', separator).replace('|', typed);
const inCell = (text: string) => `| Head | Next |\n| - | - |\n| ${text} | cell |`;
const inParagraph = (text: string) => `Intro\n\n${text}`;
const inComponent = (text: string) => `<Callout>\n\n${text}\n\n</Callout>`;
/** Without what lines up a table's columns. */
const compact = (markdown: string) => markdown.replace(/ +/g, ' ').replace(/-{2,}/g, '-').trim();

/** The innermost editor that starts with `aaa`, once it can take keys, or the whole text's. */
const linesField = (container: HTMLElement) =>
  waitFor(() => {
    const fields = [...container.querySelectorAll<HTMLElement>('[contenteditable="true"]')];
    const field = fields.findLast((candidate) => /^(Intro)?(Hey )?aaa/.test(candidate.textContent ?? ''));
    const editor = getNearestEditorFromDOMNode(field ?? null);
    if (!editor) throw new Error('the lines are not shown');
    return editor;
  });

/** Puts the caret at the `|` of `marked` in the block that shows its lines. */
function $placeCaret(marked: string) {
  const above = marked.slice(0, marked.indexOf('|')).split('/');
  const column = above.at(-1)?.length ?? 0;
  const block = $getRoot()
    .getChildren<ElementNode>()
    .find((child) => child.getTextContent().startsWith('aaa'));
  if (!block) throw new Error('no block with the lines');
  const breaks = block.getChildren().filter($isLineBreakNode);
  const index = above.length === 1 ? 0 : (breaks[above.length - 2]?.getIndexWithinParent() ?? 0) + 1;
  const node = block.getChildAtIndex(index);
  if ($isTextNode(node)) node.select(column, column);
  else block.select(index, index);
}

/** Types `keys` where the caret is, or first puts it at the `|` of `marked`. */
function typeLines(editor: LexicalEditor, keys: string, marked?: string) {
  act(() => {
    editor.getRootElement()?.focus();
    editor.update(
      () => {
        if (marked) $placeCaret(marked);
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) throw new Error('no caret');
        selection.insertText(keys);
      },
      { discrete: true },
    );
  });
}

/** The text held unsent last. */
const lastHeld = ({ held }: { held: [string | null, string | null][] }) => compact(held.at(-1)?.[1] ?? '');

/** Undoes the last step in `editor`; answers the editor that has the caret then. */
async function undoLines(container: HTMLElement, editor: LexicalEditor) {
  await press(editor, UNDO_COMMAND);
  await frames();
  const field = await linesField(container);
  await waitFor(() => expect(document.activeElement === field.getRootElement()).toBe(true));
  return field;
}

describe('what is typed after a change was shown goes where the caret was, among line breaks', () => {
  const AT = [
    ['at the end of a middle line', 'aaa/bbb|/ccc'],
    ['inside a middle line', 'aaa/b|bb/ccc'],
    ['at the start of a middle line', 'aaa/|bbb/ccc'],
    ['at the end of the first line', 'aaa|/bbb/ccc'],
    ['in the last line', 'aaa/bbb/c|cc'],
    ['on an empty line', 'aaa/|/ccc'],
    ['in a text of one line', 'aaa b|b'],
  ] as const;

  describe.each([
    ['a table cell', inCell, '<br />'],
    ['a paragraph', inParagraph, '<br />'],
    ['a component', inComponent, '<br />'],
    ['a paragraph with Markdown breaks', inParagraph, '\\\n'],
    ['a component with Markdown breaks', inComponent, '\\\n'],
  ])('in %s', (_place, holding, separator) => {
    const markdown = (marked: string, typed: string) => holding(withLines(marked, typed, separator));

    it.each(AT)('after Undo %s', async (_, marked) => {
      const live = openLive(markdown(marked, ''));
      const editor = await linesField(live.container);
      typeLines(editor, 'X', marked);
      expect(compact(live.text.toJSON())).toBe(markdown(marked, 'X'));
      const field = await undoLines(live.container, editor);
      expect(live.text.toJSON()).toBe(markdown(marked, ''));
      typeLines(field, 'Y');
      expect(compact(live.text.toJSON())).toBe(markdown(marked, 'Y'));
    });

    it.each(AT)("after a teammate's change beside it %s", async (_, marked) => {
      const live = openLive(markdown(marked, ''));
      const editor = await linesField(live.container);
      act(() => {
        editor.getRootElement()?.focus();
        editor.update(() => $placeCaret(marked), { discrete: true });
      });
      live.teammate((shared) => shared.insert(shared.toJSON().indexOf('aaa'), 'Hey '));
      await frames();
      const field = await linesField(live.container);
      await waitFor(() => expect(document.activeElement === field.getRootElement()).toBe(true));
      typeLines(field, 'Y');
      expect(compact(live.text.toJSON())).toBe(markdown(`Hey ${marked}`, 'Y'));
    });
  });

  it('after a second Undo in a table cell, from an empty line', async () => {
    const live = openLive(inCell('aaa<br /><br />ccc'));
    const editor = await linesField(live.container);
    typeLines(editor, 'X', 'aaa/|/ccc');
    await act(() => Bun.sleep(600));
    typeLines(editor, 'Z');
    const once = await undoLines(live.container, editor);
    const twice = await undoLines(live.container, once);
    typeLines(twice, 'Y');
    expect(compact(live.text.toJSON())).toBe(inCell('aaa<br />Y<br />ccc'));
  });

  it('after Undo of lines pasted in the middle of a table cell without a break', async () => {
    const live = openLive(inCell('aaart'));
    const editor = await linesField(live.container);
    act(() => {
      editor.getRootElement()?.focus();
      editor.update(
        () => {
          $placeCaret('aaa|rt');
          const lines = ['Uno', 'Dos', 'Tres'].flatMap((line) => [$createBreakTagNode(), $createTextNode(line)]);
          $getSelection()?.insertNodes(lines.slice(1));
        },
        { discrete: true },
      );
    });
    expect(compact(live.text.toJSON())).toBe(inCell('aaaUno<br />Dos<br />Tresrt'));
    typeLines(await undoLines(live.container, editor), 'Y');
    expect(compact(live.text.toJSON())).toBe(inCell('aaaYrt'));
  });

  describe.each([
    ['a table cell', inCell],
    ['a paragraph', inParagraph],
    ['a component', inComponent],
  ])('after Undo while held, in %s', (_place, holding) => {
    it.each(AT)('%s', async (_, marked) => {
      const live = openChecked(
        (markdown) => (markdown.includes('X') ? 'no X' : null),
        holding(withLines(marked, '', '<br />')),
      );
      const editor = await linesField(live.container);
      typeLines(editor, 'X', marked);
      await act(() => Bun.sleep(600));
      typeLines(editor, 'Z');
      expect(lastHeld(live)).toBe(holding(withLines(marked, 'XZ', '<br />')));
      typeLines(await undoLines(live.container, editor), 'Y');
      expect(lastHeld(live)).toBe(holding(withLines(marked, 'XY', '<br />')));
    });
  });

  it('after Undo of a line break while held', async () => {
    const live = openChecked((markdown) => (markdown.includes('X') ? 'no X' : null), inParagraph('aaabbb'));
    const editor = await linesField(live.container);
    typeLines(editor, 'X', 'aaabbb|');
    await act(() => Bun.sleep(600));
    act(() =>
      editor.update(
        () => {
          $placeCaret('aaa|bbb');
          const selection = $getSelection();
          if ($isRangeSelection(selection)) selection.insertLineBreak();
        },
        { discrete: true },
      ),
    );
    expect(lastHeld(live)).toBe(inParagraph('aaa\\\nbbbX'));
    typeLines(await undoLines(live.container, editor), 'Y');
    expect(lastHeld(live)).toBe(inParagraph('aaaYbbbX'));
  });
});
