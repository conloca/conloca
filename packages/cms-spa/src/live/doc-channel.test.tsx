import { afterEach, describe, expect, it } from 'bun:test';
import { hydrateDoc, serializeDoc } from '@conloca/content-api/ydoc';
import { act, cleanup, render } from '@testing-library/react';
import * as Y from 'yjs';
import { createFakeDocChannel } from '../../test/fake-doc-channel.js';
import { fakePortPair } from '../../test/fake-ports.js';
import { type FrameChannel, openFrameChannel, RpcError } from '../frame/channel.js';
import { configureUI } from '../ui-config.js';
import {
  createDocChannel,
  type DocChannel,
  type FrameDocChannel,
  type FrameLiveDoc,
  LOCAL_ORIGIN,
  useDocChannel,
} from './doc-channel.js';
import type { DocOpenRequest, LiveStatus } from './messages.js';
import { anyHeld, flushLive, heldContent, type LiveDocState, useLiveDoc } from './use-live.js';

const REQ: DocOpenRequest = { kind: 'data', id: 'd1', locale: 'en' };
const SIZE_REFUSED: LiveStatus = {
  connection: 'read-only',
  pending: true,
  persisted: true,
  readOnly: { status: 413, code: 'update-too-large-unsaved' },
  deletedExport: null,
};
/** Yields one macrotask, so port messages, promise chains and React effects queued so far run; no wall-clock wait. */
const delivered = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function localEdit(live: FrameLiveDoc, key: string, value: string): void {
  live.doc.transact(() => live.doc.getMap('data').set(key, value), LOCAL_ORIGIN);
}

/** `useLiveDoc`'s latest state, as a probe saw it. */
interface SeenDoc {
  state: LiveDocState;
}

/** Mounts `useLiveDoc` and hands back its latest state. */
function mountLiveDoc(channel: DocChannel, req: DocOpenRequest = REQ) {
  configureUI({ docChannel: channel });
  const seen: SeenDoc = { state: { state: 'loading' } };
  function Probe() {
    seen.state = useLiveDoc(req);
    return null;
  }
  const view = render(<Probe />);
  return { seen, unmount: () => view.unmount() };
}

function readyLive(state: LiveDocState): FrameLiveDoc {
  if (state.state !== 'ready') throw new Error(`not ready: ${state.state}`);
  return state.live;
}

/**
 * A parent that, like the host, takes one of the frame's two doc slots as an open of a page arrives and refuses a third
 * with `rate_limited` at once; another open of a page it holds answers that page's key and takes no slot. It answers an
 * open a macrotask later, or on `releaseOpens()` with `holdOpen`; the open of `failing` fails then and frees its slot.
 * `log` lists the opens (by id), closes and edits (by key) in arrival order; an edit under a closed key is dropped.
 */
function cappedParent(options: { holdOpen?: boolean; failing?: string } = {}) {
  const log: string[] = [];
  /** The open pages by id: each holds a slot under one key. */
  const pages = new Map<string, { docKey: string; generation: number }>();
  const isOpen = (docKey: string) => [...pages.values()].some((page) => page.docKey === docKey);
  const waiting: (() => void)[] = [];
  let generation = 0;
  const frame: FrameChannel = {
    async call(method, args = []) {
      const [arg] = args;
      if (typeof arg !== 'object' || arg === null) throw new Error(`${method} takes an object`);
      if (method === 'doc.close' && 'docKey' in arg && typeof arg.docKey === 'string') {
        log.push(`close ${arg.docKey}`);
        for (const [id, page] of pages) if (page.docKey === arg.docKey) pages.delete(id);
        return undefined;
      }
      if (method !== 'doc.open' || !('id' in arg) || typeof arg.id !== 'string')
        throw new Error(`unexpected ${method}`);
      log.push(`open ${arg.id}`);
      let page = pages.get(arg.id);
      if (!page) {
        if (pages.size >= 2) throw new RpcError('at most 2 docs open at once', 'rate_limited');
        generation += 1;
        page = { docKey: `data:web:${arg.id}:en#${generation}`, generation };
        pages.set(arg.id, page);
      }
      await (options.holdOpen ? new Promise<void>((resolve) => waiting.push(resolve)) : delivered());
      if (arg.id === options.failing) {
        pages.delete(arg.id);
        throw new Error('Content not found');
      }
      return { ...page, update: Y.encodeStateAsUpdate(new Y.Doc()), user: { id: 'u1', name: 'Ann' } };
    },
    emit(name, payload) {
      if (name !== 'doc.update' || typeof payload !== 'object' || payload === null || !('docKey' in payload)) return;
      if (typeof payload.docKey === 'string') log.push(`${isOpen(payload.docKey) ? 'edit' : 'drop'} ${payload.docKey}`);
    },
    post() {},
    close() {},
  };
  return {
    channel: createDocChannel(frame),
    log,
    releaseOpens() {
      for (const release of waiting.splice(0)) release();
    },
  };
}

