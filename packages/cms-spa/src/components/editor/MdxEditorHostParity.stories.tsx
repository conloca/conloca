import { draftMediaRef } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef, type ReactNode, useEffect, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { throughClipboard } from '../../../.storybook/clipboard.js';
import { holdHostWrappers } from '../../../.storybook/held-wrappers.js';
import { ThemeProvider, useTheme } from '../../hooks/useTheme.js';
import { findFragment, readProbedPage } from '../../host-style-probe.js';
import { setMdxComponents } from '../../mdx-components.js';
import { filterProseSurfaceCss } from '../../prose-surface-css.js';
import { setSiteRender } from '../../site-render.js';
import { setEditorStyles, setSiteStyles, useInjectHostStyles } from '../../site-styles.js';
import { THEME_STORAGE_KEY } from '../../theme.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';
import { contrast, over } from './wcag-contrast.js';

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
  /** The fragment's text in the editor; `COLUMN_MARKDOWN` unless given. */
  markdown?: string;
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

const COLUMN_SURFACES = [
  'framed fragment',
  'local fragment',
  'fragment without a preview page',
  'framed fragment from a page',
  'local fragment from a page',
  'framed named look',
  'MDX page',
] as const;
type ColumnSurface = (typeof COLUMN_SURFACES)[number];

function columnPageHtml({ css, body }: ColumnPage): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>body { margin: 0; } ${QUOTE_CSS} ${css}</style></head><body>${body}</body></html>`;
}

const columnEditor = createRef<MDXEditorMethods>();

/** One editor on `page`: in a parent frame the probe finds the wrapper and CSS, locally the dev server answers them. */
function ColumnEditor({ page, surface }: { page: ColumnPage; surface: ColumnSurface }) {
  const { resolvedTheme } = useTheme();
  const [pageUrl, setPageUrl] = useState<string>();
  const fromPage = surface.endsWith('from a page');
  useEffect(() => {
    const previous = getUIConfig();
    const bindings = { siteName: 'default', locale: 'en', routes: {} };
    configureUI({
      ...previous,
      memoryRouter: surface.startsWith('local')
        ? undefined
        : { initialPath: '/', onNavigate() {}, subscribe: () => () => {} },
      dataBindings:
        fromPage || surface === 'fragment without a preview page'
          ? bindings
          : { ...bindings, fragmentPreviewRoute: '/blog/x' },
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
  }, [page, surface, fromPage]);
  return (
    <div className={`conloca-mdx-editor-surround ${resolvedTheme}`} data-theme={resolvedTheme} data-surface={surface}>
      {pageUrl && (
        <CMSMDXEditor
          ref={columnEditor}
          value={page.markdown ?? COLUMN_MARKDOWN}
          onChange={() => {}}
          previewRouteUrl={pageUrl}
          fragment={surface !== 'MDX page'}
          fragmentId={fromPage ? 'vx-post' : undefined}
          namedLook={surface === 'framed named look'}
          className={resolvedTheme === 'dark' ? 'dark-theme' : undefined}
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

/** The names MDXEditor's root gives fonts of its own; the band around the fragment sets one of them anew. */
const FONT_TOKENS_PAGE: ColumnPage = {
  css: `:root { --font-body: Georgia, serif; --font-mono: "Courier New", monospace; }
h2 { font-family: var(--font-body); } ul { font-family: var(--font-mono); } .band { --font-mono: Impact, fantasy; }`,
  body: `<main class="band"><div class="post" data-conloca-content-root data-conloca-fragment="vx-post">
