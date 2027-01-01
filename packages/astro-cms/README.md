# @conloca/astro-cms

A visual CMS for Astro sites. You build pages in Puck's drag-and-drop editor, and all content is saved as files in your
repository. While you develop, `astro dev` serves the editor at `/__cms`. When you build, the integration turns the
published content into pages of your site and leaves the `/__cms` editor out. To edit a site after it is deployed, add
[`@conloca/cloud-astro`](https://github.com/conloca/conloca/tree/main/packages/cloud-astro).

## Getting started

For an existing Astro site, one command installs the packages and writes the files below, and shows every change first:

```bash
npx @conloca/cli@latest connect
```

[Getting Started](https://conloca.com/getting-started/) walks through it. The rest of this section is the setup by hand.

### Install

```bash
npm install @conloca/astro-cms @puckeditor/core@0.23 @astrojs/react@6 @vitejs/plugin-react@5 astro@7 react@19 react-dom@19 vite@8
```

A site that declares data collections or its own page fields also needs the packages that compile their schemas:

```bash
npm install typia@14
npm install -D ttsc@0.35.0 @ttsc/unplugin@0.35.0 typescript@~7.0.2
```

The first command names the full peer set — the CMS expects the host site to own those packages — at the versions it is
tested with, and `@puckeditor/core`, which your blocks import. A site already on `@astrojs/react` 7 keeps it, with
`@vitejs/plugin-react` 5 or 6. `@astrojs/react` is not optional: the editor is a React application, and this integration
does not register Astro's React renderer for you. A site that omits it serves the editor route with no editor in it.

ttsc compiles with native TypeScript 7.0; typia 14 does not compile with 7.1. A site that keeps TypeScript 5 or 6, as
`@astrojs/check` requires, replaces `typescript@~7.0.2` above with
`typescript@^6.0.3 '@typescript/native@npm:typescript@~7.0.2'`.

### The four files a site needs

A working site needs all four of these. Omitting any one of them breaks the site or the editor, in most cases without an
error message.

#### 1. `astro.config.mjs`

`react()` must be listed before `conlocaCMS()`.

```js
import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { defineConfig } from 'astro/config';

export default defineConfig({
  integrations: [
    react(),
    conlocaCMS({
      contentRoot: './content',
      puckConfigPath: './src/puck.config.tsx',
      layout: './src/layouts/Layout.astro',
    }),
  ],
});
```

Import the integration from `@conloca/astro-cms/node`, not from the package root. The root export deliberately throws
with a message pointing at the `/node` subpath: the root entry stays free of Node-only code so it can load in any
runtime, including the browser.

`puckConfigPath` points at a module whose default export is a Puck `Config` — the components it lists become the
editor's palette, and the folders they live in are what the integration scans for hydratable components.

```tsx
// src/puck.config.tsx
import type { Config } from '@puckeditor/core';
import { Text } from './components/puck/Text';

const puckConfig: Config = {
  components: {
    Text,
  },
};

export default puckConfig;
```

These must be React components. An `.astro` component cannot be listed here — Astro compiles those into a server-side
renderer with its own hydration model, so they cannot be wrapped as React components for the editor to render.

#### 2. `src/content.config.ts`

**Without this file `astro build` stops with an error, and in `astro dev` every content page returns 404.** The
integration registers the routes, but Astro only has content to render once the collections are defined, and defining
them is this file's whole job.

```ts
import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';

export const collections = {
  pages: conlocaPages(),
  ...conlocaFragments(),
};
```

A site with its own page fields, data collections and fragment folders names them too. `./schemas` is a file you write,
as shown below:

```ts
import { conlocaData, conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';
import { dataSchemas, pageSchemas } from './schemas';

export const collections = {
  pages: conlocaPages({ pageSchemas }),
  ...conlocaData({ dataSchemas }),
  ...conlocaFragments('general'),
};
```

The keys are the collection names, and `dataSchemas`' own keys become the data collections — nothing is named twice. A
site with no custom page fields writes `conlocaPages()` on its own, and a site with no data collections drops the
`conlocaData` line; `conlocaFragments()` with no names still defines the aggregate the renderer reads. No paths are
passed: the integration publishes its `contentRoot` option through the environment before the content config loads, so
the one path in `astro.config.mjs` covers both.

Entries come back typed — `getCollection('pages')` carries `pathname`, `title`, the dates and, via the `HostPageMeta`
augmentation, the host's own page fields, and a data entry carries `data` typed by its schema. That `data` is optional
(`data?: T`): an entry saved before any payload exists is not an error, so readers guard the access. Content the config
does not declare fails the build, and the error names the collection and its kind, rather than silently not building;
declaring a collection before its folder exists is the normal order, since the folder appears with the first entry saved
in the editor. The editor saves new fragments in the `fragments` folder, and every form of `conlocaFragments(...)`
declares that folder, so it never needs naming for the build to accept it.

Each shared thing a layout renders, such as a site header, a footer or contact details, is a collection of its own
holding one entry, declared with `defineDataSchema` (from `@conloca/astro-cms/page-schemas`) and `single: true`, plus a
`label`, the collection's display name. The layout reads it without naming the entry. Instead of rendering empty, the
build fails on an empty collection, asking for the entry to be filled in, and on a collection holding a second entry:

```ts
// schemas.ts
export const dataSchemas = {
  header: defineDataSchema<Header>({
    validate: typia.plain.createValidatePrune<Header>(),
    metadata: typia.json.schema<Header>(),
    label: 'Header',
    single: true,
  }),
};

// a layout
import { getCollection } from 'astro:content';
import { conlocaSingleDataEntry } from '@conloca/astro-cms/collections';
import { dataSchemas } from '../schemas';

const header = conlocaSingleDataEntry(dataSchemas, 'header', await getCollection('header'), 'en');
header.menu; // typed by the `header` schema
```

Lists that blocks show on a page (team, testimonials) are ordinary collections, bound to the route under
`routing.routes.<name>.dataBindings: { collections: ['team', 'testimonials'] }`; a block's `render` reads the published
entries from `puck.metadata.collections.<name>`. A site configured with the `layout` shorthand has no route to bind to:
it switches to `routing` first, naming the layout per route.

A page that places a fragment while the site has none prints this:

```plain
The collection "__conloca_fragments" does not exist or is empty. Please check your content config file for errors.
```

Restore the fragment or remove its block from the page, and check that the content config declares
`...conlocaFragments()`: Astro prints the same message for a missing collection as for an empty one.

#### 3. `content/sites.json`

Lives at the root of `contentRoot` and declares the sites and their locales. A single-site setup names its site
`default`, which is the site name every other default assumes.

```json
{
  "sites": {
    "default": {
      "locales": ["en"],
      "defaultLocale": "en"
    }
  },
  "globalLocales": ["en"]
}
```

If the file is missing, the CMS logs a warning and goes on with an empty site list: `astro build` finishes, but without
any CMS page. A missing content config is different: it stops the build.

#### 4. The layout named by `layout`

An ordinary Astro layout. It receives `title` and `description`, and renders the page body through `<slot />`. It also
receives `page`, the page being rendered with its settings in `page.meta`; read extra head fields such as an Open Graph
image from there rather than querying the collection again.

```astro
---
interface Props {
  title?: string;
  description?: string;
}

const { title, description } = Astro.props;
---

<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>{title ?? 'My site'}</title>
    {description && <meta name="description" content={description} />}
  </head>
  <body>
    <slot />
  </body>
</html>
```

Supplying `layout` and nothing else turns on a catch-all `/[...slug]` route over the `pages` collection with a `404`
fallback. Sites that need more than one route drop `layout` and use `routing.routes.<name>.layout` instead.

A route may also name an `editorFrame`: a module whose default export is a React component
`({ pathname, children }) => ReactNode` that renders the markup the route's layout puts around page content, for example
`<div className="page-shell">{children}</div>`. The editor canvas shows each page of that route inside it, so blocks
look as they do on the site. Publish ignores the frame apart from one thing: every published page of that route wraps
its content in `<div data-conloca-page-root="">`, which marks where page content starts. On sites with several fragment
looks, that element also has `data-conloca-page-route` with the route's name, so the live preview can use its frame.
Routes without a frame are unchanged, byte for byte. Selectors in the layout's CSS that target page content as a direct
child (`main > section`) may need adjusting on framed routes. Fragments render inline inside the frame with the site's
own components, so prose in the canvas sits in the same wrappers as on the page; `conloca doctor --live` (CC30) warns
when a published page's wrappers drift from its frame.

With those four files in place, run the Astro dev server and open `/__cms`, below the site's `base` if it has one; the
terminal prints the address.

### Options

Passed to `conlocaCMS({ ... })`. Only two are required.

| Option                   | Required | What it does                                                                                                                                                                                                           |
| ------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contentRoot`            | yes      | Directory holding `sites.json` and the content files. Also handed to the collection factories, so the content config needs no copy of it.                                                                              |
| `puckConfigPath`         | yes      | Module whose default export is the Puck `Config`. Supplies the visual editor's component palette and seeds component auto-discovery.                                                                                   |
| `canvasDir`              | no       | Directory for canvas documents.                                                                                                                                                                                        |
| `route`                  | no       | Where the CMS mounts, below the site's `base`. Defaults to `/__cms`.                                                                                                                                                   |
| `layout`                 | no       | Default layout for content pages. On its own it enables routing with a catch-all pattern.                                                                                                                              |
| `routing`                | no       | Full routing configuration, for sites with more than one content route.                                                                                                                                                |
| `templates`              | no       | Page templates offered in the create-page dialog.                                                                                                                                                                      |
| `schemasPath`            | no       | Module exporting `dataSchemas`, `pageSchemas` and `mdxComponents`. Drives the page-settings form and the MDX component registry.                                                                                       |
| `contentSchemasPath`     | no       | Schema-only module exporting the `pageSchemas` / `dataSchemas` your content config passes to `conlocaPages()` / `conlocaData()`. Draft previews parse entries with the entry parsers built from it, as the build does. |
| `componentPaths`         | no       | Extra folders to scan for components wrapped in `withHydration()`.                                                                                                                                                     |
| `mdxComponentFolders`    | no       | Folders scanned for locally authored MDX components, whose `interface Props` becomes the editor's prop panel. Defaults to `['src/components/mdx']`.                                                                    |
| `assetsPath`             | no       | Upload directory; enables the Media Library. The site must serve it from `publicDir`, directly or through a link there, or dev and build fail.                                                                         |
| `siteStyles`             | no       | CSS injected into the Puck preview iframe so components render with site styling.                                                                                                                                      |
| `editorStyles`           | no       | CSS injected into the MDX editor's admin document. Host-component selectors only — see the file's own notes on what does not belong.                                                                                   |
| `editorCSS`              | no       | Raw CSS applied after auto-discovered host styles in the editor's host-preview layer.                                                                                                                                  |
| `fragmentPreviewRoute`   | no       | One page path (default `/`) or [named pages](./THEMING.md#fragmentpreviewroute) to preview a fragment against. The first is the default when no page gives the fragment its look.                                      |
| `fragmentComponentsPath` | no       | Module exporting `fragmentComponents = defineFragmentComponents(...)`: the components and element overrides fragments may use. See [Fragment components](#fragment-components).                                        |
| `locales`                | no       | The site's locales and default locale. Without it: the site's `locales` and `defaultLocale` in `sites.json`, else `globalLocales`.                                                                                     |

`ConlocaCMSOptions` also extends the editor's `UIConfig` (minus what follows the site's own settings), so fields such as
`apiBaseUrl`, `siteBaseUrl`, `enableDevtools`, `queryClientOptions`, `projectRoot` and `hosted` are accepted as well.
Those exist for hosts that embed the editor in their own shell; an ordinary Astro site leaves them alone.

**`puckConfigPath` and `schemasPath` are unrelated options.** They resolve different files, feed different parts of the
CMS, and neither falls back to the other. `puckConfigPath` is required and supplies the visual page editor's component
palette. `schemasPath` is optional and supplies frontmatter forms plus the MDX component registry described below.
Setting `schemasPath` does not make `puckConfigPath` unnecessary, and a site with no `schemasPath` still works — it just
has no custom page-settings fields and no registered MDX components.

### Sitemap for on-demand pages

A static build writes a file for every published page, and `@astrojs/sitemap` lists those by itself. A route with
`prerender: false` renders its pages on demand instead, so there is no file to find and the sitemap leaves them out.
`conlocaSitemapOptions` returns the two `@astrojs/sitemap` options the CMS's pages need: `customPages`, the full address
of every published page the CMS routes serve, and `serialize`, which gives each of them its last-edit date as
`<lastmod>`. Addresses follow your `site`, `base`, `trailingSlash` and `build.format`, so hand it the same settings you
give Astro, along with the same options as `conlocaCMS()`:

```js
import node from '@astrojs/node';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import { conlocaCMS, conlocaSitemapOptions } from '@conloca/astro-cms/node';
import { defineConfig } from 'astro/config';

// Every setting that decides a page's address, shared by Astro and the sitemap.
const urls = { site: 'https://example.com', trailingSlash: 'always' };
const cmsOptions = {
  contentRoot: './content',
  puckConfigPath: './src/puck.config.tsx',
  routing: {
    routes: {
      pages: { pattern: '/[...slug]', layout: './src/layouts/Layout.astro', prerender: false },
    },
  },
};

export default defineConfig({
  ...urls,
  adapter: node({ mode: 'standalone' }),
  integrations: [react(), sitemap(await conlocaSitemapOptions(cmsOptions, urls)), conlocaCMS(cmsOptions)],
});
```

The list is read when the config loads, so publish and unpublish dates count as of the build. If a CMS route is
prerendered after all, its pages get the address Astro gives them, so each appears once, not twice. Pages are listed in
the language the CMS routes serve (`routing.locale`), because the routes give other languages no address. A page whose
last-edit date cannot be read is listed without `<lastmod>` instead of failing the build. To pass sitemap options of
your own as well, put them in one object with these, as in
`sitemap({ ...(await conlocaSitemapOptions(cmsOptions, urls)), changefreq: 'weekly' })`. A `serialize` of your own
replaces this one, so call this one inside it.

### Document pages and external documentation

**New page → Document page** creates an MDX page beside visual pages. It uses the same route, layout, metadata and
publish dates as a visual page; no docs loader is needed. Authors can use Markdown and the site's registered
[fragment components](#fragment-components), not explicit HTML, imports, exports, arbitrary JavaScript or Puck blocks.
With no fragment components registered, plain Markdown still works. A component used by a document must be declared
before publishing, including when scheduling it to go live later.

**New documentation page** is a separate action for sites configured with an external `mdxPages` folder. Existing
external documents keep their location, URL rules, renderer and component set.

### Publish dates on external MDX pages

MDX pages in a site's `mdxPages` folder are rendered by the loader that reads that folder, such as Starlight's
`docsLoader`, not by the CMS routes. Wrap that loader in `withPublishDates` and their publish and unpublish dates apply
too: a page before its publish time, or from its unpublish time on, is left out of the collection, so it gets no page,
no sitemap or search entry and no sidebar or previous/next link.

```ts
// src/content.config.ts
import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { entryIdFromPath } from '@conloca/astro-cms';
import { withPublishDates } from '@conloca/astro-cms/node/content';

export const collections = {
  docs: defineCollection({
    loader: withPublishDates(docsLoader({ generateId: entryIdFromPath })),
    schema: docsSchema(),
  }),
};
```

The dates count as of the build, as they do for prerendered CMS pages: a dated page goes live with the first build after
its time, so start a build then — a scheduled build or your host's deploy hook — for it to go live on time. Starlight
fails the build when a `sidebar` item names a left-out page by `slug`, so list pages that carry dates through an
`autogenerate` group. On a site with several languages, Starlight shows the default language's page in place of a
left-out translation. Links written by hand in other pages to a left-out page give a 404 until that page goes live.
There is no check on each request: with Starlight's `prerender: false`, pages are still served from the collection as it
was at the build. The second argument takes `contentRoot`, which defaults to the `contentRoot` given to `conlocaCMS()`,
then `./content`.

### Listing CMS pages on an Astro page

A block on a CMS page gets its list of pages from the route's `dataBindings.pages`. An ordinary Astro page, such as a
blog index or an RSS route, asks for the same list through `@conloca/astro-cms/page-feed`:

```astro
---
import { getPagesByPrefix } from '@conloca/astro-cms/page-feed';

const posts = await getPagesByPrefix('/blog/');
---

<ul>
  {posts.map((post) => <li><a href={post.pathname}>{post.title}</a></li>)}
</ul>
```

The list holds the published pages under the prefix, in the site's language, without the page at the prefix itself. Each
entry is a `PageReference`: `meta` carries the page's own fields, including the ones `pageSchemas` declares, and
`timestamps` carries created, modified and published dates. `published` is the page's publish time or, when it has none,
its creation time. The second argument takes `sort` (`'date-desc'`, the default, puts the newest publish date first, so
editing a page never moves it; `'date-asc'` and `'title'` are the others; pages that tie are listed by path), `limit`,
and `locale` to read another language. It reads the pages of the content routes `conlocaCMS()` serves, so it needs
`layout` or `routing` set there and throws when neither is.

## Fragment components

Fragments can use the site's own React components and restyle the HTML their Markdown produces. The site declares both
in a render module and names it with `fragmentComponentsPath`:

```tsx
// src/fragment-components.tsx
import { defineFragmentComponents } from '@conloca/astro-cms/fragment-components';
import { Callout } from './components/Callout';
import { SectionHeading } from './components/SectionHeading';

export const fragmentComponents = defineFragmentComponents({
  components: { Callout },
  elements: { h2: SectionHeading },
});
```

```js
// astro.config.mjs
conlocaCMS({
  contentRoot: './content',
  puckConfigPath: './src/puck.config.tsx',
  fragmentComponentsPath: './src/fragment-components.tsx',
});
```

The module needs no package beyond `@conloca/astro-cms`. Before 0.4.8, import from `@conloca/mdx/render` instead. That
path keeps working, but pnpm finds it only when the site's `package.json` lists `@conloca/mdx`:
`npx @conloca/cli@latest upgrade` adds it when a file in `src/` imports it; if your module is elsewhere, run
`pnpm add @conloca/mdx` with the same version as your other Conloca packages.

Published pages, draft previews, the editor canvas and the fragment editor's live preview all render fragments from this
module, with `evaluateMDXToComponent` from `@conloca/mdx/render`. That is why it is its own module and not part of
`schemasPath`: it loads in the server runtime that renders pages, which may forbid code generation from strings, so it
must import no editor code. `schemasPath` holds the editor's descriptors and may import editor code. The rules for
components, element overrides and JSON props are in the `@conloca/mdx` README.

In the fragment editor:

- **When the module does not load.** A fragment without components still saves. Saving one that uses a component is
  refused with the reason, for example the file and line that does not compile. An open local editor keeps the
  components it has until the module loads again. It also keeps them when the module starts to use a new library: load
  the editor again to see that change and those after it.
- **Descriptors join by name.** The editor offers the vocabulary's components only, and uses the `mdxComponents`
  descriptor of the same name (from `schemasPath`, see below) for its label, insert hint and props. A descriptor with no
  vocabulary component stays available on external documentation pages only. A vocabulary component without a descriptor
  is still offered, with no settings fields, and is inserted without a body; declare a descriptor with
  `hasChildren: true` to give it an editable body.
- **No custom editors.** A descriptor's custom `Editor` is not used in fragments: the editor renders the site's
  component itself, with the settings panel for props.
- **List and object props.** A descriptor prop may be `{ type: 'list', of: … }` or `{ type: 'object', fields: … }`.
  Authors edit them in the settings panel, never as JSON, and the editor writes them as JSON attribute values.
  `defineMdxComponents` warns when a string, number or boolean default does not match its type, and throws for a list or
  object prop with no `of` or `fields`, or a default of the wrong shape.
- **Block types.** A descriptor with `blockType: true` (it needs `kind: 'flow'` and `hasChildren: true`) is a text
  style, such as an eyebrow: its body is one line of text. The toolbar's Block type dropdown lists it after Paragraph,
  Quote and the headings, and shows it while the caret is inside one. Choosing it turns the selected lines into the
  component, each holding its line; choosing Paragraph, Quote or a heading turns the component's lines back. Every
  component, block type or not, stays in the Insert and `/` menus.
- **Components kept out.** A descriptor with `disallow: ['Eyebrow']` (it needs `hasChildren: true`) keeps those
  components from going directly inside it, with no other component between. Insert, `/` and the Block type dropdown
  leave them out there, the save check refuses a fragment that has one, and the component manifest lists the rule as
  `disallow`, so agent writes are refused the same way. Inside another component in its body they are offered as usual.
  The menus judge a snippet or a component's default body by its own name only: one that holds a disallowed component is
  still offered, and the save check refuses it.
- **Insert and `/`.** Insert, the toolbar's `+` button, lists the editor's Picture, Table, Divider line and Code block
  first, then the site's components and snippets: those whose `insert` has no `category`, then one group per category (a
  component with no `insert` at all counts as "Components", a snippet as "Patterns"), in the order the categories first
  appear. The `/` menu holds the same entries in one list. With the caret inside an `outline` component (see Component
  outline below), both leave out `outline` components, so neither menu puts one inside another. Where only a line fits
  (a table cell, or the body of a component written inside a line of text), Insert disables the blocks and `/` leaves
  them out; in a text style's line they go beside the line instead.
- **Hidden props.** A top-level prop with `hidden: true` is kept out of the settings panel; its value is kept as
  written.
- **Outline anchors.** For a component the render module declares as an `outline` entry (see Component outline below),
  the editor fills in the anchor prop from the contents text when the author leaves the text field (Enter, moving away,
  or closing the page) and the component has no anchor yet. It never changes an anchor that exists, so links to it keep
  working when the text changes. Pair it with `hidden: true` on the anchor prop so authors only write the contents text.
- **The save check.** The editor refuses to save a fragment the renderer would refuse or change: a parse failure,
  `import`/`export` lines, `{…}` expressions, a component the vocabulary lacks, a prop value that is not valid JSON, a
  `{...spread}` or code in an attribute, a declared prop of the wrong type, or a component directly inside one whose
  `disallow` names it. The message names the component or line; for a component the vocabulary lacks, it also lists the
  vocabulary. The text stays in the editor, unsaved. An editor that syncs as you type holds such an edit unsent, shows
  `Not saved:` with the message, and asks before leaving; it syncs once fixed or undone. A body that already failed the
  check when it arrived is not held, so it can still be fixed. A component prop value that is not valid JSON is never
  published.
- **The look.** A fragment opened from a page (Open fragment editor) is shown in the look it has on that page: its
  fonts, sizes, colours and text width, with no setting. The editor reads the published page and finds the fragment by
  the `data-conloca-fragment` attribute on its wrapper, so build the site once with this version. The
  `fragmentPreviewRoute` page gives the look instead when the page was built before that and has several fragments, when
  it no longer shows the fragment, and when it cannot be read (never published, behind a login or moved); only in the
  last case does the editor say so. That page also gives the look of a fragment opened from the Fragments list or by a
  plain link. Nothing about the look is saved.
- **Preview as.** With routing enabled, set
  `fragmentPreviewRoute: { Blog: '/blog/welcome/', Docs: '/getting-started/' }` to offer both looks, Blog first by
  default. Choose **Preview as** after the title in the top bar, or under **More actions** on a phone. This changes only
  the view, not the fragment. The browser remembers the last choice for this site. One page gives no picker.
- **The live preview** of a fragment opened from a page looks as that page shows it: the page's own CSS at the window's
  width, inside the page's elements around the fragment, on the background behind it and in its column. The theme is the
  editor's, when the site has both. The part of the layout outside the page content comes from the `editorFrame` of the
  first routing entry that serves the page's collection, with the page's `pathname`. What your own block draws or
  changes in the text (a heading's label or number style) is not in the preview, and a block wider than the pane is cut
  at its edge. With several named looks the preview uses the chosen page's CSS and only that route's `editorFrame`, if
  it has one. With a single preview page or no setting it uses `siteStyles` and the first route that declares a frame,
  with the preview page path as its `pathname`.
- **The text column** is as wide as the fragment is on the page it was opened from. Otherwise it is as wide as a
  fragment is on the `fragmentPreviewRoute` page, so pick a page that shows one: the first fragment or
  `[data-conloca-content-root]` element on it counts. For a named choice without either marker, the editor uses the
  detected content column unless it is `<main>` itself. Without routing, with no preview page or with a column of 1080px
  or wider, the editor keeps its own width.
- **Outline.** The page outline comes from the fragment's Markdown headings, including those written between a
  component's tags; a heading the component itself renders is not in the outline.
- **Component outline.** Components the render module declares as contents entries, with
  `defineFragmentComponents({ components: { Section }, outline: { Section: { id: 'id', text: 'label' } } })`, reach your
  `ContentFragmentSection` block as `fragmentComponentOutline` (`{ component, id, text }` in document order), next to
  the heading list in `fragmentOutline`. The published page, draft previews and the editor canvas hand the block the
  same lists, so a contents column built from either matches on every surface.
- **Combined outline.** `fragmentOrderedOutline` gives the block both kinds of entry in source order. Read `kind`
  (`'heading'` or `'component'`) and `ancestors` (enclosing `{ name, at }` pairs, outermost first) to choose which
  entries belong in your contents list. Match a wrapper by name, source offset (`at`) and enclosing path: an underlined
  heading and its first inline element can share an offset. Older renderers give the block an empty array.

The build fails when a live fragment (published, or scheduled and not expired) fails to parse or uses a component the
render module does not declare, naming the fragment, its file and line, and the component. When the module cannot be
loaded outside Astro's pipeline, the build only warns and skips the name check.

Author-written `style` is dropped from every element and component in fragments, raw HTML included; the column alignment
the renderer gives Markdown tables is kept. Props and attributes whose names start with `on`, in any case, are never
passed; rename them.

A component that renders a prop as HTML (`dangerouslySetInnerHTML`) turns author text into markup, in the editor page
and on the published site. That is the site's code choice; render props as text unless the markup is trusted.

Inside an object or list prop, a key starting with `on`, in any case, is dropped at any depth when its value is text, so
a component that spreads the object onto an element never publishes an author's handler; `{"online": true}` is kept. The
save check refuses such a key, naming its path.

Discovered components can be adjusted with `src/cms-overrides`, but an override cannot declare list or object props;
declare those in `mdxComponents`.

### Interactive fragment components

Fragment components are static HTML by default. To make one interactive on published pages, wrap it with `withHydration`
from `@conloca/astro-cms/hydration` and pick a strategy: `'load'` (on page load), `'visible'` (when it scrolls into
view) or `'idle'` (when the browser is idle).

```tsx
// src/fragments/Disclosure.tsx
import { withHydration } from '@conloca/astro-cms/hydration';

export const Disclosure = withHydration(DisclosureView, 'load');
```

```tsx
// the render module
import { defineFragmentComponents } from '@conloca/astro-cms/fragment-components';
import { Disclosure } from './fragments/Disclosure';

export const fragmentComponents = defineFragmentComponents({ components: { Disclosure } });
```

- **One file per hydrated component.** Put each hydrated component in its own file that calls `withHydration`, and
  import it into the render module by name. A page then downloads only the chunks of the islands it uses; two hydrated
  components in one file share a chunk. One defined in the render module, or re-exported through another file, has no
  module the build can map. `astro build` then fails, whatever the output mode, with
  `Fragment component <Name> is wrapped in withHydration(), but the build found no module for it. Import it into the render module by name from the file that calls withHydration().`
  That build check needs to load the render module outside Astro's pipeline; when it cannot, the build only warns that
  the mapping was not checked. Prerendering, `astro dev` and draft previews throw the same error when they render
  fragments; a live on-demand page logs it once and renders that component without hydration, with every other fragment
  and island intact.
- **Props are JSON.** The component receives the props the server render passed, after the rules above (JSON, or the
  object-literal form `staticDataValue` also accepts).
- **Children are the page's server HTML.** The browser re-uses the HTML the page already contains for the component's
  children; state inside them is not React state. An island nested in them hydrates on its own; after the outer island
  remounts its children, the nested one stays static.
- **Element overrides cannot hydrate.** Wrapping one throws
  `Element override <a> is wrapped in withHydration(); only fragment components can hydrate.`
- **Outline.** A hydrated component can be an `outline` entry; it still appears in the contents.
- **No island, no script.** A page with no island ships no hydration script.
- **Wrappers.** The `conloca-island` and `conloca-island-slot` wrappers are `display:contents`, so direct-child
  selectors across them stop matching.
- **In the editor** the component is live immediately and its strategy is ignored.

## MDX component registry

Hosts can register JSX components (their own, or third-party ones like Starlight's `<Steps>`, `<Tabs>`, `<Card>`) with
the MDX editor so authors get typed insert affordances and optional auto-import injection. The registry is wired through
the same `schemasPath` option that already loads `pageSchemas` — add an `mdxComponents` export to the file and the CMS
picks it up at boot (and on HMR).

```ts
// src/schemas.ts
import { defineMdxComponents } from '@conloca/astro-cms';

export const pageSchemas = {/* existing entries */};

export const mdxComponents = defineMdxComponents([
  {
    name: 'Steps',
    kind: 'flow',
    hasChildren: true,
    insert: { label: 'Steps', description: 'Numbered step-by-step list', icon: 'list-ordered' },
    defaults: { children: '1. First step\n2. Second step\n3. Third step' },
    import: { from: '@astrojs/starlight/components' },
  },
  // …other components your site uses
]);
```

Starlight components are declared the same way as any other component — the CMS does not ship Starlight descriptors.
Copy the props you need from each component's source (e.g.
`node_modules/@astrojs/starlight/user-components/<Component>.astro`).

In the editor, registered components appear in two menus:

- Insert, the toolbar's `+` button: the editor's Picture, Table, Divider line and Code block first, then the components
  and snippets grouped by `insert.category`. Where only a line fits (a table cell, or a component's body on an MDX
  page), it disables the blocks.
- The `/` menu, opened by typing `/` in the body: the same entries in one list, without those that cannot go at the
  caret. Filter by name, label, description, or keywords.

On an MDX page the menus leave out a component the fragment render module declares when its descriptor has no `import`:
only fragments can render it.

### Auto-import injection (and its pruning caveat)

Setting `import: { from: '<module>' }` on a descriptor opts the component into automatic import injection on MDX pages:
whenever the component appears in the document, the CMS save serializer emits the matching
`import { Name } from '<module>'` line at the top of the file (after frontmatter). Fragments never get an `import` line:
their components come from the render module, and the editor refuses to save a fragment with one.

**Important: the editor rebuilds the import block on every save from components actually referenced in the tree.**
Imports for unused components are dropped. So are non-JSX imports — type imports, side-effect imports
(`import './styles.css'`), and helper-function imports — because the editor does not consider them "referred to" by a
JSX node. This is a hard constraint of the underlying `@mdxeditor/editor` export pipeline (see
`dist/exportMarkdownFromLexical.js` in that package), not a policy choice.

For Starlight-flavored docs (where MDX only imports Starlight components from `@astrojs/starlight/components`) the
behavior matches authorial intent — imports follow usage. For richer MDX that relies on type or side-effect imports,
edit those files in your IDE rather than the CMS, or omit `import.from` from your descriptors so the editor does not
claim ownership of the import line.