afterEach(() => {
  cleanup();
  configureUI({ docChannel: undefined });
});

describe('frame doc channel', () => {
  it('mirrors a parent doc into the frame and sends only local edits back', async () => {
    const fake = createFakeDocChannel({ data: { title: 'A' } });
    const live = await fake.channel.open(REQ);
    expect(serializeDoc(live.doc).data).toEqual({ title: 'A' });
    fake.parentEdit(live.docKey, (doc) => doc.getMap('data').set('title', 'B'));
    expect(serializeDoc(live.doc).data).toEqual({ title: 'B' });
    expect(fake.updates()).toHaveLength(0);
    localEdit(live, 'title', 'C');
    expect(fake.updates()).toHaveLength(1);
    expect(serializeDoc(fake.parent(live.docKey)).data).toEqual({ title: 'C' });
  });

  it('returns no channel when the parent sent no docChannel', () => {
    configureUI({ docChannel: undefined });
    let seen: DocChannel | null | undefined;
    function Probe() {
      seen = useDocChannel();
      return null;
    }
    render(<Probe />);
    expect(seen).toBeNull();
  });

  it('carries update bytes across the port unchanged', async () => {
    const [pagePort, outerPort] = fakePortPair();
    const server = hydrateDoc({ data: { title: 'A' } });
    const opened = Y.encodeStateAsUpdate(server);
    const received: Uint8Array[] = [];
    const outer = openFrameChannel(outerPort, {
      call: async () => ({
        docKey: 'data:web:d1:en#1',
        generation: 1,
        update: opened,
        user: { id: 'u1', name: 'Ann' },
      }),
      event: (name, payload) => {
        if (name === 'doc.update' && typeof payload === 'object' && payload !== null && 'update' in payload) {
          if (payload.update instanceof Uint8Array) received.push(payload.update);
        }
      },
    });
    let docChannel: FrameDocChannel | undefined;
    const page = openFrameChannel(pagePort, { event: (name, payload) => docChannel?.receive(name, payload) });
    docChannel = createDocChannel(page);
    const live = await docChannel.open(REQ);
    expect(Y.encodeStateAsUpdate(live.doc)).toEqual(Y.encodeStateAsUpdate(server));
    const sent: Uint8Array[] = [];
    live.doc.on('update', (update: Uint8Array) => sent.push(update));
    localEdit(live, 'title', 'B');
    await delivered();
    expect(received).toEqual(sent);
    const parentEdit = new Y.Doc();
    Y.applyUpdate(parentEdit, Y.encodeStateAsUpdate(live.doc));
    const before = Y.encodeStateVector(parentEdit);
    parentEdit.getMap('data').set('title', 'C');
    outer.emit('doc.update', { docKey: live.docKey, update: Y.encodeStateAsUpdate(parentEdit, before) });
    await delivered();
    expect(live.doc.getMap('data').get('title')).toBe('C');
    outer.close();
    page.close();
  });

  it('ignores doc events while no doc channel is open, as an old frame does', () => {
    const fake = createFakeDocChannel({ data: {} });
    expect(() => fake.channel.receive('doc.update', { docKey: 'nope', update: new Uint8Array([1]) })).not.toThrow();
    expect(fake.channel.receive('doc.unknown', {})).toBe(false);
    expect(fake.channel.receive('doc.replaced', { docKey: 'nope', next: null })).toBe(true);
  });

  it('keeps sending old-key edits after doc.replaced until the binding moves, then closes the old key', async () => {
    const fake = createFakeDocChannel({ data: { title: 'A' } });
    const { seen } = mountLiveDoc(fake.channel);
    await act(delivered);
    const first = readyLive(seen.state);
    // Registered after the hook's own listener: it runs before React re-renders, while the binding is still on k1.
    const oldKeyEdits: (string | undefined)[] = [];
    fake.channel.on('replaced', () => {
      localEdit(first, 'old', 'x');
      oldKeyEdits.push(fake.updates().at(-1)?.docKey);
    });
    act(() => {
      fake.replace(first.docKey, { data: { title: 'reset' } });
    });
    expect(oldKeyEdits).toEqual([first.docKey]);
    await act(delivered);
    const second = readyLive(seen.state);
    expect(second.docKey).not.toBe(first.docKey);
    expect(fake.closes()).toEqual([first.docKey]);
    // Destroyed, then closed: nothing more goes out under the old key.
    expect(first.doc.isDestroyed).toBe(true);
  });

  it('closes a replica replaced again before the binding moved, so a later refusal reopens the newest', async () => {
    const fake = createFakeDocChannel({ data: { title: 'A' } });
    const view = mountLiveDoc(fake.channel);
    await act(delivered);
    const first = readyLive(view.seen.state);
    let middle = '';
    let last = '';
    act(() => {
      middle = fake.replace(first.docKey, { data: { title: 'b' } });
      last = fake.replace(middle, { data: { title: 'c' } });
    });
    await act(delivered);
    const bound = readyLive(view.seen.state);
    expect(bound.docKey).toBe(last);
    expect(fake.closes()).toEqual([middle, first.docKey]);
    localEdit(bound, 'mine', 'huge');
    act(() => {
      fake.channel.receive('live.status', SIZE_REFUSED);
    });
    view.unmount();
    const again = mountLiveDoc(fake.channel);
    await act(delivered);
    expect(readyLive(again.seen.state)).toBe(bound);
  });

  it('fails the open with the cap message and writes nothing', async () => {
    const fake = createFakeDocChannel({ data: {} }, { refuseOpen: new RpcError('at most 2 docs', 'rate_limited') });
    const { seen } = mountLiveDoc(fake.channel);
    await act(delivered);
    expect(seen.state).toEqual({ state: 'failed', message: 'Close the other open fragment to edit this one.' });
    expect(fake.updates()).toHaveLength(0);
  });

  it('three quick opens: the third succeeds once the cancelled ones are closed', async () => {
    const parent = cappedParent();
    const first = new AbortController();
    const second = new AbortController();
    void parent.channel.open({ ...REQ, id: 'a' }, first.signal).catch(() => {});
    void parent.channel.open({ ...REQ, id: 'b' }, second.signal).catch(() => {});
    first.abort();
    second.abort();
    const live = await parent.channel.open({ ...REQ, id: 'c' });
    expect(live.docKey).toBe('data:web:c:en#3');
    // Refused while both cancelled opens held their slots, then sent once more after both closed.
    expect(parent.log).toEqual([
      'open a',
      'open b',
      'open c',
      'close data:web:a:en#1',
      'close data:web:b:en#2',
      'open c',
    ]);
  });

  it('sends the next open at once on a quick switch', async () => {
    const parent = cappedParent();
    const cancel = new AbortController();
    const cancelled = parent.channel.open({ ...REQ, id: 'a' }, cancel.signal);
    cancel.abort();
    const next = parent.channel.open({ ...REQ, id: 'b' });
    expect(parent.log).toEqual(['open a', 'open b']);
    const [, opened] = await Promise.allSettled([cancelled, next]);
    expect(opened).toMatchObject({ status: 'fulfilled', value: { docKey: 'data:web:b:en#2' } });
    expect(parent.log).toEqual(['open a', 'open b', 'close data:web:a:en#1']);
  });

  it('sends no retry for an open cancelled while it waited, so the next open gets the slot', async () => {
    const parent = cappedParent({ holdOpen: true });
    const page = parent.channel.open({ ...REQ, id: 'p' });
    parent.releaseOpens();
    await page;
    const clickA = new AbortController();
    const clickB = new AbortController();
    void parent.channel.open({ ...REQ, id: 'a' }, clickA.signal).catch(() => {});
    clickA.abort();
    void parent.channel.open({ ...REQ, id: 'b' }, clickB.signal).catch(() => {});
    await delivered();
    // b was refused and waits for a to close; the user moves on before a answers.
    clickB.abort();
    const last = parent.channel.open({ ...REQ, id: 'c' });
    await delivered();
    parent.releaseOpens();
    await delivered();
    parent.releaseOpens();
    expect((await last).docKey).toBe('data:web:c:en#3');
    expect(parent.log).toEqual(['open p', 'open a', 'open b', 'open c', 'close data:web:a:en#2', 'open c']);
  });

  it('retries a refused open once a cancelled open failed instead of opening', async () => {
    const parent = cappedParent({ failing: 'a' });
    await parent.channel.open({ ...REQ, id: 'p' });
    const cancel = new AbortController();
    void parent.channel.open({ ...REQ, id: 'a' }, cancel.signal).catch(() => {});
    cancel.abort();
    const live = await parent.channel.open({ ...REQ, id: 'c' });
    expect(live.docKey).toBe('data:web:c:en#3');
    expect(parent.log).toEqual(['open p', 'open a', 'open c', 'open c']);
  });

  it('shows the cap message when another open takes the slot a cancelled open freed', async () => {
    const parent = cappedParent();
    await parent.channel.open({ ...REQ, id: 'p' });
    const cancel = new AbortController();
    void parent.channel.open({ ...REQ, id: 'a' }, cancel.signal).catch(() => {});
    // Refused like the editor's open below, and first in line for the slot once a closes.
    const rival = parent.channel.open({ ...REQ, id: 'b' });
    const { seen } = mountLiveDoc(parent.channel, { ...REQ, id: 'c' });
    cancel.abort();
    await act(async () => {
      await rival;
    });
    expect(seen.state).toEqual({ state: 'failed', message: 'Close the other open fragment to edit this one.' });
    // One retry only: c went out exactly twice.
    expect(parent.log).toEqual(['open p', 'open a', 'open b', 'open c', 'close data:web:a:en#2', 'open b', 'open c']);
  });

  it('keeps the key of a page the user went back to before its cancelled open answered', async () => {
    const parent = cappedParent();
    const leaveA = new AbortController();
    const leaveB = new AbortController();
    void parent.channel.open({ ...REQ, id: 'a' }, leaveA.signal).catch(() => {});
    leaveA.abort();
    void parent.channel.open({ ...REQ, id: 'b' }, leaveB.signal).catch(() => {});
    leaveB.abort();
    const back = await parent.channel.open({ ...REQ, id: 'a' });
    localEdit(back, 'title', 'kept');
    // Both opens of a got its one key: the cancelled one leaves it to the open that holds it.
    expect(parent.log).toEqual(['open a', 'open b', 'open a', 'close data:web:b:en#2', 'edit data:web:a:en#1']);
  });

  it('keeps the key of a live page when a second open of it is cancelled', async () => {
    const parent = cappedParent();
    const live = await parent.channel.open({ ...REQ, id: 'a' });
    const cancel = new AbortController();
    const second = parent.channel.open({ ...REQ, id: 'a' }, cancel.signal);
    cancel.abort();
    expect(
      await second.then(
        () => 'opened',
        (error: Error) => error.name,
      ),
    ).toBe('AbortError');
    localEdit(live, 'title', 'kept');
    // The second open got the live replica's key: closing it would drop every later edit of the page.
    expect(parent.log).toEqual(['open a', 'open a', 'edit data:web:a:en#1']);
  });

  it('fails at once, without a retry, an open refused for another reason while cancelled opens settle', async () => {
    const parent = cappedParent({ holdOpen: true, failing: 'c' });
    const cancel = new AbortController();
    void parent.channel.open({ ...REQ, id: 'a' }, cancel.signal).catch(() => {});
    cancel.abort();
    const failed = parent.channel.open({ ...REQ, id: 'c' }).then(
      () => 'opened',
      (error: Error) => error.message,
    );
    parent.releaseOpens();
    expect(await Promise.race([failed, delivered().then(() => 'still waiting')])).toBe('Content not found');
    expect(parent.log).toEqual(['open a', 'open c', 'close data:web:a:en#1']);
  });

  it('fails the open with the error the channel gives otherwise', async () => {
    const fake = createFakeDocChannel({ data: {} }, { refuseOpen: new Error('Content not found') });
    const { seen } = mountLiveDoc(fake.channel);
    await act(delivered);
    expect(seen.state).toEqual({ state: 'failed', message: 'Content not found' });
  });

  it('reports a null status until the first live.status event', () => {
    const fake = createFakeDocChannel({ data: {} });
    expect(fake.channel.status()).toBeNull();
    const status: LiveStatus = {
      connection: 'connected',
      pending: false,
      persisted: true,
      readOnly: null,
      deletedExport: null,
    };
    fake.channel.receive('live.status', status);
    expect(fake.channel.status()).toEqual(status);
  });

  it('holds every replica on a size refusal that arrives beside a notice', async () => {
    const fake = createFakeDocChannel({ data: {} });
    const live = await fake.channel.open(REQ);
    const status: LiveStatus = {
      ...SIZE_REFUSED,
      notice: { kind: 'unreported', message: 'The editor is holding changes it could not report.' },
    };
    fake.channel.receive('live.status', status);
    expect(live.held).toBe(true);
    expect(fake.channel.status()).toEqual(status);
  });

  it('answers flush with the parent answer, never its own ok', async () => {
    const fake = createFakeDocChannel({ data: {} }, { flush: async () => ({ ok: false, message: 'Syncing…' }) });
    configureUI({ docChannel: fake.channel });
    expect(await flushLive()).toEqual({ ok: false, message: 'Syncing…' });
  });

  it('answers not ok when the flush call rejects', async () => {
    const fake = createFakeDocChannel(
      { data: {} },
      {
        flush: async () => {
          throw new Error('port closed');
        },
      },
    );
    configureUI({ docChannel: fake.channel });
    expect(await flushLive()).toEqual({ ok: false, message: 'port closed' });
  });

  it('closes a late open result', async () => {
    const fake = createFakeDocChannel({ data: {} }, { holdOpen: true });
    const { unmount } = mountLiveDoc(fake.channel);
    unmount();
    fake.releaseOpens();
    await act(delivered);
    expect(fake.closes()).toHaveLength(1);
    expect(fake.channel.live(fake.closes()[0] ?? '')).toBeUndefined();
  });

  it('holds a closed replica whose last edit the parent refuses before it answers the close', async () => {
    const fake = createFakeDocChannel({ data: {} });
    const live = await fake.channel.open(REQ);
    localEdit(live, 'title', 'huge');
    live.close();
    // The refusal of that edit was on its way before the close: it arrives ahead of the close's answer.
    fake.channel.receive('live.status', SIZE_REFUSED);
    await delivered();
    expect(live.held).toBe(true);
    expect(live.doc.isDestroyed).toBe(false);
    expect(await fake.channel.open(REQ)).toBe(live);
    localEdit(live, 'title', 'more');
    expect(fake.updates()).toHaveLength(1);
  });

  it('sends nothing from a closing replica and no longer hands it out', async () => {
    const fake = createFakeDocChannel({ data: {} });
    const live = await fake.channel.open(REQ);
    live.close();
    // Before the parent answers the close: the replica is still alive, but it is no longer the editor's.
    expect(live.doc.isDestroyed).toBe(false);
    expect(fake.channel.live(live.docKey)).toBeUndefined();
    localEdit(live, 'title', 'late');
    expect(fake.updates()).toHaveLength(0);
  });

  it('reopens the newest held replica when a refusal holds the old one in its close window too', async () => {
    const fake = createFakeDocChannel({ data: { title: 'A' } });
    const first = await fake.channel.open(REQ);
    const nextKey = fake.replace(first.docKey, { data: { title: 'reset' } });
    const next = fake.channel.live(nextKey);
    if (!next) throw new Error('doc.replaced built no replica');
    // The binding moved: the old replica closes, and a refusal arrives before the parent answers that close.
    first.close();
    fake.channel.receive('live.status', SIZE_REFUSED);
    await delivered();
    expect([first.held, next.held]).toEqual([true, true]);
    expect(await fake.channel.open(REQ)).toBe(next);
  });

  it('owes nothing after the port closes', async () => {
    const fake = createFakeDocChannel({ data: {} });
    const live = await fake.channel.open(REQ);
    localEdit(live, 'title', 'mine');
    // Emitted in the same tick as the edit: the parent has it before any port can close.
    expect(fake.updates()).toHaveLength(1);
    expect(serializeDoc(fake.parent(live.docKey)).data).toEqual({ title: 'mine' });
  });

  it('keeps a refused replica through rebind and unmount', async () => {
    const fake = createFakeDocChannel({ data: { title: 'A' } }, { flush: async () => ({ ok: true }) });
    const view = mountLiveDoc(fake.channel);
    await act(delivered);
    const first = readyLive(view.seen.state);
    localEdit(first, 'title', 'huge');
    act(() => {
      fake.channel.receive('live.status', SIZE_REFUSED);
    });
    expect(first.held).toBe(true);
    expect(fake.held()).toEqual([
      { docKey: first.docKey, held: true, message: 'This change is too large to keep. Copy it out before reloading' },
    ]);
    let nextKey = '';
    act(() => {
      nextKey = fake.replace(first.docKey, { data: { title: 'reset' } });
    });
    await act(delivered);
    expect(readyLive(view.seen.state)).toBe(first);
    fake.parentEdit(nextKey, (doc) => doc.getMap('data').set('title', 'remote'));
    expect(first.doc.getMap('data').get('title')).toBe('huge');
    expect(await flushLive()).toEqual({
      ok: false,
      message: 'This change is too large to keep. Copy it out before reloading',
    });
    expect(anyHeld()).toBe(true);
    view.unmount();
    expect(first.doc.isDestroyed).toBe(false);
    expect(fake.closes()).toEqual([]);
    const again = mountLiveDoc(fake.channel);
    await act(delivered);
    expect(readyLive(again.seen.state)).toBe(first);
    expect(heldContent(first.docKey)).toEqual({ data: { title: 'huge' } });
    const fragment = await fake.channel.open({ kind: 'data', id: 'd2', locale: 'en' });
    expect(fragment.held).toBe(true);
  });

  it('retries a capped open once an in-flight replica close frees a slot', async () => {
    const openKeys = new Set<string>();
    const pendingCloses: Array<() => void> = [];
    let seq = 0;
    const empty = Y.encodeStateAsUpdate(hydrateDoc({ data: {} }));
    const ch = createDocChannel({
      async call(name: string, args: unknown[]) {
        if (name === 'doc.open') {
          const req = args[0] as DocOpenRequest;
          const existing = [...openKeys].find((k) => k.startsWith(`${req.id}#`));
          if (existing) return { docKey: existing, update: empty, generation: 1, user: { id: 'u1', name: 'Ann' } };
          if (openKeys.size >= 2) {
            const err = Object.assign(new Error('rate_limited'), { code: 'rate_limited' });
            throw err;
          }
          const docKey = `${req.id}#${++seq}`;
          openKeys.add(docKey);
          return { docKey, update: empty, generation: 1, user: { id: 'u1', name: 'Ann' } };
        }
        if (name === 'doc.close') {
          const { docKey } = args[0] as { docKey: string };
          await new Promise<void>((resolve) =>
            pendingCloses.push(() => {
              openKeys.delete(docKey);
              resolve();
            }),
          );
          return { ok: true };
        }
        return undefined;
      },
      emit() {},
    });

    await ch.open({ ...REQ, id: 'a' });
    const b = await ch.open({ ...REQ, id: 'b' });
    b.close();
    const openingC = ch.open({ ...REQ, id: 'c' });
    await delivered();
    while (pendingCloses.length > 0) pendingCloses.shift()?.();
    const c = await openingC;
    expect(c.docKey).toBe('c#3');
  });

  it('closes a doc.replaced key that arrives while the replaced replica is already closing', async () => {
    const openKeys = new Set<string>();
    const pendingCloses: Array<() => void> = [];
    const empty = Y.encodeStateAsUpdate(hydrateDoc({ data: {} }));
    const ch = createDocChannel({
      async call(name: string, args: unknown[]) {
        if (name === 'doc.open') {
          openKeys.add('a#1');
          return { docKey: 'a#1', update: empty, generation: 1, user: { id: 'u1', name: 'Ann' } };
        }
        if (name === 'doc.close') {
          const { docKey } = args[0] as { docKey: string };
          await new Promise<void>((resolve) =>
            pendingCloses.push(() => {
              openKeys.delete(docKey);
              resolve();
            }),
          );
          return { ok: true };
        }
        return undefined;
      },
      emit() {},
    });

    const a = await ch.open({ ...REQ, id: 'a' });
    const replaced: string[] = [];
    ch.on('replaced', (e) => replaced.push(e.live.docKey));
    a.close();
    openKeys.add('a#2');
    ch.receive('doc.replaced', {
      docKey: 'a#1',
      next: { docKey: 'a#2', update: empty, generation: 2, user: { id: 'u1', name: 'Ann' } },
    });
    while (pendingCloses.length > 0) pendingCloses.shift()?.();
    await delivered();
    while (pendingCloses.length > 0) pendingCloses.shift()?.();
    expect(replaced).toEqual([]);
    expect([...openKeys]).toEqual([]);
  });

  it('closes a key deferred by an aborted open if the surviving open of the same page fails', async () => {
    const openKeys = new Set<string>();
    let calls = 0;
    const empty = Y.encodeStateAsUpdate(hydrateDoc({ data: {} }));
    const ch = createDocChannel({
      async call(name: string, args: unknown[]) {
        if (name === 'doc.open') {
          calls++;
          if (calls === 1) {
            openKeys.add('a#1');
            return { docKey: 'a#1', update: empty, generation: 1, user: { id: 'u1', name: 'Ann' } };
          }
          await delivered();
          throw new Error('Content not found');
        }
        if (name === 'doc.close') {
          openKeys.delete((args[0] as { docKey: string }).docKey);
          return { ok: true };
        }
        return undefined;
      },
      emit() {},
    });

    const cancel = new AbortController();
    const first = ch.open({ ...REQ, id: 'a' }, cancel.signal).catch(() => {});
    const second = ch.open({ ...REQ, id: 'a' }).catch(() => {});
    cancel.abort();
    await Promise.all([first, second]);
    await delivered();
    expect([...openKeys]).toEqual([]);
  });

  it('preserves a held replica when a concurrent open of the same page resolves after it was held', async () => {
    const empty = Y.encodeStateAsUpdate(hydrateDoc({ data: {} }));
    let releaseSecond: (() => void) | undefined;
    let calls = 0;
    const ch = createDocChannel({
      async call(name: string) {
        if (name === 'doc.open') {
          calls++;
          if (calls === 2) await new Promise<void>((r) => (releaseSecond = r));
          return { docKey: 'a#1', update: empty, generation: 1, user: { id: 'u1', name: 'Ann' } };
        }
        return undefined;
      },
      emit() {},
    });

    const first = await ch.open({ ...REQ, id: 'a' });
    const secondOpen = ch.open({ ...REQ, id: 'a' });
    await delivered();
    // Hold the live replica with unsaved work while the second open is still in flight.
    first.doc.getMap('data').set('title', 'unsaved');
    first.hold('write failed');
    releaseSecond?.();
    const second = await secondOpen;
    expect(second).toBe(first);
    expect(second.held).toBe(true);
    expect(ch.heldContent('a#1')).toEqual({ data: { title: 'unsaved' } });
  });

  it('reports held work to the host when a write throws', async () => {
    const fake = createFakeDocChannel({ data: {} });
    const live = await fake.channel.open(REQ);
    live.hold('This change could not be applied. Copy your changes, then reload the page.');
    expect(fake.held()).toEqual([
      {
        docKey: live.docKey,
        held: true,
        message: 'This change could not be applied. Copy your changes, then reload the page.',
      },
    ]);
    localEdit(live, 'title', 'after');
    expect(fake.updates()).toHaveLength(0);
  });
});
