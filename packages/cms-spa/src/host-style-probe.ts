import { useEffect, useMemo, useState } from 'react';
import { type DiscoveredWrappers, pageWrappers } from './content-wrapper.js';
import { buildSiteUrl } from './lib/utils.js';
import type { SiteStyles } from './site-styles.js';

/**
 * Host-style probe — captures the host's computed styles for prose
 * elements directly from the rendered live page, then exposes a
 * stylesheet the editor can inject so its typed elements look like
 * the published ones.
 *
 * Why a probe exists alongside the CSS grabber + wrapper auto-copy:
 *
 * - The CSS grabber + wrapper auto-copy work when the host styles
 *   prose through CLASS-on-WRAPPER descendant selectors:
 *   `.sl-markdown-content h1 { ... }`, `.prose h1 { ... }`. The editor
 *   gets wrapped in a clone of the host's wrapper, and the host's
 *   already-grabbed CSS reaches its typed elements via the cascade.
 *
 * - But some hosts style prose differently:
 *   - Utility-first Tailwind: `<h1 class="text-5xl font-bold">` — the
 *     styling is per-element via utility classes. The editor's typed
 *     `<h1>` has no utility classes; cascade can't help.
 *   - Inline styles: `<h1 style="...">` — only applies to that one
 *     element; not reusable via cascade.
 *
 *   For both cases, the FINAL rendered styles still resolve to a
 *   normal set of CSS property values. `getComputedStyle()` reads
 *   them regardless of source. The probe captures those final values
 *   from a real rendered sample on the live page and synthesizes a
 *   stylesheet — `.conloca-prose--editor h1 { font-size: ...; ... }`
 *   — that styles the editor's typed elements to match.
 *
 * Approach:
 *
 *   1. Open a hidden same-origin iframe to the page's published URL.
 *   2. Find the host's prose wrapper inside the iframe (or fall back
 *      to `<main>` / `<body>`).
 *   3. For each prose tag we care about, prefer an existing element
 *      in the wrapper (so utility classes / inline styles on real
 *      elements are observed). Inject a synthetic probe element when
 *      no existing sample is present — descendant-selector hosts
 *      style the synthetic via the cascade.
 *   4. Read the relevant computed style properties; build a CSS rule
 *      scoped to `.conloca-prose--editor <tag>`.
 *   5. Tear down the iframe.
 *
 * Generic across hosts because it never reads source CSS — it reads
 * the cascade's resolved output. Descendant selectors, utility
 * classes, and inline styles all funnel into `getComputedStyle()`
 * the same way.
 */

/** Prose elements whose computed styles we capture, split by how
 * they need to be probed. Block-level tags get probed directly under
 * the prose wrapper (their styles don't depend on inline context).
 * Inline tags get probed INSIDE a synthetic `<p>` so their font-size
 * inherits from paragraph context, not from a heading they might
 * happen to appear inside on the live page (eg an anchor inside an
 * <h2> would otherwise capture 35px as its font-size and the editor's
 * inline links would all render heading-sized).
 *
 * List items and cells are measured inside their respective parents. */
const BLOCK_PROBE_TAGS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'pre',
  'ul',
  'ol',
  'blockquote',
  'table',
  'th',
  'td',
  'hr',
] as const;
const INLINE_PROBE_TAGS = ['a', 'strong', 'em', 'code'] as const;

/** Computed-style properties to capture per tag. Chosen for breadth —
 * we want enough to make the editor look similar without over-
 * specifying things that vary by selection state or container. Skips
 * `width`, `height`, `display`, etc. which would distort the editor's
 * own layout. */
const PROBE_PROPS = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'color',
  'background-color',
  'margin-block-start',
  'margin-block-end',
  'margin-inline-start',
  'margin-inline-end',
  'padding-block-start',
  'padding-block-end',
  'padding-inline-start',
  'padding-inline-end',
  'border-radius',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'text-decoration-line',
  'text-decoration-color',
  'text-decoration-thickness',
  'text-underline-offset',
  'list-style-type',
  'list-style-position',
] as const;

const IFRAME_TIMEOUT_MS = 10_000;

/**
 * Where the probe publishes the host's resolved design tokens. The editor's
 * content region is also where the host sheet is scoped, so the two land on
 * the same element and the unlayered probe tier wins.
 */
const HOST_TOKEN_SCOPE = '.conloca-mdx-editor-surround';

/**
 * Locate the host's prose wrapper inside the iframe's document, given
 * the className the server-side discovery already resolved (eg
 * `sl-markdown-content` for Starlight, `prose` for Tailwind Typography).
 * We avoid duplicating the find-wrapper heuristic here: the server-side
 * `findContentWrapper` does the smart majority+depth walk against raw
 * HTML and gives us the right answer. The probe just resolves that
 * className back to an actual element inside the iframe.
 *
 * When discovery came back empty (or its class isn't in the document),
 * fall back to the documented prose scope `.conloca-prose` before `main`:
 * synthetic probe elements must land INSIDE the scope the host's prose
 * rules target, or they measure unscoped page defaults — and every
 * Conloca-rendered fragment page carries the scope class by construction,
 * even when the wrapper heuristic finds nothing. Exported for tests.
 */
export function findWrapperByClass(doc: Document, className: string | null): HTMLElement | null {
  const fallback = () =>
    (doc.querySelector('.conloca-prose') as HTMLElement) ?? (doc.querySelector('main') as HTMLElement) ?? null;
  if (!className) return fallback();
  const selector = className
    .trim()
    .split(/\s+/)
    .map((name) => `.${CSS.escape(name)}`)
    .join('');
  return doc.querySelector<HTMLElement>(selector) ?? fallback();
}

/** The text column of one fragment or marked element of the page, as `readColumn` measures it. */
export interface HostColumn {
  /** How wide the page lays out a block, in px. */
  width: number;
  /** The side margins a block keeps where nothing but the column is there, in px: the site's fixed ones. */
  margins: { start: number; end: number };
  /** Rules that give the editor's blocks only the side margins they have beyond those. */
  css: string;
}

const MARKED_ELEMENT = '[data-conloca-content-root]';
const PAGE_ROOT = '[data-conloca-page-root]';
const PROBE_WIDTH = 1440;

/**
 * The element that shows fragment `id` on a published page. A page built before fragments carried their id counts only
 * when it marks a single element: with several, the fragment could be any of them. Null when the page shows no such
 * element, so a neighbour's look is never taken for the fragment's. Exported for tests.
 */
export function findFragment(doc: Document, id: string): HTMLElement | null {
  const named = Array.from(doc.querySelectorAll<HTMLElement>('[data-conloca-fragment]'));
  if (named.length > 0) return named.find((element) => element.dataset.conlocaFragment === id) ?? null;
  const marked = doc.querySelectorAll<HTMLElement>(MARKED_ELEMENT);
  return marked.length === 1 ? marked[0] : null;
}

/** Whether `view` shows the page asked for, not an error page or one it was sent on to, such as a login. */
function showsPage(view: Window, url: string): boolean {
  const [navigation] = view.performance.getEntriesByType('navigation');
  // 0, or absent in older browsers: not known, which counts as fine.
  const status = navigation && 'responseStatus' in navigation ? Number(navigation.responseStatus) : 0;
  const asked = new URL(url, document.baseURI);
  const { origin, pathname } = view.location;
  return status < 400 && origin === asked.origin && pathname.replace(/\/$/, '') === asked.pathname.replace(/\/$/, '');
}

/** The element whose copy the editor puts around the text: one the site marks around the fragment, else its own. */
function outermostMarked(fragment: HTMLElement): HTMLElement {
  let root = fragment;
  for (;;) {
    const around = root.parentElement?.closest<HTMLElement>(MARKED_ELEMENT);
    if (!around) return root;
    root = around;
  }
}

