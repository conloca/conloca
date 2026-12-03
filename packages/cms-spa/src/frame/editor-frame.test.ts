import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { type FakePort, fakePortPair } from '../../test/fake-ports.js';
import type { PageConflict } from '../draft-tools.js';
import { notifyEditorDirtyChanged, registerEditorFlushHandler } from '../editor-flush.js';
import type { LiveStatus } from '../live/messages.js';
import type { MediaIssue } from '../media/types.js';
import { THEME_CHANGED_EVENT, THEME_STORAGE_KEY } from '../theme.js';
import { configureUI, getUIConfig } from '../ui-config.js';
import { type FrameChannel, openFrameChannel, RpcError } from './channel.js';
import { connectEditorFrame } from './editor-frame.js';
import type { ControlMessage, Init, PreviewOpenResult, SiteOpenResult } from './protocol.js';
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
});

async function connected(init: Init = INIT) {
  const frame = connectEditorFrame(page);
  outer.post(init);
  return frame;
}

describe('connecting the editor to its parent frame', () => {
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