${COLUMN_TEXT}</div></main>`,
};

/** A site's headings and lists keep the fonts its own tokens name, as they are where the fragment stands. */
export const SiteFontTokensReachTheText: Story = columnStory(FONT_TOKENS_PAGE, async (canvas) => {
  const paragraph = await openColumnSurface(canvas, 'local fragment from a page');
  const fontOf = (tag: string) => {
    const block = paragraph.parentElement?.querySelector(tag);
    return block ? getComputedStyle(block).fontFamily : `no ${tag}`;
  };
  await waitFor(() => expect([fontOf('h2'), fontOf('ul')]).toEqual(['Georgia, serif', 'Impact, fantasy']), {
    timeout: 5000,
  });
});

const ARTICLE_CSS = `h2, h3, p { margin: 0; }
.conloca-prose { counter-reset: section; }
.conloca-prose > * + * { margin-top: 40px; }
.conloca-prose > p + p { margin-top: 24px; }
.article > [data-conloca-content-root] > :is(h2, .label) ~ :not(h2[id], .label) { margin-top: 24px; }
.group > * + * { margin-top: 24px; }
.article[data-number] > [data-conloca-content-root] > h2[id] {
  counter-increment: section; padding-top: 55px; border-top: 1px solid red;
}
.article[data-number] > [data-conloca-content-root] > h2[id]::before {
  display: block; margin-bottom: 24px; font: 12px/16px monospace; content: counter(section, decimal-leading-zero) / "";
}
.article[data-number] > [data-conloca-content-root]:has(blockquote h2[id]) > h2[id]::before { content: none; }`;

function headingLook(heading: Element) {
  const { marginTop, paddingTop, borderTop, borderTopWidth, counterIncrement } = getComputedStyle(heading);
  const { content, display, marginBottom, font } = getComputedStyle(heading, '::before');
  const divider = borderTopWidth === '0px' ? 'none' : borderTop;
  const marker = content === 'none' ? 'none' : [content, display, marginBottom, font];
  return [heading.textContent, marginTop, paddingTop, divider, counterIncrement, marker];
}

function articleBlocks(root: Element) {
  // The editor keeps an empty line after a component that ends the text.
  return [...root.querySelectorAll(':scope > h2, :scope > p:not(:has(> br:only-child))')].map((block) =>
    block.localName === 'p' ? [block.textContent, getComputedStyle(block).marginTop] : headingLook(block),
  );
}

function articleStory(
  markdown: string,
  blocks: string,
  check = async (text: HTMLElement, article: Element) => {
    await expect(articleBlocks(text)).toEqual(articleBlocks(article));
  },
): Story {
  return columnStory(
    {
      markdown,
      body: `<article class="article" data-number><div class="post conloca-prose" data-conloca-content-root>${blocks}</div></article>`,
      css: ARTICLE_CSS,
    },
    async (canvas) => {
      const paragraph = await openColumnSurface(canvas, 'framed fragment from a page');
      const published = canvas.querySelector<HTMLIFrameElement>('iframe[title="published"]')?.contentDocument;
      const article = published?.querySelector('.post');
      if (!article || !paragraph.parentElement) throw new Error('Missing article');
      await check(paragraph.parentElement, article);
    },
  );
}

export const HeadingsKeepTheirPositionAndNumber = articleStory(
  '## First\n\nText\n\nMore\n\n## Second\n\nLast',
  '<h2 id="first">First</h2><p>Text</p><p>More</p><h2 id="second">Second</h2><p>Last</p>',
);

const EDITED_ARTICLE =
  'Intro\n\n## First\n\nText\n\n## Second\n\nMore\n\n## Third\n\nLast\n\n<Group>\n  Inside\n</Group>';

const Group = ({ children }: { children?: ReactNode }) => <div className="group">{children}</div>;

const groupedHeadings = (root: Element) => [...root.querySelectorAll('.group h2')].map(headingLook);

/** The page's blocks for these lines, a heading written as `# title`. */
const publishedBlocks = (lines: string[]) =>
  lines.map((line) => (line.startsWith('# ') ? `<h2 id="x">${line.slice(2)}</h2>` : `<p>${line}</p>`)).join('');

/** The editor's text, the empty lines that cutting and pasting leaves aside. */
const editedMarkdown = () => columnEditor.current?.getMarkdown().replace(/\n{3,}/g, '\n\n');

/**
 * Whatever an author does to the headings, each looks as the page draws an ordinary one there, and only the author's
 * own keys change the text. The page these are measured on also shows two headings without an anchor.
 */
