import { applyTheme, type ResolvedTheme, THEME_STORAGE_KEY } from '../src/theme.js';

/**
 * The catalog's `theme` global. `both` (the default) renders every story twice, side by side, once per
 * admin theme; `light` and `dark` pin one theme; `story` leaves the story's own theme handling untouched
 * (the Vitest browser projects run with it, so play functions and assertions see exactly their own page).
 */
export type ThemeGlobal = 'both' | ResolvedTheme | 'story';

export const THEME_GLOBAL_VALUES: readonly ThemeGlobal[] = ['both', 'light', 'dark', 'story'];

/** The themes the pair shows, in pane order. */
export const PANE_THEMES: readonly ResolvedTheme[] = ['light', 'dark'];

/** What the catalog starts with: every story in both themes. */
export const defaultInitialGlobals = { theme: 'both' } satisfies Record<string, ThemeGlobal>;

/** What the Vitest browser projects start with: each story keeps its own theme handling, as before the pair. */
export const testInitialGlobals = { theme: 'story' } satisfies Record<string, ThemeGlobal>;

const THEME_GLOBAL_PREFIX = 'theme:';

export function parseThemeGlobal(value: string | undefined): ThemeGlobal {
  return THEME_GLOBAL_VALUES.find((candidate) => candidate === value) ?? 'both';
}

/**
 * The URL of the same story with the theme global pinned to one theme: what a pane's iframe loads.
 * Storybook reads `globals=a:x;b:y` from the preview URL, so every other global the window carries is
 * kept and only the `theme` entry is replaced. Args and the story id travel with the rest of the query.
 */
export function themePaneUrl(href: string, theme: ResolvedTheme): string {
  const url = new URL(href);
  const others = (url.searchParams.get('globals') ?? '')
    .split(';')
    .filter((entry) => entry !== '' && !entry.startsWith(THEME_GLOBAL_PREFIX));
  url.searchParams.set('globals', [...others, `${THEME_GLOBAL_PREFIX}${theme}`].join(';'));
  url.searchParams.set('viewMode', 'story');
  return url.toString();
}

/** What a pin changed, so that unpinning puts the page back exactly as it was. */
interface DocumentTheme {
  dark: boolean;
  dataTheme: string | null;
  colorScheme: string;
}

function readDocumentTheme(): DocumentTheme {
  const root = document.documentElement;
  return {
    dark: root.classList.contains('dark'),
    dataTheme: root.getAttribute('data-theme'),
    colorScheme: root.style.colorScheme,
  };
}

function restoreDocumentTheme(before: DocumentTheme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', before.dark);
  if (before.dataTheme === null) root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', before.dataTheme);
  root.style.colorScheme = before.colorScheme;
}

/** The two methods the pin needs of a storage; `localStorage` is one. */
export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/**
 * Make the page's stored admin theme read as `theme`, without writing the key.
 *
 * `ThemeProvider` and every pre-mount reader take their theme from `localStorage`, and the two panes are
 * same-origin iframes that share it: a write by one pane would fire a `storage` event in the other and flip
 * it. Reads of the key therefore answer with the pinned theme and writes to it are dropped; every other key
 * is untouched. Patching the prototype is the only way: an assignment on a Storage instance stores an item.
 */
export function pinStoredTheme(storage: StorageLike, theme: ResolvedTheme): () => void {
  const proto = Object.getPrototypeOf(storage);
  const getItem = Object.getOwnPropertyDescriptor(proto, 'getItem');
  const setItem = Object.getOwnPropertyDescriptor(proto, 'setItem');
  if (!(getItem && typeof getItem.value === 'function' && setItem && typeof setItem.value === 'function')) {
    throw new Error('The storage prototype has no getItem/setItem to pin');
  }
  const realGet: StorageLike['getItem'] = getItem.value;
  const realSet: StorageLike['setItem'] = setItem.value;
  Object.defineProperty(proto, 'getItem', {
    ...getItem,
    value(this: StorageLike, key: string) {
      return this === storage && key === THEME_STORAGE_KEY ? theme : realGet.call(this, key);
    },
  });
  Object.defineProperty(proto, 'setItem', {
    ...setItem,
    value(this: Storage, key: string, value: string) {
      if (this === storage && key === THEME_STORAGE_KEY) return;
      realSet.call(this, key, value);
    },
  });
  return () => {
    Object.defineProperty(proto, 'getItem', getItem);
    Object.defineProperty(proto, 'setItem', setItem);
  };
}

/**
 * Pin the page to one admin theme: the stored preference reads as `theme` and `<html>` carries it (the
 * `dark` class, `data-theme`, `color-scheme`) the way the app's own theme write does. Returns the undo.
 */
export function pinTheme(storage: StorageLike, theme: ResolvedTheme): () => void {
  const before = readDocumentTheme();
  const unpinStorage = pinStoredTheme(storage, theme);
  applyTheme(theme);
  return () => {
    unpinStorage();
    restoreDocumentTheme(before);
  };
}

export interface ThemePin {
  /** Pin the page to `theme`; a no-op while it already is, so a repeated render cannot stack pins. */
  ensure: (theme: ResolvedTheme) => void;
  /** Undo the current pin, if any. */
  release: () => void;
}

/**
 * The page's single theme pin. A story render can run twice (Strict Mode) and a theme change replaces the
 * subtree that holds it, so pinning is idempotent per theme and a release only undoes what is pinned now.
 */
export function createThemePin(storage: StorageLike): ThemePin {
  let active: { theme: ResolvedTheme; undo: () => void } | undefined;
  const release = () => {
    active?.undo();
    active = undefined;
  };
  return {
    release,
    ensure(theme) {
      if (active?.theme === theme) return;
      release();
      active = { theme, undo: pinTheme(storage, theme) };
    },
  };
}
