import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  createThemePin,
  defaultInitialGlobals,
  PANE_THEMES,
  parseThemeGlobal,
  pinStoredTheme,
  type StorageLike,
  testInitialGlobals,
  themePaneUrl,
} from '../.storybook/theme-pair-core.js';
import { THEME_STORAGE_KEY } from '../src/theme.js';

class MemoryStorage implements StorageLike {
  #items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#items.set(key, value);
  }
}

const STORY = 'http://127.0.0.1:6006/iframe.html?id=components-cmslayout--default&viewMode=story';

describe('Storybook light + dark pair: theme global', () => {
  it('starts every story in both themes and keeps the story run on its own theme handling', () => {
    expect(defaultInitialGlobals).toEqual({ theme: 'both' });
    expect(testInitialGlobals).toEqual({ theme: 'story' });
    expect(PANE_THEMES).toEqual(['light', 'dark']);
  });

  it('reads a known value and falls back to both for anything else', () => {
    expect(parseThemeGlobal('light')).toBe('light');
    expect(parseThemeGlobal('dark')).toBe('dark');
    expect(parseThemeGlobal('story')).toBe('story');
    expect(parseThemeGlobal('both')).toBe('both');
    expect(parseThemeGlobal('sepia')).toBe('both');
    expect(parseThemeGlobal(undefined)).toBe('both');
  });
});

describe('Storybook light + dark pair: pane URL', () => {
  it('pins the theme global of the same story and keeps its id and args', () => {
    const url = new URL(themePaneUrl(`${STORY}&args=open:!true`, 'dark'));
    expect(url.pathname).toBe('/iframe.html');
    expect(url.searchParams.get('id')).toBe('components-cmslayout--default');
    expect(url.searchParams.get('viewMode')).toBe('story');
    expect(url.searchParams.get('args')).toBe('open:!true');
    expect(url.searchParams.get('globals')).toBe('theme:dark');
  });

  it('replaces only the theme entry of the globals the window carries', () => {
    const url = new URL(themePaneUrl(`${STORY}&globals=locale:de;theme:both;viewport:mobile`, 'light'));
    expect(url.searchParams.get('globals')).toBe('locale:de;viewport:mobile;theme:light');
  });

  it('gives each pane its own theme and nothing else different', () => {
    const [light, dark] = PANE_THEMES.map((theme) => new URL(themePaneUrl(STORY, theme)));
    expect(light?.searchParams.get('globals')).toBe('theme:light');
    expect(dark?.searchParams.get('globals')).toBe('theme:dark');
    expect(light?.searchParams.get('id')).toBe(dark?.searchParams.get('id'));
  });

  it('is idempotent for a URL that already is a pane', () => {
    const once = themePaneUrl(STORY, 'dark');
    expect(themePaneUrl(once, 'dark')).toBe(once);
  });
});

describe('Storybook light + dark pair: stored theme pin', () => {
  it('answers reads of the theme key with the pinned theme and drops writes to it', () => {
    const storage = new MemoryStorage();
    storage.setItem(THEME_STORAGE_KEY, 'system');
    storage.setItem('other', 'kept');
    const unpin = pinStoredTheme(storage, 'dark');
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    storage.setItem(THEME_STORAGE_KEY, 'light');
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    storage.setItem('other', 'changed');
    expect(storage.getItem('other')).toBe('changed');
    unpin();
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('system');
  });

  it('pins one Storage and leaves another instance of the same class alone', () => {
    const pinned = new MemoryStorage();
    const other = new MemoryStorage();
    other.setItem(THEME_STORAGE_KEY, 'system');
    const unpin = pinStoredTheme(pinned, 'dark');
    expect(other.getItem(THEME_STORAGE_KEY)).toBe('system');
    unpin();
  });

  it('never writes the key, so a sibling pane sharing the storage gets no storage event to flip on', () => {
    const storage = new MemoryStorage();
    const unpin = pinStoredTheme(storage, 'light');
    storage.setItem(THEME_STORAGE_KEY, 'dark');
    unpin();
    expect(storage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });
});

describe('Storybook light + dark pair: page pin', () => {
  const root = document.documentElement;
  // The document is shared by every test file of the run: others leave a theme on it.
  const clearTheme = () => {
    root.classList.remove('dark');
    root.removeAttribute('data-theme');
    root.style.colorScheme = '';
  };
  beforeEach(clearTheme);
  afterEach(clearTheme);

  it('writes the scheme to <html> the way the app does, and undoes it on release', () => {
    const pin = createThemePin(new MemoryStorage());
    pin.ensure('dark');
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    pin.release();
    expect(root.classList.contains('dark')).toBe(false);
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(root.style.colorScheme).toBe('');
  });

  it('switches theme without stacking pins, and a repeated pin of the same theme is a no-op', () => {
    const storage = new MemoryStorage();
    storage.setItem(THEME_STORAGE_KEY, 'system');
    const pin = createThemePin(storage);
    pin.ensure('dark');
    pin.ensure('dark');
    pin.ensure('light');
    expect(root.classList.contains('dark')).toBe(false);
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('light');
    pin.release();
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('restores a page that was already dark', () => {
    root.classList.add('dark');
    root.setAttribute('data-theme', 'dark');
    const pin = createThemePin(new MemoryStorage());
    pin.ensure('light');
    expect(root.classList.contains('dark')).toBe(false);
    pin.release();
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.getAttribute('data-theme')).toBe('dark');
  });
});