export const HeadingsLookAlikeWhileEditing: Story = {
  ...articleStory(
    EDITED_ARTICLE,
    '<p>Intro</p><h2 id="first">First</h2><p>Text</p><h2>Second</h2><p>More</p><h2>Third</h2><p>Last</p><div class="group"><p>Inside</p></div>',
    async (text, article) => {
      // The static catalog has no Vitest browser runner.
      const { userEvent: real } = await import('vitest/browser');
      const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
      const inEditor: unknown[] = [];
      const onPage: unknown[] = [];
      /** Compares the editor with the page as it is published with these blocks. */
      const compare = (step: string, blocks: string[], group: string[]) => {
        article.innerHTML = `${publishedBlocks(blocks)}<div class="group">${publishedBlocks(group)}</div>`;
        inEditor.push([step, articleBlocks(text), groupedHeadings(text)]);
        onPage.push([step, articleBlocks(article), groupedHeadings(article)]);
      };
      const caretAfter = async (title: string) => {
        await real.click(within(text).getByText(title, { exact: true }));
        await real.keyboard('{End}');
      };
      /** The whole heading, with the line break before it. */
      const selectHeading = async (title: string) => {
        await caretAfter(title);
        await real.keyboard('{Shift>}{Home}{ArrowLeft}{/Shift}');
      };

      await expect(editedMarkdown()).toBe(EDITED_ARTICLE);
      compare('opened', ['Intro', '# First', 'Text', '# Second', 'More', '# Third', 'Last'], ['Inside']);

      await real.click(within(text).getByText('Second'));
      await real.keyboard('{Home}New{Enter}');
      compare('inserted', ['Intro', '# First', 'Text', '# New', '# Second', 'More', '# Third', 'Last'], ['Inside']);

      await selectHeading('Third');
      await throughClipboard('cut', () => caretAfter('Inside'));
      const grouped = ['Inside', '# Third'];
      compare('moved into a group', ['Intro', '# First', 'Text', '# New', '# Second', 'More', 'Last'], grouped);

      await caretAfter('Second');
      await real.keyboard(' renamed');
      compare('renamed', ['Intro', '# First', 'Text', '# New', '# Second renamed', 'More', 'Last'], grouped);

      await selectHeading('Third');
      await throughClipboard('cut', () => caretAfter('Last'));
      const movedOut = ['Intro', '# First', 'Text', '# New', '# Second renamed', 'More', 'Last', '# Third'];
      compare('moved out', movedOut, ['Inside']);

      await selectHeading('First');
      await real.keyboard('{Delete}');
      compare('deleted', ['Intro', 'Text', '# New', '# Second renamed', 'More', 'Last', '# Third'], ['Inside']);

      await real.keyboard(`{${mod}>}z{/${mod}}`);
      compare('undone', movedOut, ['Inside']);
      await expect(inEditor).toEqual(onPage);
      await expect(editedMarkdown()).toBe(
        'Intro\n\n## First\n\nText\n\n## New\n\n## Second renamed\n\nMore\n\nLast\n\n## Third\n\n<Group>\n  Inside\n\n</Group>',
      );
    },
  ),
  beforeEach: () => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Group } }) });
    setMdxComponents([{ name: 'Group', kind: 'flow', hasChildren: true }]);
    return () => {
      setSiteRender({});
      setMdxComponents([]);
    };
  },
};

/** Chosen in Preview as: a page that shows a fragment, and one, such as a docs page, whose text is its own. */
function namedLookStory(marked: boolean): Story {
  const blocks =
    '<h2 id="first">First</h2><p>Text</p><p>More</p><h2 id="second">Second</h2><p>Last</p><h3 id="detail">Detail</h3><p>After</p>';
  const marker = 'data-conloca-content-root';
  return columnStory(
    {
      markdown: '## First\n\nText\n\nMore\n\n## Second\n\nLast\n\n### Detail\n\nAfter',
      body: `<main><article class="article" data-number><div class="post conloca-prose" ${marked ? marker : ''}>${blocks}</div></article></main>`,
      css: marked ? ARTICLE_CSS : ARTICLE_CSS.replaceAll(`[${marker}]`, '.post'),
    },
    async (canvas) => {
      const { parentElement: text } = await openColumnSurface(canvas, 'framed named look');
      const published = canvas.querySelector<HTMLIFrameElement>('iframe[title="published"]')?.contentDocument;
      const article = published?.querySelector('.post');
      if (!article || !text) throw new Error('Missing article');
      await expect(articleBlocks(text)).toEqual(articleBlocks(article));
    },
  );
}

export const NamedLookKeepsTheArticlesHeadings: Story = namedLookStory(true);
export const NamedLookWithoutAFragmentKeepsThePagesHeadings: Story = namedLookStory(false);

export const SectionsKeepDividersWhenQuotesHideNumbers = articleStory(
  '> ## Example\n\n## First\n\nText',
  '<blockquote><h2 id="example">Example</h2></blockquote><h2 id="first">First</h2><p>Text</p>',
);

