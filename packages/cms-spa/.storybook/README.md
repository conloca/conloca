# CMS component catalog

From the repository root:

```sh
bunx nx run cms-spa:build-storybook
```

The standalone site is written to `dist/storybook/cms-spa`. Serve that directory at an origin root with a static server
that supports directory indexes. The sandbox frame, which renders a component's raw HTML (html mode only; fragments
render inline), uses the production root-absolute URL `/api/v1/mdx/sandbox-frame`; its HTML is emitted into the catalog,
so no content API or application server is needed to serve that frame.

`build-storybook` intentionally does not end in an application-output suffix such as `-web` or `-html`: the Smoo Nx
plugin must not fold a documentation catalog into the publishable application's aggregate `build`. The target builds its
code dependencies and the CMS stylesheet explicitly. The existing `cms-spa:test-browser` target depends on the static
build, then executes stories in Chromium.

The catalog uses the existing story files under `src/`, production CMS CSS, and an isolated browser-only Vite
configuration. It does not load application Vite configuration, environment files, or an authentication provider
globally.

This build infrastructure does not imply complete screen coverage or a StateBus migration. Existing per-story fixtures
remain as they are until their owning feature is migrated. New props-only component stories should use literal props;
StateBus screen scenarios must use an isolated composed runtime and reducer event streams, not mocked StateBus hooks or
a second component-state authority.

## The clipboard

Story files run side by side in one browser and share its clipboard, so a story that copies and pastes by itself can get
what another one has just copied. Use `clipboard.ts` instead:

- `pasteInto(field, data)` for content the story makes up. The paste carries its data and needs no clipboard.
- `throughClipboard('cut', placeCaret)` for what the editor itself copies or cuts. It keeps the clipboard from the copy
  to the paste; other story files wait for their turn.

A story that presses a copy button replaces `navigator.clipboard.writeText` with a stub.

## Light and dark at once

Every story renders twice side by side, once per admin theme, with no story edited: the preview's `withThemePair`
decorator (`theme-pair.tsx`, which other catalogs can reuse) shows the story in two same-origin iframes whose `theme`
global is pinned to `light` and `dark`. Separate documents, not themed `div`s, because the app's theme is a write to
`<html>` (the `dark` class, `data-theme`, `color-scheme`), its CSS has `:root.dark` selectors, and Radix portals land in
`<body>`. Inside a pane the stored admin theme (`conloca-theme`) reads as the pane's theme and writes to it are dropped,
so a story that wraps `ThemeProvider` or pins a theme through `localStorage` follows its pane and the two panes never
flip each other through `storage` events.

The **Theme** toolbar item switches to one theme (`Light`, `Dark`), or to `Story's own`, which leaves the story's theme
handling untouched. The Vitest browser projects start on `Story's own` (`testInitialGlobals` in `theme-pair-core.ts`),
so play functions and assertions run on a single page as before. Every story also runs off screen in the catalog window
itself, because its play function and the Interactions panel take that window's canvas as their root. Controls-driven
args are not forwarded to the panes; a pane loads the story from its URL.
