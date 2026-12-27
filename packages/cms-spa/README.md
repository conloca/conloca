# @conloca/cms-spa

Most people want [`@conloca/astro-cms`](https://conloca.com/packages/astro-cms/) instead: it adds the editor to an Astro
site and brings this package along.

This package is the editor itself, built with React and Puck, a visual page builder. Install it directly only to run the
editor inside an app of your own.

## Running inside a parent frame

An editor page can run inside a parent frame that owns the address bar, the credentials and the save control. The page
waits for the parent's hello with `awaitParentHello(window, acceptsOrigin, { repo, siteId })` (`acceptsParentOrigin`
from `@conloca/cms-spa/frame-protocol` implements the origin rule), then calls `connectEditorFrame(port)`. That resolves
on the parent's `init` with an `EditorFrame`:

- `init`: the parent's settings (first route, read-only refusal, preview capability, theme, locales, whether media loads
  through the parent).
- `config`: the `UIConfig` part to pass to `configureUI` before mounting `<CmsSpaApp/>`, with an `RpcContentClient` that
  sends every content call to the parent.
- `ready()`, `reportStale()` and `reportLoadFailed(stage, message)`: messages to the parent.

While connected, the parent can flush the open editor, and the page reports dirty state, Cmd/Ctrl+S (also inside the
editing canvas) and route changes to it. Text still being typed in a field counts as dirty, and Cmd/Ctrl+S and a flush
save it too. A parent's `invalidateEditorQueries('content' | 'media')` after its own save reaches the page's caches too,
once the parent registers `registerEditorQueriesForwarder` to send `queries.stale`.

Four `UIConfig` fields make this work; without them nothing changes:

- `memoryRouter`: route in memory and report each route to the parent.
- `previewTab: 'parent'`: the parent opens the preview tab; the editor only asks through `openPreview`.
- `loadMedia`: media surfaces show object URLs of loaded bytes instead of media URLs.
- `sandboxFramePath`: where the MDX sandbox frame loads from.

The parent side imports the message contract from `@conloca/cms-spa/frame-protocol` and the port channel from
`@conloca/cms-spa/frame-channel`.