export const ParagraphGapsBeforeAndInsideSections = articleStory(
  '### Intro\n\nBefore\n\n## Section\n\n### Detail\n\nAfter',
  '<h3>Intro</h3><p>Before</p><h2 id="section">Section</h2><h3>Detail</h3><p>After</p>',
);

function headingAndListType(root: ParentNode) {
  return [...root.querySelectorAll('h2, h3, li')].map((el) => {
    const { fontFamily, fontSize, lineHeight, listStyleType } = getComputedStyle(el);
    return [el.textContent, fontFamily, fontSize, lineHeight, listStyleType];
  });
}

export const ListsAndHeadingsKeepTheirOwnType: Story = columnStory(
  {
    markdown: '## Heading\n\nText\n\n### Smaller\n\n- Bullet\n\n1. Number',
    body: `<main><div class="post conloca-prose" data-conloca-content-root>
<h2>Heading</h2><p>Text</p><h3>Smaller</h3><ul><li>Bullet</li></ul><ol><li>Number</li></ol></div></main>`,
    css: '.conloca-prose :where(ul) { font: 17px/27px ui-serif, Georgia, serif; }',
  },
  async (canvas) => {
    const paragraph = await openColumnSurface(canvas, 'local fragment from a page');
    const published = canvas.querySelector<HTMLIFrameElement>('iframe[title="published"]')?.contentDocument;
    if (!published || !paragraph.parentElement) throw new Error('Missing text');
    await expect(headingAndListType(paragraph.parentElement)).toEqual(headingAndListType(published));
  },
);

/** Two fragments: the first in a column of 640px, the second light on a dark band in one of 560px. */
const TWO_FRAGMENTS_PAGE: ColumnPage = {
  css: `.shell { max-width: 640px; margin: 0 auto; }
.band { background: rgb(20, 24, 40); color: rgb(240, 240, 250); } .band > * { max-width: 560px; margin: 0 auto; }`,
  body: `<main class="shell" data-conloca-content-root data-conloca-fragment="vx-neighbour"><p>Neighbour</p></main>
<section class="band"><div><div class="post" data-conloca-content-root data-conloca-fragment="vx-post">
${COLUMN_TEXT}</div></div></section>`,
};

async function expectTheBandsLook(canvasElement: HTMLElement, surface: ColumnSurface): Promise<void> {
  const paragraph = await openColumnSurface(canvasElement, surface);
  await waitFor(() => expect(widthOf(paragraph)).toBe(560), { timeout: 5000 });
  await expect(getComputedStyle(paragraph).color).toBe('rgb(240, 240, 250)');
  const surround = paragraph.closest('.conloca-mdx-editor-surround');
  if (!surround) throw new Error('no surround');
  await expect(getComputedStyle(surround).backgroundColor).toBe('rgb(20, 24, 40)');
}

/** Opened from a page, a fragment has its own column and colours there, on a site that chose no preview page. */
export const FragmentLookOfThePageItWasOpenedFrom: Story = columnStory(TWO_FRAGMENTS_PAGE, async (canvas) => {
  await expectTheBandsLook(canvas, 'framed fragment from a page');
  await expectTheBandsLook(canvas, 'local fragment from a page');
});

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

/** Every kind of text the editor draws in colours of its own. The picture is one that was never uploaded. */
const PAINTED_MARKDOWN = `Text with \`code\`, [\`code\`](/x) and {frontmatter.title}.

## Heading with \`code\`

> Quote

| Head |
| --- |
| Cell |

\`\`\`ts
const answer: number = call(1, "two"); // note
\`\`\`

<Unknown>
Unknown body
</Unknown>

![A picture](${draftMediaRef('pasted-picture-1.png')})
`;
const PAINTED_SELECTORS = [
  '[class*="_mdxExpression_"]',
  'blockquote',
  'th',
  '.cm-line span',
  '[class*="_blockEditor_"] p',
  'img[src$="-picture"]',
];

