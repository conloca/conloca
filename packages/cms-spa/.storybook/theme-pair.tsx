import type { Decorator, Preview } from '@storybook/react-vite';
import { type CSSProperties, type ReactNode, useLayoutEffect } from 'react';
import type { ResolvedTheme } from '../src/theme.js';
import {
  createThemePin,
  PANE_THEMES,
  parseThemeGlobal,
  THEME_GLOBAL_VALUES,
  type ThemeGlobal,
  themePaneUrl,
} from './theme-pair-core.js';

/**
 * Light and dark at once, for every story, with no story edited.
 *
 * Each pane is a same-origin iframe of the very same story with the `theme` global pinned to one theme,
 * not a themed `div` in this document: the app's theme is a write to `<html>` (the `dark` class,
 * `data-theme`, `color-scheme`), its CSS has `:root.dark` selectors, and Radix portals land in `<body>`,
 * so only a separate document paints each theme the way the app does. A pane's page runs the story
 * with its theme pinned (see `PinnedTheme`), so panes never touch each other's theme.
 *
 * The story also runs in this window, off screen and pinned light. Its play function, the Interactions panel
 * and every assertion take the canvas this window owns as their root, and the panes' DOM is not in it; the
 * panes are what is looked at, this copy is what is asserted on. Each pane runs the play function too.
 */

const labels = { light: 'Light', dark: 'Dark' } satisfies Record<ResolvedTheme, string>;

const OVERLAY_STYLE: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 100000,
  // A modal in the off-screen copy sets `pointer-events: none` on <body>; the panes stay usable.
  pointerEvents: 'auto',
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 1,
  background: '#808080',
};

const PANE_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  margin: 0,
  minWidth: 0,
  minHeight: 0,
};

const FRAME_STYLE: CSSProperties = { display: 'block', flex: 1, width: '100%', border: 0 };

const LABEL_STYLE: CSSProperties = {
  padding: '0 8px',
  font: '600 11px/20px system-ui, sans-serif',
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: '#fff',
  background: '#222',
};

const OFFSCREEN_STYLE: CSSProperties = { position: 'absolute', top: 0, left: -100000, width: '100vw', height: '100vh' };

const themePin = createThemePin(localStorage);

/** Renders its children with the page pinned to one admin theme; a new `theme` remounts them. */
function PinnedTheme({ theme, children }: { theme: ResolvedTheme; children: ReactNode }) {
  // Pinned during the render, ahead of the children: `ThemeProvider` reads the stored theme in its first render.
  themePin.ensure(theme);
  // A toolbar change replaces this instance, and the unmount of the one it replaces undoes the pin the new
  // one just made: the layout effect pins again before anything paints.
  useLayoutEffect(() => {
    themePin.ensure(theme);
    return themePin.release;
  }, [theme]);
  return children;
}

function ThemePair({ storyId, children }: { storyId: string; children: ReactNode }) {
  const href = window.location.href;
  return (
    <>
      <div style={OFFSCREEN_STYLE}>{children}</div>
      <div data-theme-pair style={OVERLAY_STYLE}>
        {PANE_THEMES.map((theme) => (
          <figure key={theme} style={PANE_STYLE} data-theme-pane={theme}>
            <figcaption style={LABEL_STYLE}>{labels[theme]}</figcaption>
            <iframe title={`${storyId} (${theme})`} src={themePaneUrl(href, theme)} style={FRAME_STYLE} />
          </figure>
        ))}
      </div>
    </>
  );
}

export const withThemePair: Decorator = (Story, context) => {
  const theme = parseThemeGlobal(typeof context.globals.theme === 'string' ? context.globals.theme : undefined);
  if (theme === 'story' || context.viewMode !== 'story') return <Story />;
  const pinned = theme === 'both' ? 'light' : theme;
  const story = (
    <PinnedTheme key={pinned} theme={pinned}>
      <Story />
    </PinnedTheme>
  );
  return theme === 'both' ? <ThemePair storyId={context.id}>{story}</ThemePair> : story;
};

const themeGlobalTitles = {
  both: 'Light + dark',
  light: 'Light',
  dark: 'Dark',
  story: "Story's own",
} satisfies Record<ThemeGlobal, string>;
export const themeGlobalTypes: NonNullable<Preview['globalTypes']> = {
  theme: {
    description: 'Admin theme the stories render in',
    toolbar: {
      title: 'Theme',
      icon: 'mirror',
      dynamicTitle: true,
      items: THEME_GLOBAL_VALUES.map((value) => ({ value, title: themeGlobalTitles[value] })),
    },
  },
};
