import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { holdHostWrappers } from '../../../.storybook/held-wrappers.js';
import { ThemeProvider, useTheme } from '../../hooks/useTheme.js';
import { filterProseSurfaceCss } from '../../prose-surface-css.js';
import { setEditorStyles, setSiteStyles, useInjectHostStyles } from '../../site-styles.js';
import { THEME_STORAGE_KEY } from '../../theme.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';

/**
 * Host parity for the MDX typing surface when the editor shares the site's
 * origin and probes its real rendered page, measured in a real browser.
 *
 *   - `previewRouteUrl` is a same-origin page (a `blob:` URL inherits this
 *     document's origin) carrying the site's CSS and a content wrapper, so the
 *     computed-style probe reads it the way it reads a site page;
 *   - `setSiteStyles(...)` supplies the same CSS as the siteStyles option.
 *
 * `ROUTE_CSS` below is an example site's page CSS: a reduced Starlight
 * sheet whose selectors, custom-property values and — critically —
 * cascade-layer nesting follow Starlight's built output for a dark
 * documentation theme. The values it resolves to are: h2 35px/600
 * `rgb(248, 250, 252)`, body `rgb(226, 232, 240)`, inline-code background
 * `rgb(30, 41, 59)`, page surface `rgb(2, 6, 23)`.
 *
 * Two properties of a real Starlight sheet are what the regression turns on,
 * so the fixture keeps both:
 *
 *   1. Every prose rule is nested inside `@layer starlight.*`. In Starlight's
 *      built CSS every `.sl-markdown-content` rule is inside a layer block or
 *      `@media print`; none is top-level. A filter that does not descend
 *      into `@layer` keeps zero of them.
 *   2. The prose rules are rooted at `.sl-markdown-content` — the wrapper
 *      class discovered from the built HTML — and never at `.conloca-prose`.
 */

const ROUTE_CSS = `
@layer properties,base,starlight,theme,components,utilities;
@layer starlight.base,starlight.reset,starlight.core,starlight.content,starlight.components,starlight.utils;
:root{
  --sl-font: "Inter", system-ui, -apple-system, sans-serif;
  --sl-color-white: #f8fafc;
  --sl-color-text: #e2e8f0;
  --sl-color-bg: #020617;
  --sl-color-gray-5: #1e293b;
  --sl-color-gray-6: #0f172a;
}
@layer starlight.base{
  :root,::backdrop{
    --sl-text-xs: .8125rem;
    --sl-text-sm: .875rem;
    --sl-text-3xl: 1.8125rem;
    --sl-text-4xl: 2.1875rem;
    --sl-text-h2: var(--sl-text-3xl);
    --sl-text-code: var(--sl-text-sm);
    --sl-text-code-sm: var(--sl-text-xs);
    --sl-line-height: 1.75;
    --sl-line-height-headings: 1.2;
    --sl-content-gap-y: 1rem;
    --sl-color-bg-inline-code: var(--sl-color-gray-5);
    --sl-font-system: ui-sans-serif, system-ui, sans-serif;
    --__sl-font: var(--sl-font, var(--sl-font-system)), var(--sl-font-system);
  }
  @media(min-width:50em){:root{--sl-text-h2: var(--sl-text-4xl)}}
}
@layer starlight.reset{
  body{font-family:var(--__sl-font);line-height:var(--sl-line-height);-webkit-font-smoothing:antialiased;color:var(--sl-color-text);background-color:var(--sl-color-bg)}
}
@layer starlight.content{
  .sl-markdown-content :is(h1,h2,h3,h4,h5,h6):not(:where(.not-content *)){color:var(--sl-color-white);line-height:var(--sl-line-height-headings);font-weight:600}
  .sl-markdown-content h2:not(:where(.not-content *)){font-size:var(--sl-text-h2)}
  .sl-markdown-content code:not(:where(.not-content *)){background-color:var(--sl-color-bg-inline-code);margin-block:-.125rem;padding:.125rem .375rem;font-size:var(--sl-text-code-sm)}
  .sl-markdown-content pre:not(:where(.not-content *)){border:1px solid var(--sl-color-gray-5);padding:.75rem 1rem;font-size:var(--sl-text-code);tab-size:2}
}
/* No bare-tag or admin-class canaries here on purpose. An unlayered
   h2 { font-size: 60px } is not realistic site CSS — unlayered beats every
   layered rule, so on a real page it would defeat the theme's own
   .sl-markdown-content h2 too, and the probe correctly measured 60px when it
   was present. Escape-to-admin-chrome coverage belongs at the filter, where
   prose-surface-css.test.ts asserts exact selector sets and proves bare tags
   and module classes are dropped. */
`;

const WRAPPER_CLASS = 'sl-markdown-content';

const MARKDOWN = [
  'Paragraph sample text.',
  '',
  '## Heading two sample',
  '',
  'Another paragraph with `inline code` in it.',
  '',
  '```ts',
  'const x = 1;',
  '```',
  '',
].join('\n');

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

// Pin the admin theme to dark BEFORE `ThemeProvider` mounts and reads it — the
// regression shows in the dark theme, and a provider that resolved `system`
// first would leave `<html>` on the light scheme.
if (typeof localStorage !== 'undefined') localStorage.setItem(THEME_STORAGE_KEY, 'dark');

