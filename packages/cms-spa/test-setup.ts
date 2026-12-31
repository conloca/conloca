// This file will be loaded by Bun before running tests
import { afterEach, expect, mock, setDefaultTimeout } from 'bun:test';
// Set up DOM environment
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import type { Data } from '@puckeditor/core';
import React from 'react';
import { intersectionEntry } from './test/intersection-entry.js';
import { puckHook } from './test/puck-hook.js';

// Configure Happy DOM before importing jest-dom. Its testing-library dependency
// binds `screen` to the global document at module evaluation time.
// Editor and host-style probe tests need browser-like iframe documents;
// Happy DOM 21 disables iframe page loading by default.
GlobalRegistrator.register({ settings: { enableIframePageLoading: true } });
// Happy DOM does not compute intersections. Treat mounted cards as visible unless a test controls the viewport.
globalThis.IntersectionObserver = class extends IntersectionObserver {
  private readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    super(callback, options);
    this.callback = callback;
  }
  override observe(target: Element) {
    queueMicrotask(() => {
      if (target.isConnected) this.callback([intersectionEntry(target, true)], this);
    });
  }
};
// Bun prints a failing matcher's element with every property, React's internals included: 100M+ characters and
// seconds per failed try, so a retried wait times out on a busy runner. Print only the tag.
Object.defineProperty(Node.prototype, Bun.inspect.custom, {
  value(this: Node) {
    return `<${this.nodeName.toLowerCase()}>`;
  },
});
// Happy DOM runs no CSS transitions, yet a closing Base UI popup would still wait a frame for them before it unmounts,
// and a poll that fails meanwhile makes Bun print the whole element graph. Base UI's own switch skips that wait.
Object.assign(globalThis, { BASE_UI_ANIMATIONS_DISABLED: true });
// jest-dom ships one CommonJS-shaped declaration for both conditions, so the
// namespace carries a synthetic `default` that dist/matchers.mjs — the file Bun
// loads — does not, and `expect.extend` rejects it as a matcher.
const { default: _namespaceDefault, ...matchers } = await import('@testing-library/jest-dom/matchers');

// Extend Bun's expect with jest-dom matchers
expect.extend(matchers);

// Testing-library's auto-cleanup does not self-register under bun:test, so a
// file that rendered and skipped its own cleanup() leaked DOM into the shared
// document — `screen` queries then see other files' leftovers, in whatever
// file order the run happened to use (a stale-write suite's Force Save button
// broke an unrelated header test on CI). Clean up after every test, globally;
// per-file cleanup() calls remain harmless duplicates.
// Persisted editor prefs leak the same way: a test that opened the live preview left it open for every later file,
// whose debounced preview could then remount mid-test. Every test starts with empty storage.
// So do the answers a test gives the editor: its content client and its `fetch` answered every later file that brought
// none of its own. After each test the client is the default one again, asking whichever `fetch` the running test
// installs; `new ContentAPIClient()` alone would keep the `fetch` of the moment it was made. Both modules load here,
// after the DOM is registered: they check for a window as they load.
const { cleanup, configure } = await import('@testing-library/react');
const { ContentAPIClient, setContentAPIClient } = await import('@conloca/content-api-client');
const ownFetch = globalThis.fetch;
const currentFetch: typeof fetch = Object.assign(
  (...request: Parameters<typeof fetch>) => globalThis.fetch(...request),
  { preconnect: ownFetch.preconnect },
);
// `findBy…` and `waitFor` give up after one second by default, which a busy machine does not meet. A wait still ends as
// soon as its condition holds, so only a screen that never shows takes this long.
configure({ asyncUtilTimeout: 10_000 });
// As `--timeout=0` in the test target: in a file run directly, Bun's own 5 s would end a test before its wait does.
setDefaultTimeout(0);
afterEach(() => {
  cleanup();
  localStorage.clear();
  // Clipboard doubles shadow the browser's getter on Navigator.prototype.
  Reflect.deleteProperty(navigator, 'clipboard');
  globalThis.fetch = ownFetch;
  setContentAPIClient(new ContentAPIClient({ fetch: currentFetch }));
});

// `@lexical/react/LexicalTypeaheadMenuPlugin` ships a `node` export
// condition that does a top-level `await import(...)` to pick the
// dev/prod bundle. Under Bun's test runner that path lands in a state
// where the React dispatcher reads as null when the menu component
// calls `useCallback`, killing any test that mounts MDXEditor. None of
// our tests actually exercise the slash-menu UI, so stub it out at
// module-load time.
mock.module('@lexical/react/LexicalTypeaheadMenuPlugin', () => ({
  LexicalTypeaheadMenuPlugin: () => null,
  MenuOption: class MenuOption {
    key: string;
    constructor(key: string) {
      this.key = key;
    }
  },
  useBasicTypeaheadTriggerMatch: () => () => null,
}));

void mock.module('@puckeditor/core', () => ({
  Puck: ({
    data,
    metadata,
    headerTitle,
    overrides,
    onChange,
  }: {
    data: Data;
    metadata?: object;
    headerTitle?: string;
    overrides?: { headerActions?: () => React.ReactNode };
    onChange?: (data: Data) => void;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'mock-puck-editor' },
      headerTitle ? React.createElement('h1', undefined, headerTitle) : null,
      overrides?.headerActions
        ? React.createElement('div', { 'data-testid': 'mock-puck-header-actions' }, overrides.headerActions())
        : null,
      onChange
        ? React.createElement(
            'button',
            {
              type: 'button',
              'data-testid': 'mock-puck-change',
              onClick: () => onChange({ content: [{ type: 'Test', props: { id: 'changed' } }], root: {}, zones: {} }),
            },
            'Change Puck data',
          )
        : null,
      React.createElement('pre', { 'data-testid': 'mock-puck-data' }, JSON.stringify(data ?? {})),
      React.createElement('pre', { 'data-testid': 'mock-puck-metadata' }, JSON.stringify(metadata ?? {})),
    ),
  // Only referenced by the editor's overrides; the mock editor renders neither.
  ActionBar: {},
  RichTextMenu: {},
  registerOverlayPortal: () => undefined,
  resolveAllData: async (data: unknown) => data,
  // The editor reads Puck's state through a selector hook.
  createUsePuck: () => (select: Parameters<typeof puckHook.read>[0]) => puckHook.read(select),
  useGetPuck: () => () => ({
    appState: {
      data: {
        content: [],
      },
    },
    dispatch: () => {},
    config: { components: {} },
  }),
}));