/** A site with a page background of its own, and the fragment in a section `css` may colour. */
function paintedPage(css: string): ColumnPage {
  return {
    css: `body { background: rgb(255, 255, 255); color: rgb(34, 34, 34); font: 17px/27px sans-serif; } a { color: rgb(150, 50, 20); } ${css}`,
    body: `<main class="section"><div class="post" data-conloca-content-root data-conloca-fragment="vx-post">
<p>Text with <code>code</code>, <a href="/x"><code>code</code></a>.</p><h2>Heading with <code>code</code></h2></div></main>`,
    markdown: PAINTED_MARKDOWN,
  };
}
const DARK_SECTION =
  '.section { background: rgb(20, 40, 60); color: rgb(240, 240, 235); } .section a { color: rgb(255, 210, 120); }';
const CODE_STYLE = 'font: 14px/20px Georgia, serif; padding: 3px 7px; border-radius: 5px;';
const NO_CHIP = 'rgba(0, 0, 0, 0) 0px';

/** Inline code as a reader sees it, and the chip the editor draws on the text inside the site's `code`. */
function codeLook(root: ParentNode, selector: string) {
  const code = root.querySelector(selector);
  if (!code) throw new Error(`no ${selector}`);
  let text = code;
  while (text.firstElementChild) text = text.firstElementChild;
  const { backgroundColor, padding, borderRadius } = getComputedStyle(code);
  const { color, fontFamily, fontSize, ...own } = getComputedStyle(text);
  const chip = text === code ? NO_CHIP : `${own.backgroundColor} ${own.padding}`;
  return { backgroundColor, padding, borderRadius, color, fontFamily, fontSize, chip };
}

const codeLooks = (root: ParentNode) => ['p code', 'a code', 'h2 code'].map((selector) => codeLook(root, selector));

async function openIn(canvasElement: HTMLElement, theme: 'light' | 'dark', surface: ColumnSurface) {
  await userEvent.click(within(canvasElement).getByRole('button', { name: `Use ${theme} theme` }));
  const paragraph = await openColumnSurface(canvasElement, surface);
  const text = paragraph.closest<HTMLElement>('.conloca-prose--editor');
  if (!text) throw new Error('no text');
  return text;
}

async function expectThePagesCode(canvasElement: HTMLElement): Promise<void> {
  const frame = await waitForElement<HTMLIFrameElement>(canvasElement, 'iframe[title="published"]', 'published page');
  const onPage = await waitFor(() => {
    if (!frame.contentDocument?.querySelector('h2 code')) throw new Error('published page not loaded');
    return codeLooks(frame.contentDocument);
  });
  const expectItIn = async (theme: 'light' | 'dark') => {
    const text = await openIn(canvasElement, theme, 'local fragment from a page');
    await waitFor(() => expect(codeLooks(text)).toEqual(onPage), { timeout: 5000 });
    // So far the page's look came last. The sheets that draw the chip may too: they load with the editor's own code.
    const late: HTMLStyleElement[] = [];
    for (const sheet of document.querySelectorAll('style:not([data-conloca-host-styles-conloca-host-defaults])')) {
      if (!sheet.textContent.includes('_code_')) continue;
      const copy = document.createElement('style');
      copy.textContent = sheet.textContent;
      late.push(copy);
    }
    await expect(late).not.toHaveLength(0);
    document.head.append(...late);
    const looks = codeLooks(text);
    for (const sheet of late) sheet.remove();
    await expect(looks).toEqual(onPage);
  };
  await expectItIn('light');
  await expectItIn('dark');
}

/**
 * With a page's look, inline code is the page's in either editor theme and whichever sheet loads last, with no chip
 * where the page has none.
 */
export const InlineCodeOfALightPage: Story = columnStory(paintedPage(''), expectThePagesCode);
export const InlineCodeOfADarkSection: Story = columnStory(paintedPage(DARK_SECTION), expectThePagesCode);
export const InlineCodeOfAPageWithItsOwnCodeStyle: Story = columnStory(
  paintedPage(`code { background: rgb(230, 240, 255); color: rgb(20, 40, 120); ${CODE_STYLE} }`),
  expectThePagesCode,
);
export const InlineCodeOfADarkSectionWithItsOwnCodeStyle: Story = columnStory(
  paintedPage(
    `${DARK_SECTION} .section code { background: rgb(70, 20, 60); color: rgb(255, 220, 120); ${CODE_STYLE} }`,
  ),
  expectThePagesCode,
);