/** The attributes of one of the page's elements, without its event handlers. */
export type ElementAttributes = [name: string, value: string][];

/** What a page has around one fragment, for a preview to draw the fragment in. */
export interface PageShell {
  /** The route whose editor frame supplies the elements above the page root. */
  frame?: string;
  /** A stylesheet applied on the page but could not be copied into the preview. */
  incompleteStyles?: boolean;
  /** Inherited type shared by the editor and preview at the measured width. */
  typography?: string;
  /** Of the page's own `html`, in the theme the page was read in, and `body`. */
  html: ElementAttributes;
  body: ElementAttributes;
  /** The fragment's element and those around it, outermost first, up to the page root the editor frame ends at. */
  around: { tagName: string; attributes: ElementAttributes }[];
  /** The one solid colour behind the fragment; empty when nothing up to the page's body paints one, or none is known. */
  paper: string;
}

/** What one load of the real page yields. */
export interface HostProbe {
  /** The measured rules, unlayered; empty when nothing was probable. */
  css: string;
  /** Whether `css` holds the prose rules; without a content element it is at most the page's paper, ink and tokens. */
  prose: boolean;
  /** The page's own stylesheets as one text: what the dev styles endpoint answers for its route. */
  styles: SiteStyles;
  /** The page's content and code-block wrappers, by the dev wrapper endpoint's rule. */
  wrappers: DiscoveredWrappers;
  /** Null when the page gives no measurable text column. */
  column: HostColumn | null;
  /** Present for a fragment's own look and for named looks. */
  shell: PageShell | null;
}

const EMPTY_PROBE: HostProbe = {
  css: '',
  prose: false,
  styles: [],
  wrappers: { content: null, codeBlock: null },
  column: null,
  shell: null,
};

/**
 * Why a page gives a fragment no look: it could not be read, or it was read and nothing on it is known to be the
 * fragment (taken off the page, or one of several on a page built before fragments carried their id).
 */
export type NoLook = 'unreadable' | 'not-shown';

interface ProbeResult {
  probe: HostProbe;
  read: boolean;
  /** Set only for a fragment's own look or a named look. */
  noLook?: NoLook | undefined;
}

/**
 * Read a loaded page. An editor in a parent frame has no dev endpoints, so
 * with `discover` this is where it gets the route CSS and wrappers they give a
 * local editor, and with no `wrapperClass` from the caller the samples go
 * inside the wrapper the page's own markup names. Without `discover` only the
 * measured rules are read. With `fragment`, an element of the page, the text
 * and its column are measured there and the wrappers are the ones around it.
 * Exported for tests.
 */
export function readProbedPage(
  doc: Document,
  wrapperClass: string | null,
  discover: boolean,
  shown?: HTMLElement,
  namedLook = false,
): HostProbe {
  const marked = shown ?? doc.querySelector<HTMLElement>(MARKED_ELEMENT);
  const fragment = namedLook ? marked : shown;
  if (!fragment && !discover && !namedLook) {
    return { ...EMPTY_PROBE, ...measure(doc, wrapperClass), column: readColumn(marked) };
  }
  const root = fragment && outermostMarked(fragment);
  const { element, wrappers } = pageWrappers(doc, root ?? marked);
  // A layout's main can surround the route marker. Without a layout the marker may be all we have.
  const pageRoot = namedLook && !fragment ? doc.querySelector<HTMLElement>(PAGE_ROOT) : null;
  const discovered = pageRoot && (!element || element.contains(pageRoot)) ? pageRoot : element;
  const content =
    fragment ??
    (namedLook ? discovered : null) ??
    findWrapperByClass(doc, wrapperClass ?? wrappers.content?.className ?? null);
  const shell = namedLook || fragment ? readShell(content ?? doc.body) : null;
  const styles = pageStyles(doc, shell);
  const column = readColumn(marked ?? (namedLook && element?.localName !== 'main' ? element : null));
  return {
    css: buildProbeStylesheet(
      doc,
      content,
      root ?? (namedLook && content ? content : undefined),
      namedLook ? shell : null,
    ),
    prose: content !== null,
    styles,
    wrappers,
    column,
    shell,
  };
}

function readShell(fragment: HTMLElement): PageShell {
  const { body, documentElement, defaultView } = fragment.ownerDocument;
  const around: PageShell['around'] = [];
  const end = fragment.closest(PAGE_ROOT) ?? body;
  for (let el: Element | null = fragment; el && el !== end; el = el.parentElement) {
    around.unshift({ tagName: el.localName, attributes: readAttributes(el) });
  }
  return {
    ...(end !== body && { frame: end.getAttribute('data-conloca-page-route') ?? '' }),
    html: readAttributes(documentElement),
    body: readAttributes(body),
    around,
    paper: (defaultView && paperBehind(defaultView, fragment.parentElement ?? body)) ?? '',
  };
}

/** Leaves out event handlers, and names only the HTML parser accepts (`@click`), which `setAttribute` throws on. */
function readAttributes(el: Element): ElementAttributes {
  return Array.from(el.attributes, ({ name, value }): [string, string] => [name, value]).filter(([name]) =>
    /^(?!on)[a-z_][\w.-]*$/i.test(name),
  );
}

function measure(doc: Document, wrapperClass: string | null): Pick<HostProbe, 'css' | 'prose'> {
  const content = findWrapperByClass(doc, wrapperClass);
  return { css: buildProbeStylesheet(doc, content), prose: content !== null };
}

/**
 * Measured on a block added to the marked element, so the site's rules for its direct children (a grid track, `> *`)
 * count. No fallback to `main` or `body`: a 404 or login page says nothing about the column.
 */
function readColumn(root: HTMLElement | null): HostColumn | null {
  if (!root) return null;
  const doc = root.ownerDocument;
  const block = doc.createElement('div');
  root.append(block);
  const { width } = block.getBoundingClientRect();
  block.remove();
  if (!width) return null;

  // The probed rules carry the side margins the blocks have on the page, which the column already leaves out. In a copy
  // of the element just as wide as the column, a margin that only centres a block is gone and a fixed one is left.
  const narrow = doc.importNode(root, false);
  narrow.style.boxSizing = 'content-box';
  narrow.style.width = narrow.style.minWidth = `${width}px`;
  const nested = doc.createElement('div');
  narrow.append(block, nested);
  const samples = BLOCK_PROBE_TAGS.filter((tag) => tag !== 'th' && tag !== 'td').map((tag) => {
    const own = doc.createElement(tag);
    const inner = doc.createElement(tag);
    // A table too: shrunk to its text, the space that centres it would read as a margin.
    own.style.display = inner.style.display = 'block';
    narrow.append(own);
    nested.append(inner);
    return { tag, own, inner };
  });
  root.after(narrow);
  const margins = sideMargins(block);
  const rules = samples.map(({ tag, own, inner }) => {
    const beyond = sideMargins(own);
    const within = sideMargins(inner);
    // (0,0,2) beats the probed rule's (0,0,1) whichever comes last.
    return `:where(.conloca-prose--editor) ${tag}:is(${tag}) { margin-inline: ${within.start}px ${within.end}px; }
:where(.conloca-prose--editor) > ${tag}:is(${tag}) { margin-inline: ${beyond.start - margins.start}px ${beyond.end - margins.end}px; }`;
  });
  narrow.remove();
  // Tables, code and components sit in boxes of the editor's own, which the site's `> *` rules reach.
  return { width, margins, css: [':where(.conloca-prose--editor) > * { margin-inline: 0; }', ...rules].join('\n') };
}

