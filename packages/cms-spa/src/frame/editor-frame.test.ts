import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, renderHook, within } from '@testing-library/react';
import { createElement } from 'react';
import { createFakeDocChannel } from '../../test/fake-doc-channel.js';
import { type FakePort, fakePortPair } from '../../test/fake-ports.js';
import { PageMetadataDialog } from '../components/dialogs/PageMetadataDialog.js';
import { SaveStatusSlot } from '../components/editor/EditorHeader.js';
import type { PageConflict } from '../draft-tools.js';
import { type EditorChromeRequest, onEditorChromeRequest, reportEditorChrome, reportNoPage } from '../editor-chrome.js';
import { notifyEditorDirtyChanged, registerEditorFlushHandler } from '../editor-flush.js';
import { createDataBinding, hasHeldDataValues } from '../live/data-binding.js';
import { heldFragmentEdit, setHeldFragmentEdit } from '../live/held-fragment-edits.js';
import type { LiveStatus } from '../live/messages.js';
import type { MediaIssue } from '../media/types.js';
import { trackDraft } from '../selected-block.js';
import { THEME_CHANGED_EVENT, THEME_STORAGE_KEY } from '../theme.js';
import { configureUI, getUIConfig } from '../ui-config.js';
import { useUnsavedWork } from '../unsaved-work.js';
import { type FrameChannel, openFrameChannel, RpcError } from './channel.js';
import { connectEditorFrame } from './editor-frame.js';
import { clearMediaCache, loadedMedia, mediaLoadState } from './media-cache.js';
import type { ChromeState, ControlMessage, Init, PreviewOpenResult, SiteOpenResult } from './protocol.js';
import { RpcContentClient } from './rpc-content-client.js';

const INIT: Init = {
  kind: 'init',
  initialPath: '/pages/abc',
  readOnly: null,
  previewCapability: 'available',
  theme: 'dark',
  mediaEnabled: true,
};
const PAGE_REF = { site: 'default', id: 'p', locale: 'en' };
const HOME = { title: 'Home', path: '/', back: 'Back to pages', settings: true };

let page: FakePort;
let outer: FrameChannel;
let events: [string, unknown][];
let controls: ControlMessage[];
let calls: [string, unknown[]][];
/** What the parent answers in these tests. */
type Answer =
  | Blob
  | PreviewOpenResult
  | SiteOpenResult
  | MediaIssue
  | string
  | number
  | { size: number }
  | object[]
  | object
  | Error;
let answers: Map<string, Answer>;
let addWindowListener: Mock<typeof window.addEventListener>;

/** Lets the fake ports hand over what is already posted. */
const delivered = () => new Promise<void>((resolve) => queueMicrotask(resolve));

