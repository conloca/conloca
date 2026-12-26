/// <reference lib="dom" />
/** What an open local editor does as Vite's browser client tells it of a reload or an update. */
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contentChangeListener } from '../src/plugin-spa.js';

type Listener = () => Promise<void> | undefined;

declare global {
  var hotOfListener: { on: (event: string, listener: Listener) => void; send: () => void } | undefined;
}

let dir: string;
let listeners: Map<string, Listener>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reload-listener-'));
  listeners = new Map();
  globalThis.hotOfListener = { on: (event, listener) => void listeners.set(event, listener), send: () => {} };
  const file = join(dir, 'listener.mjs');
  await writeFile(file, contentChangeListener().replace(/import\.meta\.hot/g, 'globalThis.hotOfListener'));
  await import(file);
});

afterEach(async () => {
  globalThis.hotOfListener = undefined;
  document.body.replaceChildren();
  await rm(dir, { recursive: true, force: true });
});

/** Vite waits for the answer of `event`'s listener; says whether it goes on by now. */
async function tell(event: string) {
  let goesOn = false;
  void Promise.resolve(listeners.get(event)?.()).then(() => {
    goesOn = true;
  });
  await Bun.sleep(5);
  return () => goesOn;
}

/** An editor with unsaved text, as `ReloadHold` answers for it. */
function holdReloads() {
  const saved = Promise.withResolvers<void>();
  const hold = (event: Event) => {
    if (event instanceof CustomEvent && Array.isArray(event.detail)) event.detail.push(saved.promise);
  };
  window.addEventListener('conloca:before-reload', hold);
  void saved.promise.then(() => window.removeEventListener('conloca:before-reload', hold));
  return saved.resolve;
}

/** Vite's own overlay element, which its `close` takes away. */
function showError() {
  const overlay = document.createElement('vite-error-overlay');
  Object.assign(overlay, { close: () => overlay.remove() });
  document.body.append(overlay);
}

test.each([
  ['a reload', 'vite:beforeFullReload', false],
  [
    'the first update while an error covers the editor, for which Vite loads the page again,',
    'vite:beforeUpdate',
    true,
  ],
])('%s waits for unsaved text', async (_, event, error) => {
  if (error) showError();
  const save = holdReloads();
  const goesOn = await tell(event);
  expect(goesOn()).toBe(false);
  // Neither over the text nor, for Vite, a reason to load the page again.
  expect(document.querySelector('vite-error-overlay')).toBeNull();
  save();
  await Bun.sleep(5);
  expect(goesOn()).toBe(true);
});

test.each([
  ['by Vite when nobody was asked', false, 0],
  ['also after its author answered the browser to stay, when Vite no longer does', true, 1],
])('a restart of the server loads the page again once the text is saved, %s', async (_, asked, own) => {
  const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
  const serverIsBack = spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
  try {
    const save = holdReloads();
    const goesOn = await tell('vite:ws:disconnect');
    const unload = new Event('beforeunload', { cancelable: true });
    if (asked) unload.preventDefault();
    window.dispatchEvent(unload);
    await Bun.sleep(5);
    expect(goesOn()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    save();
    await Bun.sleep(5);
    expect(goesOn()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(own);
  } finally {
    reload.mockRestore();
    serverIsBack.mockRestore();
  }
});

test('updates that do not load the page again reach the editor while text is unsaved', async () => {
  const save = holdReloads();
  expect((await tell('vite:beforeUpdate'))()).toBe(true);
  showError();
  expect((await tell('vite:beforeUpdate'))()).toBe(true);
  save();
});