function sideMargins(el: HTMLElement) {
  const { marginInlineStart, marginInlineEnd } = getComputedStyle(el);
  return { start: Number.parseFloat(marginInlineStart) || 0, end: Number.parseFloat(marginInlineEnd) || 0 };
}

/**
 * `next`, with `prev`'s styles, wrappers, column and shell wherever their content is the same,
 * so a re-probe of an unchanged page (a theme toggle) changes no identity the
 * editor's injected sheet and plugins depend on. Exported for tests.
 */
export function keepUnchanged(prev: HostProbe, next: HostProbe): HostProbe {
  const sameStyles =
    prev.styles.length === next.styles.length && prev.styles.every((text, index) => text === next.styles[index]);
  return {
    css: next.css,
    prose: next.prose,
    styles: sameStyles ? prev.styles : next.styles,
    wrappers: JSON.stringify(prev.wrappers) === JSON.stringify(next.wrappers) ? prev.wrappers : next.wrappers,
    column: JSON.stringify(prev.column) === JSON.stringify(next.column) ? prev.column : next.column,
    shell: JSON.stringify(prev.shell) === JSON.stringify(next.shell) ? prev.shell : next.shell,
  };
}

/** The page's stylesheets in document order, each under its own media. Another origin's sheet is unreadable and left out. */
function pageStyles(doc: Document, shell: PageShell | null): SiteStyles {
  const sheets: string[] = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: string;
    try {
      rules = Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');
    } catch {
      if (shell) shell.incompleteStyles = true;
      continue;
    }
    const media = sheet.media.mediaText;
    sheets.push(media && media !== 'all' ? `@media ${media} {\n${rules}\n}` : rules);
  }
  const css = sheets.join('\n');
  return css ? [css] : [];
}

/** The background colour `el` paints itself; empty when it paints none. */
function ownBackground(view: Window, el: Element): string {
  const { backgroundColor } = view.getComputedStyle(el);
  return /^transparent$|^rgba\(.*, 0\)$|\/ 0\)$/.test(backgroundColor) ? '' : backgroundColor;
}

/**
 * The one solid colour behind `el`: the see-through backgrounds around it laid over each other, down to the first solid
 * one or else the browser's canvas. Empty when nothing up to the page's body paints one.
 *
 * Null when they lie on a gradient or picture of the page's own. When we cannot know the colour behind the text, we
 * change nothing of the site's background.
 */