/** Opened from the list there is no page whose code to show: the editor keeps its chip, a tint of the text's own ink. */
export const InlineCodeKeepsTheChipWithoutAPage: Story = columnStory(paintedPage(''), async (canvas) => {
  const ownChip = /^color\(srgb .+ \/ 0\.08\) 1px 4px$/;
  for (const theme of ['light', 'dark'] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one editor, in one theme after the other.
    const text = await openIn(canvas, theme, 'local fragment');
    // oxlint-disable-next-line no-await-in-loop -- one editor, in one theme after the other.
    await waitFor(() => expect(codeLooks(text).filter(({ chip }) => !ownChip.test(chip))).toEqual([]));
  }
});

/**
 * The colour behind the text of `el`: every background up to the editor's region, translucent ones laid over. `site`:
 * the colour of the region where the site paints a gradient or picture there.
 */
function paperOf(el: Element, site?: string): string {
  const fill = getComputedStyle(el).backgroundColor;
  if (el.matches('.conloca-mdx-editor-surround')) return site ?? fill;
  return over(fill, el.parentElement ? paperOf(el.parentElement, site) : 'rgb(255, 255, 255)');
}

/** What in `text` has less than 4.5:1 on its background, leaving out what `except` holds. */
function unreadable(text: HTMLElement, except = '', site?: string): string[] {
  const found: string[] = [];
  const check = (what: string, el: Element, ink: string, paper = paperOf(el, site)) => {
    const ratio = contrast(over(ink, paper), paper);
    if (!(ratio >= 4.5)) found.push(`${what}: ${ratio.toFixed(1)}`);
  };
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || !node.textContent?.trim() || (except && el.closest(except))) continue;
    check(node.textContent, el, getComputedStyle(el).color);
  }
  for (const input of text.querySelectorAll('input')) {
    check(`input ${input.value}`, input, getComputedStyle(input).color);
    check(`placeholder ${input.placeholder}`, input, getComputedStyle(input, '::placeholder').color);
  }
  for (const picture of text.querySelectorAll('[data-editor-block-type="image"]')) {
    check('picture not uploaded', picture, getComputedStyle(picture, '::after').color);
  }
  const line = text.querySelector('.cm-line');
  const selection = text.querySelector('.cm-selectionBackground');
  if (!line || !selection) throw new Error('no code selected');
  check(
    'selected code',
    line,
    getComputedStyle(line).color,
    over(getComputedStyle(selection).backgroundColor, paperOf(line, site)),
  );
  return found;
}

async function expectReadable(
  canvas: HTMLElement,
  theme: 'light' | 'dark',
  except?: string,
  site?: string,
): Promise<void> {
  const text = await openIn(canvas, theme, 'local fragment from a page');
  await Promise.all(PAINTED_SELECTORS.map((selector) => waitForElement(text, selector, selector)));
  const code = await waitForElement<HTMLElement>(text, '.cm-content', 'code');
  code.focus();
  await userEvent.keyboard('{Control>}a{/Control}');
  await waitFor(() => expect(unreadable(text, except, site)).toEqual([]), { timeout: 5000 });
}

/** The page's light text stands on the section's paper, not on the site's; nothing the editor draws is lost there. */
export const EverythingReadsOnADarkSection: Story = columnStory(paintedPage(DARK_SECTION), async (canvas) => {
  await expectReadable(canvas, 'light');
  await expectReadable(canvas, 'dark');
});

const DARK_PAGE = 'body { background: rgb(16, 18, 24); color: rgb(230, 230, 240); } a { color: rgb(255, 210, 120); }';

/** A quote there inherits its colour: no rule of the page's names one for a paragraph. */
export const EverythingReadsOnADarkPage: Story = columnStory(paintedPage(DARK_PAGE), (canvas) =>
  expectReadable(canvas, 'light'),
);

/** Everything reads, on the section's see-through colour laid over the site's own. */
async function expectReadableOn(canvas: HTMLElement, theme: 'light' | 'dark', paper: string, except?: string) {
  await expectReadable(canvas, theme, except);
  const surround = canvas.querySelector('.conloca-mdx-editor-surround');
  await expect(surround && getComputedStyle(surround).backgroundColor).toBe(paper);
}

/** A light tint on a dark site is dark paper, in the light editor too. */
export const EverythingReadsOnATintedSectionOfADarkPage: Story = columnStory(
  paintedPage(`${DARK_PAGE} .section { background: rgba(255, 255, 255, 0.05); }`),
  async (canvas) => {
    await expectReadableOn(canvas, 'light', 'rgb(28, 30, 36)');
    await expectReadableOn(canvas, 'dark', 'rgb(28, 30, 36)');
  },
);

