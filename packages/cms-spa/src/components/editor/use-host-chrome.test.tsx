import { afterEach, describe, expect, test } from 'bun:test';
import { renderHook } from '@testing-library/react';
import { openEditorChrome, requestEditorChrome } from '../../editor-chrome.js';
import type { ChromeState } from '../../frame/protocol.js';
import { configureUI } from '../../ui-config.js';
import { type HostChromeHandlers, useHostChrome } from './use-host-chrome.js';

const CLOSED: ChromeState = { page: null, save: null, preview: null, locale: null, peers: [], drafts: false };
const OPEN: ChromeState = {
  ...CLOSED,
  page: { title: 'Home', path: '/', back: 'Back to pages', settings: true },
  save: { state: 'idle', dirty: true },
  preview: { pending: false },
};

afterEach(() => configureUI({}));

describe('useHostChrome', () => {
  test('reports the state and null once unmounted', () => {
    configureUI({ embeddedChrome: true });
    const { rerender, unmount } = renderHook(({ state }) => useHostChrome(state, {}), {
      initialProps: { state: OPEN },
    });
    expect(openEditorChrome()).toEqual(OPEN);
    const saving: ChromeState = { ...OPEN, save: { state: 'saving', dirty: true } };
    rerender({ state: saving });
    expect(openEditorChrome()).toEqual(saving);
    unmount();
    expect(openEditorChrome()).toEqual(CLOSED);
  });

  test('routes each request to the latest handlers', () => {
    configureUI({ embeddedChrome: true });
    const calls: string[] = [];
    const handlers = (tag: string): HostChromeHandlers => ({
      preview: () => calls.push(`${tag} preview`),
      locale: (locale) => calls.push(`${tag} locale ${locale}`),
      look: (look) => calls.push(`${tag} look ${look}`),
      pageSettings: () => calls.push(`${tag} pageSettings`),
      exit: () => calls.push(`${tag} exit`),
      save: () => calls.push(`${tag} save`),
      versions: () => calls.push(`${tag} versions`),
      discard: () => calls.push(`${tag} discard`),
    });
    const { rerender, unmount } = renderHook(({ tag }) => useHostChrome(OPEN, handlers(tag)), {
      initialProps: { tag: 'first' },
    });
    requestEditorChrome({ action: 'save' });
    rerender({ tag: 'latest' });
    requestEditorChrome({ action: 'preview' });
    requestEditorChrome({ action: 'locale', locale: 'de' });
    requestEditorChrome({ action: 'look', look: 'Docs' });
    requestEditorChrome({ action: 'pageSettings' });
    requestEditorChrome({ action: 'exit' });
    requestEditorChrome({ action: 'save' });
    requestEditorChrome({ action: 'versions' });
    requestEditorChrome({ action: 'discard' });
    unmount();
    expect(calls).toEqual([
      'first save',
      'latest preview',
      'latest locale de',
      'latest look Docs',
      'latest pageSettings',
      'latest exit',
      'latest save',
      'latest versions',
      'latest discard',
    ]);
  });

  test('useHostChrome reports null and stops taking requests once unmounted', () => {
    configureUI({ embeddedChrome: true });
    const exits: string[] = [];
    const a = renderHook(() => useHostChrome(OPEN, { exit: () => exits.push('A') }));
    a.unmount();
    expect(openEditorChrome()).toEqual(CLOSED);
    const b = renderHook(() => useHostChrome(OPEN, { exit: () => exits.push('B') }));
    requestEditorChrome({ action: 'exit' });
    b.unmount();
    expect(exits).toEqual(['B']);
  });

  test('reports nothing without embeddedChrome', () => {
    const exits: string[] = [];
    const { unmount } = renderHook(() => useHostChrome(OPEN, { exit: () => exits.push('exit') }));
    expect(openEditorChrome()).toEqual(CLOSED);
    requestEditorChrome({ action: 'exit' });
    unmount();
    expect(exits).toEqual([]);
  });
});