beforeEach(() => {
  const [pagePort, outerPort] = fakePortPair();
  page = pagePort;
  events = [];
  controls = [];
  calls = [];
  answers = new Map();
  outer = openFrameChannel(outerPort, {
    event: (name, payload) => events.push([name, payload]),
    control: (message) => controls.push(message),
    call: async (method, args) => {
      calls.push([method, args]);
      const answer = answers.get(method);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  // The frame listens on `window` for the page's lifetime; tests take those listeners away again.
  addWindowListener = spyOn(window, 'addEventListener');
});

afterEach(() => {
  for (const [type, listener] of addWindowListener.mock.calls) window.removeEventListener(type, listener);
  addWindowListener.mockRestore();
  outer.close();
  configureUI({ readOnly: undefined });
  localStorage.clear();
  // Every init applies its theme to the shared root; other test files need it clean.
  const root = document.documentElement;
  root.classList.remove('dark');
  delete root.dataset.theme;
  root.style.colorScheme = '';
});

async function connected(init: Init = INIT) {
  const frame = connectEditorFrame(page);
  outer.post(init);
  return frame;
}

describe('connecting the editor to its parent frame', () => {
  test('only a reinit with exactly one port reaches the listener', async () => {
    const frame = await connected();
    const { port1, port2 } = new MessageChannel();
    const seen: MessagePort[] = [];
    frame.onReinit((port) => seen.push(port));
    try {
      for (const ports of [[], [port1, port2], [port1]]) {
        page.dispatchEvent(new MessageEvent('message', { data: { kind: 'reinit' }, ports }));
      }
      expect(seen).toEqual([port1]);
    } finally {
      port1.close();
      port2.close();
    }
  });

  test('close drops held edits and media without erasing the next session on a repeated close', async () => {
    const frame = await connected();
    const { channel } = createFakeDocChannel({ data: { price: 1 } });
    configureUI({ docChannel: channel, loadMedia: async () => new Blob(['png']) });
    try {
      const live = await channel.open({ kind: 'data', id: 'e', locale: 'en' });
      createDataBinding(live, () => 'Invalid price', 'e').change({ price: 'invalid' });
      setHeldFragmentEdit('e', 'k', 'n', 'old');
      expect(hasHeldDataValues()).toBe(true);
      expect(await loadedMedia('serve', 'a.png')).toBeDefined();
      frame.close();
      expect(hasHeldDataValues()).toBe(false);
      expect(heldFragmentEdit('e')).toBeUndefined();
      expect(mediaLoadState('serve', 'a.png')).toEqual({ status: 'loading' });
      setHeldFragmentEdit('e', 'k', 'n', 'new');
      frame.close();
      expect(heldFragmentEdit('e')?.markdown).toBe('new');
    } finally {
      setHeldFragmentEdit('e', 'k', null, null);
      clearMediaCache();
      configureUI({ docChannel: undefined, loadMedia: undefined });
    }
  });

  test('close releases the save shortcut, dirty listener and parent calls', async () => {
    const frame = await connected();
    frame.close();
    const unregister = registerEditorFlushHandler(async () => ({ ok: true }), { isDirty: () => true });
    try {
      notifyEditorDirtyChanged();
      const key = new KeyboardEvent('keydown', { key: 's', metaKey: true, cancelable: true });
      window.dispatchEvent(key);
      expect(key.defaultPrevented).toBe(false);
      page.peer?.postMessage({ kind: 'call', id: 1, method: 'editor.flush', args: [] });
      await delivered();
      expect(page.sent).toEqual([]);
      expect(page.closed).toBe(true);
    } finally {
      unregister();
    }
  });

  test('the closed page sends nothing to the replacement port before init', async () => {
    const frame = await connected();
    const { port1, port2 } = new MessageChannel();
    const received: unknown[] = [];
    const barrier = Promise.withResolvers<void>();
    port1.addEventListener('message', ({ data }) => {
      if (data === 'barrier') barrier.resolve();
      else received.push(data);
    });
    port1.start();
    frame.onReinit((port) => {
      frame.close();
      void connectEditorFrame(port);
    });
    try {
      page.dispatchEvent(new MessageEvent('message', { data: { kind: 'reinit' }, ports: [port2] }));
      frame.ready();
      port2.postMessage('barrier');
      await barrier.promise;
      expect(received).toEqual([]);
    } finally {
      port1.close();
      port2.close();
    }
  });

  test('waits for init, then offers the config the page mounts with', async () => {
    const { config, init } = await connected();

    expect(init).toEqual(INIT);
    expect(config.contentClient).toBeInstanceOf(RpcContentClient);
    expect(config.previewTab).toBe('parent');
    expect(config.memoryRouter?.initialPath).toBe('/pages/abc');
    expect('readOnly' in config && config.readOnly).toBeUndefined();
    expect(config.previewCapability).toBe('available');
    expect(typeof config.openPreview).toBe('function');
    expect(typeof config.openSiteUrl).toBe('function');
    expect(typeof config.loadMedia).toBe('function');
    expect(config.mediaBridge).toBeDefined();
    expect('locales' in config).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });

  describe("init writes the parent's theme to <html> before connect resolves", () => {
    const root = document.documentElement;
    const expectDark = () => {
      expect(root.classList.contains('dark')).toBe(true);
      expect(root.dataset.theme).toBe('dark');
      expect(root.style.colorScheme).toBe('dark');
    };

    test('dark', async () => {
      await connected();
      expectDark();
    });

    test('system, with the system in dark', async () => {
      const matchMedia = spyOn(window, 'matchMedia').mockImplementation((media) => ({
        matches: media === '(prefers-color-scheme: dark)',
        media,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      }));
      try {
        await connected({ ...INIT, theme: 'system' });
      } finally {
        matchMedia.mockRestore();
      }
      expectDark();
    });
  });

  test('a later init changes nothing', async () => {
    const frame = await connected();
    outer.post({ ...INIT, initialPath: '/media' });
    await delivered();

    expect(frame.init.initialPath).toBe('/pages/abc');
  });

  test('locales and a refusal in init reach the config', async () => {
    const locales = { list: ['en', 'de'], defaultLocale: 'en' };
    const { config } = await connected({ ...INIT, readOnly: { reason: 'Billing' }, locales });

    expect(config.readOnly).toEqual({ reason: 'Billing' });
    expect(config.locales).toEqual(locales);
  });

  test('without media enabled there is no media bridge and no loader', async () => {
    const { config } = await connected({ ...INIT, mediaEnabled: false });

    expect(config.mediaBridge).toBeUndefined();
    expect(config.loadMedia).toBeUndefined();
  });

  test('init that arrived before connecting is not lost', async () => {
    const { port1, port2 } = new MessageChannel();
    port1.postMessage(INIT);
    // A real port: the message has to be queued on it before anyone listens.
    await Bun.sleep(0);

    const frame = await connectEditorFrame(port2);

    expect(frame.init.initialPath).toBe('/pages/abc');
    port1.close();
    port2.close();
  });

  test('ready, stale and load failures reach the parent', async () => {
    const frame = await connected();
    frame.ready();
    frame.reportStale();
    frame.reportLoadFailed('site', 'boom');
    await delivered();

    expect(controls).toEqual([{ kind: 'ready' }]);
    expect(events).toEqual([
      ['editor.stale', null],
      ['load.failed', { stage: 'site', message: 'boom' }],
    ]);
  });

  test('the parent flushes the open editor and gets its answer', async () => {
    await connected();
    const unregister = registerEditorFlushHandler(async () => ({ ok: false, message: 'Title is required' }));

    expect(await outer.call('editor.flush')).toEqual({ ok: false, message: 'Title is required' });
    unregister();
  });

  test('any other call from the parent is refused', async () => {
    await connected();

    const call = outer.call('getContent', ['abc']);

    await Promise.resolve(expect(call).rejects.toBeInstanceOf(RpcError));
    await Promise.resolve(expect(call).rejects.toMatchObject({ code: 'method_not_allowed' }));
  });

  test('dirty changes are reported once per change', async () => {
    await connected();
    let dirty = false;
    const unregister = registerEditorFlushHandler(async () => ({ ok: true }), { isDirty: () => dirty });
    dirty = true;
    notifyEditorDirtyChanged();
    notifyEditorDirtyChanged();
    dirty = false;
    notifyEditorDirtyChanged();
    unregister();
    await delivered();

    expect(events).toEqual([
      ['editor.dirty', { dirty: true }],
      ['editor.dirty', { dirty: false }],
    ]);
  });

  test('text typed in a window is reported beside the dirty flag, which is only for what a flush saves', async () => {
    await connected();
    const { rerender, unmount } = renderHook(({ typed }) => useUnsavedWork(typed, true), {
      initialProps: { typed: false },
    });
    rerender({ typed: true });
    unmount();
    await delivered();

    expect(events).toEqual([
      ['editor.dirty', { dirty: false, windowText: true }],
      ['editor.dirty', { dirty: false }],
    ]);
  });

  test('Cmd+S on the page is kept from the browser and sent to the parent', async () => {
    await connected();
    const event = new KeyboardEvent('keydown', { key: 's', metaKey: true, cancelable: true });
    const other = new KeyboardEvent('keydown', { key: 'a', metaKey: true, cancelable: true });
    window.dispatchEvent(event);
    window.dispatchEvent(other);
    await delivered();

    expect(event.defaultPrevented).toBe(true);
    expect(other.defaultPrevented).toBe(false);
    expect(events).toEqual([['shortcut.save', null]]);
  });

  test('a shortcut in edited Page settings stays in the dialog and a saved body does not label the draft saved', async () => {
    const frame = await connected();
    const header = render(createElement(SaveStatusSlot, { saveState: 'saved' }));
    const badge = header.getByRole('status', { name: 'Save status' });
    const settings = render(
      createElement(PageMetadataDialog, {
        open: true,
        page: {
          title: 'Article',
          pathname: '/article',
          description: 'Before',
          customMeta: {},
          publishDate: null,
          unpublishDate: null,
          collection: 'pages',
          type: 'mdx',
        },
      }),
    );
    try {
      const dialog = within(await settings.findByRole('dialog'));
      const field = dialog.getByLabelText(/^Description/);
      expect(badge.textContent).toBe('Saved');
      fireEvent.change(field, { target: { value: 'New description' } });
      expect(fireEvent.keyDown(field, { key: 's', metaKey: true })).toBe(false);
      await delivered();
      expect(events.some(([name]) => name === 'shortcut.save')).toBe(false);
      expect(badge.textContent).not.toContain('Saved');
      expect(dialog.getByRole('status').textContent).toContain('Press Save');
      fireEvent.change(field, { target: { value: 'Before' } });
      expect(dialog.queryByRole('status') === null).toBe(true);
      expect(badge.textContent).toBe('Saved');
    } finally {
      settings.unmount();
      header.unmount();
      frame.close();
    }
  });

  test('Cmd+S has a field write its text first, so the parent has it before it saves', async () => {
    const { config } = await connected();
    const edit = { values: { title: 'Typed' }, before: {}, etag: 'v1' };
    let typed = true;
    const release = trackDraft((request) => {
      if (!typed) return false;
      if (request !== 'check') {
        typed = false;
        config.unsavedData?.set('vx-1', 'en', edit);
      }
      return true;
    });
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }));
      await delivered();
    } finally {
      release();
    }
    expect(events.filter(([name]) => name !== 'editor.dirty')).toEqual([
      ['data.unsaved', { id: 'vx-1', locale: 'en', edit }],
      ['shortcut.save', null],
    ]);
  });

  test('route changes go to the parent; parent navigation reaches the router listener', async () => {
    const { config } = await connected();
    const navigated: string[] = [];
    const stop = config.memoryRouter?.subscribe((path) => navigated.push(path));

    config.memoryRouter?.onNavigate('/media?x=1', false);
    outer.emit('route.navigate', { path: '/pages' });
    outer.emit('route.navigate', { path: '//elsewhere.example.com' });
    await delivered();
    stop?.();
    outer.emit('route.navigate', { path: '/media' });
    await delivered();

    expect(events).toEqual([['route.changed', { path: '/media?x=1', replace: false }]]);
    expect(navigated).toEqual(['/pages']);
  });

  test('an init with docs routes live events to the doc channel and every other event on as before', async () => {
    const { config } = await connected({ ...INIT, docChannel: true });
    const navigated: string[] = [];
    config.memoryRouter?.subscribe((path) => navigated.push(path));
    const status: LiveStatus = {
      connection: 'connected',
      pending: true,
      persisted: true,
      readOnly: null,
      deletedExport: null,
    };

    outer.emit('live.status', status);
    outer.emit('route.navigate', { path: '/pages' });
    await delivered();

    expect(config.docChannel?.status()).toEqual(status);
    expect(navigated).toEqual(['/pages']);
  });

  test('an init without docs offers no doc channel', async () => {
    const { config } = await connected();
    expect(config.docChannel).toBeUndefined();
  });

  test('read-only, preview capability and theme follow the parent', async () => {
    const { config } = await connected();
    configureUI(config);
    let themeEvents = 0;
    const onTheme = () => themeEvents++;
    window.addEventListener(THEME_CHANGED_EVENT, onTheme);

    outer.emit('readOnly.changed', { readOnly: { reason: 'Billing' } });
    outer.emit('previewCapability.changed', { previewCapability: 'unavailable' });
    outer.emit('theme.changed', { theme: 'light' });
    outer.emit('theme.changed', { theme: 'sepia' });
    outer.emit('unknown.event', {});
    await delivered();

    expect(getUIConfig().readOnly?.reason).toBe('Billing');
    expect(getUIConfig().previewCapability).toBe('unavailable');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(themeEvents).toBe(1);

    outer.emit('readOnly.changed', { readOnly: null });
    await delivered();
    expect(getUIConfig().readOnly).toBeUndefined();
  });

  test('mirrors viewport.keyboard to the page', async () => {
    await connected();
    const input = document.body.appendChild(document.createElement('input'));
    input.focus();
    const scrolls: unknown[] = [];
    input.scrollIntoView = (options) => scrolls.push(options);

    outer.emit('viewport.keyboard', { open: true });
    await delivered();
    expect(document.documentElement.dataset.keyboard).toBe('open');
    expect(scrolls).toEqual([{ block: 'nearest' }]);

    outer.emit('viewport.keyboard', { open: false });
    await delivered();
    expect(document.documentElement.dataset.keyboard).toBeUndefined();
    input.remove();
  });

  test('reports editable focus transitions to the parent', async () => {
    await connected();
    const input = document.body.appendChild(document.createElement('input'));
    const button = document.body.appendChild(document.createElement('button'));
    try {
      input.focus();
      await delivered();
      expect(events).toContainEqual(['editor.focus', { editable: true }]);

      window.dispatchEvent(new FocusEvent('blur'));
      await delivered();
      expect(document.activeElement).toBe(input);
      expect(events.at(-1)).toEqual(['editor.focus', { editable: false }]);

      window.dispatchEvent(new FocusEvent('focus'));
      await delivered();
      expect(events.at(-1)).toEqual(['editor.focus', { editable: true }]);

      button.focus();
      await delivered();
      expect(events.at(-1)).toEqual(['editor.focus', { editable: false }]);
    } finally {
      input.remove();
      button.remove();
    }
  });

  test('scrolls the caret block of a contenteditable into view', async () => {
    await connected();
    const editable = document.body.appendChild(document.createElement('div'));
    editable.contentEditable = 'true';
    const block = editable.appendChild(document.createElement('p'));
    block.textContent = 'caret here';
    editable.focus();
    const firstChild = block.firstChild;
    if (!firstChild) throw new Error('no text');
    getSelection()?.collapse(firstChild, 3);
    const scrolled: string[] = [];
    editable.scrollIntoView = () => scrolled.push('root');
    block.scrollIntoView = () => scrolled.push('block');

    outer.emit('viewport.keyboard', { open: true });
    await delivered();
    expect(scrolled).toEqual(['block']);
    editable.remove();
  });

  test('routes chrome.locale to the open editor and emits chrome.state', async () => {
    const { config } = await connected({ ...INIT, hostChrome: true });
    expect(config.embeddedChrome).toBe(true);
    const requests: EditorChromeRequest[] = [];
    const stop = onEditorChromeRequest((request) => requests.push(request));

    outer.emit('chrome.locale', { locale: 'de' });
    outer.emit('chrome.look', { look: 'Docs' });
    outer.emit('chrome.preview', {});
    outer.emit('chrome.pageSettings', {});
    outer.emit('chrome.exit', {});
    outer.emit('chrome.drafts', { action: 'discard' });
    outer.emit('chrome.drafts', { action: 'versions' });
    // Malformed requests reach no editor.
    outer.emit('chrome.locale', { locale: 7 });
    outer.emit('chrome.look', { look: 7 });
    outer.emit('chrome.drafts', { action: 'delete' });
    await delivered();
    stop();
    outer.emit('chrome.preview', {});
    await delivered();

    expect(requests).toEqual([
      { action: 'locale', locale: 'de' },
      { action: 'look', look: 'Docs' },
      { action: 'preview' },
      { action: 'pageSettings' },
      { action: 'exit' },
      { action: 'discard' },
      { action: 'versions' },
    ]);

    const open: ChromeState = {
      page: HOME,
      save: { state: 'idle', dirty: true },
      preview: { pending: false },
      locale: { current: 'en', available: ['en', 'de'] },
      looks: { current: 'Docs', available: ['Blog', 'Docs'] },
      peers: [{ name: 'Ana' }],
      drafts: true,
    };
    reportEditorChrome(open);
    // An unchanged report is not sent again.
    reportEditorChrome({ ...open });
    reportEditorChrome(null);
    await delivered();

    expect(events).toEqual([
      ['chrome.state', open],
      ['chrome.state', { page: null, save: null, preview: null, locale: null, peers: [], drafts: false }],
    ]);
  });

  test('routes chrome.save to the open editor', async () => {
    await connected({ ...INIT, hostChrome: true });
    const requests: EditorChromeRequest[] = [];
    const stop = onEditorChromeRequest((request) => requests.push(request));
    outer.emit('chrome.save', {});
    await delivered();
    stop();
    expect(requests).toEqual([{ action: 'save' }]);
  });

  test('reportNoPage emits noPage and clears on the last undo', async () => {
    await connected({ ...INIT, hostChrome: true });
    const closed = { page: null, save: null, preview: null, locale: null, peers: [], drafts: false };
    // A route and its failure screen may both hold it; the screen going leaves the route's.
    const releaseRoute = reportNoPage();
    const releaseFailure = reportNoPage();
    releaseFailure();
    await delivered();
    expect(events).toEqual([['chrome.state', { ...closed, noPage: true }]]);
    releaseRoute();
    await delivered();
    expect(events.at(-1)).toEqual(['chrome.state', closed]);
    // A page editor's report wins over a late release: it is not cleared.
    const release = reportNoPage();
    const open: ChromeState = { ...closed, page: HOME, preview: { pending: false } };
    reportEditorChrome(open);
    release();
    await delivered();
    expect(events.at(-1)).toEqual(['chrome.state', open]);
    reportEditorChrome(null);
  });

  test('chrome.state carries no title', async () => {
    await connected({ ...INIT, hostChrome: true });
    const closed = { page: null, save: null, preview: null, locale: null, peers: [], drafts: false };
    // Every editor names its page in its header; a route that did not load names nothing.
    const release = reportNoPage();
    reportEditorChrome({ ...closed, page: HOME, preview: { pending: false } });
    await delivered();
    const states = events.filter(([name]) => name === 'chrome.state').map(([, state]) => Object(state));
    expect(states.map((state) => 'title' in state)).toEqual([false, false]);
    reportEditorChrome(null);
    release();
  });

  test('without hostChrome in init the page keeps its own header and sends no chrome.state', async () => {
    const { config } = await connected();
    reportEditorChrome({
      page: HOME,
      save: null,
      preview: null,
      locale: null,
      peers: [],
      drafts: false,
    });
    await delivered();
    reportEditorChrome(null);

    expect('embeddedChrome' in config).toBe(false);
    expect(events).toEqual([]);
  });

  test('page conversion facts come with the init and follow the parent', async () => {
    const facts = { cliVersion: '0.2.4', site: 'default' };
    const { config } = await connected({ ...INIT, pageConversion: facts });
    expect(config.pageConversion).toEqual(facts);
    configureUI(config);

    outer.emit('pageConversion.changed', { pageConversion: { ...facts, routes: ['/', '/pricing', '/x"; rm'] } });
    await delivered();
    expect(getUIConfig().pageConversion?.routes).toEqual(['/', '/pricing']);

    outer.emit('pageConversion.changed', { pageConversion: null });
    await delivered();
    expect(getUIConfig().pageConversion).toBeUndefined();
  });

  test.each([false, true])('pending installation keeps the latest write refusal: cleared=%s', async (cleared) => {
    const { config } = await connected({ ...INIT, readOnly: { reason: 'Original restriction' } });
    outer.emit('readOnly.changed', { readOnly: cleared ? null : { reason: 'Access was revoked' } });
    await delivered();

    // start-editor-page installs this snapshot after the asynchronous site load.
    configureUI(config);
    expect(config.readOnly).toEqual(cleared ? undefined : { reason: 'Access was revoked' });
    expect(getUIConfig().readOnly).toEqual(cleared ? undefined : { reason: 'Access was revoked' });
  });

  test.each([false, true])('pending installation keeps the latest conversion facts: cleared=%s', async (cleared) => {
    const { config } = await connected({ ...INIT, pageConversion: { cliVersion: '0.2.4', site: 'old' } });
    outer.emit('pageConversion.changed', {
      pageConversion: cleared ? null : { cliVersion: '0.2.5', site: 'default', routes: ['/', '/pricing', '/x"; rm'] },
    });
    await delivered();

    configureUI(config);
    const expected = cleared ? undefined : { cliVersion: '0.2.5', site: 'default', routes: ['/', '/pricing'] };
    expect(config.pageConversion).toEqual(expected);
    expect(getUIConfig().pageConversion).toEqual(expected);
  });

  test("the parent's Save marks the page's own cached content or media stale", async () => {
    await connected();
    const client = new QueryClient();
    const keys = [
      ['content', 'abc'],
      ['sites', 'default', 'pages', 'en'],
      ['sites', 'default', 'pathname', '/'],
      ['asset-scope', 'hero.png'],
      ['media-issue', 'hero.png'],
    ];
    for (const key of keys) client.setQueryData(key, 1);
    const stale = () => keys.filter((key) => client.getQueryState(key)?.isInvalidated);
    // oxlint-disable-next-line no-underscore-dangle -- the browser global `CmsSpaApp` commits its client under.
    window.__QUERY_CLIENT__ = client;
    try {
      outer.emit('queries.stale', { queries: 'content' });
      outer.emit('queries.stale', { queries: 'everything' });
      await delivered();
      expect(stale()).toEqual([keys[0], keys[1]]);

      outer.emit('queries.stale', { queries: 'media' });
      await delivered();
      expect(stale()).toEqual([keys[0], keys[1], keys[3], keys[4]]);
    } finally {
      // oxlint-disable-next-line no-underscore-dangle -- the browser global `CmsSpaApp` commits its client under.
      delete window.__QUERY_CLIENT__;
      client.clear();
    }
  });

  test('media loads, preview opens and live-site opens are calls to the parent', async () => {
    const { config } = await connected();
    const blob = new Blob(['png']);
    const issue: MediaIssue = { kind: 'blocked', filename: 'hero.png', reason: 'Too large' };
    answers = new Map<string, Answer>([
      ['media.load', blob],
      ['preview.open', { ok: true }],
      ['site.open', { ok: true }],
      ['mediaBridge.getAssetScope', 'branch'],
      ['mediaBridge.getMediaIssue', issue],
    ]);

    expect(await config.loadMedia?.({ route: 'serve', path: 'uploads/hero.png' })).toBe(blob);
    expect(await config.openPreview?.({ path: '/about' })).toEqual({ ok: true });
    await config.openSiteUrl?.({ path: '/about' });
    expect(await config.mediaBridge?.getAssetScope({ filename: 'hero.png' })).toBe('branch');
    expect(await config.mediaBridge?.getMediaIssue({ filename: 'hero.png' })).toEqual(issue);
    expect(calls).toEqual([
      ['media.load', [{ route: 'serve', path: 'uploads/hero.png' }]],
      ['preview.open', [{ path: '/about' }]],
      ['site.open', [{ path: '/about' }]],
      ['mediaBridge.getAssetScope', [{ filename: 'hero.png' }]],
      ['mediaBridge.getMediaIssue', [{ filename: 'hero.png' }]],
    ]);
  });

  test.each([null, {}, 'unavailable', 'unexpected', 7])(
    'rejects malformed successful preview capability %j at the port boundary',
    async (previewCapability) => {
      const { config } = await connected();
      answers.set('preview.open', { ok: true, previewCapability });
      await expect(config.openPreview?.({ path: '/about' })).rejects.toThrow('unexpected value');
    },
  );

  test.each([
    {},
    { previewCapability: undefined },
    { previewCapability: 'available' },
    { previewCapability: 'unknown' },
  ])('accepts the optional successful preview proof %j at the port boundary', async (proof) => {
    const { config } = await connected();
    answers.set('preview.open', { ok: true, ...proof });
    expect(await config.openPreview?.({ path: '/about' })).toEqual({ ok: true, ...proof });
  });

  test.each([null, 'available', 7])(
    'rejects malformed refusal capability %j at the port boundary',
    async (previewCapability) => {
      const { config } = await connected();
      answers.set('preview.open', { ok: false, reason: 'not-deployed', message: 'No preview.', previewCapability });
      await expect(config.openPreview?.({ path: '/about' })).rejects.toThrow('unexpected value');
    },
  );

  test.each([{}, { previewCapability: undefined }, { previewCapability: 'unknown' }])(
    'accepts a session restriction without site authority %j at the port boundary',
    async (proof) => {
      const { config } = await connected();
      const answer: PreviewOpenResult = {
        ok: false,
        reason: 'not-allowed',
        message: 'Preview is not available in a support session.',
        ...proof,
      };
      answers.set('preview.open', answer);
      expect(await config.openPreview?.({ path: '/about' })).toEqual(answer);
      expect(config.previewCapability).toBe('available');
    },
  );

  test.each(['available', 'unavailable', null, 7])(
    'rejects session restriction site authority %j at the port boundary',
    async (previewCapability) => {
      const { config } = await connected();
      answers.set('preview.open', {
        ok: false,
        reason: 'not-allowed',
        message: 'Preview is not available in a support session.',
        previewCapability,
      });
      await expect(config.openPreview?.({ path: '/about' })).rejects.toThrow('unexpected value');
    },
  );

  test('an answer that is not what the call promises is refused', async () => {
    const { config } = await connected();
    answers = new Map<string, Answer>([
      ['media.load', { size: 3 }],
      ['preview.open', { size: 3 }],
    ]);

    await Promise.resolve(expect(config.loadMedia?.({ route: 'serve', path: 'hero.png' })).rejects.toThrow());
    await Promise.resolve(expect(config.openPreview?.({ path: '/about' })).rejects.toThrow());
    await Promise.resolve(expect(config.mediaBridge?.getMediaIssue({ filename: 'hero.png' })).rejects.toThrow());
  });

  test('with draft tools, each tool is a call to the parent with the one argument it took', async () => {
    const { config } = await connected({ ...INIT, draftTools: true });
    const conflict: PageConflict = {
      anchor: 'title',
      base: 'Sale',
      ours: 'Spring sale',
      theirs: undefined,
      valueId: 'v1',
      source: 'github',
      authorLabel: 'Ben',
      createdAt: 1,
    };
    const version = { snapshotId: 's1', reason: 'discard', authors: ['Ann'], at: 1, expiresAt: 2, restorable: true };
    answers = new Map<string, Answer>([
      ['conflicts.list', [conflict]],
      ['conflicts.resolve', { ok: false, reason: 'changed' }],
      ['pages.discard', { ok: true }],
      ['snapshots.list', [version]],
      ['snapshots.restore', { ok: true, kept: ['title'] }],
      ['listPageNotes', [{ ...PAGE_REF, note: 'Waiting for review' }]],
    ]);
    const resolve = {
      ...PAGE_REF,
      anchor: 'title',
      valueId: 'v1',
      expectedCurrent: 'Spring sale',
      choice: 'mine' as const,
    };

    expect(await config.draftTools?.listConflicts(PAGE_REF)).toEqual([conflict]);
    expect(await config.draftTools?.resolveConflict(resolve)).toEqual({ ok: false, reason: 'changed' });
    expect(await config.draftTools?.discardPage(PAGE_REF)).toEqual({ ok: true });
    expect(await config.draftTools?.listVersions(PAGE_REF)).toEqual([version]);
    expect(await config.draftTools?.restoreVersion({ snapshotId: 's1' })).toEqual({ ok: true, kept: ['title'] });
    expect(await config.draftTools?.listPageNotes()).toEqual([{ ...PAGE_REF, note: 'Waiting for review' }]);
    expect(calls).toEqual([
      ['conflicts.list', [PAGE_REF]],
      ['conflicts.resolve', [resolve]],
      ['pages.discard', [PAGE_REF]],
      ['snapshots.list', [PAGE_REF]],
      ['snapshots.restore', [{ snapshotId: 's1' }]],
      ['listPageNotes', []],
    ]);
  });

  test('page notes are none when the parent refuses the call or answers something else', async () => {
    const { config } = await connected({ ...INIT, draftTools: true });
    answers = new Map<string, Answer>([['listPageNotes', new Error('Method not allowed: listPageNotes')]]);
    expect(await config.draftTools?.listPageNotes()).toEqual([]);
    answers = new Map<string, Answer>([['listPageNotes', [{ site: 's' }]]]);
    expect(await config.draftTools?.listPageNotes()).toEqual([]);
  });

  test('the publish date note is a call to the parent, and none when the parent refuses or answers something else', async () => {
    const { config } = await connected();
    answers = new Map<string, Answer>([['pageSettings.publishDateNote', 'Goes live later.']]);
    expect(await config.publishDateNote?.()).toBe('Goes live later.');
    answers = new Map<string, Answer>([['pageSettings.publishDateNote', new Error('Method not allowed')]]);
    expect(await config.publishDateNote?.()).toBeNull();
    answers = new Map<string, Answer>([['pageSettings.publishDateNote', 42]]);
    expect(await config.publishDateNote?.()).toBeNull();
    expect(calls).toContainEqual(['pageSettings.publishDateNote', []]);
  });

  test('without draft tools in init there are none', async () => {
    const { config } = await connected();
    expect(config.draftTools).toBeUndefined();
  });

  test('a draft-tools write the parent refused is refused, a lost or malformed answer unknown; a bad list rejects', async () => {
    const { config } = await connected({ ...INIT, draftTools: true });
    answers = new Map<string, Answer>([
      ['conflicts.list', [{ anchor: 'title' }]],
      ['pages.discard', { ok: false, reason: 'gone-fishing' }],
      ['snapshots.restore', new Error('channel closed')],
      ['conflicts.resolve', new RpcError('Editing is paused', 'method_not_allowed')],
    ]);

    await Promise.resolve(expect(config.draftTools?.listConflicts(PAGE_REF)).rejects.toThrow());
    expect(await config.draftTools?.discardPage(PAGE_REF)).toEqual({ ok: false, reason: 'unknown' });
    expect(await config.draftTools?.restoreVersion({ snapshotId: 's1' })).toEqual({ ok: false, reason: 'unknown' });
    const resolve = { ...PAGE_REF, anchor: 'title', valueId: 'v1', expectedCurrent: 'x', choice: 'mine' as const };
    expect(await config.draftTools?.resolveConflict(resolve)).toEqual({
      ok: false,
      reason: 'refused',
      message: 'Editing is paused',
    });
  });
});