/** The reverse: a dark tint on a light site is light paper in the dark editor. */
export const EverythingReadsOnATintedSectionOfALightPage: Story = columnStory(
  paintedPage('.section { background: color-mix(in oklab, black 5%, transparent); }'),
  (canvas) => expectReadableOn(canvas, 'dark', 'rgb(242, 242, 242)', '.cm-line'),
);

const GRADIENT = 'linear-gradient(rgb(15, 23, 42), rgb(30, 41, 59))';
const LIGHT_GRADIENT = 'linear-gradient(rgb(255, 255, 255), rgb(248, 250, 252))';
/** One pixel of rgb(30, 41, 59), which a background repeats. */
const PICTURE = 'url("data:image/gif;base64,R0lGODlhAQABAIAAAB4pOx4pOywAAAAAAQABAAACAkQBADs=")';
const LIGHT_TEXT = 'body { background: none; color: rgb(230, 230, 240); } a { color: rgb(255, 210, 120); }';
const LIGHT_TINT = '.section { background: rgba(255, 255, 255, 0.05); }';

/** Everything reads on `site`, the colour nearest to the text's in the site's `image`, which the region keeps. */
async function expectReadableOnImage(
  canvas: HTMLElement,
  theme: 'light' | 'dark',
  image: string,
  site: string,
  except?: string,
) {
  await expectReadable(canvas, theme, except, site);
  const surround = canvas.querySelector('.conloca-mdx-editor-surround');
  await expect(surround && getComputedStyle(surround).backgroundImage).toBe(image);
}

/** Light text on a site with the dark `image`, in either editor theme. */
function siteImageStory(css: string, image: string): Story {
  return columnStory(paintedPage(`${LIGHT_TEXT} ${css}`), async (canvas) => {
    await expectReadableOnImage(canvas, 'light', image, 'rgb(30, 41, 59)');
    await expectReadableOnImage(canvas, 'dark', image, 'rgb(30, 41, 59)');
  });
}

/** A tint over a gradient or picture has no one colour: the site's own background stays. */
export const ATintedSectionKeepsTheGradientOfBody: Story = siteImageStory(
  `body { background: ${GRADIENT}; } ${LIGHT_TINT}`,
  GRADIENT,
);
export const ATintedSectionKeepsTheGradientOfHtml: Story = siteImageStory(
  `html { background: ${GRADIENT}; } ${LIGHT_TINT}`,
  GRADIENT,
);
export const ATintedSectionKeepsThePictureOfBody: Story = siteImageStory(
  `body { background: rgb(15, 23, 42) ${PICTURE}; } ${LIGHT_TINT}`,
  PICTURE,
);
export const ATintedSectionKeepsALightGradientInADarkEditor: Story = columnStory(
  paintedPage(`body { background: ${LIGHT_GRADIENT}; } .section { background: rgba(0, 0, 0, 0.05); }`),
  (canvas) => expectReadableOnImage(canvas, 'dark', LIGHT_GRADIENT, 'rgb(248, 250, 252)', '.cm-line'),
);

/** Without a tint too, the text's own colour tells light from dark. */
export const EverythingReadsOnAGradientOfBody: Story = siteImageStory(`body { background: ${GRADIENT}; }`, GRADIENT);
export const EverythingReadsOnAGradientOfHtml: Story = siteImageStory(`html { background: ${GRADIENT}; }`, GRADIENT);
export const EverythingReadsOnAPictureOfBody: Story = siteImageStory(
  `body { background: rgb(15, 23, 42) ${PICTURE}; }`,
  PICTURE,
);
export const EverythingReadsOnAPictureOfHtml: Story = siteImageStory(`html { background: ${PICTURE}; }`, PICTURE);

/** A section's own gradient is not drawn in the editor: the site's solid colour stays. */
export const ASectionWithItsOwnGradientKeepsTheSitesColour: Story = columnStory(
  paintedPage(`${DARK_PAGE} .section { background: ${GRADIENT}; }`),
  async (canvas) => {
    await expectReadableOn(canvas, 'light', 'rgb(16, 18, 24)');
    await expectReadableOn(canvas, 'dark', 'rgb(16, 18, 24)');
  },
);