function paperBehind(view: Window, el: HTMLElement): string | null {
  const { body, documentElement: root } = el.ownerDocument;
  const tints: string[] = [];
  let solid = '';
  for (let at: Element | null = el; at && !solid; at = at.parentElement) {
    const image = at === body || at === root ? view.getComputedStyle(at).getPropertyValue('background-image') : '';
    // `url(…)` or `linear-gradient(…)`.
    if (image.includes('(')) return null;
    // A background only the root paints comes with the copy of the site's CSS.
    if (at === root && tints.length === 0) return '';
    const colour = ownBackground(view, at);
    // How a computed colour that is not solid is written: `rgba(…)` or `oklab(… / 0.5)`.
    if (/^rgba\(|\//.test(colour)) tints.push(colour);
    else solid = colour;
  }
  if (tints.length === 0) return solid;
  // The canvas is the root's, in the root's colour scheme.
  const paper = tints.reduceRight(
    (under, tint) => {
      const [r, g, b, alpha = 1] = readChannels(view, root, tint, 'srgb');
      return [r, g, b].map((channel, index) => channel * alpha + under[index] * (1 - alpha));
    },
    readChannels(view, root, solid || 'Canvas', 'srgb'),
  );
  return `rgb(${paper.map((channel) => Math.round(channel * 255)).join(', ')})`;
}

/**
 * Read computed styles for each PROBE_TAG inside a freshly loaded
 * iframe's document. Returns one CSS rule string per tag, scoped to
 * `.conloca-prose--editor <tag>` so it targets the editor's typed
 * elements without leaking into the rest of the admin chrome.
 *
 * Without a `content` element there is nowhere to measure the tags, but the
 * page's own CSS still colours the editor's text: the page's paper, ink,
 * scheme and tokens are read all the same.
 *
 * `fragmentRoot` is given when `content` is one fragment of the page:
 * the element the editor copies around it.
 */
function buildProbeStylesheet(
  doc: Document,
  content: HTMLElement | null,
  fragmentRoot?: HTMLElement,
  namedShell?: PageShell | null,
): string {
  const view = doc.defaultView;
  if (!view) return '';
  const wrapper = content ?? pageShell(view);
  const copied = fragmentRoot ?? wrapper;

  // The page's paper, which the editor's content surround paints via
  // `--conloca-host-body-bg` (main.css). Publishing it here is what lets the
  // probe own the whole surface, ink and paper together, instead of a second
  // derived producer having to guess it from the stylesheet. A fragment takes
  // the paper of the section it stands in: white ink from a dark band needs
  // the band. Where nothing paints one, it stands on the page's like any text.
  const section = wrapper.parentElement ?? doc.body;
  const bodyBackground = ownBackground(view, doc.body);
  const sectionPaper = fragmentRoot ? paperBehind(view, section) : '';
  const paper =
    sectionPaper === null ? bodyBackground : sectionPaper || pagePaper(view, fragmentRoot ? section : wrapper);
  if (!content && !paper) return '';

  const rules: string[] = [];

  // Wrapper-level: capture inherited typography (font-family, color,
  // line-height, etc.) that the host's prose container resolves through
  // BODY inheritance. The probe can't read the cascade source, only
  // the resolved computed values, but that's exactly what we want here:
  // whatever the host's body/wrapper combination computes to.
  //
  // Why this matters: hosts like Starlight set `font-family: var(--sl-font)`
  // on body and never on `.sl-markdown-content`. On the published page
  // the wrapper inherits Inter. In the editor, MDXEditor's `_editorRoot_*`
  // wrapper rule sets `font-family: var(--font-body)` (a generic system
  // stack) and `color: var(--baseText)` (its own palette). Inheritance
  // flows through THAT to the host's `.sl-markdown-content` clone and
  // then to the contenteditable. Probing the wrapper and emitting a
  // direct `:where(.conloca-prose--editor) { font: ...; color: ... }`
  // rule beats inheritance and restores the host's typography.
  if (content) {
    const wrapperRule = probeWrapper(view, content, namedShell);
    if (wrapperRule) rules.push(wrapperRule);
    if (paper) rules.push(`:root { --conloca-host-body-bg: ${paper}; }`);
  } else {
    // The stylesheet bridge (site-styles.ts) still gives such a page its fonts, and writes its own guess at the
    // colours inline: `!important` keeps paper and ink the pair read here.
    const { color } = view.getComputedStyle(wrapper);
    rules.push(
      `:root { --conloca-host-body-bg: ${paper} !important; --conloca-host-prose-bg: ${paper} !important; --conloca-host-color: ${color} !important; }`,
    );
  }
  // The page's own colour scheme (`normal`, ie light, for a site that declares none), so the browser draws the
  // content's links, controls and scrollbars as the published page does rather than in the editor chrome's scheme.
  // Resolved: `light dark` in the editor would follow the OS preference again, not the scheme probed here.
  rules.push(`:where(.conloca-prose--editor) { color-scheme: ${usedScheme(view, wrapper)}; }`);
  // A site that can be dark rebases its `:root { color-scheme: light dark }` onto the surround, whose
  // `light-dark()` paper would then follow the OS too; only then does the surround take the resolved scheme.
  if (/\bdark\b/.test(view.getComputedStyle(doc.body).colorScheme)) {
    rules.push(`${HOST_TOKEN_SCOPE} { color-scheme: ${usedScheme(view, doc.body)}; }`);
  }

  if (fragmentRoot) {
    // The site's `body` background is rebased onto the region too, over the paper published above.
    if (sectionPaper && sectionPaper !== bodyBackground) {
      rules.push(`${HOST_TOKEN_SCOPE} { background: ${sectionPaper}; }`);
    }
    const ink = lightness(view, wrapper, view.getComputedStyle(wrapper).getPropertyValue('color'));
    // With no paper to compare with, text lighter than the grey that reads alike on black and white is light.
    const lightText = ink > (sectionPaper === null ? 0.56 : lightness(view, wrapper, sectionPaper || 'Canvas'));
    const unknownPaper = lightText ? 'black' : 'white';
    rules.push(
      editorColourRules(
        lightText,
        sectionPaper === null ? unknownPaper : 'var(--conloca-host-body-bg, var(--basePageBg))',
      ),
    );
  }

  // The host's design tokens, RESOLVED.
  //
  // The host's own stylesheet is injected scoped to the editor's content
  // region, and `scopeHostCss` rewrites its `:root` / `html` / `body` / `.dark`
  // selectors onto the scope root so those blocks still apply. That rewriting
  // cannot be made complete. A compiled bundle also keys themes off attribute
  // selectors and CSS nesting (`&[data-theme="dark"]`), and any theme block the
  // rewriting misses simply never applies — so one half of a token set lands
  // and the other half silently does not. That is not a cosmetic gap: a light
  // background token can end up applying under the probe's dark ink, which is
  // white text on white paper.
  //
  // Resolving the tokens here removes the class of bug rather than another of
  // its instances. These are read off the probe document, which rendered the
  // real page in the editor's own theme, so there is no selector left to
  // re-target and nothing left to get wrong.
  //
  // Emitted onto the editor's content region rather than `:root` because the
  // host sheet defines its tokens on that same element, and an inherited
  // `:root` value loses to a local definition. This tier is unlayered while
  // the host sheet is layered, so it wins there without needing specificity.
  //
  // `--conloca-*` names are skipped: that contract is published deliberately
  // elsewhere in this file and by the bridge, and must not be shadowed by
  // whatever a host happens to have inherited from the admin chrome.
  const tokens = readTokens(view, doc.documentElement);
  if (tokens) rules.push(`${HOST_TOKEN_SCOPE} {\n  ${tokens}\n}`);
  if (!content) return rules.join('\n');
  // Between the region and the text MDXEditor's root sets names of its own (`--font-body`, `--font-mono`), which a
  // site's `h2 { font-family: var(--font-body) }` would read. Read off the wrapper, as something around the text may
  // set a token anew.
  const textTokens = readTokens(view, wrapper);
  if (textTokens) rules.push(`:where(.conloca-prose--editor) {\n  ${textTokens}\n}`);

  // Block-level: inject INSIDE a synthetic two-element sequence so
  // adjacent-sibling rules fire during the probe. Hosts like Starlight
  // apply prose spacing via `:not(...) + :not(...) { margin-top: ... }`
  // — the rule only fires when an element has a preceding sibling. A
  // single-sample probe would catch the first-child margin (zero) and
  // override the host's adjacent-sibling rule via specificity, so the
  // editor's later paragraphs/headings would render flush against each
  // other.
  //
  // A paragraph is the usual predecessor. Headings also get measured
  // first in the fragment, and as the predecessor of a paragraph.
  for (const tag of BLOCK_PROBE_TAGS) {
    const rule = probeBlockTagInSiblingContext(view, wrapper, copied, tag, namedShell);
    if (rule) rules.push(rule);
  }

  // Inline: always inject inside a synthetic `<p>` (newly added under
  // the wrapper) so font-size / line-height etc. inherit from a
  // paragraph context. Otherwise an anchor we find inside a heading
  // would tell us "links are 35px," and the editor's inline links
  // would render heading-sized. Removed after probing. Its twin sits in a
  // paragraph of the editor's shape, as the blocks' twins do.
  const synthParent = doc.createElement('p');
  synthParent.setAttribute('data-conloca-probe-parent', 'true');
  wrapper.appendChild(synthParent);
  const { clone, editable } = editorShape(view, wrapper, copied);
  const twinParent = makeProbeEl(doc, 'p');
  editable.appendChild(twinParent);
  try {
    for (const tag of INLINE_PROBE_TAGS) {
      const rule = probeInlineTag(view, synthParent, twinParent, tag, fragmentRoot !== undefined && tag === 'code');
      if (rule) rules.push(rule);
    }
  } finally {
    synthParent.remove();
    clone.remove();
  }

  return rules.join('\n');
}

/**
 * MDXEditor and CodeMirror paint some of the text in colours of their own, made for the editor's theme. In the look of
 * a page they give way to the page's: always on inline code, whose chip sits on a span inside the `code` the page's
 * look lands on; elsewhere only where they cannot be read on the page's paper. `lightText`: the page writes light on
 * dark where the fragment stands. `boxPaper`: what the text in a component's box stands on there.
 */
function editorColourRules(lightText: boolean, boxPaper: string): string {
  const text = '.conloca-prose--editor';
  const otherTheme = `${HOST_TOKEN_SCOPE}${lightText ? ':not(.dark)' : '.dark'} ${text}`;
  const rules = [
    `.mdxeditor ${text} code > [class*="_code_"] { padding: 0; background: none; font-family: inherit; font-size: inherit; }`,
    `${otherTheme} blockquote[class*="_quote_"] { color: revert-layer; }`,
    `${otherTheme} :is([class*="_mdxExpression_"], [class*="_tableColumnEditorTrigger_"], [class*="_tableRowEditorTrigger_"], [class*="_tableEditor_"] [class*="_iconButton_"]) { color: inherit; }`,
    `${otherTheme} :is([class*="_blockEditor_"], [class*="_inlineEditor_"]) [class*="_nestedEditor_"] { background: ${boxPaper}; }`,
    // This one has a background of the editor's own.
    `${otherTheme} [class*="_codeMirrorToolbar_"] { color: var(--baseTextContrast); }`,
    `${otherTheme} .conloca-code-block__filename::placeholder { color: color-mix(in srgb, currentColor 75%, transparent); }`,
    // The picture box has one grey in both themes, which reads on white paper only.
    `.mdxeditor ${text} [data-editor-block-type="image"]:has(img)::after { color: inherit; }`,
  ];
  if (lightText) {
    // The code colours have no dark version in either theme.
    const code = `${text} .conloca-code-block .cm-editor`;
    rules.push(
      `${code}, ${code} :is(.cm-gutters, .cm-line *) { color: inherit; }`,
      `${code} .cm-cursor { border-left-color: currentColor; }`,
      `${code} .cm-activeLineGutter { background: none; }`,
      `${code} :is(.cm-selectionBackground, .cm-selectionMatch, .cm-searchMatch, .cm-matchingBracket, .cm-nonmatchingBracket) { background: color-mix(in srgb, currentColor 20%, transparent) !important; }`,
    );
  }
  return rules.join('\n');
}

/** How light `color` is, from 0 to 1, in whatever notation the page gives it. */
function lightness(view: Window, el: HTMLElement, color: string): number {
  return readChannels(view, el, color, 'oklab')[0];
}

/** The channels of `color` in `space`, as it computes on `el`; a fourth one is its opacity, left out when solid. */
function readChannels(view: Window, el: HTMLElement, color: string, space: 'oklab' | 'srgb'): number[] {
  const sample = el.ownerDocument.createElement('span');
  sample.style.color = `color-mix(in ${space}, ${color}, ${color})`;
  el.appendChild(sample);
  try {
    const computed = view.getComputedStyle(sample).getPropertyValue('color');
    return Array.from(computed.matchAll(/-?[\d.]+(?:e[-+]?\d+)?/g), Number);
  } finally {
    sample.remove();
  }
}

/** The design tokens `el` sees, as declarations. */
function readTokens(view: Window, el: HTMLElement): string {
  const style = view.getComputedStyle(el);
  const tokens: string[] = [];
  for (const property of style) {
    if (!property.startsWith('--') || property.startsWith('--conloca-')) continue;
    const value = style.getPropertyValue(property).trim();
    if (value) tokens.push(`${property}: ${value};`);
  }
  return tokens.join('\n  ');
}

/**
 * Probe a block tag with an injected `<p>` preceding sibling so any
 * adjacent-sibling spacing rules in the host's CSS fire while reading
 * computed styles. This gives the "this element follows other content"
 * margin context that single-sample probing misses.
 *
 * Table cells and list items follow a sibling of the same kind inside their parent.
 */
function probeBlockTagInSiblingContext(
  view: Window,
  wrapper: HTMLElement,
  copied: HTMLElement,
  tag: string,
  namedShell?: PageShell | null,
): string {
  const doc = wrapper.ownerDocument;

  if (tag === 'th' || tag === 'td') {
    const host = doc.createElement('table');
    host.insertRow().append(makeProbeEl(doc, tag));
    const target = makeProbeEl(doc, tag);
    host.insertRow().append(target);
    host.setAttribute('data-conloca-probe-host', 'true');
    wrapper.appendChild(host);
    try {
      return generateRule(view, target, tag);
    } finally {
      host.remove();
    }
  }

  // A block after a paragraph, twice. On the page: the wrapper's own
  // children, where its flow rules (`.prose > p + p`) reach. In the editor's
  // shape (`editorShape`), where both agree on the spacing, the site's CSS
  // gives it in the editor on its own. A paragraph
  // follows each, so neither is measured as a last child (`.prose >
  // :last-child { margin-bottom: 0 }`).
  const before = makeProbeEl(doc, 'p');
  const target = makeProbeEl(doc, tag);
  const after = makeProbeEl(doc, 'p');
  wrapper.append(before, target, after);
  const { clone, editable } = editorShape(view, wrapper, copied);
  const twin = makeProbeEl(doc, tag);
  const twinAfter = makeProbeEl(doc, 'p');
  editable.append(makeProbeEl(doc, 'p'), twin, twinAfter);
  try {
    const usePageTypography = tag === 'p' && !!namedShell && !namedShell.incompleteStyles;
    const rule = generateRule(view, target, tag, view.getComputedStyle(twin), null, usePageTypography);
    if (tag === 'ul' || tag === 'ol') {
      const item = makeProbeEl(doc, 'li');
      target.replaceChildren(makeProbeEl(doc, 'li'), item);
      return `${rule}\n${generateRule(view, item, `${tag} > li`)}`;
    }
    // A named page need not show a fragment: its own headings give the look.
    if (/^h[1-6]$/.test(tag) && (namedShell || wrapper.matches(MARKED_ELEMENT))) {
      return `${rule}\n${headingFlow(view, wrapper, target, after, twinAfter)}`;
    }
    return rule;
  } finally {
    before.remove();
    target.remove();
    after.remove();
    clone.remove();
  }
}

/** Measure what the anchor and the page's ancestors add to a top-level heading and the paragraph after it. */
function headingFlow(
  view: Window,
  wrapper: HTMLElement,
  heading: HTMLElement,
  after: HTMLElement,
  twinAfter: HTMLElement,
) {
  const tag = heading.localName;
  const root = ':where(.conloca-prose--editor)';
  const selector = `${root} > ${tag}`;
  const style = view.getComputedStyle(heading);
  const { marginBlockStart: bareMargin, borderBlockStart: bareBorder, paddingBlockStart: barePadding } = style;
  heading.id = '';
  const rules: string[] = [];
  const { marginBlockStart, counterIncrement, borderBlockStart, paddingBlockStart } = style;
  const marker = view.getComputedStyle(heading, '::before');
  const numbered = marker.getPropertyValue('content').startsWith('counter(');
  const divided = borderBlockStart !== bareBorder || paddingBlockStart !== barePadding;
  if (marginBlockStart !== bareMargin) rules.push(`${selector} { margin-block-start: ${marginBlockStart}; }`);
  // A page can hide the number while keeping the section divider.
  if (divided || numbered) {
    rules.push(`${selector} {
  counter-increment: ${counterIncrement}; border-block-start: ${borderBlockStart}; padding-block-start: ${paddingBlockStart};
}`);
  }
  if (numbered) {
    rules.push(`${selector}::before {
  content: ${marker.content}; display: ${marker.display}; margin: ${marker.margin};
  font: ${marker.font}; letter-spacing: ${marker.letterSpacing}; color: ${marker.color};
}`);
  }

  const paragraph = view.getComputedStyle(after);
  const gap = paragraph.marginBlockStart;
  const followsSection = heading.matches('h2 ~ *');
  wrapper.prepend(heading, after);
  const initialGap = followsSection ? paragraph.marginBlockStart : gap;
  if (initialGap !== view.getComputedStyle(twinAfter).marginBlockStart) {
    rules.push(`${selector} + p { margin-block-start: ${initialGap}; }`);
  }
  if (gap !== initialGap) {
    rules.push(`${root} > h2 ~ ${tag} + p { margin-block-start: ${gap}; }`);
  }
  if (style.marginBlockStart !== marginBlockStart) {
    rules.push(`${selector}:first-child { margin-block-start: ${style.marginBlockStart}; }`);
  }
  return rules.join('\n');
}

/**
 * The editor's shape of the page, appended to its body: the contenteditable carries the classes of `copied` under a
 * clone of it and nothing else of the page (host-wrapper-plugin.ts). The caller removes `clone`.
 */
function editorShape(view: Window, wrapper: HTMLElement, copied: HTMLElement) {
  const doc = wrapper.ownerDocument;
  const clone = doc.createElement(copied.tagName);
  clone.className = copied.className;
  clone.setAttribute('data-conloca-probe-host', 'true');
  // The editor publishes the wrapper's resolved font (probeWrapper), so `em` spacing resolves there at the
  // wrapper's size even where the page inherits it from an ancestor the clone lacks.
  const wrapperStyle = view.getComputedStyle(wrapper);
  clone.style.fontSize = wrapperStyle.fontSize;
  clone.style.lineHeight = wrapperStyle.lineHeight;
  const editable = doc.createElement('div');
  editable.className = `conloca-prose conloca-prose--editor ${copied.className}`.trim();
  clone.appendChild(editable);
  doc.body.appendChild(clone);
  return { clone, editable };
}

/** Properties read directly off the host's prose wrapper. These are the
 * typography "defaults" that hosts conventionally set on body and let
 * inherit down — the wrapper itself rarely overrides them, so its
 * computed values reflect the host's resolved body typography.
 *
 * Excludes margin/padding/border/background: those are wrapper layout
 * concerns that the editor shouldn't inherit (the editor lives inside
 * the CMS SPA shell, not the host's page layout). */
const WRAPPER_PROBE_PROPS = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'color',
] as const;

/**
 * Emit the host wrapper's computed typography as CSS custom properties
 * on `:root`. The editor's `editor-styles.css` reads these via
 * `var(--conloca-host-*)` on `[class*="_contentEditable_"]` to override
 * MDXEditor's bundled typography (`color: var(--baseTextContrast)`,
 * `font-family: var(--font-body)`).
 *
 * Why route through custom properties instead of styling the wrapper
 * directly: MDXEditor's `._contentEditable_*` rule is unlayered, so any
 * layered probe rule loses the cascade regardless of selector
 * specificity. Custom properties inherit through cascade layers and can
 * be consumed by an unlayered rule in `editor-styles.css`, which DOES
 * compete on equal terms with MDXEditor and wins on specificity: it
 * chains `.conloca-prose` for (0,2,0) against MDXEditor's (0,1,0).
 * `@conloca/mdx/style.css` pulls MDXEditor's stylesheet in ahead of
 * its own rules.
 *
 * Property names: short, namespaced under `--conloca-host-`. Map 1:1 to
 * the inheritance-eligible typography properties that drive prose look.
 */
function probeWrapper(view: Window, wrapper: HTMLElement, namedShell?: PageShell | null): string {
  const cs = view.getComputedStyle(wrapper);
  const propMap: Record<(typeof WRAPPER_PROBE_PROPS)[number], string> = {
    'font-family': '--conloca-host-font-family',
    'font-size': '--conloca-host-font-size',
    'font-weight': '--conloca-host-font-weight',
    'font-style': '--conloca-host-font-style',
    'line-height': '--conloca-host-line-height',
    'letter-spacing': '--conloca-host-letter-spacing',
    color: '--conloca-host-color',
  };
  const decls: string[] = [];
  for (const prop of WRAPPER_PROBE_PROPS) {
    const value = cs.getPropertyValue(prop);
    // A named page's normal letter spacing must replace the editor's own too.
    if (value && value !== 'none' && (namedShell || value !== 'normal' || prop === 'line-height')) {
      // A unitless line height scales with each descendant's font in both panes.
      const inherited =
        namedShell && prop === 'line-height' ? wrapper.computedStyleMap?.().get(prop)?.toString() : value;
      decls.push(`${propMap[prop]}: ${inherited ?? value}`);
      if (namedShell && inherited) namedShell.typography = `${namedShell.typography ?? ''}${prop}: ${inherited};`;
    }
  }
  if (decls.length === 0) return '';
  return `:root { ${decls.join('; ')}; }`;
}

/** Whether a computed `background-color` shows: an element that sets none reports a transparent one. */
function paints(color: string): boolean {
  return color !== '' && color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent';
}

/**
 * Where the text of a page without a content element stands: a marked element without a class, else the painted element
 * that alone fills the body, else the body.
 */
function pageShell(view: Window): HTMLElement {
  const { body } = view.document;
  const marked = body.querySelector<HTMLElement>('[data-conloca-content-root]');
  if (marked) return marked;
  let el: HTMLElement | undefined = body;
  while (el) {
    const { backgroundColor, backgroundImage } = view.getComputedStyle(el);
    if (paints(backgroundColor) || (backgroundImage && backgroundImage !== 'none')) return el;
    const shown: HTMLElement[] = [...el.querySelectorAll<HTMLElement>(':scope > *')].filter(
      (child) => child.getBoundingClientRect().height > 0,
    );
    el = shown.length === 1 ? shown[0] : undefined;
  }
  return body;
}

/**
 * The colour the page's text stands on: the body's, else that of the nearest painted element from the wrapper up, else
 * the browser's own page colour in the text's scheme. Null when that element paints only an image: no one colour
 * stands for it, and the browser's white under a light text would hide it.
 */
function pagePaper(view: Window, wrapper: HTMLElement): string | null {
  const { body } = wrapper.ownerDocument;
  const bodyColor = view.getComputedStyle(body).backgroundColor;
  if (paints(bodyColor)) return bodyColor;
  for (let el: HTMLElement | null = wrapper; el; el = el.parentElement) {
    const { backgroundColor, backgroundImage } = view.getComputedStyle(el);
    if (paints(backgroundColor)) return backgroundColor;
    if (backgroundImage && backgroundImage !== 'none') return null;
  }
  const sample = wrapper.ownerDocument.createElement('span');
  sample.style.backgroundColor = 'Canvas';
  wrapper.appendChild(sample);
  try {
    return view.getComputedStyle(sample).backgroundColor;
  } finally {
    sample.remove();
  }
}

/** The scheme `el` is drawn in: its `color-scheme`, with `light dark` resolved to the one the browser picked for it. */
function usedScheme(view: Window, el: HTMLElement): string {
  const declared = view.getComputedStyle(el).colorScheme;
  if (!/\blight\b/.test(declared) || !/\bdark\b/.test(declared)) return declared;
  const sample = el.ownerDocument.createElement('span');
  sample.style.color = 'light-dark(rgb(0, 0, 0), rgb(255, 255, 255))';
  el.appendChild(sample);
  try {
    return view.getComputedStyle(sample).color === 'rgb(0, 0, 0)' ? 'light' : 'dark';
  } finally {
    sample.remove();
  }
}

function makeProbeEl(doc: Document, tag: string): HTMLElement {
  const el = doc.createElement(tag);
  el.textContent = 'probe';
  el.setAttribute('data-conloca-probe', 'true');
  return el;
}

/** Properties that only carry meaning on list-container tags (ul, ol).
 * Inherited by descendants but only renders a marker on actual list
 * items — emitting it on every tag would override `<ol>`'s `decimal`
 * with `<li>`'s inherited `disc` (since `li` is more specific to the
 * rendered element), making ordered lists show bullets instead of
 * numbers. Filtered out for any tag other than ul/ol. */
const LIST_STYLE_PROPS = new Set(['list-style-type', 'list-style-position']);

/** The properties `@conloca/mdx`'s L0 heading scale sets on `h1`..`h6`.
 * Its `:where(.conloca-prose--editor) hN` rules are unlayered at (0,0,1),
 * the same specificity as the rules emitted here, so the stylesheet that
 * comes last in `<head>` would win the tie — and nothing orders the probe's
 * `<style>` against a bundled or lazily loaded editor sheet. The probe
 * therefore also publishes these values as `--conloca-host-hN-<prop>` on the
 * heading itself, and the L0 rules read them through `var()`: whichever rule
 * wins, the heading resolves to the host's value. */
const HEADING_SCALE_PROPS: Partial<Record<(typeof PROBE_PROPS)[number], true>> = {
  'font-size': true,
  'font-weight': true,
  'line-height': true,
};

/** The layerable properties a block inherits from its parent when nothing sets them on it. */
const INHERITED_PROPS = new Set<(typeof PROBE_PROPS)[number]>([
  'color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
]);

/** Properties a probed block keeps only as a fallback, in the layer under the site's CSS, wherever the site's own CSS
 * gives the block the same value in the editor's shape: its spacing, colours, typography and link underline. The
 * layer still sits above the admin preflight, whose `a { text-decoration: inherit }` hides the browser's own underline. */
const LAYERABLE_PROPS = new Set<(typeof PROBE_PROPS)[number]>([
  'margin-block-start',
  'margin-block-end',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-decoration-line',
  'text-decoration-color',
]);

/**
 * `inEditor` is the same sample laid out the way the editor lays it out (see
 * `probeBlockTagInSiblingContext`), or null where the probe has no such twin. With `aroundInEditor`, the element around
 * that twin, what the sample only inherits in both places is left to inherit, whatever it is there.
 */
function generateRule(
  view: Window,
  sample: HTMLElement,
  tag: string,
  inEditor: CSSStyleDeclaration | null = null,
  aroundInEditor: CSSStyleDeclaration | null = null,
  usePageTypography = false,
): string {
  const cs = view.getComputedStyle(sample);
  // What the sample inherits where it sits: the wrapper's values, which the contenteditable already carries.
  const around = sample.parentElement ? view.getComputedStyle(sample.parentElement) : null;
  const decls: string[] = [];
  const fallback: string[] = [];
  const reverted: string[] = [];
  const isListContainer = tag === 'ul' || tag === 'ol';
  const isHeading = /^h[1-6]$/.test(tag);
  for (const prop of PROBE_PROPS) {
    if (LIST_STYLE_PROPS.has(prop) && !isListContainer) continue;
    const value = cs.getPropertyValue(prop);
    const pageType = usePageTypography && INHERITED_PROPS.has(prop);
    if (value && value !== 'none' && (pageType || value !== 'normal' || prop === 'line-height')) {
      // Spacing the site's own CSS also gives the block in the editor (a wrapper
      // flow rule like `.prose > p + p`) is only a fallback: unlayered, this
      // one sample's value would override the rule for every other pair of
      // blocks. Spacing the editor would lose (`article p` with no `article`
      // around the editor, under a margin reset) stays unlayered so it wins.
      // Colours and typography alike: unlayered, a bare paragraph's ink and
      // font beat the site's own class rules on a paragraph that has them (an
      // eyebrow `p.eyebrow` in a monospace face).
      const reproduced = LAYERABLE_PROPS.has(prop) && inEditor?.getPropertyValue(prop) === value;
      // A reproduced value the tag only inherits from the wrapper is no default of the tag's own: pinned on every
      // `p`, the wrapper's 16px overrode the 20px a paragraph inherits inside a component that sizes its text.
      const merelyInherited =
        INHERITED_PROPS.has(prop) &&
        around?.getPropertyValue(prop) === value &&
        (reproduced ||
          sample.localName === 'li' ||
          (aroundInEditor && aroundInEditor.getPropertyValue(prop) === inEditor?.getPropertyValue(prop)));
      if (!merelyInherited) (reproduced ? fallback : decls).push(`${prop}: ${value}`);
      if (isHeading && HEADING_SCALE_PROPS[prop]) {
        // The editor's own unlayered heading scale would beat the layer; hand the property back to the layers.
        if (reproduced) reverted.push(`${prop}: revert-layer`);
        else decls.push(`--conloca-host-${tag}-${prop}: ${value}`);
      }
    }
  }
  // Wrap the wrapper class in `:where()` so the selector has the same
  // specificity as a bare element selector (0,0,1). Without :where(),
  // `.conloca-prose--editor ol` has specificity (0,1,1) — higher than
  // host component rules like `.sl-steps` (0,1,0), so the probe's
  // "ol defaults" override component-specific styling on `<ol>`
  // elements that carry component classes (Steps, Tabs, etc.).
  // With :where() the probe acts as a defaults layer for BARE prose
  // tags; the declarations in the layer below also lose to host class rules.
  const selector = `:where(.conloca-prose--editor) ${tag}`;
  const rules: string[] = [];
  if (decls.length > 0) rules.push(`${selector} { ${decls.join('; ')}; }`);
  // The layer before the host's CSS (see main.css): the site's own rules win wherever they reach the editor's blocks.
  if (fallback.length > 0) rules.push(`@layer conloca-host-defaults { ${selector} { ${fallback.join('; ')}; } }`);
  // (0,0,2) beats the heading scale's (0,0,1) whichever sheet comes last in `<head>`.
  if (reverted.length > 0) rules.push(`${selector}:is(${tag}) { ${reverted.join('; ')}; }`);
  return rules.join('\n');
}

/**
 * Probe an inline tag inside the given parent (a synthetic `<p>` from
 * the caller). Inline tags need a paragraph context so font-size etc.
 * inherit from the right place — otherwise an `<a>` found inside an
 * `<h2>` would capture heading-sized text. `twinParent` is the same paragraph in the editor's shape. With `inherits`,
 * what the tag has from the paragraph stays inherited: code in a link has the link's colour.
 */
function probeInlineTag(
  view: Window,
  parent: HTMLElement,
  twinParent: HTMLElement,
  tag: string,
  inherits: boolean,
): string {
  const doc = parent.ownerDocument;
  const sample = makeProbeEl(doc, tag);
  const twin = makeProbeEl(doc, tag);
  // A link without an href is no link to the browser or to `a:link` rules: neither underlines nor colours it.
  if (tag === 'a') for (const el of [sample, twin]) el.setAttribute('href', '/');
  parent.appendChild(sample);
  twinParent.appendChild(twin);
  try {
    return generateRule(
      view,
      sample,
      tag,
      view.getComputedStyle(twin),
      inherits ? view.getComputedStyle(twinParent) : null,
    );
  } finally {
    sample.remove();
    twin.remove();
  }
}

/**
 * Run a one-shot probe against the site's real rendered page at `url`, which
 * shares the editor's origin so `contentDocument` is readable. Resolves to
 * what the page yields (see `readProbedPage`). A failure or cancellation
 * settles empty with `read: false`; a page we read can also yield empty styles.
 *
 * With `fragmentId` only that fragment's own look counts: an error page, a page
 * the frame was sent on to or one without the fragment settles unread too, and
 * `noLook` tells which.
 *
 * `signal` lets the caller cancel a probe (eg the user navigated to
 * a different page mid-fetch). Cleanup is best-effort.
 */
export function probeHostStyles(
  url: string,
  wrapperClass: string | null,
  theme: 'light' | 'dark' | null,
  discover: boolean,
  signal?: AbortSignal,
  fragmentId?: string,
  namedLook = false,
): Promise<ProbeResult> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || signal?.aborted) {
      resolve({ probe: EMPTY_PROBE, read: false });
      return;
    }

    const iframe = document.createElement('iframe');
    // A named look must measure the ancestors the editor lacks at the same breakpoint as the preview (100vw).
    // Other pages keep their desktop typography.
    const width = namedLook ? window.innerWidth : PROBE_WIDTH;
    iframe.style.cssText = `position:absolute;left:-9999px;top:0;width:${width}px;height:900px;visibility:hidden;border:0`;
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');
    iframe.setAttribute('data-conloca-probe-iframe', '');

    let settled = false;
    let timeout: number | undefined;
    const settle = (probe?: HostProbe, noLook: NoLook = 'unreadable') => {
      if (settled) return;
      settled = true;
      // Cancel the deadline as well. A superseded probe (re-render, theme or
      // route change) is torn down through here and never fires `load`, so a
      // surviving timer later reports a timeout for a probe that was already
      // resolved and is no longer in flight.
      if (timeout !== undefined) window.clearTimeout(timeout);
      signal?.removeEventListener('abort', abortHandler);
      iframe.remove();
      if (probe) resolve({ probe, read: true });
      else {
        resolve({
          probe: EMPTY_PROBE,
          read: false,
          noLook: namedLook || fragmentId !== undefined ? noLook : undefined,
        });
      }
    };

    const abortHandler = () => settle();
    signal?.addEventListener('abort', abortHandler);

    timeout = window.setTimeout(() => {
      console.warn('[Conloca] Host style probe timed out for', url);
      settle();
    }, IFRAME_TIMEOUT_MS);

    iframe.addEventListener('load', () => {
      if (settled) return;
      // The deadline is for loading, not painting: a background tab can pause both animation frames.
      window.clearTimeout(timeout);

      // Force the iframe's theme to MATCH the editor's currently-active
      // theme — not whatever the website's own theme provider resolved
      // from its own localStorage key. The editor and the published
      // page maintain independent theme preferences (the CMS SPA uses
      // `conloca-theme`; Starlight uses `starlight-theme`), so by default
      // the iframe paints in the website's last-saved scheme regardless
      // of what the user is editing in. We override `data-theme` (and
      // mirror as `.dark` class for Tailwind-style hosts) so the probe
      // captures the scheme the editor is rendering, not the published
      // page's stale scheme. Those are the site's own switches, so a site
      // with no dark mode stays light. `color-scheme` is the third switch,
      // the one `light-dark()` and system colours follow: set only when the
      // site declares the editor's scheme among its own (`light dark`), since
      // forcing it on a light-only page would paint its undeclared ink and
      // controls in the browser's dark defaults, and forcing light on a
      // dark-only page would flip it the other way. Inside a frame the
      // browser's own preference is the OS's, not the editor's, so a site
      // that offers both would otherwise follow the OS.
      try {
        const doc = iframe.contentDocument;
        if (doc && theme) {
          doc.documentElement.dataset.theme = theme;
          doc.documentElement.classList.toggle('dark', theme === 'dark');
          const declared = doc.defaultView?.getComputedStyle(doc.documentElement).colorScheme ?? '';
          if (declared.split(/\s+/).includes(theme)) doc.documentElement.style.colorScheme = theme;
        }
      } catch (err) {
        // Same-origin iframe access can throw if the dev server emitted
        // a sandboxed page; swallow and proceed with the probe anyway —
        // worst case we capture the website's default theme values.
        console.warn('[Conloca] Could not set probe iframe theme:', err);
      }

      // Two rAFs: first lands us after layout, second after the
      // browser has applied any deferred styles (web fonts, etc.) AND
      // any theme-attribute change applied above has propagated through
      // the cascade. 2× rAF is a common idiom for "next paint with
      // fonts ready."
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (settled) return;
          try {
            const doc = iframe.contentDocument;
            if (!doc) {
              settle();
              return;
            }
            if ((namedLook || fragmentId !== undefined) && (!doc.defaultView || !showsPage(doc.defaultView, url))) {
              settle();
              return;
            }
            if (namedLook) {
              for (const field of doc.querySelectorAll('form input[type="password"]')) {
                if (
                  !field.closest('[hidden]') &&
                  field.checkVisibility({ visibilityProperty: true, opacityProperty: true })
                ) {
                  settle();
                  return;
                }
              }
            }
            if (fragmentId === undefined) {
              settle(readProbedPage(doc, wrapperClass, discover, undefined, namedLook));
              return;
            }
            const shown = findFragment(doc, fragmentId);
            settle(shown ? readProbedPage(doc, wrapperClass, discover, shown) : undefined, 'not-shown');
          } catch (err) {
            console.warn('[Conloca] Host style probe failed:', err);
            settle();
          }
        });
      });
    });

    iframe.addEventListener('error', () => settle());

    try {
      iframe.src = url;
      document.body.appendChild(iframe);
    } catch (err) {
      console.warn('[Conloca] Host style probe failed:', err);
      settle();
    }
  });
}

