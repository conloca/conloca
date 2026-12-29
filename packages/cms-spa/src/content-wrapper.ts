/**
 * Content-wrapper discovery from a page's HTML. The site's dev endpoint runs it
 * on the HTML it serves; the host-style probe runs it on the page it loaded,
 * which is the only discovery an editor without that endpoint has.
 *
 * Returned shape:
 *
 *   {
 *     content:   { tagName, className } | null,
 *     codeBlock: { tagName, className }[] | null,
 *   }
 *
 * - `content` is the wrapper for prose (h1-h6, p, lists, etc.). The
 *   editor wraps its contenteditable in a clone so the host's prose
 *   CSS reaches via the cascade.
 * - `codeBlock` is the ORDERED chain of classed wrappers around the
 *   host's `<pre>`, outermost first. For Starlight's expressive-code:
 *   `[{ div, 'expressive-code' }, { figure, 'frame has-title …' }]`.
 *   The editor's CodeMirror frame renders each link as a nested
 *   element (outer→inner) so the host's code-block CSS reaches via
 *   the cascade including descendant selectors (`.expressive-code
 *   .frame .header`, etc.) — not just single-class targets.
 *
 * Discovery priorities (content):
 *
 *   1. `[data-conloca-content-root]` — explicit opt-in.
 *   2. The smallest classed wrapper inside `<main>` containing the
 *      majority of prose tags.
 *   3. `<main>` itself.
 *   4. `null`.
 *
 * Discovery (codeBlock): walk up from a `<pre>` inside `<main>` and
 * collect classed ancestors between the content wrapper and `<pre>`,
 * preserving their nesting order. Returns null when no `<pre>` exists,
 * or when there are no classed wrappers between the prose wrapper and
 * the `<pre>`.
 */
export interface ContentWrapperInfo {
  /** Lower-case HTML tag name as it appeared in source, eg `'article'`. */
  tagName: string;
  /** Space-separated class list from the source element. Preserved
   * verbatim so Astro-scoped hashes (`astro-e3flfouy`) survive — host
   * scoped CSS only matches when those hashes are present on the
   * element. */
  className: string;
}

export interface DiscoveredWrappers {
  /** The element wrapping the page's prose content (h1-h6, p, etc.).
   * For Starlight: `.sl-markdown-content`. For Tailwind Typography:
   * `.prose`. Null when no prose wrapper exists on the page. */
  content: ContentWrapperInfo | null;
  /** Ordered chain of classed wrappers between the content wrapper
   * and the `<pre>`, outermost first. For Starlight:
   * `[{ div, 'expressive-code' }, { figure, 'frame has-title …' }]`.
   * Null when the page has no code blocks or no classed wrappers
   * between the prose wrapper and the `<pre>`. */
  codeBlock: ContentWrapperInfo[] | null;
}

/** Tags whose presence signals "this element holds prose content."
 * We walk up from the first such element we find inside `<main>` to
 * locate the wrapper. Headings + paragraphs cover every prose-styling
 * convention we've seen — every CSS framework scopes typography
 * through descendant selectors on `h1`–`h6` and `p`. */
const PROSE_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p']);

/** Tag that anchors code-block wrapper discovery. The host's code-
 * block library (Starlight's expressive-code, Tailwind's `pre`
 * styling, etc.) always renders a `<pre>` containing the code,
 * often wrapped in additional classed elements. */
const CODE_BLOCK_ANCHOR = 'pre';

/** HTML5 void elements — never push onto the open-tag stack since they
 * have no closing tag. */
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

interface OpenTag {
  tag: string;
  className: string;
  attrs: Map<string, string>;
}

/**
 * Locate the host's content + code-block wrappers in raw HTML. Single-
 * pass regex walk with a stack so we can recover ancestor chains for
 * both prose tags and `<pre>` tags without a full DOM parser dep.
 */
export function findContentWrapper(html: string): DiscoveredWrappers {
  // Strip comments and scripts so opening-tag-shaped strings inside
  // them don't pollute the walk.
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');

  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^>]*)?)\s*(\/?)>/g;
  const stack: OpenTag[] = [];

  let explicit: ContentWrapperInfo | null = null;
  let mainEl: OpenTag | null = null;
  const proseAncestorChains: OpenTag[][] = [];
  const preAncestorChains: OpenTag[][] = [];

  for (const match of cleaned.matchAll(tagRe)) {
    const isClose = match[1] === '/';
    const tagName = match[2].toLowerCase();
    const attrBlob = match[3] ?? '';
    const explicitlySelfClosing = match[4] === '/';

    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tagName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const attrs = parseAttributes(attrBlob);
    const className = attrs.get('class') ?? '';
    const el: OpenTag = { tag: tagName, className, attrs };

    // Priority 1 (content only): explicit opt-in. Capture and keep
    // walking — we still need to discover the code-block wrapper.
    if (!explicit && attrs.has('data-conloca-content-root')) {
      explicit = { tagName, className };
    }

    if (!mainEl && tagName === 'main') {
      mainEl = el;
    }

    if (mainEl && PROSE_TAGS.has(tagName)) {
      const mainIdx = stack.indexOf(mainEl);
      if (mainIdx >= 0) {
        proseAncestorChains.push(stack.slice(mainIdx + 1));
      }
    }

    if (mainEl && tagName === CODE_BLOCK_ANCHOR) {
      const mainIdx = stack.indexOf(mainEl);
      if (mainIdx >= 0) {
        preAncestorChains.push(stack.slice(mainIdx + 1));
      }
    }

    const isVoid = VOID_TAGS.has(tagName);
    if (!isVoid && !explicitlySelfClosing) {
      stack.push(el);
    }
  }

  const content = resolveContentWrapper(explicit, mainEl, proseAncestorChains);
  const codeBlock = resolveCodeBlockWrapper(content, preAncestorChains);

  return { content, codeBlock };
}