/** The paper of the live preview, for a fragment in a section on a page styled by `css`. */
async function previewPaper(canvasElement: HTMLElement, css: string): Promise<string | undefined> {
  const frame = document.createElement('iframe');
  const { promise: loaded, resolve } = Promise.withResolvers<Event>();
  frame.addEventListener('load', resolve, { once: true });
  frame.srcdoc = `<!doctype html><style>${css}</style><main><section><div data-conloca-content-root data-conloca-fragment="vx-post"></div></section></main>`;
  canvasElement.append(frame);
  await loaded;
  const doc = frame.contentDocument;
  const fragment = doc && findFragment(doc, 'vx-post');
  const paper = fragment ? readProbedPage(doc, null, true, fragment).shell?.paper : undefined;
  frame.remove();
  return paper;
}

/**
 * See-through colours are laid over each other down to the first solid one, else the browser's canvas. Over a site's
 * gradient or picture there is no one colour, and the site's own background stays.
 */
export const PreviewPaperUnderSeeThroughSections: Story = {
  render: () => <div />,
  play: async ({ canvasElement }) => {
    const tint = 'section { background: rgba(255, 255, 255, 0.2); }';
    const pages = {
      solidSection: 'body { background: rgb(0, 0, 0); } section { background: rgb(20, 40, 60); }',
      overTheBody: `body { background: rgb(0, 0, 0); } ${tint}`,
      twoTints: `body { background: rgb(0, 0, 0); } main { background: rgb(255 0 0 / 40%); } ${tint}`,
      overTheRoot: `html { background: rgb(0, 0, 100); } ${tint}`,
      overTheLightCanvas: 'section { background: rgba(0, 0, 0, 0.2); }',
      overAGradientOfTheBody: `body { background: ${GRADIENT}; color: #e6e6f0; } ${tint}`,
      overAGradientOfTheRoot: `html { background: ${GRADIENT}; } ${tint}`,
      overAPictureOfTheBody: `body { background: rgb(15, 23, 42) ${PICTURE}; } ${tint}`,
      overAPictureOfTheRoot: `html { background: ${PICTURE}; } ${tint}`,
      gradientOfTheBody: `body { background: ${GRADIENT}; }`,
      gradientOfTheRoot: `html { background: ${GRADIENT}; }`,
      pictureOfTheBody: `body { background: rgb(15, 23, 42) ${PICTURE}; }`,
      pictureOfTheRoot: `html { background: ${PICTURE}; }`,
      solidSectionOnAGradient: `body { background: ${GRADIENT}; } section { background: rgb(20, 40, 60); }`,
      ownGradient: `body { background: rgb(0, 0, 0); } section { background: ${GRADIENT}; }`,
      ownGradientOnAGradient: `body { background: ${GRADIENT}; } section { background: ${GRADIENT}; }`,
      invisible: 'section { background: rgba(255, 255, 255, 0); }',
      nothing: '',
    };
    const papers: Record<string, string | undefined> = {};
    for (const [name, css] of Object.entries(pages)) {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other.
      papers[name] = await previewPaper(canvasElement, css);
    }
    await expect(papers).toEqual({
      solidSection: 'rgb(20, 40, 60)',
      overTheBody: 'rgb(51, 51, 51)',
      twoTints: 'rgb(133, 51, 51)',
      overTheRoot: 'rgb(51, 51, 131)',
      overTheLightCanvas: 'rgb(204, 204, 204)',
      overAGradientOfTheBody: '',
      overAGradientOfTheRoot: '',
      overAPictureOfTheBody: '',
      overAPictureOfTheRoot: '',
      gradientOfTheBody: '',
      gradientOfTheRoot: '',
      pictureOfTheBody: '',
      pictureOfTheRoot: '',
      solidSectionOnAGradient: 'rgb(20, 40, 60)',
      ownGradient: 'rgb(0, 0, 0)',
      ownGradientOnAGradient: '',
      invisible: '',
      nothing: '',
    });
  },
};

/** The code block's own colours are too light for white paper in either editor theme, page's look or not. */
export const TheEditorsTextReadsOnALightPageInADarkEditor: Story = columnStory(paintedPage(''), (canvas) =>
  expectReadable(canvas, 'dark', '.cm-line'),
);