// Keep only the latest measurement for each look, not a copy of the page's styles for every width.
const measured = new Map<string, { key: string; probe: HostProbe }>();
type ProbeListener = (result: ProbeResult) => void;
const running = new Map<string, { controller: AbortController; listeners: Set<ProbeListener> }>();

function cachedProbe(look: string, key: string) {
  const entry = measured.get(look);
  return entry?.key === key ? entry.probe : undefined;
}

function subscribeProbe(
  look: string,
  key: string,
  start: (signal: AbortSignal) => Promise<ProbeResult>,
  listener: ProbeListener,
) {
  // Another editor may have finished between render and effect setup.
  const cached = cachedProbe(look, key);
  if (cached) {
    listener({ probe: cached, read: true });
    return undefined;
  }
  let entry = running.get(key);
  if (!entry) {
    const controller = new AbortController();
    const listeners = new Set<ProbeListener>();
    entry = { controller, listeners };
    running.set(key, entry);
    void start(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      running.delete(key);
      if (result.read) measured.set(look, { key, probe: result.probe });
      for (const notify of listeners) notify(result);
    });
  }
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size && running.get(key) === entry) {
      // A same-key remount must not join the abandoned frame, even before its promise settles.
      running.delete(key);
      entry.controller.abort();
    }
  };
}