/** The site's rendered page: its CSS and a content wrapper with prose in it. */
function hostPageUrl(routeCss: string): string {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${routeCss}</style></head><body><main class="${WRAPPER_CLASS}"><h2>Heading</h2><p>Paragraph with <code>code</code>.</p></main></body></html>`;
  return URL.createObjectURL(new Blob([html], { type: 'text/html' }));
}

/**
 * Mounts the editor the way `MdxPageEditor` does — inside the
 * `conloca-mdx-editor-surround` region, which is the `@scope` root the
 * layered host tier is rebased onto (`:root`/`body` → `:scope`).
 */
function EmbeddedEditorHarness({ themeControls = false }: { themeControls?: boolean }) {
  const [pageUrl, setPageUrl] = useState<string>();

  useEffect(() => {
    // siteStyles is written after `configureUI` has run, the same
    // post-configure swap point a site uses.
    const routeCss = themeControls ? `${ROUTE_CSS}${LIGHT_ROUTE_CSS}` : ROUTE_CSS;
    setSiteStyles([routeCss]);
    const url = hostPageUrl(routeCss);
    setPageUrl(url);
    return () => {
      setSiteStyles([]);
      URL.revokeObjectURL(url);
    };
  }, [themeControls]);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <EmbeddedEditorSurface pageUrl={pageUrl} themeControls={themeControls} />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/**
 * The host's light palette, keyed off the attribute form Starlight uses. Only
 * the theme-switching story installs it, so every other story keeps measuring
 * the dark sheet alone.
 */
const LIGHT_ROUTE_CSS = `
:root[data-theme="light"] {
  --sl-color-white: #172554;
  --sl-color-text: #334155;
  --sl-color-bg: #f8fafc;
  --sl-color-gray-5: #e2e8f0;
  --sl-color-gray-6: #f1f5f9;
}
`;

/**
 * The markdown is held here, above the editor, the way `MdxPageEditor` holds
 * the page body: closing the editor unmounts `CMSMDXEditor` but keeps the text,
 * so reopening proves what the editor serialized, not what it still had in
 * memory.
 */
function EmbeddedEditorSurface({ pageUrl, themeControls }: { pageUrl?: string; themeControls: boolean }) {
  const [value, setValue] = useState(MARKDOWN);
  const [mounted, setMounted] = useState(true);
  const { resolvedTheme, setTheme } = useTheme();
  const surfaceTheme = themeControls ? resolvedTheme : 'dark';
  return (
    <>
      {/* Admin chrome sibling: must never be reached by host CSS. */}
      <h2
        className={themeControls ? 'admin-escape-canary text-foreground' : 'admin-escape-canary'}
        data-testid="admin-chrome-heading"
      >
        Admin chrome heading
      </h2>
      {themeControls && (
        <>
          <button type="button" onClick={() => setTheme('light')}>
            Use light theme
          </button>
          <button type="button" onClick={() => setTheme('dark')}>
            Use dark theme
          </button>
          <button type="button" onClick={() => setMounted((current) => !current)}>
            {mounted ? 'Close editor' : 'Reopen editor'}
          </button>
          <pre data-testid="serialized-markdown">{value}</pre>
        </>
      )}
      <div
        className={`conloca-mdx-editor-surround ${surfaceTheme}`}
        data-theme={surfaceTheme}
        data-testid="surround"
        style={{ height: 520 }}
      >
        {pageUrl && mounted && <CMSMDXEditor value={value} onChange={setValue} previewRouteUrl={pageUrl} />}
      </div>
    </>
  );
}

const TRACKED = ['font-family', 'font-size', 'font-weight', 'line-height', 'color', 'background-color'] as const;

type Measured = Record<(typeof TRACKED)[number], string>;

function measure(el: Element): Measured {
  const computed = getComputedStyle(el);
  return Object.fromEntries(TRACKED.map((prop) => [prop, computed.getPropertyValue(prop)])) as Measured;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** Poll for a descendant, failing loudly rather than measuring nothing. */
function waitForElement<T extends HTMLElement>(root: ParentNode, selector: string, label: string): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const deadline = Date.now() + 15000;
  const tick = () => {
    const found = root.querySelector<T>(selector);
    if (found) return resolve(found);
    if (Date.now() > deadline) return reject(new Error(`${label} never rendered`));
    setTimeout(tick, 50);
  };
  tick();
  return promise;
}

/** Wait for the host-style probe's `<style>` to carry its `h2` rule. */
function probedHeadingTag(): Promise<HTMLStyleElement> {
  return waitFor(
    () => {
      const tag = Array.from(
        document.querySelectorAll<HTMLStyleElement>('[data-conloca-host-styles-conloca-host-defaults]'),
      ).find((el) => el.textContent?.includes(':where(.conloca-prose--editor) h2 {'));
      if (!tag) throw new Error('host-style probe never published its h2 rule');
      return tag;
    },
    { timeout: 15000 },
  );
}

/**
 * Inline-style sanity check. A measurement pipeline pointed at a stale or
 * detached element returns confident nonsense, so before trusting ANY
 * reading, write a value no stylesheet uses and confirm it reads back.
 */
function assertReadableElement(el: HTMLElement, label: string): void {
  const before = el.style.color;
  el.style.color = 'rgb(1, 2, 3)';
  const seen = getComputedStyle(el).color;
  el.style.color = before;
  if (seen !== 'rgb(1, 2, 3)') {
    throw new Error(`sanity check failed for ${label}: wrote rgb(1, 2, 3), read back ${seen}`);
  }
}

/** Poll until two consecutive reads agree — the tiers land across effects,
 * a fetch rejection and a requestAnimationFrame bridge. */
async function settled(el: Element): Promise<Measured> {
  let previous = JSON.stringify(measure(el));
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await delay(100);
    const next = JSON.stringify(measure(el));
    if (next === previous) return JSON.parse(next) as Measured;
    previous = next;
  }
  return JSON.parse(previous) as Measured;
}

/** Walk up for the first non-transparent background — the paper card, the
 * wrapper, or the surround, whichever actually paints. */
function paintedBackground(from: HTMLElement): string {
  let node: HTMLElement | null = from;
  while (node) {
    const bg = getComputedStyle(node).backgroundColor;
    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
    node = node.parentElement;
  }
  return 'rgba(0, 0, 0, 0)';
}

const meta = {
  title: 'Editor/MdxEditorHostParity',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The typing surface paints the host's published typography.
 *
 * Every assertion is a computed value read off the rendered contenteditable,
 * and every number is what the fixture sheet above resolves to. The RED shape
 * this guards against is the editor's own unlayered prose default winning:
 * h2 28px/700 on a `#ffffff` paper card with `#181818` ink, which puts
 * `rgb(248, 250, 252)` headings on a white background.
 */
export const TypingSurfaceMatchesHostTypography: Story = {
  render: () => <EmbeddedEditorHarness />,
  play: async ({ canvasElement }) => {
    const surround = await waitForElement<HTMLElement>(canvasElement, '.conloca-mdx-editor-surround', 'surround');

    const editable = await waitForElement<HTMLElement>(surround, '.conloca-prose--editor', 'contenteditable');
    const h2 = await waitForElement<HTMLElement>(editable, 'h2', 'typing-surface h2');

    assertReadableElement(h2, 'typing-surface h2');
    assertReadableElement(editable, 'contenteditable');

    const code = await waitForElement<HTMLElement>(editable, 'code', 'inline code');
    assertReadableElement(code, 'inline code');

    // The probe is asynchronous (an iframe load), so the heading paints the
    // editor's own scale until its tag lands; measuring before that would
    // record 28px no matter which rule wins once both are present.
    const probeTag = (await probedHeadingTag()).textContent ?? '';
    // Measure everything before asserting anything, so a failure report
    // carries the whole surface rather than dying on the first property.
    const h2Styles = await settled(h2);
    const bodyStyles = await settled(editable);
    const codeStyles = await settled(code);
    // PROVENANCE — the assertions the tier deletion rests on. They distinguish
    // "the probe produced these values" from "the derived tier did", which no
    // computed-style read can do on its own. Only `buildProbeStylesheet` writes
    // into the `conloca-host-defaults` tag, so its text is unambiguous. The
    // inline `--conloca-host-body-bg` is NOT a usable signal: on the probe path
    // the bridge no longer writes it at all, and where the bridge does write it
    // the layered tier paints the surround navy regardless of what the probe
    // captured.
    // The probe owns the page surface, so the paper can be deleted with it.
    expect(probeTag).toContain('--conloca-host-body-bg: rgb(2, 6, 23)');
    // The host's own design tokens ride along RESOLVED, published onto the
    // editor's content region. This is what stops a `var()` in the host sheet
    // resolving to the wrong theme's value: the token arrives already resolved
    // in the editor's theme, so however that sheet spells its theme selectors
    // — attribute form, CSS nesting, anything `scopeHostCss` cannot re-target
    // — there is no selector left to match or miss.
    expect(probeTag).toContain(`${'.conloca-mdx-editor-surround'} {`);
    expect(probeTag).toContain('--sl-color-bg: #020617');
    // The probe owns heading metrics too. The host sheet gives the heading the
    // same metrics in the editor's shape, so the probe's value is a fallback in
    // `conloca-host-defaults`, under the host's own rules, and the editor's own
    // unlayered `:where(.conloca-prose--editor) h2` scale (editor-styles.css) is
    // handed back to the layers by a (0,0,2) `revert-layer` rule. The rule text
    // and the computed value are asserted together: text alone would not prove
    // it wins, and the computed value alone would not prove the probe is what
    // produced it.
    await expect(probeTag).toMatch(
      /@layer conloca-host-defaults \{ :where\(\.conloca-prose--editor\) h2 \{(?:[^}]*;)? font-size: 35px/,
    );
    await expect(probeTag).toContain(':where(.conloca-prose--editor) h2:is(h2) { font-size: revert-layer;');
    const surface = paintedBackground(editable);
    // Heading metrics come from the host sheet, not the editor's default
    // 1.75em/700 scale.
    expect(h2Styles['font-size']).toBe('35px');
    expect(h2Styles['font-weight']).toBe('600');
    expect(h2Styles.color).toBe('rgb(248, 250, 252)');

    // Body ink and face are the host's, not the `ui-sans-serif` floor and
    // not the `#181818` paper floor.
    expect(bodyStyles.color).toBe('rgb(226, 232, 240)');
    expect(bodyStyles['font-family']).not.toMatch(/^ui-sans-serif/);
    expect(bodyStyles['font-family']).toMatch(/Inter/);

    // The headline symptom: white-on-white. The heading ink is near-white,
    // so the surface underneath must not be.
    expect(surface).not.toBe('rgb(255, 255, 255)');
    expect(surface).toBe('rgb(2, 6, 23)');

    // Inline code: readable ink on the host's inline-code background.
    expect(codeStyles['background-color']).toBe('rgb(30, 41, 59)');
    await expect(codeStyles.color).not.toBe('rgb(28, 25, 23)');
  },
};

/** The site bundle a frame registers as editor styles: one route's blog-list rule, which the editor's own `conloca-prose` class also carries. */
const SITE_BUNDLE_CSS = '.conloca-prose ul > li { display: flex; gap: 20px; padding: 18px 0; }';
/**
 * A docs route's own sheet: prose spacing rooted at the route's wrapper, at a
 * value no default margin has, and one unlayered rule `editorCSS` contests.
 */
const DOCS_ROUTE_CSS =
  '@layer starlight.content { .sl-markdown-content p + p { margin-top: 27px; } } .conloca-prose--editor { word-spacing: 3px; }';
/** The route's print-only sheet, which must not reach the screen. */
const DOCS_PRINT_CSS = '.sl-markdown-content p { --story-print-only: on; }';
/** The site's `editorCSS`, delivered by the frame's page data: the route's selector, a conflicting value. */
const SITE_EDITOR_CSS = '.conloca-prose--editor { word-spacing: 7px; }';

/**
 * The editor inside a parent frame, where the site has no dev endpoints: the
 * probe's load of the real page is its only discovery. A header carrying
 * `conloca-prose` sits before the content so a probe that skips discovery
 * measures in the wrong place.
 */
function FramedEditorHarness() {
  const [pageUrl, setPageUrl] = useState<string>();

  useEffect(() => {
    const previous = getUIConfig();
    configureUI({
      ...previous,
      memoryRouter: { initialPath: '/', onNavigate() {}, subscribe: () => () => {} },
      editorCss: SITE_EDITOR_CSS,
    });
    setEditorStyles([SITE_BUNDLE_CSS]);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${DOCS_ROUTE_CSS}</style><style media="print">${DOCS_PRINT_CSS}</style></head><body><header class="conloca-prose"><p>Site nav</p></header><main><div class="${WRAPPER_CLASS}"><h2>Heading</h2><p>One.</p><p>Two.</p></div></main></body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    setPageUrl(url);
    return () => {
      configureUI(previous);
      setEditorStyles([]);
      URL.revokeObjectURL(url);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <div className="conloca-mdx-editor-surround" data-testid="framed-surround" style={{ height: 520 }}>
          {pageUrl && (
            <CMSMDXEditor
              value={'## Heading\n\nOne.\n\nTwo.\n\n- First item\n- Second item\n'}
              onChange={() => {}}
              previewRouteUrl={pageUrl}
            />
          )}
        </div>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/**
 * A framed canvas gets what a local one gets from the dev endpoints: the
 * route's wrapper around the contenteditable, the route's own CSS in place of
 * the site bundle, the probe measured inside that wrapper, and `editorCSS` last.
 */
export const FramedCanvasAdoptsTheProbedPage: Story = {
  render: () => <FramedEditorHarness />,
  play: async ({ canvasElement }) => {
    const surround = await waitForElement<HTMLElement>(canvasElement, '[data-testid="framed-surround"]', 'surround');
    const editable = await waitForElement<HTMLElement>(
      surround,
      `.${WRAPPER_CLASS} .conloca-prose--editor`,
      "contenteditable inside the page's wrapper",
    );
    const second = await waitForElement<HTMLElement>(editable, 'p + p', 'second paragraph');
    const item = await waitForElement<HTMLElement>(editable, 'li', 'list item');
    await probedHeadingTag();

    await waitFor(
      async () => {
        // The site bundle's blog-list rule stays out, as it does locally.
        await expect(getComputedStyle(item).display).toBe('list-item');
        // The route's spacing, which a probe measuring in the header would undo.
        await expect(getComputedStyle(second).marginTop).toBe('27px');
        await expect(getComputedStyle(second).getPropertyValue('--story-print-only')).toBe('');
        // Same layer, same specificity: `editorCSS` wins because it comes after the route's CSS.
        await expect(getComputedStyle(editable).wordSpacing).toBe('7px');
      },
      { timeout: 5000 },
    );
  },
};

/** Top-level unlayered rules of the editor's own L0 heading scale for `h2`,
 * read from the loaded same-origin sheets (a cross-origin sheet's rules are
 * unreadable and cannot be the editor's) — the probe's rule shares the
 * selector but never carries the `1.75em` fallback. */
function editorHeadingRules(): string[] {
  const found: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.href !== null && new URL(sheet.href).origin !== location.origin) continue;
    for (const rule of Array.from(sheet.cssRules)) {
      if (
        rule instanceof CSSStyleRule &&
        rule.selectorText === ':where(.conloca-prose--editor) h2' &&
        rule.cssText.includes('1.75em')
      ) {
        found.push(rule.cssText);
      }
    }
  }
  return found;
}

/**
 * The probe's heading metrics hold when the editor sheet loads AFTER it.
 *
 * The probe's `<style>` and the editor's L0 heading scale are both unlayered
 * at (0,0,1), so on a page where the editor sheet arrives last (a lazily
 * loaded chunk, a second bundled copy) that scale wins the tie. This story
 * forces that order — the editor's heading rule re-inserted at the end of
 * `<head>` — and the heading must still measure the host's 35px/600, not the
 * editor's 28px/700.
 */
export const HostHeadingSurvivesALaterEditorSheet: Story = {
  render: () => <EmbeddedEditorHarness />,
  play: async ({ canvasElement }) => {
    const surround = await waitForElement<HTMLElement>(canvasElement, '.conloca-mdx-editor-surround', 'surround');
    const editable = await waitForElement<HTMLElement>(surround, '.conloca-prose--editor', 'contenteditable');
    const h2 = await waitForElement<HTMLElement>(editable, 'h2', 'typing-surface h2');
    const probe = await probedHeadingTag();

    const editorRules = editorHeadingRules();
    expect(editorRules.length).toBeGreaterThan(0);
    const later = document.createElement('style');
    later.setAttribute('data-editor-sheet-after-probe', '');
    later.textContent = editorRules.join('\n');
    document.head.appendChild(later);
    try {
      expect(probe.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const h2Styles = await settled(h2);
      expect(h2Styles['font-size']).toBe('35px');
      expect(h2Styles['font-weight']).toBe('600');
    } finally {
      later.remove();
    }
  },
};

/**
 * Nothing from the host sheet reaches admin chrome.
 *
 * The kept tier is injected UNLAYERED so it can beat the editor's own
 * unlayered prose defaults — which is exactly why "rooted at the scope
 * class" has to hold. `h2 { font-size: 60px; color: #ff00ff }` and
 * `.admin-escape-canary { outline: 7px solid #ff00ff }` are in the fixture
 * sheet; both must die in the filter.
 */
export const HostCssNeverReachesAdminChrome: Story = {
  render: () => <EmbeddedEditorHarness />,
  play: async ({ canvasElement }) => {
    const surround = await waitForElement<HTMLElement>(canvasElement, '.conloca-mdx-editor-surround', 'surround');
    // Wait for the tiers to land before judging what escaped: the probe's
    // heading rule is the last of them, and the one that could escape.
    await waitForElement(surround, '.conloca-prose--editor h2', 'typing surface');
    await probedHeadingTag();

    const adminHeading = await waitForElement<HTMLElement>(
      canvasElement,
      '[data-testid="admin-chrome-heading"]',
      'admin chrome heading',
    );
    assertReadableElement(adminHeading, 'admin chrome h2');

    const styles = measure(adminHeading);
    expect(styles['font-size']).not.toBe('60px');
    expect(styles.color).not.toBe('rgb(255, 0, 255)');
    expect(getComputedStyle(adminHeading).outlineWidth).not.toBe('7px');

    // The admin dark theme still paints its own chrome. `main.css` moved the
    // dark theme's `color` / `color-scheme` into `@layer cms-admin` so host
    // CSS can win inside the editor surround; this is the other half of that
    // trade — outside the surround, admin ink must be unchanged.
    await expect(styles.color).toBe('rgb(250, 250, 249)');
    expect(getComputedStyle(document.documentElement).colorScheme).toBe('dark');
  },
};

/**
 * `filterProseSurfaceCss` descends cascade layers and flattens them.
 *
 * This lives in the browser target, not the bun suite, because happy-dom drops
 * `@layer` wholesale — it parses neither the statement form nor the block form,
 * and the block's contents vanish with it. A unit test asserting layer
 * behaviour there would pass while proving nothing, which matters a lot here:
 * in Starlight's built CSS every single `.sl-markdown-content` rule is inside
 * a layer block, so layer descent is the difference between this tier
 * working and being an empty string.
 */
export const ProseFilterDescendsCascadeLayers: Story = {
  render: () => <p data-testid="layer-filter-probe">cascade layer filter</p>,
  play: async () => {
    const sheet = [
      // The statement form every real Starlight/Tailwind sheet opens with. It
      // reports the same `type` as a layer BLOCK but exposes `nameList`, not
      // `cssRules` — mistaking it for a group throws inside the walker, and
      // that throw is swallowed into an empty tier.
      '@layer properties,base,starlight,theme,components,utilities;',
      '@layer starlight.content{',
      '.sl-markdown-content h2:not(:where(.not-content *)){font-size:2.1875rem}',
      'h2{font-size:60px}',
      '@media (min-width:50em){.sl-markdown-content h3{font-size:1rem}h3{font-size:70px}}',
      '}',
      '.sl-markdown-content p{margin-top:1rem}',
    ].join('');

    const out = filterProseSurfaceCss(sheet, 'sl-markdown-content');

    // Non-empty is the statement-form regression guard: the walker throwing on
    // `@layer a, b;` would surface as exactly this, an empty sheet.
    expect(out).not.toBe('');

    // Layer-nested rules survive, and the layer wrapper does NOT — the tier is
    // injected unlayered so it can beat the editor's unlayered prose defaults.
    expect(out).not.toMatch(/@layer/);
    expect(out).toContain('2.1875rem');
    expect(out).toContain('@media');
    expect(out).toContain('.sl-markdown-content h3');

    // Unscoped rules die at every depth, including inside a layer and inside a
    // conditional group nested in one.
    expect(out).not.toContain('60px');
    expect(out).not.toContain('70px');

    const tag = document.createElement('style');
    tag.media = 'not all';
    tag.textContent = out;
    document.head.appendChild(tag);
    try {
      const rules = Array.from(tag.sheet?.cssRules ?? []);
      expect(
        rules
          .filter((rule): rule is CSSStyleRule => rule.type === 1)
          .map((rule) => rule.selectorText.replace(/,\s*/g, ', ')),
      ).toEqual(['.sl-markdown-content h2:not(:where(.not-content *))', '.sl-markdown-content p']);
      // Exactly one conditional group survived, and nothing else at top level.
      expect(rules.filter((rule) => rule.type === 4)).toHaveLength(1);
      expect(rules).toHaveLength(3);
    } finally {
      tag.remove();
    }
  },
};

/**
 * Flattening preserves DECLARED layer order, not emission order.
 *
 * This is the one risk flattening actually takes on, and a Starlight-shaped
 * fixture cannot catch it: that sheet declares its sublayers and then emits
 * them in the same order, so flattening is a provable no-op for precedence.
 * Real Astro output does not have that property — a built Starlight page's
 * CSS can emit `@layer starlight.components` BEFORE `@layer starlight.content`
 * while its declaration puts components AFTER content. Flattening on source
 * order silently inverts any property those two both set on the same element.
 *
 * So state the inversion directly: `late` is declared after `early` but
 * emitted before it. The kept rules must come out in DECLARED order, so the
 * winner (`late`) is last and wins on source order once unlayered.
 */
export const ProseFilterPreservesDeclaredLayerOrder: Story = {
  render: () => <p data-testid="layer-order-probe">declared layer order</p>,
  play: async () => {
    const sheet = [
      '@layer early,late;',
      '@layer late{.sl-markdown-content h2{font-size:99px}}',
      '@layer early{.sl-markdown-content h2{font-size:11px}}',
    ].join('');

    const out = filterProseSurfaceCss(sheet, 'sl-markdown-content');
    expect(out.indexOf('11px')).toBeGreaterThanOrEqual(0);
    expect(out.indexOf('99px')).toBeGreaterThan(out.indexOf('11px'));

    // And the winner actually paints: 99px, the later-DECLARED layer, not the
    // 11px rule that happened to be emitted last.
    const host = document.createElement('div');
    host.className = 'sl-markdown-content';
    const heading = document.createElement('h2');
    host.append(heading);
    document.body.append(host);
    const tag = document.createElement('style');
    tag.textContent = out;
    document.head.appendChild(tag);
    try {
      expect(getComputedStyle(heading).fontSize).toBe('99px');
    } finally {
      tag.remove();
      host.remove();
    }
  },
};

/**
 * The computed-style probe outranks the derived bridge.
 *
 * Both fill the same `--conloca-host-*` typography contract, and the bridge
 * writes INLINE properties on `<html>` while the probe emits a `:root` rule —
 * so without an explicit gate the bridge wins purely because inline outranks a
 * stylesheet. That would silently supersede the probe on a same-origin site,
 * where it works and where it is strictly better: it measures the real rendered
 * page instead of deriving from a stylesheet.
 *
 * `--conloca-host-body-bg` is gated with the rest. It may look exempt, as if
 * the probe never published it — but `buildProbeStylesheet` emits it as a
 * `:root` rule, so an ungated inline write would collide with it and latch a
 * stale paper under the probe's ink.
 * Gating drops no same-origin surround to `transparent`: where the probe runs,
 * its own rule paints the region.
 */
function BridgeGateHarness({ bridgeHostVars }: { bridgeHostVars: boolean }) {
  useInjectHostStyles('conloca-host-preview', [ROUTE_CSS], {
    scopeSelector: '.conloca-mdx-editor-surround',
    bridgeHostVars,
  });
  return <div className="conloca-mdx-editor-surround dark" data-theme="dark" style={{ height: 40 }} />;
}

const BRIDGED_TYPOGRAPHY_VARS = [
  '--conloca-host-font-family',
  '--conloca-host-font-size',
  '--conloca-host-line-height',
  '--conloca-host-color',
] as const;

const readHostVars = () =>
  Object.fromEntries(
    BRIDGED_TYPOGRAPHY_VARS.map((name) => [name, document.documentElement.style.getPropertyValue(name)]),
  );

export const ProbeOutranksTheDerivedBridge: Story = {
  render: () => <BridgeGateHarness bridgeHostVars={false} />,
  play: async ({ canvasElement }) => {
    await waitForElement<HTMLElement>(canvasElement, '.conloca-mdx-editor-surround', 'surround');
    // The bridge runs on a requestAnimationFrame; give it several to land.
    await delay(300);

    // Every variable the probe also writes must be left alone, exactly.
    expect(readHostVars()).toEqual({
      '--conloca-host-font-family': '',
      '--conloca-host-font-size': '',
      '--conloca-host-line-height': '',
      '--conloca-host-color': '',
    });
    // …and the paper the probe never publishes must stay unset too, so the
    // platform pairing (light card, dark ink) holds together.
    expect(document.documentElement.style.getPropertyValue('--conloca-host-prose-bg')).toBe('');

    // The surround paint is the regression this gate exists for: the probe
    // publishes it as a `:root` rule, so an inline value here would outrank
    // that rule for the life of the document.
    expect(document.documentElement.style.getPropertyValue('--conloca-host-body-bg')).toBe('');
  },
};

/** The other direction: with no probe, the bridge is the only producer and
 * must fill the whole contract. */
export const BridgeFillsTheContractWhenNoProbe: Story = {
  render: () => <BridgeGateHarness bridgeHostVars={true} />,
  play: async ({ canvasElement }) => {
    await waitForElement<HTMLElement>(canvasElement, '.conloca-mdx-editor-surround', 'surround');
    await delay(300);

    const vars = readHostVars();
    expect(vars['--conloca-host-font-family']).toMatch(/Inter/);
    expect(vars['--conloca-host-line-height']).toBe('28px');
    expect(vars['--conloca-host-color']).toBe('rgb(226, 232, 240)');
    expect(document.documentElement.style.getPropertyValue('--conloca-host-prose-bg')).toBe('rgb(2, 6, 23)');
    expect(document.documentElement.style.getPropertyValue('--conloca-host-body-bg')).toBe('rgb(2, 6, 23)');
  },
};

/**
 * A site that colours its links, bold, emphasis and code by tag, light and dark, and lets a heading's own ink reach
 * the link and code inside it, as a published page shows them.
 */
const INLINE_COLOURS_CSS = `
h2 { color: rgb(10, 10, 80); }
a { color: rgb(200, 30, 30); }
strong { color: rgb(90, 40, 160); }
em { color: rgb(150, 90, 10); }
code { color: rgb(20, 120, 40); }
.dark h2 { color: rgb(220, 220, 255); }
.dark a { color: rgb(250, 120, 120); }
.dark strong { color: rgb(200, 170, 250); }
.dark em { color: rgb(240, 200, 120); }
.dark code { color: rgb(120, 230, 140); }
h2 a, h2 code, .dark h2 a, .dark h2 code { color: inherit; }
`;

/** What the published page shows for each inline element, per theme. */
const PUBLISHED_INLINE_COLOURS = {
  light: {
    link: 'rgb(200, 30, 30)',
    bold: 'rgb(90, 40, 160)',
    em: 'rgb(150, 90, 10)',
    code: 'rgb(20, 120, 40)',
    headingLink: 'rgb(10, 10, 80)',
    headingCode: 'rgb(10, 10, 80)',
  },
  dark: {
    link: 'rgb(250, 120, 120)',
    bold: 'rgb(200, 170, 250)',
    em: 'rgb(240, 200, 120)',
    code: 'rgb(120, 230, 140)',
    headingLink: 'rgb(220, 220, 255)',
    headingCode: 'rgb(220, 220, 255)',
  },
};

function InlineColoursSurface({ pageUrl }: { pageUrl: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <>
      <button type="button" onClick={() => setTheme('light')}>
        Use light theme
      </button>
      <button type="button" onClick={() => setTheme('dark')}>
        Use dark theme
      </button>
      <div
        className={`conloca-mdx-editor-surround ${resolvedTheme}`}
        data-theme={resolvedTheme}
        data-testid="surround"
        style={{ height: 520 }}
      >
        <CMSMDXEditor
          value={
            'A paragraph with [a link](https://example.com), **bold**, *em* and `code`.\n\n## Heading with [a link](https://example.com) and `code`\n'
          }
          onChange={() => {}}
          previewRouteUrl={pageUrl}
        />
      </div>
    </>
  );
}

function InlineColoursHarness() {
  const [pageUrl, setPageUrl] = useState<string>();
  useEffect(() => {
    // The site's stylesheet as its editor bundle registers it: the CSS the editor's content shows in its own layer.
    setEditorStyles([INLINE_COLOURS_CSS]);
    const url = hostPageUrl(INLINE_COLOURS_CSS);
    setPageUrl(url);
    return () => {
      setEditorStyles([]);
      URL.revokeObjectURL(url);
    };
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>{pageUrl && <InlineColoursSurface pageUrl={pageUrl} />}</ThemeProvider>
    </QueryClientProvider>
  );
}

/** The colour the text of `el` is drawn in: the editor wraps inline text in spans of its own. */
function inkOf(el: Element | null | undefined): string {
  let node = el;
  while (node?.firstElementChild) node = node.firstElementChild;
  if (!node) throw new Error('inline element never rendered');
  return getComputedStyle(node).color;
}

/** Switch the editor to `theme` and wait for the editor's inline ink to equal the published page's. */
async function expectPublishedInlineColours(canvasElement: HTMLElement, theme: 'light' | 'dark'): Promise<void> {
  const editable = await waitForElement<HTMLElement>(canvasElement, '.conloca-prose--editor', 'contenteditable');
  await userEvent.click(within(canvasElement).getByRole('button', { name: `Use ${theme} theme` }));
  await waitFor(
    async () => {
      const tag = document.querySelector('[data-conloca-host-styles-conloca-host-defaults]');
      if (!tag?.textContent?.includes(':where(.conloca-prose--editor) code')) throw new Error('probe not landed');
      await expect({
        link: inkOf(editable.querySelector('p a')),
        bold: inkOf(editable.querySelector('p strong')),
        em: inkOf(editable.querySelector('p em')),
        code: inkOf(editable.querySelector('p code')),
        headingLink: inkOf(editable.querySelector('h2 a')),
        headingCode: inkOf(editable.querySelector('h2 code')),
      }).toEqual(PUBLISHED_INLINE_COLOURS[theme]);
    },
    { timeout: 5000 },
  );
}

/** The site's own link, bold, emphasis and code colours win in the editor, light and dark, as on the published page. */
export const SiteInlineColoursWin: Story = {
  render: () => <InlineColoursHarness />,
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '.conloca-prose--editor h2 a', 'heading link');
    await expectPublishedInlineColours(canvasElement, 'light');
    await expectPublishedInlineColours(canvasElement, 'dark');
  },
};

/** A site's stylesheet, as its route CSS, behind a page and an editor holding one link. */
function LinkDecorationHarness({ css }: { css: string }) {
  const [pageUrl, setPageUrl] = useState<string>();
  useEffect(() => {
    setSiteStyles([css]);
    const url = hostPageUrl(css);
    setPageUrl(url);
    return () => {
      setSiteStyles([]);
      URL.revokeObjectURL(url);
    };
  }, [css]);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <div className="conloca-mdx-editor-surround" data-testid="surround" style={{ height: 320 }}>
          {pageUrl && (
            <CMSMDXEditor
              value={'A paragraph with [a link](https://example.com) in it.\n'}
              onChange={() => {}}
              previewRouteUrl={pageUrl}
            />
          )}
        </div>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/** Wait for the probe to land, then for the editor's link to carry `decoration`. */
async function expectLinkDecoration(canvasElement: HTMLElement, decoration: string): Promise<void> {
  const link = await waitForElement<HTMLElement>(canvasElement, '.conloca-prose--editor p a', 'editor link');
  await waitFor(
    async () => {
      const tag = document.querySelector('[data-conloca-host-styles-conloca-host-defaults]');
      if (!tag?.textContent?.includes(':where(.conloca-prose--editor) p')) throw new Error('probe not landed');
      await expect(getComputedStyle(link).textDecorationLine).toBe(decoration);
    },
    { timeout: 5000 },
  );
}

/** A site that underlines its content links under its wrapper class shows them underlined in the editor. */
export const SiteLinkUnderlineShows: Story = {
  render: () => <LinkDecorationHarness css={`.${WRAPPER_CLASS} a { text-decoration: underline; }`} />,
  play: ({ canvasElement }) => expectLinkDecoration(canvasElement, 'underline'),
};

/** A site that only colours its links (Starlight) keeps the browser's own link underline in the editor. */
export const BrowserLinkUnderlineShows: Story = {
  render: () => <LinkDecorationHarness css={`.${WRAPPER_CLASS} a { color: rgb(200, 30, 30); }`} />,
  play: ({ canvasElement }) => expectLinkDecoration(canvasElement, 'underline'),
};

/** A site that styles its links without an underline shows them without one in the editor. */
export const SiteLinkWithoutUnderlineStaysPlain: Story = {
  render: () => <LinkDecorationHarness css={`.${WRAPPER_CLASS} a { text-decoration: none; }`} />,
  play: ({ canvasElement }) => expectLinkDecoration(canvasElement, 'none'),
};

const LISTS_MARKDOWN =
  '- [Read the guide](https://example.com/guide)\n- Plain item\n  - Nested bullet\n\n1. Step one\n2. Step two\n   1. Part of step two\n';
/** That fragment as the site publishes it. */
const LISTS_HTML =
  '<ul><li><a href="https://example.com/guide">Read the guide</a></li><li>Plain item<ul><li>Nested bullet</li></ul></li></ul><ol><li>Step one</li><li>Step two<ol><li>Part of step two</li></ol></li></ol>';

/** What tells a list and a link from plain text: each list's marker and how far its items are indented, and the link's line. */
function listsAndLink(root: ParentNode | null | undefined): string[] {
  const lists = ['ul', 'ul ul', 'ol', 'ol ol'].map((list) => {
    const item = root?.querySelector(`${list} > li`);
    if (!item?.parentElement) throw new Error(`no ${list} rendered`);
    const indent = item.getBoundingClientRect().left - item.parentElement.getBoundingClientRect().left;
    return `${list}: ${getComputedStyle(item).listStyleType} ${indent}px`;
  });
  const link = root?.querySelector('a');
  if (!link) throw new Error('no link rendered');
  return [...lists, `a: ${getComputedStyle(link).textDecorationLine}`];
}

/** The editor in a parent frame beside the published fragment, on a site page the editor measures; `null`: no page to measure. */
function ListsHarness({ css = '', page }: { css?: string; page: ((fragment: string) => string) | null }) {
  const [pageUrl, setPageUrl] = useState<string>();
  const [ready, setReady] = useState(false);
  const html = (fragment: string) =>
    `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${page ? page(fragment) : fragment}</body></html>`;
  const siteHtml = page && html('');
  useEffect(() => {
    const previous = getUIConfig();
    configureUI({
      ...previous,
      memoryRouter: { initialPath: '/', onNavigate() {}, subscribe: () => () => {} },
    });
    const url = siteHtml === null ? undefined : URL.createObjectURL(new Blob([siteHtml], { type: 'text/html' }));
    setPageUrl(url);
    setReady(true);
    return () => {
      configureUI(previous);
      if (url) URL.revokeObjectURL(url);
    };
  }, [siteHtml]);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <iframe title="published" srcDoc={html(LISTS_HTML)} style={{ width: '100%', height: 200, border: 0 }} />
        <div className="conloca-mdx-editor-surround" style={{ height: 320 }}>
          {ready && <CMSMDXEditor value={LISTS_MARKDOWN} onChange={() => {}} previewRouteUrl={pageUrl} fragment />}
        </div>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/** The published fragment looks like `published`, and the editor shows the same once the page has been read. */
async function expectPublishedLists(canvasElement: HTMLElement, published: string[]): Promise<void> {
  const editable = await waitForElement<HTMLElement>(canvasElement, '.conloca-prose--editor', 'contenteditable');
  const page = await waitForElement<HTMLIFrameElement>(canvasElement, 'iframe[title="published"]', 'published page');
  await waitFor(() => expect(listsAndLink(page.contentDocument)).toEqual(published), { timeout: 5000 });
  // The probe's frame is gone once it has read the page; without a page there never is one.
  await waitFor(() => expect(document.querySelector('[data-conloca-probe-iframe]')).toBeNull(), { timeout: 5000 });
  await waitFor(() => expect(listsAndLink(editable)).toEqual(published), { timeout: 5000 });
}

const BROWSER_LISTS = [
  'ul: disc 40px',
  'ul ul: circle 40px',
  'ol: decimal 40px',
  'ol ol: decimal 40px',
  'a: underline',
];
const HIDDEN_LISTS = ['ul: none 0px', 'ul ul: none 0px', 'ol: none 0px', 'ol ol: none 0px', 'a: none'];

/** A page with no content element to measure and no list or link styles: the browser draws them there, and here. */
export const ListsAndLinksShowOnASiteWithoutItsOwnStyles: Story = {
  render: () => <ListsHarness page={(fragment) => `<h1>Site</h1>${fragment}`} />,
  play: ({ canvasElement }) => expectPublishedLists(canvasElement, BROWSER_LISTS),
};

export const ListsAndLinksShowWithoutAPageToMeasure: Story = {
  render: () => <ListsHarness page={null} />,
  play: ({ canvasElement }) => expectPublishedLists(canvasElement, BROWSER_LISTS),
};

/** The same page on a site that takes the markers, the indent and the underline away: the editor does not add them. */
export const ListsAndLinksASiteHidesStayHidden: Story = {
  render: () => (
    <ListsHarness
      css="ol, ul { list-style: none; margin: 0; padding: 0; } a { text-decoration: none; }"
      page={(fragment) => `<h1>Site</h1>${fragment}`}
    />
  ),
  play: ({ canvasElement }) => expectPublishedLists(canvasElement, HIDDEN_LISTS),
};

/** Hidden by rules that do not reach the editor, on a page it does measure. */
export const ListsAndLinksAMeasuredPageHidesStayHidden: Story = {
  render: () => (
    <ListsHarness
      css="article :is(ol, ul) { list-style: none; margin: 0; padding: 0; } article a { text-decoration: none; }"
      page={(fragment) => `<article><main>${fragment}</main></article>`}
    />
  ),
  play: ({ canvasElement }) => expectPublishedLists(canvasElement, HIDDEN_LISTS),
};

/**
 * A site whose theme uses the names the editor used to define on `:root` (`--color-accent`, `--color-muted`), a
 * Tailwind colour name the editor's Tailwind also knows (stone 800) and its own `Inter Variable` face.
 * The stone name is assembled at runtime: written out here, Tailwind's source scan would emit it into the editor's CSS.
 */
const SITE_STONE = ['--color', 'stone', '800'].join('-');
const OLD_NAMES_CSS = `
@font-face { font-family: "Inter Variable"; src: local("Arial"); }
:root { ${SITE_STONE}: rgb(10, 20, 30); --color-accent: rgb(200, 30, 30); --color-muted: rgb(30, 160, 60); }
p { color: var(${SITE_STONE}); font-family: "Inter Variable", serif; border-left: 3px solid var(--color-muted); text-decoration: underline solid var(--color-accent); }
`;

/** The site's route CSS behind a page and an editor holding one paragraph, beside an admin heading. */
function OldNamesHarness() {
  const [pageUrl, setPageUrl] = useState<string>();
  useEffect(() => {
    setSiteStyles([OLD_NAMES_CSS]);
    const url = hostPageUrl(OLD_NAMES_CSS);
    setPageUrl(url);
    return () => {
      setSiteStyles([]);
      URL.revokeObjectURL(url);
    };
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <h2 data-testid="admin-chrome-heading">Admin chrome heading</h2>
        <div className="conloca-mdx-editor-surround" data-testid="surround" style={{ height: 320 }}>
          {pageUrl && <CMSMDXEditor value={'A paragraph.\n'} onChange={() => {}} previewRouteUrl={pageUrl} />}
        </div>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/** The site keeps its colours and font in the editor; only the admin chrome is drawn in Conloca Inter. */
export const ASiteThemeUsingTheEditorsOldNamesKeepsItsColoursAndFont: Story = {
  render: () => <OldNamesHarness />,
  play: async ({ canvasElement }) => {
    const paragraph = await waitForElement<HTMLElement>(canvasElement, '.conloca-prose--editor p', 'paragraph');
    await waitFor(
      async () => {
        const style = getComputedStyle(paragraph);
        await expect(style.color).toBe('rgb(10, 20, 30)');
        await expect(style.fontFamily).toMatch(/^"Inter Variable"/);
        await expect(style.borderLeftColor).toBe('rgb(30, 160, 60)');
        await expect(style.textDecorationColor).toBe('rgb(200, 30, 30)');
      },
      { timeout: 5000 },
    );
    const heading = within(canvasElement).getByTestId('admin-chrome-heading');
    await expect(getComputedStyle(heading).fontFamily).toMatch(/^"Conloca Inter"/);
  },
};

/**
 * Typing in the real editor reaches the markdown it serializes, survives the
 * editor being closed and reopened, and stays readable in both admin themes
 * against a host that ships a palette for each. The boundary is the editor's
 * `onChange`: no save request or backend persistence is involved.
 */
export const EditingSurvivesRemountAndThemeChanges: Story = {
  render: () => <EmbeddedEditorHarness themeControls />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const marker = 'typed after the host styles landed';
    const editable = await waitForElement<HTMLElement>(canvasElement, '.conloca-prose--editor', 'initial editor');
    expect(editable.textContent).not.toContain(marker);
    expect(canvas.getByTestId('serialized-markdown').textContent).not.toContain(marker);
    await userEvent.click(canvas.getByRole('button', { name: 'Use dark theme' }));
    await waitFor(() => expect(paintedBackground(editable)).toBe('rgb(2, 6, 23)'), { timeout: 15000 });
    const paragraph = await waitForElement<HTMLElement>(editable, 'p', 'initial paragraph');
    await userEvent.click(paragraph);
    await userEvent.keyboard(` ${marker}`);
    await waitFor(() => expect(canvas.getByTestId('serialized-markdown').textContent).toContain(marker), {
      timeout: 15000,
    });

    await userEvent.click(canvas.getByRole('button', { name: 'Close editor' }));
    await waitFor(() => expect(editable.isConnected).toBe(false), { timeout: 15000 });
    expect(canvasElement.querySelector('.conloca-prose--editor')).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Reopen editor' }));
    const reopened = await waitForElement<HTMLElement>(canvasElement, '.conloca-prose--editor', 'reopened editor');
    expect(reopened).not.toBe(editable);
    await waitFor(() => expect(reopened.textContent).toContain(marker), { timeout: 15000 });
    expect(reopened.querySelector('h2')?.textContent).toBe('Heading two sample');
    expect(reopened.querySelector('code')?.textContent).toBe('inline code');

    for (const theme of ['light', 'dark'] as const) {
      await userEvent.click(canvas.getByRole('button', { name: `Use ${theme} theme` }));
      await waitFor(
        async () => {
          const current = canvasElement.querySelector<HTMLElement>('.conloca-prose--editor');
          const heading = current?.querySelector('h2');
          if (!current || !heading) throw new Error('Editor disappeared during theme change');
          await expect(canvas.getByTestId('surround').dataset.theme).toBe(theme);
          await expect(getComputedStyle(current).color).toBe(
            theme === 'light' ? 'rgb(51, 65, 85)' : 'rgb(226, 232, 240)',
          );
          await expect(getComputedStyle(heading).color).toBe(
            theme === 'light' ? 'rgb(23, 37, 84)' : 'rgb(248, 250, 252)',
          );
          await expect(paintedBackground(current)).toBe(theme === 'light' ? 'rgb(248, 250, 252)' : 'rgb(2, 6, 23)');
          await expect(getComputedStyle(document.documentElement).colorScheme).toBe(theme);
          await expect(getComputedStyle(canvas.getByTestId('admin-chrome-heading')).color).toBe(
            theme === 'light' ? 'rgb(28, 25, 23)' : 'rgb(250, 250, 249)',
          );
          await expect(current.textContent).toContain(marker);
        },
        { timeout: 15000 },
      );
    }
  },
};

interface ColumnPage {
  css: string;
  body: string;
}

const COLUMN_TEXT =
  '<p>First paragraph.</p><h2>Heading</h2><ul><li>Item<ul><li>Nested item</li></ul></li></ul><blockquote><p>Quote</p></blockquote>';
const COLUMN_MARKDOWN = 'First paragraph.\n\n## Heading\n\n- Item\n  - Nested item\n\n> Quote\n';
/** The blocks of that text, the wrapper's own children and those inside another block. */
const COLUMN_BLOCKS = ['p', 'h2', 'ul', 'ul ul', 'blockquote', 'blockquote p'];
/** The editor draws every quote with this bar, whatever the site does: the page has the same one. */
const QUOTE_CSS = 'blockquote { margin: 0; padding-left: 16px; border-left: 3px solid; }';

/** Pages whose fragment, the marked element, takes its column from different places, and one that has none. */
const COLUMN_PAGES = {
  wrapperClass: {
    css: '.post { max-width: 832px; margin: 0 auto; }',
    body: `<main><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
  parent: {
    css: '.shell { max-width: 640px; margin: 0 auto; }',
    body: `<main class="shell"><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
  card: {
    css: '.post { max-width: 640px; margin: 0 auto; padding: 32px; border: 1px solid; }',
    body: `<main><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
  grid: {
    css: '.post { display: grid; grid-template-columns: 1fr min(640px, 100%) 1fr; } .post > * { grid-column: 2; }',
    body: `<main><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
  centredChildren: {
    css: '* { box-sizing: border-box; } .shell { max-width: 1000px; margin: 0 auto; } .post > * { max-width: 640px; margin-inline: auto; }',
    body: `<main class="shell"><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
  centredChildrenOfTheWholePage: {
    css: '* { box-sizing: border-box; } .post > * { max-width: 640px; margin-inline: auto; }',
    body: `<main><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
  childrenWithMargins: {
    css: '.shell { max-width: 688px; margin: 0 auto; } .post > * { margin-inline: 24px; } .post > h2 { margin-inline: 8px; } .post > ul { margin-inline: 40px; }',
    body: `<main class="shell"><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
  fullWidth: {
    css: '.post { padding: 0 40px; }',
    body: `<main><div class="post" data-conloca-content-root>${COLUMN_TEXT}</div></main>`,
  },
} satisfies Record<string, ColumnPage>;

const COLUMN_SURFACES = ['framed fragment', 'local fragment', 'fragment without a preview page', 'MDX page'] as const;
type ColumnSurface = (typeof COLUMN_SURFACES)[number];

function columnPageHtml({ css, body }: ColumnPage): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0; } ${QUOTE_CSS} ${css}</style></head><body>${body}</body></html>`;
}

/** One editor on `page`: in a parent frame the probe finds the wrapper and CSS, locally the dev server answers them. */
function ColumnEditor({ page, surface }: { page: ColumnPage; surface: ColumnSurface }) {
  const { resolvedTheme } = useTheme();
  const [pageUrl, setPageUrl] = useState<string>();
  useEffect(() => {
    const previous = getUIConfig();
    const bindings = { siteName: 'default', locale: 'en', routes: {} };
    configureUI({
      ...previous,
      memoryRouter:
        surface === 'local fragment' ? undefined : { initialPath: '/', onNavigate() {}, subscribe: () => () => {} },
      dataBindings:
        surface === 'fragment without a preview page' ? bindings : { ...bindings, fragmentPreviewRoute: '/blog/x' },
    });
    setEditorStyles([page.css]);
    const html = columnPageHtml(page);
    const held = holdHostWrappers({ content: { tagName: 'div', className: 'post' }, codeBlock: null });
    held.release();
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    setPageUrl(url);
    return () => {
      held.restore();
      configureUI(previous);
      setEditorStyles([]);
      URL.revokeObjectURL(url);
    };
  }, [page, surface]);
  return (
    <div className={`conloca-mdx-editor-surround ${resolvedTheme}`} data-theme={resolvedTheme} data-surface={surface}>
      {pageUrl && (
        <CMSMDXEditor
          value={COLUMN_MARKDOWN}
          onChange={() => {}}
          previewRouteUrl={pageUrl}
          fragment={surface !== 'MDX page'}
        />
      )}
    </div>
  );
}

/** The published page in a desktop window, above an editor whose room the stories set. */
function ColumnHarness({ page }: { page: ColumnPage }) {
  const [surface, setSurface] = useState<ColumnSurface>('framed fragment');
  const { setTheme } = useTheme();
  return (
    <QueryClientProvider client={queryClient}>
      <div style={{ overflow: 'hidden', width: '100%' }}>
        <iframe title="published" srcDoc={columnPageHtml(page)} style={{ width: 1440, height: 160, border: 0 }} />
      </div>
      {COLUMN_SURFACES.map((name) => (
        <button key={name} type="button" onClick={() => setSurface(name)}>
          Open {name}
        </button>
      ))}
      {(['light', 'dark'] as const).map((theme) => (
        <button key={theme} type="button" onClick={() => setTheme(theme)}>
          Use {theme} theme
        </button>
      ))}
      <div data-testid="room" style={{ width: 1200 }}>
        <ColumnEditor key={surface} page={page} surface={surface} />
      </div>
    </QueryClientProvider>
  );
}

function columnStory(page: ColumnPage, play: (canvasElement: HTMLElement) => Promise<void>): Story {
  return {
    render: () => (
      <ThemeProvider>
        <ColumnHarness page={page} />
      </ThemeProvider>
    ),
    play: ({ canvasElement }) => play(canvasElement),
  };
}

const widthOf = (el: Element) => el.getBoundingClientRect().width;

/** The width of each of `COLUMN_BLOCKS` in `text`. */
function blockWidths(text: ParentNode): number[] {
  return COLUMN_BLOCKS.map((selector) => {
    const block = text.querySelector(selector);
    if (!block) throw new Error(`no ${selector} in the text`);
    return widthOf(block);
  });
}

/** Open `surface` and wait until the preview page has styled it; answers its first paragraph. */
async function openColumnSurface(canvasElement: HTMLElement, surface: ColumnSurface): Promise<HTMLElement> {
  await userEvent.click(within(canvasElement).getByRole('button', { name: `Open ${surface}` }));
  const paragraph = await waitForElement<HTMLElement>(
    canvasElement,
    `[data-surface="${surface}"] .post .conloca-prose--editor p`,
    `${surface} inside the page's wrapper`,
  );
  await probedHeadingTag();
  return paragraph;
}

/** The unlayered texts the probe injects: a column adds one. */
const probeTexts = () => document.querySelectorAll('[data-conloca-host-styles-conloca-host-defaults]').length;

/** Whether something between `from` and `room` would scroll sideways. */
function scrollsSideways(from: Element, room: Element): boolean {
  for (let el: Element | null = from; el && el !== room; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth) return true;
  }
  return false;
}

/**
 * In a wide room every block is as wide as `onPage`, the first paragraph first, and focus mode never widens it. In a
 * narrow one the text keeps the editor's side space with the site's own, and nothing scrolls sideways.
 */
async function expectColumn(canvasElement: HTMLElement, surface: ColumnSurface, onPage: number[], siteSpace: number) {
  const room = within(canvasElement).getByTestId('room');
  room.style.width = '1200px';
  const paragraph = await openColumnSurface(canvasElement, surface);
  const column = paragraph.closest('.mdxeditor-root-contenteditable') ?? canvasElement;
  await waitFor(
    () => {
      const inEditor = blockWidths(column);
      const off = COLUMN_BLOCKS.flatMap((block, index) =>
        Math.abs(inEditor[index] - onPage[index]) > 0.5
          ? [`${block}: ${inEditor[index]} in the editor, ${onPage[index]} on the page`]
          : [],
      );
      return expect(off).toEqual([]);
    },
    { timeout: 5000 },
  );
  document.body.classList.add('mdxeditor-focus-mode');
  const focused = widthOf(paragraph);
  document.body.classList.remove('mdxeditor-focus-mode');
  await expect(focused).toBeCloseTo(Math.min(onPage[0], 696), 0);
  const sideSpace = 72 + siteSpace;
  const narrow = [500, 390].map((width) => {
    room.style.width = `${width}px`;
    const left = paragraph.getBoundingClientRect().left - room.getBoundingClientRect().left;
    return { width: widthOf(paragraph), left, scrolls: scrollsSideways(column, room) };
  });
  await expect(narrow).toEqual([
    { width: 500 - sideSpace, left: sideSpace / 2, scrolls: false },
    { width: 390 - sideSpace, left: sideSpace / 2, scrolls: false },
  ]);
}

async function expectThePagesColumn(canvasElement: HTMLElement, siteSpace = 0): Promise<void> {
  const frame = await waitForElement<HTMLIFrameElement>(canvasElement, 'iframe[title="published"]', 'published page');
  const onPage = await waitFor(() => {
    const text = frame.contentDocument?.querySelector('.post');
    if (!text) throw new Error('published page not loaded');
    return blockWidths(text);
  });
  await expectColumn(canvasElement, 'framed fragment', onPage, siteSpace);
  await expectColumn(canvasElement, 'local fragment', onPage, siteSpace);
}

/** The page's column comes from the wrapper's own class: its max-width and the editor's side space do not add up. */
export const FragmentColumnFromTheWrapperClass: Story = columnStory(COLUMN_PAGES.wrapperClass, (canvas) =>
  expectThePagesColumn(canvas),
);

/** The page's column comes from an element around the fragment, which the editor has no copy of. */
export const FragmentColumnFromAParent: Story = columnStory(COLUMN_PAGES.parent, (canvas) =>
  expectThePagesColumn(canvas),
);

/** The page's column is what a padded card leaves, on a site whose boxes do not count their padding in. */
export const FragmentColumnFromAPaddedCard: Story = columnStory(COLUMN_PAGES.card, (canvas) =>
  expectThePagesColumn(canvas, 66),
);

/** The page's column is a grid track, which only the wrapper's direct children take. */
export const FragmentColumnFromAGrid: Story = columnStory(COLUMN_PAGES.grid, (canvas) => expectThePagesColumn(canvas));

/** Each block centres itself: the space beside it is outside the column, not a margin of the editor's blocks. */
export const FragmentColumnFromCentredChildren: Story = columnStory(COLUMN_PAGES.centredChildren, (canvas) =>
  expectThePagesColumn(canvas),
);

/** The same on a wrapper as wide as the window, where that space is wider than the column. */
export const FragmentColumnFromCentredChildrenOfTheWholePage: Story = columnStory(
  COLUMN_PAGES.centredChildrenOfTheWholePage,
  (canvas) => expectThePagesColumn(canvas),
);

/** The blocks' own side margins are not taken off the column again; a narrow window keeps them as side space. */
export const FragmentColumnBesideTheChildrensMargins: Story = columnStory(COLUMN_PAGES.childrenWithMargins, (canvas) =>
  expectThePagesColumn(canvas, 48),
);

/** Leaves a fragment in the page's column for `surface`, which has the editor's own. */
async function expectOwnColumnAfterAFragment(canvasElement: HTMLElement, surface: ColumnSurface): Promise<void> {
  const fragment = await openColumnSurface(canvasElement, 'framed fragment');
  await waitFor(() => expect(widthOf(fragment)).toBe(640), { timeout: 5000 });
  await expect(probeTexts()).toBe(2);
  const paragraph = await openColumnSurface(canvasElement, surface);
  await expect(probeTexts()).toBe(1);
  await expect(widthOf(paragraph)).toBe(1080);
}

/** Without a preview page, on an MDX page and after leaving a fragment, the editor keeps its own 1080px of text. */
export const OnlyAFragmentWithAPreviewPageTakesTheColumn: Story = columnStory(COLUMN_PAGES.parent, async (canvas) => {
  await expectOwnColumnAfterAFragment(canvas, 'fragment without a preview page');
  await expectOwnColumnAfterAFragment(canvas, 'MDX page');
});

/** A page as wide as the editor or wider changes nothing. */
export const AFullWidthPageKeepsTheEditorsOwnWidth: Story = columnStory(COLUMN_PAGES.fullWidth, async (canvas) => {
  await openColumnSurface(canvas, 'framed fragment');
  await expect(probeTexts()).toBe(1);
});

/** Its paragraphs change colour with the theme, so a switch replaces the injected styles. */
const THEMED_COLUMN_PAGE = { ...COLUMN_PAGES.parent, css: `${COLUMN_PAGES.parent.css} .dark p { color: silver; }` };

/** Switches the theme and waits for the styles read in it, without the click that would take focus from the text. */
async function switchTheme(canvasElement: HTMLElement, theme: 'light' | 'dark'): Promise<void> {
  const before = document.querySelector('[data-conloca-host-styles-conloca-host-defaults]');
  within(canvasElement)
    .getByRole<HTMLButtonElement>('button', { name: `Use ${theme} theme` })
    .click();
  await waitFor(() => expect(before?.isConnected).toBe(false), { timeout: 5000 });
}

/** The page is read again in the new theme; meanwhile the text keeps its column, the caret and what was typed. */
export const AThemeSwitchKeepsTheFragmentColumn: Story = columnStory(THEMED_COLUMN_PAGE, async (canvas) => {
  const paragraph = await openColumnSurface(canvas, 'framed fragment');
  await waitFor(() => expect(widthOf(paragraph)).toBe(640), { timeout: 5000 });
  await userEvent.click(paragraph);
  await userEvent.keyboard('Typed. ');
  const focused = document.activeElement;
  const widths = new Set<number>();
  let sampling = true;
  const sample = () => {
    widths.add(widthOf(paragraph));
    if (sampling) requestAnimationFrame(sample);
  };
  sample();
  await switchTheme(canvas, 'light');
  await switchTheme(canvas, 'dark');
  await delay(100);
  sampling = false;
  await expect([...widths]).toEqual([640]);
  await expect(document.activeElement).toBe(focused);
  await expect(paragraph.textContent).toContain('Typed. ');
});