/**
 * Pick the content wrapper from the walk's collected data.
 *
 * Priority: explicit opt-in > majority-prose-wrapper-inside-main >
 * `<main>` fallback > null.
 */
function resolveContentWrapper(
  explicit: ContentWrapperInfo | null,
  mainEl: OpenTag | null,
  proseAncestorChains: OpenTag[][],
): ContentWrapperInfo | null {
  if (explicit) return explicit;
  if (!mainEl) return null;

  const winner = proseAncestor(proseAncestorChains) ?? mainEl;
  return { tagName: winner.tag, className: winner.className };
}

/** Keep the winning node itself: its class need not be unique, or even a valid CSS identifier. */
function proseAncestor<T extends { className: string }>(proseAncestorChains: T[][]): T | null {
  const scores = new Map<T, number>();
  for (const chain of proseAncestorChains) {
    for (const ancestor of chain) {
      if (!ancestor.className) continue;
      scores.set(ancestor, (scores.get(ancestor) ?? 0) + 1);
    }
  }

  // Majority threshold rules out partial-coverage classed ancestors
  // (single Cards holding one of many prose blocks).
  const threshold = proseAncestorChains.length / 2;
  const candidates = [...scores.entries()].filter(([, count]) => count > threshold);

  if (candidates.length === 0) return null;

  // Tie-break by depth: the candidate that appears deepest in any
  // chain is the most specific (closest to the prose tags).
  const maxChainIndex = (el: T) => Math.max(...proseAncestorChains.map((c) => c.indexOf(el)));
  candidates.sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return maxChainIndex(b[0]) - maxChainIndex(a[0]);
  });

  return candidates[0][0];
}

const wrapperInfo = (el: HTMLElement) => ({ tagName: el.localName, className: el.className });

/** The same discovery on an already parsed page, scoped to one marked fragment when supplied. */
export function pageWrappers(doc: Document, marked: HTMLElement | null) {
  const main = marked ?? doc.querySelector('main');
  const ancestors = (node: Element) => {
    const chain: HTMLElement[] = [];
    for (let el = node.parentElement; el && el !== main; el = el.parentElement) {
      if (el.className) chain.unshift(el);
    }
    return chain;
  };
  const element =
    marked ?? (main && (proseAncestor(Array.from(main.querySelectorAll('h1,h2,h3,h4,h5,h6,p'), ancestors)) ?? main));
  const pre = main?.querySelector('pre');
  const chain = pre ? ancestors(pre) : [];
  const code = element ? chain.slice(chain.indexOf(element) + 1) : chain;
  return {
    element,
    wrappers: { content: element && wrapperInfo(element), codeBlock: code.length ? code.map(wrapperInfo) : null },
  };
}

/**
 * Derive the code-block wrapper chain from a representative `<pre>`'s
 * ancestor chain. We strip everything at or above the content wrapper
 * (its styles are already handled by the content-wrapper mirror) and
 * return the remaining classed elements in nesting order, outermost
 * first.
 *
 * Returning a chain (instead of one collapsed element) preserves the
 * shape host CSS expects:
 *
 *   - Single-class selectors (`.frame { ... }`) hit on whichever link
 *     carries that class.
 *   - Descendant selectors (`.expressive-code .frame { ... }`,
 *     `.frame .header > .title`) hit because the editor's renderer
 *     materialises the chain as nested elements with the host's
 *     expected tag names.
 *
 * The editor's code-block frame component (`code-block-frame.tsx` in
 * `@conloca/mdx`) treats the LAST link as the "frame" element (where
 * figcaption/pre/copy children render) and wraps it with the earlier
 * links from inside out. This matches the host's authoring shape for
 * libraries like ExpressiveCode (`.expressive-code > figure.frame >
 * figcaption + pre + .copy`).
 */
function resolveCodeBlockWrapper(
  content: ContentWrapperInfo | null,
  preAncestorChains: OpenTag[][],
): ContentWrapperInfo[] | null {
  if (preAncestorChains.length === 0) return null;

  // Pick the first <pre>'s chain as representative. Code blocks on a
  // single page are uniformly wrapped, so chains are interchangeable.
  const chain = preAncestorChains[0];

  // Strip everything at-or-above the content wrapper; the rest is
  // code-block-specific chrome that this endpoint is responsible for.
  const contentIdx = content
    ? chain.findIndex((el) => el.tag === content.tagName && el.className === content.className)
    : -1;
  const codeBlockChain = chain.slice(contentIdx + 1);

  const classedAncestors = codeBlockChain.filter((el) => el.className);
  if (classedAncestors.length === 0) return null;

  return classedAncestors.map((el) => ({ tagName: el.tag, className: el.className }));
}

/**
 * Parse the attribute blob inside an opening tag. Handles `name="v"`,
 * `name='v'`, `name=v`, and boolean (no-value) attributes. Doesn't
 * handle entity decoding (`&amp;` → `&`) since the values we read
 * (tag name, class list, the marker attribute) don't carry entities
 * in practice.
 */
function parseAttributes(s: string) {
  const out = new Map<string, string>();
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+)))?/g;
  for (const match of s.matchAll(re)) {
    out.set(match[1], match[2] ?? match[3] ?? match[4] ?? '');
  }
  return out;
}