interface ProbeSnapshot {
  key: string;
  probe: HostProbe;
  /** The answer for `key`; none while it is awaited. */
  source: HostProbe | undefined;
  noLook?: NoLook | undefined;
}

/**
 * React hook wrapper. Reuses a successful read while the look's measurement width is unchanged.
 *
 * Probes the real page at `routeUrl`: real markup means utility classes and
 * inline styles are observed.
 *
 * Returns what the page yielded and whether the current inputs have settled
 * once. Callers must gate fallback tiers on `settled`, not on `css === ''`:
 * the empty string is the initial state AND the definitive "nothing probable"
 * outcome, and treating them the same paints the derived tier then restyles
 * when the probe lands.
 *
 * During a re-probe (theme toggle, route change) the prior result stays visible
 * and `settled` stays true until the new result arrives, so fallback tiers
 * do not flash back in.
 *
 * A `null` route is one still being looked up: nothing is read or settled yet.
 * With `fragmentId`, a page that cannot give that fragment's look settles
 * nothing either: `noLook` says why and asks the caller for another route.
 */
export function useProbedHostStyles(
  routeUrl: string | null | undefined,
  wrapperClass: string | null,
  options: {
    theme?: 'light' | 'dark' | null;
    discover?: boolean;
    fragmentId?: string | undefined;
    namedLook?: boolean;
  } = {},
): HostProbe & { settled: boolean; noLook: NoLook | undefined } {
  const theme = options.theme ?? null;
  const { fragmentId, namedLook = false } = options;
  const discover = namedLook || !!options.discover;
  // The route is a site path; the page lives under the site's base, which need not be this document's origin root.
  const pageUrl = routeUrl ? buildSiteUrl(routeUrl) : undefined;

  const [viewport, setViewport] = useState<number>();
  useEffect(() => {
    if (!namedLook) {
      setViewport(undefined);
      return undefined;
    }
    let timer: number;
    const resize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setViewport(window.innerWidth), 150);
    };
    setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      window.clearTimeout(timer);
    };
  }, [namedLook]);

  const look = useMemo(
    () => JSON.stringify([pageUrl, wrapperClass, theme, discover, fragmentId, namedLook]),
    [pageUrl, wrapperClass, theme, discover, fragmentId, namedLook],
  );
  const width = namedLook && typeof window !== 'undefined' ? (viewport ?? window.innerWidth) : undefined;
  const key = width === undefined ? look : `${width}:${look}`;
  const cached = pageUrl ? cachedProbe(look, key) : routeUrl === null ? undefined : EMPTY_PROBE;
  const [snapshot, setSnapshot] = useState<ProbeSnapshot>(() => ({
    key,
    probe: cached ?? EMPTY_PROBE,
    source: cached,
  }));
  let current = snapshot;
  if (snapshot.key !== key || (cached && snapshot.source !== cached)) {
    const probe = cached ? keepUnchanged(snapshot.probe, cached) : snapshot.probe;
    current = { key, probe, source: cached };
    setSnapshot(current);
  }

  useEffect(() => {
    if (!pageUrl || cached) return undefined;
    // The window can change between render and opening the frame. Never cache that read under the old width.
    if (namedLook && width !== window.innerWidth) {
      setViewport(window.innerWidth);
      return undefined;
    }
    return subscribeProbe(
      look,
      key,
      (signal) => probeHostStyles(pageUrl, wrapperClass, theme, discover, signal, fragmentId, namedLook),
      ({ probe, noLook }) =>
        setSnapshot((prev) => {
          if (prev.key !== key) return prev;
          if (noLook && !namedLook) return { ...prev, noLook };
          return { key, probe: keepUnchanged(prev.probe, probe), source: probe, noLook };
        }),
    );
  }, [look, key, width, pageUrl, wrapperClass, theme, discover, fragmentId, namedLook, cached]);

  return {
    ...current.probe,
    settled: !!current.source || !!current.probe.css,
    noLook: current.noLook,
  };
}
