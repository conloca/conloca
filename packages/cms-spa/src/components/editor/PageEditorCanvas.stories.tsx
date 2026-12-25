import { applyContentDiff, serializeDoc } from '@conloca/content-api/ydoc';
import type { LocalizedEntry } from '@conloca/content-api-client';
import { type Data, type PuckApi, useGetPuck } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ComponentProps, type ReactNode, useEffect, useState } from 'react';
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { clash } from '../../../test/draft-page-stories.js';
import { createFakeDocChannel, type FakeDocChannel } from '../../../test/fake-doc-channel.js';
import '../../main.css';
import type { DraftToolsHost, PageRef } from '../../draft-tools.js';
import { openEditorChrome, requestEditorChrome } from '../../editor-chrome.js';
import { isOpenEditorDirty } from '../../editor-flush.js';
import { CanvasThemeProvider } from '../../hooks/useCanvasTheme.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import type { FrameLiveDoc } from '../../live/doc-channel.js';
import { mergeDefaultProps } from '../../merge-default-props.js';
import { setSiteRender } from '../../site-render.js';
import { getSiteStyles, setSiteStyles } from '../../site-styles.js';
import { configureUI, getUIConfig, type UIConfig } from '../../ui-config.js';
import { PUCK_ROOT_DROP_ZONE } from './DrawerItemOverride.js';
import { IframeBridge, PageEditor } from './PageEditor.js';
import { contrast } from './wcag-contrast.js';

/**
 * What the page editor's preview canvas looks like.
 *
 * The canvas opts out of Puck's host-style mirror, so the admin stylesheet
 * never reaches it: the only CSS in that iframe is Puck's own plus what
 * `IframeBridge` injects.
 *
 * The site's own font: `IframeBridge` injects the site CSS it is given inside
 * one `conloca-site` cascade layer, and Puck's font token lives in
 * `@layer puck-tokens`. Nothing unlayered may set a font there: an unlayered
 * rule beats every layered one, so it would override whatever font the site
 * sets and show the editor's font on the site's page.
 *
 * Empty drop areas: Puck tints them with its selection colour, which on a new
 * page fills the whole canvas. The editor's rule against that has to reach the
 * canvas without the admin stylesheet.
 *
 * This lives in the browser target because happy-dom ignores layered rules and
 * does not resolve custom properties through Puck's rules, so a bun test could
 * not tell either result from its failure.
 */

/** Puck's canvas token shape: the editor font, declared in a layer. */
const PUCK_TOKEN_CSS = '@layer puck-tokens{:root{--puck-font-family:Inter,sans-serif}}';

const CANVAS_SRCDOC = '<!doctype html><html><head></head><body><p>x</p></body></html>';

/** Mounts the bridge on a bare canvas iframe that carries Puck's font token. */
function CanvasHarness({ siteCss }: { siteCss: string }) {
  const [canvasDoc, setCanvasDoc] = useState<Document>();

  useEffect(() => {
    setSiteStyles([siteCss]);
    return () => setSiteStyles([]);
  }, [siteCss]);

  return (
    <>
      <iframe
        title="Preview canvas"
        srcDoc={CANVAS_SRCDOC}
        onLoad={(event) => {
          const doc = event.currentTarget.contentDocument;
          if (!doc) throw new Error('canvas iframe has no document');
          const token = doc.createElement('style');
          token.textContent = PUCK_TOKEN_CSS;
          doc.head.prepend(token);
          setCanvasDoc(doc);
        }}
      />
      <IframeBridge document={canvasDoc}>{null}</IframeBridge>
    </>
  );
}

/** Waits for the canvas body to render in `font`, then checks the bridge added exactly one tag per stylesheet. */
async function expectCanvasBodyFont(canvasElement: HTMLElement, font: string): Promise<void> {
  const frame = canvasElement.querySelector('iframe');
  if (!frame) throw new Error('canvas iframe never rendered');
  await waitFor(
    () => {
      const body = frame.contentDocument?.body;
      if (!body) throw new Error('canvas iframe has not loaded');
      expect(getComputedStyle(body).fontFamily).toBe(font);
    },
    { timeout: 5000 },
  );
  const injected = frame.contentDocument?.head.querySelectorAll('style[data-conloca-site-styles]') ?? [];
  expect(injected.length).toBe(getSiteStyles().length);
}

const meta = {
  title: 'Editor/PageEditorCanvas',
  parameters: { layout: 'fullscreen' },
  // The page editor harness is shared with other stories files; it is not a story itself.
  excludeStories: ['PageEditorHarness'],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** A site that sets its body font inside a cascade layer sees that font on the canvas. */
export const SiteFontSetInALayerWinsOnTheCanvasBody: Story = {
  render: () => <CanvasHarness siteCss="@layer base{body{font-family:Georgia}}" />,
  play: async ({ canvasElement }) => {
    await expectCanvasBodyFont(canvasElement, 'Georgia');
  },
};

/**
 * A font set on `html` alone reaches the canvas body by inheritance. This is
 * the shape Tailwind v4's preflight uses, so any rule that sets the body font
 * directly would break every Tailwind site.
 */
export const AFontSetOnHtmlAloneReachesTheBody: Story = {
  render: () => <CanvasHarness siteCss="@layer base{html{font-family:Georgia}}" />,
  play: async ({ canvasElement }) => {
    await expectCanvasBodyFont(canvasElement, 'Georgia');
  },
};

/** A page with no blocks yet: the editor shows only its empty root drop area. */
const NEW_PAGE: LocalizedEntry = {
  id: 'new-page',
  type: 'puck',
  kind: 'page',
  site: 'default',
  collection: 'pages',
  localized: {
    locale: 'en',
    pathname: '/new-page',
    etag: 'meta.content',
    created: '2026-09-23T00:00:00.000Z',
    modified: '2026-09-23T00:00:00.000Z',
    meta: { title: 'New page' },
    content: { puckData: { content: [], root: { props: {} } } },
  },
};

/**
 * Mounts the real page editor on `entry`. Its unsaved-changes guard needs a data router, and the router keeps the
 * element it was created with, so the editor only ever sees the first props.
 */
export function PageEditorHarness({
  entry,
  config,
  onOpenMetadata,
}: Pick<ComponentProps<typeof PageEditor>, 'entry' | 'config' | 'onOpenMetadata'>) {
  const [router] = useState(() =>
    createMemoryRouter([
      {
        path: '/',
        element: (
          <PageEditor
            entry={entry}
            config={config}
            availableLocales={['en']}
            onSave={async () => ({ success: true })}
            onBack={() => {}}
            onOpenMetadata={onOpenMetadata}
          />
        ),
      },
    ]),
  );
  return (
    <div style={{ height: '800px' }}>
      <RouterProvider router={router} />
    </div>
  );
}

/**
 * On a new page the empty root drop area fills the canvas, so Puck's selection
 * tint there reads as a blue page. It must stay clear, keeping only a grey
 * dashed outline as the cue to drop a block.
 */
export const EmptyDropAreaOnANewPage: Story = {
  name: 'an empty drop area on a new page is clear with a grey dashed outline',
  render: () => <PageEditorHarness entry={NEW_PAGE} config={{ components: {} }} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    const zone = await waitFor(
      () => {
        const found = canvasElement
          .querySelector<HTMLIFrameElement>('iframe#preview-frame')
          ?.contentDocument?.querySelector('[data-puck-dropzone]');
        if (!found) throw new Error('the canvas has not rendered its root drop area yet');
        return found;
      },
      { timeout: 10_000 },
    );
    expect(zone.matches(':empty')).toBe(true);
    const view = zone.ownerDocument.defaultView;
    if (!view) throw new Error('the canvas document has no window');
    await waitFor(
      async () => {
        const style = view.getComputedStyle(zone);
        await expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
        // The editor's grey-06 (#928c87), injected into the canvas by IframeBridge: 3:1 on white (WCAG 1.4.11).
        await expect(style.outlineColor).toBe('rgb(146, 140, 135)');
        await expect(contrast(style.outlineColor, 'rgb(255, 255, 255)')).toBeGreaterThanOrEqual(3);
        await expect(style.outlineStyle).toBe('dashed');
      },
      { timeout: 5_000 },
    );
  },
};

/** A page with blocks, as the page editor wrapper hands it over: default props merged in and resolved once. */
const PAGE_WITH_BLOCKS: LocalizedEntry = {
  ...NEW_PAGE,
  id: 'page-with-blocks',
  localized: {
    ...NEW_PAGE.localized,
    pathname: '/page-with-blocks',
    meta: { title: 'Page with blocks' },
    content: {
      puckData: {
        root: { props: { title: 'Page with blocks' } },
        content: [
          { type: 'Heading', props: { id: 'Heading-1', text: 'Hello', level: 2 } },
          { type: 'Resolved', props: { id: 'Resolved-1', label: 'Stored' } },
        ],
      },
    },
  },
};

const PAGE_WITH_BLOCKS_CONFIG: ComponentProps<typeof PageEditor>['config'] = {
  root: { fields: { title: { type: 'text' } } },
  components: {
    Heading: {
      fields: { text: { type: 'text' }, level: { type: 'number' } },
      defaultProps: { text: 'Heading', level: 2 },
      render: ({ text }) => <h2>{text}</h2>,
    },
    // Puck runs every resolveData on load; one that answers the props it was given changes nothing.
    Resolved: {
      fields: { label: { type: 'text' } },
      resolveData: async ({ props }) => ({ props }),
      render: ({ label }) => <p>{label}</p>,
    },
  },
};

/**
 * Opening a page is not an edit: the editor's Save stays off and the host reads it clean, so the host's status pill
 * says Saved rather than Unsaved changes on open.
 */
export const OpeningAPageIsNotAnEdit: Story = {
  name: 'opening a page with blocks leaves it clean',
  render: () => (
    <PageEditorHarness entry={PAGE_WITH_BLOCKS} config={PAGE_WITH_BLOCKS_CONFIG} onOpenMetadata={() => {}} />
  ),
  play: async ({ canvasElement }) => {
    await waitFor(
      () => {
        const text =
          canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument?.body.textContent;
        if (!text?.includes('Hello') || !text.includes('Stored')) throw new Error('the canvas has not rendered yet');
      },
      { timeout: 10_000 },
    );
    // Puck's load-time resolve and any change it reports settle within a few frames; give them time to land.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await expect(isOpenEditorDirty()).toBe(false);
    await expect(within(canvasElement).getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
    // Outside an embedding shell, undo and redo stay in Puck's own header: the canvas controls get none.
    await expect(
      canvasElement.querySelector('[class*="_ViewportControls-actionsInner_"] [aria-label="Undo"]'),
    ).toBeNull();
  },
};

/** The routing entries and site frame the editor frame story serves its `blog` page with. */
const BLOG_ENTRY: LocalizedEntry = {
  ...NEW_PAGE,
  id: 'blog-post',
  collection: 'blog',
  localized: { ...NEW_PAGE.localized, pathname: '/blog/a', meta: { title: 'A post' } },
};

/** Puck's API, handed over by the root field below so the play function can dispatch an insert. */
let framedGetPuck: (() => PuckApi) | undefined;

function GetPuckField() {
  const getPuck = useGetPuck();
  useEffect(() => {
    framedGetPuck = getPuck;
  }, [getPuck]);
  return <></>;
}

const BLOG_CONFIG: ComponentProps<typeof PageEditor>['config'] = {
  root: { fields: { api: { type: 'custom', render: GetPuckField } } },
  components: {
    Note: { fields: {}, render: () => <p data-testid="block-note">Note</p> },
  },
};

/**
 * A page whose routing entry declares an editor frame shows inside it on the canvas, around the page-root marker the
 * published page carries; blocks still drop into it, and the site font and the insert marker still apply.
 */
export const EditorFrameWrapsTheCanvas: Story = {
  name: "a page shows inside its routing entry's editor frame on the canvas",
  beforeEach: () => {
    framedGetPuck = undefined;
    setSiteStyles(['@layer base{body{font-family:Georgia}}']);
    setSiteRender({
      frames: { blog: ({ children }: { children: ReactNode }) => <div className="page-shell">{children}</div> },
    });
    // The UI config is module state shared across stories, so put back whatever was installed.
    const previous = getUIConfig();
    configureUI({
      ...previous,
      dataBindings: {
        siteName: 'default',
        locale: 'en',
        routes: {},
        entries: [{ name: 'blog', collection: 'blog', frame: 'blog' }],
      },
    });
    return () => {
      setSiteStyles([]);
      setSiteRender({});
      configureUI(previous);
    };
  },
  render: () => <PageEditorHarness entry={BLOG_ENTRY} config={BLOG_CONFIG} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    const canvas = await waitFor(
      () => {
        const doc = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
        if (!doc?.querySelector('[data-puck-dropzone]')) throw new Error('the canvas has not rendered yet');
        return doc;
      },
      { timeout: 10_000 },
    );
    await expect(canvas.querySelector('.page-shell [data-conloca-page-root] [data-puck-dropzone]')).not.toBeNull();

    const getPuck = await waitFor(
      () => {
        if (!framedGetPuck) throw new Error('the root field has not handed over the Puck API yet');
        return framedGetPuck;
      },
      { timeout: 5_000 },
    );
    getPuck().dispatch({
      type: 'insert',
      componentType: 'Note',
      destinationZone: PUCK_ROOT_DROP_ZONE,
      destinationIndex: 0,
    });
    await waitFor(
      () =>
        expect(canvas.querySelector('.page-shell [data-conloca-page-root] [data-testid="block-note"]')).not.toBeNull(),
      { timeout: 5_000 },
    );

    const view = canvas.defaultView;
    if (!view) throw new Error('the canvas document has no window');
    await waitFor(() => expect(view.getComputedStyle(canvas.body).fontFamily).toBe('Georgia'), { timeout: 5_000 });
    await expect(canvas.documentElement.hasAttribute('data-conloca-can-insert')).toBe(true);
  },
};

/** The page editor reading the canvas theme the user picked. */
function ThemedPageEditor() {
  return (
    <CanvasThemeProvider>
      <PageEditorHarness entry={PAGE_WITH_BLOCKS} config={PAGE_WITH_BLOCKS_CONFIG} onOpenMetadata={() => {}} />
    </CanvasThemeProvider>
  );
}

/** The admin theme as theme.ts applies it, on the document root, with `canvasTheme` stored before the editor reads it. */
function adminWithCanvas(adminTheme: 'light' | 'dark', canvasTheme: 'light' | 'dark'): () => () => void {
  return () => {
    const root = document.documentElement;
    root.classList.toggle('dark', adminTheme === 'dark');
    root.style.colorScheme = adminTheme;
    localStorage.setItem('conloca-canvas-theme', canvasTheme);
    return () => {
      root.classList.remove('dark');
      root.style.colorScheme = '';
      localStorage.removeItem('conloca-canvas-theme');
      for (const key of Object.keys(localStorage))
        if (key.startsWith('conloca-canvas-surface')) localStorage.removeItem(key);
    };
  };
}

/**
 * The surface behind the site's page (Puck's canvas root, which shows through a canvas document without its own
 * background) and the canvas document's colour scheme. Computed, so it holds whatever backdrop the browser paints.
 */
async function expectCanvasSurface(canvasElement: HTMLElement, background: string, colorScheme: string): Promise<void> {
  await waitFor(
    async () => {
      const frame = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame');
      const html = frame?.contentDocument?.documentElement;
      const root = frame?.closest('[class*="PuckCanvas-root"]');
      if (!html || !root) throw new Error('the canvas has not loaded yet');
      await expect(getComputedStyle(root).backgroundColor).toBe(background);
      await expect(getComputedStyle(html).colorScheme).toBe(colorScheme);
    },
    { timeout: 10_000 },
  );
}

/** A site with a dark mode and no background of its own: the browser's light or dark canvas shows through it. */
const SCHEME_SITE = ':root{color-scheme:light dark}';

/** The admin theme never reaches the site's page: a light canvas in a dark admin sits on white, not the admin's dark. */
export const LightCanvasInADarkAdmin: Story = {
  name: 'a light canvas in a dark admin sits on white',
  beforeEach: siteInAdminWithCanvas(SCHEME_SITE, 'dark', 'light'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectCanvasSurface(canvasElement, 'rgb(255, 255, 255)', 'light'),
};

/** Only the canvas toggle makes the surface behind a dark-capable site dark. */
export const DarkCanvasInADarkAdmin: Story = {
  name: 'a dark canvas sits on the dark surface',
  beforeEach: siteInAdminWithCanvas(SCHEME_SITE, 'dark', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectCanvasSurface(canvasElement, 'rgb(24, 24, 24)', 'dark'),
};

/** The canvas toggle alone decides the surface: a dark canvas in a light admin is dark too. */
export const DarkCanvasInALightAdmin: Story = {
  name: 'a dark canvas in a light admin sits on the dark surface',
  beforeEach: siteInAdminWithCanvas(SCHEME_SITE, 'light', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectCanvasSurface(canvasElement, 'rgb(24, 24, 24)', 'dark'),
};

/** A site with no dark mode and no background is published on the browser's light canvas: a dark canvas keeps it. */
export const LightOnlySiteWithoutABackgroundOnADarkCanvas: Story = {
  name: 'a light-only site without a background stays light on a dark canvas',
  beforeEach: siteInAdminWithCanvas('p{color:rgb(51, 65, 85)}', 'dark', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectCanvasSurface(canvasElement, 'rgb(255, 255, 255)', 'normal'),
};

const PUCK_COLOURS = [
  ...Array.from({ length: 12 }, (_, i) => `puck-color-grey-${String(i + 1).padStart(2, '0')}`),
  ...Array.from({ length: 12 }, (_, i) => `puck-color-azure-${String(i + 1).padStart(2, '0')}`),
  'puck-color-white',
  'puck-color-black',
];

/** Each `--puck-color-*` in `doc`, resolved to rgb through a probe's background. */
function puckColours(doc: Document): Record<string, string> {
  const view = doc.defaultView;
  if (!view) throw new Error('the document has no window');
  const probe = doc.createElement('div');
  doc.body.appendChild(probe);
  const colours = Object.fromEntries(
    PUCK_COLOURS.map((name) => {
      probe.style.backgroundColor = `var(--${name})`;
      return [name, view.getComputedStyle(probe).backgroundColor];
    }),
  );
  probe.remove();
  return colours;
}

/**
 * The canvas's Puck colours equal the editor's, which `main.css` resolves, so the literals `PageEditor` injects cannot
 * drift; and Puck's selection outline (--puck-color-azure-08) meets WCAG 1.4.11's 3:1 against the canvas surface.
 */
async function expectCanvasPuckColoursMatch(canvasElement: HTMLElement, surface: string): Promise<void> {
  await waitFor(
    async () => {
      const doc = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
      const tag = doc?.querySelector('style[data-conloca-empty-drop-area]');
      if (!doc?.body || !tag) throw new Error('the canvas has not loaded its editor styles yet');
      await expect(tag.textContent).toContain('--puck-color-azure-04');
      const canvas = puckColours(doc);
      await expect(canvas).toEqual(puckColours(document));
      await expect(contrast(canvas['puck-color-azure-08'] ?? '', surface)).toBeGreaterThanOrEqual(3);
    },
    { timeout: 10_000 },
  );
}

export const CanvasPuckColoursMatchTheEditorLight: Story = {
  name: "the light canvas draws Puck in the light editor's colours",
  beforeEach: siteInAdminWithCanvas(SCHEME_SITE, 'light', 'light'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectCanvasPuckColoursMatch(canvasElement, 'rgb(255, 255, 255)'),
};

export const CanvasPuckColoursMatchTheEditorDark: Story = {
  name: "the dark canvas draws Puck in the dark editor's colours",
  beforeEach: siteInAdminWithCanvas(SCHEME_SITE, 'dark', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectCanvasPuckColoursMatch(canvasElement, 'rgb(24, 24, 24)'),
};

const SELECTED_OVERLAY =
  '[class*="_DraggableComponent--isSelected_"] > [class*="_DraggableComponent-overlayWrapper_"] > [class*="_DraggableComponent-overlay_"]';

/**
 * The selected block's two tones (decision C40): the outline at 9:1 against its halo, so one of the two reads at 3:1 on
 * whatever the block paints, and the outline at 3:1 (WCAG 1.4.11) against the surface the canvas sits on.
 */
async function expectSelectionReads(canvasElement: HTMLElement, halo: string): Promise<void> {
  await waitFor(
    async () => {
      const doc = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
      const heading = doc?.querySelector('h2');
      const view = doc?.defaultView;
      const root = view?.frameElement?.closest('[class*="PuckCanvas-root"]');
      if (!doc || !heading || !view || !root) throw new Error('the canvas has not rendered its blocks yet');
      const overlay = doc.querySelector(SELECTED_OVERLAY);
      if (!overlay) {
        // Puck turns pointer events off on block content, so the click is dispatched; it bubbles to the block.
        heading.click();
        throw new Error('no block is selected yet');
      }
      const style = view.getComputedStyle(overlay);
      await expect(style.boxShadow).toContain(halo);
      await expect(contrast(style.outlineColor, halo)).toBeGreaterThanOrEqual(9);
      const surface = getComputedStyle(root).backgroundColor;
      await expect(contrast(style.outlineColor, surface)).toBeGreaterThanOrEqual(3);
    },
    { timeout: 10_000 },
  );
}

export const DarkCanvasSelectionReadsOnAnyBlock: Story = {
  name: 'a selected block on the dark canvas reads against its halo and the surface',
  beforeEach: siteInAdminWithCanvas(SCHEME_SITE, 'dark', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectSelectionReads(canvasElement, 'rgb(12, 10, 9)'),
};

export const LightCanvasSelectionReadsOnAnyBlock: Story = {
  name: 'a selected block on the light canvas reads against its white halo',
  beforeEach: siteInAdminWithCanvas(SCHEME_SITE, 'light', 'light'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectSelectionReads(canvasElement, 'rgb(255, 255, 255)'),
};

const channels = (colour: string) => (colour.match(/[\d.]+/g) ?? []).map(Number);

/** `top` (possibly translucent) composited over the opaque `bottom`, as `rgb(…)`. */
function over(top: string, bottom: string): string {
  const [r = 0, g = 0, b = 0, a = 1] = channels(top);
  const [br = 0, bg = 0, bb = 0] = channels(bottom);
  const mix = (c: number, d: number) => Math.round(c * a + d * (1 - a));
  return `rgb(${mix(r, br)}, ${mix(g, bg)}, ${mix(b, bb)})`;
}

/**
 * Puck's outline is inset in the block and the outer halo lies outside it, so only the tone on the inner edge touches
 * the block's fill: an inset halo when one is drawn, else the outline. That tone at 3:1 (WCAG 1.4.11) against the
 * block's computed fill under Puck's overlay (review finding 14 measured the bare outline at 1.9:1 on this block).
 */
async function expectSelectionReadsOnTheBlockFill(canvasElement: HTMLElement): Promise<void> {
  await waitFor(
    async () => {
      const doc = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
      const heading = doc?.querySelector('h2');
      const view = doc?.defaultView;
      if (!heading || !view) throw new Error('the canvas has not rendered its blocks yet');
      const overlay = doc?.querySelector(SELECTED_OVERLAY);
      if (!overlay) {
        heading.click();
        throw new Error('no block is selected yet');
      }
      const style = view.getComputedStyle(overlay);
      // The overlay's edge lies on the h2's box, so the h2's fill is the one its inner edge touches.
      const edge = overlay.getBoundingClientRect();
      const block = heading.getBoundingClientRect();
      const offsets = (['top', 'right', 'bottom', 'left'] as const).map((side) => Math.abs(edge[side] - block[side]));
      await expect(Math.max(...offsets)).toBeLessThanOrEqual(1);
      const inner = style.boxShadow.split(/,\s*(?=rgb)/).find((layer) => layer.includes('inset'));
      const touching = inner?.match(/rgba?\([^)]*\)/)?.[0] ?? style.outlineColor;
      const blockFill = over(style.backgroundColor, view.getComputedStyle(heading).backgroundColor);
      await expect({ blockFill, touching, ratio: contrast(touching, blockFill) >= 3 }).toEqual({
        blockFill,
        touching,
        ratio: true,
      });
    },
    { timeout: 10_000 },
  );
}

/** A site block with a mid-tone fill on the dark canvas, the case of review finding 14. */
export const DarkCanvasSelectionReadsOnATintedBlock: Story = {
  name: 'a selected tinted block on the dark canvas keeps a 3:1 edge against its fill',
  beforeEach: siteInAdminWithCanvas(`${SCHEME_SITE}h2{background:rgb(157, 160, 148)}`, 'dark', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectSelectionReadsOnTheBlockFill(canvasElement),
};

/** The empty root drop area's outline on the canvas, which follows the canvas theme, never the admin's. */
async function expectDropZoneOutline(canvasElement: HTMLElement, colour: string, grey07: string): Promise<void> {
  await waitFor(
    async () => {
      const zone = canvasElement
        .querySelector<HTMLIFrameElement>('iframe#preview-frame')
        ?.contentDocument?.querySelector('[data-puck-dropzone]');
      const view = zone?.ownerDocument.defaultView;
      if (!zone || !view) throw new Error('the canvas has not rendered its root drop area yet');
      const outline = view.getComputedStyle(zone).outlineColor;
      await expect(outline).toBe(colour);
      // Against the surface the canvas is drawn on (WCAG 1.4.11).
      const root = view.frameElement?.closest('[class*="PuckCanvas-root"]');
      if (!root) throw new Error('the canvas root is missing');
      await expect(contrast(outline, getComputedStyle(root).backgroundColor)).toBeGreaterThanOrEqual(3);
      // grey-06 is one colour in both themes; grey-07 tells which theme the canvas's Puck colours follow.
      await expect(puckColours(zone.ownerDocument)['puck-color-grey-07']).toBe(grey07);
    },
    { timeout: 10_000 },
  );
}

/** A new page in the editor that reads the canvas theme. */
function ThemedNewPageEditor() {
  return (
    <CanvasThemeProvider>
      <PageEditorHarness entry={NEW_PAGE} config={{ components: {} }} onOpenMetadata={() => {}} />
    </CanvasThemeProvider>
  );
}

export const DarkAdminLightCanvasDrawsLightDropZones: Story = {
  name: 'a light canvas in a dark admin draws light drop zones',
  beforeEach: adminWithCanvas('dark', 'light'),
  render: () => <ThemedNewPageEditor />,
  play: ({ canvasElement }) => expectDropZoneOutline(canvasElement, 'rgb(146, 140, 135)', 'rgb(186, 182, 178)'),
};

export const LightAdminDarkCanvasDrawsDarkDropZones: Story = {
  name: 'a dark canvas in a light admin draws dark drop zones',
  beforeEach: adminWithCanvas('light', 'dark'),
  render: () => <ThemedNewPageEditor />,
  play: ({ canvasElement }) => expectDropZoneOutline(canvasElement, 'rgb(146, 140, 135)', 'rgb(120, 113, 108)'),
};

/** `adminWithCanvas` for a site whose stylesheet is `siteCss`. */
function siteInAdminWithCanvas(
  siteCss: string,
  adminTheme: 'light' | 'dark',
  canvasTheme: 'light' | 'dark',
): () => () => void {
  return () => {
    setSiteStyles([siteCss]);
    const restoreThemes = adminWithCanvas(adminTheme, canvasTheme)();
    return () => {
      restoreThemes();
      setSiteStyles([]);
    };
  };
}

/** The site's colours on the canvas: the page's paper and the ink of the blocks on it. */
async function expectSiteColors(
  canvasElement: HTMLElement,
  expected: { paper: string; heading: string; paragraph: string },
): Promise<void> {
  await waitFor(
    async () => {
      const doc = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
      const heading = doc?.querySelector('h2');
      const paragraph = doc?.querySelector('p');
      if (!doc || !heading || !paragraph) throw new Error('the canvas has not rendered the blocks yet');
      await expect({
        paper: getComputedStyle(doc.body).backgroundColor,
        heading: getComputedStyle(heading).color,
        paragraph: getComputedStyle(paragraph).color,
      }).toEqual(expected);
    },
    { timeout: 10_000 },
  );
}

/** A site with no dark mode, like conloca.com: its colours on `:root` and nothing else. */
const LIGHT_ONLY_SITE =
  ':root{color:rgb(15, 23, 42);background:rgb(255, 255, 255)}body{background:inherit}p{color:rgb(51, 65, 85)}';
const LIGHT_SITE_COLORS = { paper: 'rgb(255, 255, 255)', heading: 'rgb(15, 23, 42)', paragraph: 'rgb(51, 65, 85)' };

/** A site with a dark mode keyed off the `dark` class, Tailwind's convention. */
const DARK_CAPABLE_SITE = `${LIGHT_ONLY_SITE}:root.dark{color:rgb(248, 250, 252);background:rgb(2, 6, 23)}.dark p{color:rgb(203, 213, 225)}`;
const DARK_SITE_COLORS = { paper: 'rgb(2, 6, 23)', heading: 'rgb(248, 250, 252)', paragraph: 'rgb(203, 213, 225)' };

/** The admin's dark theme never reaches a light-only site: the canvas shows its published colours. */
export const LightOnlySiteInADarkAdmin: Story = {
  name: 'a light-only site in a dark admin shows its published colours',
  beforeEach: siteInAdminWithCanvas(LIGHT_ONLY_SITE, 'dark', 'light'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectSiteColors(canvasElement, LIGHT_SITE_COLORS),
};

/** A site with no dark mode has nothing to switch: a dark canvas still shows its published colours. */
export const LightOnlySiteOnADarkCanvas: Story = {
  name: 'a light-only site on a dark canvas shows its published colours',
  beforeEach: siteInAdminWithCanvas(LIGHT_ONLY_SITE, 'dark', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectSiteColors(canvasElement, LIGHT_SITE_COLORS),
};

/** A site with a dark mode follows the canvas toggle, not the admin theme. */
export const DarkCapableSiteOnALightCanvasInADarkAdmin: Story = {
  name: 'a dark-capable site is light on a light canvas in a dark admin',
  beforeEach: siteInAdminWithCanvas(DARK_CAPABLE_SITE, 'dark', 'light'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectSiteColors(canvasElement, LIGHT_SITE_COLORS),
};

export const DarkCapableSiteOnADarkCanvas: Story = {
  name: 'a dark-capable site is dark on a dark canvas',
  beforeEach: siteInAdminWithCanvas(DARK_CAPABLE_SITE, 'dark', 'dark'),
  render: () => <ThemedPageEditor />,
  play: ({ canvasElement }) => expectSiteColors(canvasElement, DARK_SITE_COLORS),
};

/** A site that turns dark by its class switch alone, its dark paper on `body`, with no colour scheme of its own. */
const CLASS_ONLY_DARK_SITE =
  'body{color:rgb(15, 23, 42);background:rgb(255, 255, 255)}.dark body{color:rgb(248, 250, 252);background:rgb(2, 6, 23)}.dark p{color:rgb(203, 213, 225)}';

/** Its dark page on a dark canvas, and the surface around the page dark with it, not white beside the dark paper. */
export const ClassOnlyDarkSiteOnADarkCanvas: Story = {
  name: 'a site dark by its class alone is dark on a dark canvas, surface included',
  beforeEach: siteInAdminWithCanvas(CLASS_ONLY_DARK_SITE, 'light', 'dark'),
  render: () => <ThemedPageEditor />,
  play: async ({ canvasElement }) => {
    await expectSiteColors(canvasElement, DARK_SITE_COLORS);
    await expectCanvasSurface(canvasElement, 'rgb(24, 24, 24)', 'normal');
  },
};

/** The same site on a light canvas: its light page on the light surface. */
export const ClassOnlyDarkSiteOnALightCanvas: Story = {
  name: 'a site dark by its class alone is light on a light canvas',
  beforeEach: siteInAdminWithCanvas(CLASS_ONLY_DARK_SITE, 'dark', 'light'),
  render: () => <ThemedPageEditor />,
  play: async ({ canvasElement }) => {
    await expectSiteColors(canvasElement, {
      paper: 'rgb(255, 255, 255)',
      heading: 'rgb(15, 23, 42)',
      paragraph: 'rgb(15, 23, 42)',
    });
    await expectCanvasSurface(canvasElement, 'rgb(255, 255, 255)', 'normal');
  },
};

/** A pair of sites edited from one editor origin, told apart by their configured site URL. */
const SITES = {
  a: { url: 'https://site-a.example/', css: SCHEME_SITE },
  b: { url: 'https://site-b.example/', css: 'p{color:rgb(51, 65, 85)}' },
};

/** The surface each newly mounted canvas region first rendered with, before the page in it has loaded. */
let firstSurface: string | null | undefined;
let showSite: ((site: keyof typeof SITES) => void) | undefined;

function configureSite(site: keyof typeof SITES): void {
  configureUI({ ...getUIConfig(), siteBaseUrl: SITES[site].url });
  setSiteStyles([SITES[site].css]);
}

/** The page editor, remounted for whichever site `showSite` opens, as an editor opening another site does. */
function TwoSitesEditor() {
  const [site, setSite] = useState<keyof typeof SITES>('a');
  showSite = setSite;
  return <ThemedPageEditor key={site} />;
}

/** Opens `site` and waits until its page has drawn the canvas surface `background`. */
async function openSite(canvasElement: HTMLElement, site: keyof typeof SITES, background: string, scheme: string) {
  configureSite(site);
  firstSurface = undefined;
  showSite?.(site);
  await expectCanvasSurface(canvasElement, background, scheme);
}

/**
 * One editor origin serving a pair of sites on a dark canvas: each opening starts on the surface that site's page was last
 * drawn on, not on the other site's, so a light-only site does not flash dark after a dark one, and a dark site
 * reopened does not flash light.
 */
export const CanvasSurfaceIsRememberedPerSite: Story = {
  name: 'the canvas surface a page was last drawn on is remembered per site',
  beforeEach: () => {
    const previous = getUIConfig();
    const restore = adminWithCanvas('dark', 'dark')();
    configureSite('a');
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (!(node instanceof Element)) continue;
          const region = node.matches('[data-canvas-surface]') ? node : node.querySelector('[data-canvas-surface]');
          if (firstSurface === undefined && region) firstSurface = region.getAttribute('data-canvas-surface');
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      restore();
      setSiteStyles([]);
      configureUI(previous);
    };
  },
  render: () => <TwoSitesEditor />,
  play: async ({ canvasElement }) => {
    await expectCanvasSurface(canvasElement, 'rgb(24, 24, 24)', 'dark');
    await openSite(canvasElement, 'b', 'rgb(255, 255, 255)', 'normal');
    await expect(firstSurface).toBe('light');
    await openSite(canvasElement, 'a', 'rgb(24, 24, 24)', 'dark');
    await expect(firstSurface).toBe('dark');
  },
};

/** What the embedded editor's callbacks were asked to do, for the play functions. */
interface EmbeddedCalls {
  getPuck?: () => PuckApi;
  settings: number;
  locales: string[];
  discarded: PageRef[];
  saves: number;
}

const embedded: EmbeddedCalls = { settings: 0, locales: [], discarded: [], saves: 0 };
const previewRequests: string[] = [];

/** Hands Puck's API to the play functions from a root field, which mounts whether or not the right panel shows. */
function EmbeddedGetPuckField() {
  const getPuck = useGetPuck();
  useEffect(() => {
    embedded.getPuck = getPuck;
  }, [getPuck]);
  return <></>;
}

const EMBEDDED_CONFIG: ComponentProps<typeof PageEditor>['config'] = {
  root: { fields: { api: { type: 'custom', render: EmbeddedGetPuckField } } },
  components: {
    Note: { fields: {}, render: () => <p data-testid="block-note">Note</p> },
    Banner: {
      fields: {
        align: {
          type: 'radio',
          options: [
            { label: 'Left', value: 'left' },
            { label: 'Center', value: 'center' },
          ],
        },
      },
      defaultProps: { align: 'left' },
      render: ({ align }) => <p data-banner-align={align}>Banner</p>,
    },
  },
};

/** The page editor in an embedding shell's frame; Exit goes back to the Pages list, as the editor's wrapper does. */
function EmbeddedEditorRoute({ live, entry = BLOG_ENTRY }: { live?: FrameLiveDoc; entry?: LocalizedEntry }) {
  const navigate = useNavigate();
  return (
    <PageEditor
      entry={entry}
      config={EMBEDDED_CONFIG}
      availableLocales={['en', 'de']}
      onSave={async () => {
        embedded.saves += 1;
        return { success: true };
      }}
      onPublish={() => {}}
      onBack={() => navigate('/pages')}
      onOpenMetadata={() => {
        embedded.settings += 1;
      }}
      onLocaleChange={(locale) => embedded.locales.push(locale)}
      live={live}
    />
  );
}

/** The embedded editor, under a query client for the draft tools' notices. */
function EmbeddedPageEditor({ live, entry }: { live?: FrameLiveDoc; entry?: LocalizedEntry }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const [router] = useState(() =>
    createMemoryRouter([
      { path: '/', element: <EmbeddedEditorRoute live={live} entry={entry} /> },
      { path: '/pages', element: <p>Pages list</p> },
    ]),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <div style={{ height: '800px' }}>
        <RouterProvider router={router} />
      </div>
    </QueryClientProvider>
  );
}

/** The live embedded editor's in-memory parent and the replica it opened, for teammate edits in the play functions. */
let embeddedParent: { fake: FakeDocChannel; live: FrameLiveDoc } | undefined;

/** The embedded editor on a live replica, opened through an in-memory parent. */
function EmbeddedLivePageEditor({ entry = BLOG_ENTRY }: { entry?: LocalizedEntry }) {
  const [live, setLive] = useState<FrameLiveDoc>();
  useEffect(() => {
    const fake = createFakeDocChannel({ puckData: entry.localized.content.puckData });
    configureUI({ ...getUIConfig(), docChannel: fake.channel });
    void fake.channel.open({ kind: 'puck', id: entry.id, locale: 'en' }).then((opened) => {
      embeddedParent = { fake, live: opened };
      setLive(opened);
    });
  }, [entry]);
  return live ? <EmbeddedPageEditor live={live} entry={loaded(entry)} /> : null;
}

/** The stored `entry` as the page editor's wrapper hands it over: default props merged in (and nothing to resolve). */
function loaded(entry: LocalizedEntry): LocalizedEntry {
  const puckData = mergeDefaultProps(entry.localized.content.puckData, EMBEDDED_CONFIG);
  return { ...entry, localized: { ...entry.localized, content: { puckData } } };
}

/** The block ids the live page's parent doc holds now, in order. */
function parentBlockIds(): string[] {
  if (!embeddedParent) throw new Error('the live editor has not opened its doc');
  const data: Data = serializeDoc(embeddedParent.fake.parent(embeddedParent.live.docKey)).puckData;
  return data.content.map((block) => String(block.props.id));
}

/** A teammate adds a Note at the end of the live page; it reaches the editor through the parent. */
function teammateAddsANote(id: string) {
  if (!embeddedParent) throw new Error('the live editor has not opened its doc');
  embeddedParent.fake.parentEdit(embeddedParent.live.docKey, (doc) => {
    const data: Data = serializeDoc(doc).puckData;
    applyContentDiff(doc, { puckData: { ...data, content: [...data.content, { type: 'Note', props: { id } }] } }, null);
  });
}

const EMBEDDED_DRAFT_TOOLS: DraftToolsHost = {
  listConflicts: async () => [],
  resolveConflict: async () => ({ ok: true }),
  discardPage: async (page) => {
    embedded.discarded.push(page);
    return { ok: true };
  },
  listVersions: async () => [],
  restoreVersion: async () => ({ ok: true, kept: [] }),
  listPageNotes: async () => [],
};

/** Installs `embeddedChrome` (and `extra`) for one story and puts the previous UI config back after it. */
function embeddedChrome(extra: Partial<UIConfig> = {}): () => () => void {
  return () => {
    const previous = getUIConfig();
    embedded.getPuck = undefined;
    embedded.settings = 0;
    embedded.locales = [];
    embedded.discarded = [];
    embedded.saves = 0;
    embeddedParent = undefined;
    previewRequests.length = 0;
    configureUI({ ...previous, embeddedChrome: true, ...extra });
    return () => configureUI(previous);
  };
}

async function embeddedPuck(): Promise<PuckApi> {
  const getPuck = await waitFor(
    () => {
      if (!embedded.getPuck) throw new Error('the root field has not handed over the Puck API yet');
      return embedded.getPuck;
    },
    { timeout: 10_000 },
  );
  return getPuck();
}

/**
 * Embedded, the shell's toolbar holds the header: Puck renders none, and its Publish and canvas theme toggle go. Save
 * is the toolbar's too, so nothing sits above the canvas; the shell reads the header it shows.
 */
export const EmbeddedChromeHidesThePuckHeader: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedPageEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await embeddedPuck();
    await expect(canvas.queryByRole('button', { name: 'Publish' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: /^Canvas theme/ })).toBeNull();
    await expect(canvas.queryByTestId('preview-button')).toBeNull();
    await expect(canvasElement.querySelector('header, [class*="PuckHeader"]')).toBeNull();
    // No header, so no room kept above the rail for its sidebar toggles: Blocks sits right at the top of the editor.
    const navList = canvasElement.querySelector<HTMLElement>('[class*="PuckLayout-nav"] [class*="Nav-list"]');
    const surface = canvasElement.querySelector('[data-canvas-surface]');
    if (!navList || !surface) throw new Error('Puck rendered no plugin rail');
    await expect(getComputedStyle(navList).paddingTop).not.toBe('56px');
    // Blocks is the rail's first item; its label sits under its icon.
    const blocks = within(navList).getByText('Blocks').closest('li') ?? navList;
    await expect(blocks.getBoundingClientRect().top - surface.getBoundingClientRect().top).toBeLessThan(24);
    await expect(openEditorChrome()).toEqual({
      page: { title: 'A post', path: '/blog/a', back: 'Back to pages', settings: true },
      save: { state: 'idle', dirty: false },
      preview: { pending: false },
      locale: { current: 'en', available: ['en', 'de'] },
      peers: [],
      drafts: false,
    });
  },
};

/**
 * Embedded, Save is the shell's toolbar's: a page saved with Save has no Save of its own in the frame, and the
 * toolbar's request still saves it.
 */
export const EmbeddedPageHasNoSaveRow: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedPageEditor />,
  play: async ({ canvasElement }) => {
    const puck = await embeddedPuck();
    await expect(within(canvasElement).queryByRole('button', { name: 'Save' })).toBeNull();
    puck.dispatch({ type: 'insert', componentType: 'Note', destinationZone: PUCK_ROOT_DROP_ZONE, destinationIndex: 0 });
    await waitFor(() => expect(openEditorChrome().save).toEqual({ state: 'idle', dirty: true }));
    await expect(within(canvasElement).queryByRole('button', { name: 'Save' })).toBeNull();
    requestEditorChrome({ action: 'save' });
    await waitFor(() => expect(embedded.saves).toBe(1));
  },
};

/** A live page is saved as it is edited: embedded, it has no Save and no row for one. */
export const EmbeddedLivePageHasNoSaveRow: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedLivePageEditor />,
  play: async ({ canvasElement }) => {
    await embeddedPuck();
    await expect(within(canvasElement).queryByRole('button', { name: 'Save' })).toBeNull();
    await expect(openEditorChrome()).toMatchObject({ page: { title: 'A post' }, save: null });
  },
};

/** The canvas controls' Undo and Redo, once they are there, and Puck's Mobile device button beside them. */
async function canvasUndoRedo(canvasElement: HTMLElement) {
  const controls = await waitFor(
    () => {
      const found = canvasElement.querySelector<HTMLElement>('[class*="_ViewportControls-actionsInner_"]');
      if (!found) throw new Error('Puck has not drawn its canvas controls yet');
      return found;
    },
    { timeout: 10_000 },
  );
  const undo = await within(controls).findByRole('button', { name: 'Undo' });
  const redo = within(controls).getByRole('button', { name: 'Redo' });
  const mobile = controls.querySelector('button[title*="Mobile"]');
  if (!mobile) throw new Error("Puck's canvas controls have no Mobile button");
  return { undo, redo, mobile };
}

/** Where Puck's own history stands, once it has recorded the latest change. */
const historyStep = () => embedded.getPuck?.().history.index ?? -1;

/** Undo and Redo sit before the device buttons; on a fresh page neither has anything to do. */
async function expectFreshUndoRedo(canvasElement: HTMLElement) {
  const { undo, redo, mobile } = await canvasUndoRedo(canvasElement);
  await expect(undo.getBoundingClientRect().right).toBeLessThanOrEqual(mobile.getBoundingClientRect().left);
  await expect(redo.getBoundingClientRect().right).toBeLessThanOrEqual(mobile.getBoundingClientRect().left);
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  return { undo, redo };
}

/** On a live page the canvas's Undo takes back only this user's edit, never a teammate's; Redo brings it back. */
export const EmbeddedPuckUndoRedoUndoesOnlyMyEdit: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedLivePageEditor />,
  play: async ({ canvasElement }) => {
    const puck = await embeddedPuck();
    const { undo, redo } = await expectFreshUndoRedo(canvasElement);
    puck.dispatch({ type: 'insert', componentType: 'Note', destinationZone: PUCK_ROOT_DROP_ZONE, destinationIndex: 0 });
    await waitFor(() => expect(parentBlockIds()).toHaveLength(1));
    const [mine] = parentBlockIds();
    teammateAddsANote('Note-teammate');
    await waitFor(() => expect(embedded.getPuck?.().getItemById('Note-teammate')).toBeDefined());
    await waitFor(() => expect(undo).toBeEnabled());
    await expect(redo).toBeDisabled();

    await userEvent.click(undo);
    await waitFor(() => expect(parentBlockIds()).toEqual(['Note-teammate']));
    await waitFor(() => expect(embedded.getPuck?.().appState.data.content).toHaveLength(1));
    await waitFor(() => expect(undo).toBeDisabled());
    await expect(redo).toBeEnabled();

    await userEvent.click(redo);
    await waitFor(() => expect(parentBlockIds()).toEqual([mine, 'Note-teammate']));
    await waitFor(() => expect(embedded.getPuck?.().appState.data.content).toHaveLength(2));
    await waitFor(() => expect(redo).toBeDisabled());
    await expect(undo).toBeEnabled();
  },
};

/**
 * Undo and Redo come first by keyboard as they do on screen: Tab goes Undo, Redo, then Puck's first device button.
 * Greyed out they take no stop, as in the formatting row and Puck's own selected device button.
 */
export const EmbeddedPuckUndoRedoComeFirstByKeyboard: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedPageEditor />,
  play: async ({ canvasElement }) => {
    const puck = await embeddedPuck();
    const { undo, redo } = await expectFreshUndoRedo(canvasElement);
    const controls = undo.closest('[class*="_ViewportControls-actionsInner_"]');
    if (!controls) throw new Error('Undo is not in the canvas controls');
    const [firstDevice] = [...controls.querySelectorAll('button')]
      .filter((button) => button !== undo && button !== redo)
      .toSorted((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    if (!firstDevice) throw new Error("Puck's canvas controls have no device buttons");
    firstDevice.focus();
    await expect(document.activeElement).toBe(firstDevice);
    await userEvent.tab({ shift: true });
    await expect([undo, redo]).not.toContain(document.activeElement);

    // Two inserts, one undone: both have a step to take. Puck records a step 300 ms after it, so each is waited for.
    const insertNote = (destinationIndex: number) =>
      puck.dispatch({ type: 'insert', componentType: 'Note', destinationZone: PUCK_ROOT_DROP_ZONE, destinationIndex });
    insertNote(0);
    await waitFor(() => expect(undo).toBeEnabled());
    const firstStep = historyStep();
    insertNote(1);
    await waitFor(() => expect(historyStep()).toBe(firstStep + 1));
    await userEvent.click(undo);
    await waitFor(() => expect(redo).toBeEnabled());
    await expect(undo).toBeEnabled();
    undo.focus();
    await userEvent.tab();
    await expect(document.activeElement).toBe(redo);
    await userEvent.tab();
    await expect(document.activeElement).toBe(firstDevice);
  },
};

/** Enter on the last step greys its button out: the keyboard's place moves to the other one, which has a step. */
function keepsTheKeyboardsPlace(Editor: () => ReactNode): Story {
  return {
    beforeEach: embeddedChrome(),
    render: () => <Editor />,
    play: async ({ canvasElement }) => {
      const puck = await embeddedPuck();
      const { undo, redo } = await expectFreshUndoRedo(canvasElement);
      puck.dispatch({
        type: 'insert',
        componentType: 'Note',
        destinationZone: PUCK_ROOT_DROP_ZONE,
        destinationIndex: 0,
      });
      await waitFor(() => expect(undo).toBeEnabled());

      undo.focus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(embedded.getPuck?.().appState.data.content).toHaveLength(0));
      await waitFor(() => expect(document.activeElement).toBe(redo));
      await expect(undo).toBeDisabled();

      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(embedded.getPuck?.().appState.data.content).toHaveLength(1));
      await waitFor(() => expect(document.activeElement).toBe(undo));
      await expect(redo).toBeDisabled();
    },
  };
}

export const EmbeddedPuckUndoRedoKeepTheKeyboardsPlace = keepsTheKeyboardsPlace(() => <EmbeddedPageEditor />);
export const EmbeddedLivePuckUndoRedoKeepTheKeyboardsPlace = keepsTheKeyboardsPlace(() => <EmbeddedLivePageEditor />);

/** A page whose Banner was stored without `align`, as the page creator writes blocks: its default, Left, shows. */
const BANNER_PAGE: LocalizedEntry = {
  ...BLOG_ENTRY,
  localized: {
    ...BLOG_ENTRY.localized,
    content: { puckData: { root: { props: {} }, content: [{ type: 'Banner', props: { id: 'Banner-1' } }] } },
  },
};

/** The live page's stored Banner `align`, as the parent doc holds it now. */
function storedBannerAlign(): string | undefined {
  if (!embeddedParent) throw new Error('the live editor has not opened its doc');
  const align = serializeDoc(embeddedParent.fake.parent(embeddedParent.live.docKey)).puckData.content[0]?.props.align;
  return typeof align === 'string' ? align : undefined;
}

/**
 * Undo and Redo of a field change on the selected block show each step in the canvas and in the field. Live, the
 * block stays selected and the stored value follows each step too (`stored`): Undo of the first set takes the key out
 * again. Saved, Puck's history steps its whole state, the selection with it: Undo to before the change unselects the
 * block (its panel closes), so it is selected again to read the field.
 */
function undoRedoShowsAFieldChange(Editor: () => ReactNode, stored?: () => string | undefined): Story {
  return {
    beforeEach: embeddedChrome(),
    render: () => <Editor />,
    play: async ({ canvasElement }) => {
      const puck = await embeddedPuck();
      const { undo, redo } = await expectFreshUndoRedo(canvasElement);
      const select = () =>
        puck.dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: PUCK_ROOT_DROP_ZONE } } });
      select();
      const option = (label: string) => within(canvasElement).findByRole('radio', { name: label });
      const banner = () =>
        canvasElement
          .querySelector<HTMLIFrameElement>('iframe#preview-frame')
          ?.contentDocument?.querySelector('[data-banner-align]');
      const shows = async (label: 'Left' | 'Center') => {
        await waitFor(() => expect(banner()).toHaveAttribute('data-banner-align', label.toLowerCase()));
        await waitFor(async () => expect(await option(label)).toBeChecked());
        if (stored) await waitFor(() => expect(stored()).toBe(label === 'Left' ? undefined : 'center'));
      };
      await shows('Left');
      await userEvent.click(await option('Center'));
      await shows('Center');
      const step = async (button: HTMLElement, label: 'Left' | 'Center') => {
        await waitFor(() => expect(button).toBeEnabled());
        await userEvent.click(button);
        if (!stored) select();
        await shows(label);
      };
      await step(undo, 'Left');
      await step(redo, 'Center');
      await step(undo, 'Left');
    },
  };
}

export const EmbeddedPuckUndoRedoShowAFieldChange = undoRedoShowsAFieldChange(() => (
  <EmbeddedPageEditor entry={loaded(BANNER_PAGE)} />
));
export const EmbeddedLivePuckUndoRedoShowAFieldChange = undoRedoShowsAFieldChange(
  () => <EmbeddedLivePageEditor entry={BANNER_PAGE} />,
  storedBannerAlign,
);

/** On a page saved with Save the canvas's Undo and Redo step through Puck's own history. */
export const EmbeddedPuckUndoRedoUsesHistoryWhenSaved: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedPageEditor />,
  play: async ({ canvasElement }) => {
    const puck = await embeddedPuck();
    const { undo, redo } = await expectFreshUndoRedo(canvasElement);
    puck.dispatch({ type: 'insert', componentType: 'Note', destinationZone: PUCK_ROOT_DROP_ZONE, destinationIndex: 0 });
    await waitFor(() => expect(undo).toBeEnabled());
    await expect(redo).toBeDisabled();

    await userEvent.click(undo);
    await waitFor(() => expect(embedded.getPuck?.().appState.data.content).toHaveLength(0));
    await waitFor(() => expect(undo).toBeDisabled());
    await expect(redo).toBeEnabled();

    await userEvent.click(redo);
    await waitFor(() => expect(embedded.getPuck?.().appState.data.content).toHaveLength(1));
    await waitFor(() => expect(redo).toBeDisabled());
    await expect(undo).toBeEnabled();
  },
};

/** Embedded, Puck's right panel shows only while a block is selected, so the canvas gets the width otherwise. */
export const RightPanelOnlyWhileSelected: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedPageEditor />,
  play: async ({ canvasElement }) => {
    const puck = await embeddedPuck();
    const panelShown = () => canvasElement.querySelector('[class*="PuckLayout--rightSideBarVisible"]') !== null;
    puck.dispatch({ type: 'insert', componentType: 'Note', destinationZone: PUCK_ROOT_DROP_ZONE, destinationIndex: 0 });
    puck.dispatch({ type: 'setUi', ui: { itemSelector: null } });
    await waitFor(() => expect(panelShown()).toBe(false));
    puck.dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: PUCK_ROOT_DROP_ZONE } } });
    await waitFor(() => expect(panelShown()).toBe(true));
    // No header toggle floats over the right panel, so its title keeps no room for one.
    const title = canvasElement.querySelector<HTMLElement>('[class*="Sidebar--right"] [class*="SidebarSection-title"]');
    if (!title) throw new Error('the right panel has no section title');
    await expect(getComputedStyle(title).paddingRight).not.toBe('64px');
    puck.dispatch({ type: 'setUi', ui: { itemSelector: null } });
    await waitFor(() => expect(panelShown()).toBe(false));
  },
};

/** Exit from the shell's toolbar leaves through the same unsaved-changes question as the header's Exit did. */
export const ToolbarExitAsksAboutUnsavedChanges: Story = {
  beforeEach: embeddedChrome(),
  render: () => <EmbeddedPageEditor />,
  play: async ({ canvasElement }) => {
    const puck = await embeddedPuck();
    puck.dispatch({ type: 'insert', componentType: 'Note', destinationZone: PUCK_ROOT_DROP_ZONE, destinationIndex: 0 });
    await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
    requestEditorChrome({ action: 'exit' });
    await expect(await within(document.body).findByRole('dialog')).toBeVisible();
    await expect(within(canvasElement).queryByText('Pages list')).toBeNull();
  },
};

/**
 * The toolbar's other buttons reach the open editor: Preview asks the parent for a preview, locale and page settings
 * go to their callbacks (a locale the page lacks goes nowhere), Save saves the page, Discard goes to the draft tools,
 * whose host confirms it, and Recent versions opens its dialog.
 */
export const ToolbarRequestsReachTheEditor: Story = {
  beforeEach: embeddedChrome({
    siteId: 'default',
    draftTools: EMBEDDED_DRAFT_TOOLS,
    previewTab: 'parent',
    openPreview: async (input) => {
      previewRequests.push(input.path);
      return { ok: true };
    },
  }),
  render: () => <EmbeddedPageEditor />,
  play: async () => {
    await embeddedPuck();
    await waitFor(() => expect(openEditorChrome().drafts).toBe(true));
    await expect(openEditorChrome().page).toEqual({
      title: 'A post',
      path: '/blog/a',
      back: 'Back to pages',
      settings: true,
    });
    requestEditorChrome({ action: 'save' });
    await waitFor(() => expect(embedded.saves).toBe(1));
    requestEditorChrome({ action: 'preview' });
    requestEditorChrome({ action: 'locale', locale: 'de' });
    requestEditorChrome({ action: 'locale', locale: 'fr' });
    requestEditorChrome({ action: 'pageSettings' });
    requestEditorChrome({ action: 'discard' });
    await waitFor(() => expect(previewRequests).toEqual(['/blog/a']));
    await expect(embedded.locales).toEqual(['de']);
    await expect(embedded.settings).toBe(1);
    await expect(embedded.discarded).toEqual([{ site: 'default', id: 'blog-post', locale: 'en' }]);
    requestEditorChrome({ action: 'versions' });
    await expect(await within(document.body).findByRole('dialog')).toBeVisible();
  },
};

/**
 * Embedded: Review on a whole-page conflict shows the page's own fields in the right panel, even with nothing
 * selected; deselecting a block afterwards hides them again.
 */
export const PageLevelReviewOpensTheRightPanel: Story = {
  beforeEach: embeddedChrome({
    siteId: 'default',
    draftTools: { ...EMBEDDED_DRAFT_TOOLS, listConflicts: async () => [clash({ anchor: '', valueId: 'v2' })] },
  }),
  render: () => <EmbeddedPageEditor />,
  play: async ({ canvasElement }) => {
    const puck = await embeddedPuck();
    const panelShown = () => canvasElement.querySelector('[class*="PuckLayout--rightSideBarVisible"]') !== null;
    puck.dispatch({ type: 'insert', componentType: 'Note', destinationZone: PUCK_ROOT_DROP_ZONE, destinationIndex: 0 });
    puck.dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: PUCK_ROOT_DROP_ZONE } } });
    await waitFor(() => expect(panelShown()).toBe(true));
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Review' }));
    const links = await within(document.body).findByRole('navigation', { name: 'Fields that need a decision' });
    await userEvent.click(within(links).getByRole('button', { name: /whole page/ }));
    await waitFor(() => expect(embedded.getPuck?.().appState.ui.itemSelector).toBeNull());
    await expect(panelShown()).toBe(true);
    puck.dispatch({ type: 'setUi', ui: { itemSelector: { index: 0, zone: PUCK_ROOT_DROP_ZONE } } });
    await waitFor(() => expect(panelShown()).toBe(true));
    puck.dispatch({ type: 'setUi', ui: { itemSelector: null } });
    await waitFor(() => expect(panelShown()).toBe(false));
  },
};

/** Embedded, there is no canvas theme toggle: the canvas follows the admin theme, whatever was picked before. */
export const EmbeddedCanvasFollowsTheAdminTheme: Story = {
  beforeEach: () => {
    const restoreConfig = embeddedChrome()();
    localStorage.setItem('conloca-theme', 'dark');
    localStorage.setItem('conloca-canvas-theme', 'light');
    return () => {
      restoreConfig();
      localStorage.removeItem('conloca-theme');
      localStorage.removeItem('conloca-canvas-theme');
      document.documentElement.classList.remove('dark');
    };
  },
  render: () => (
    <ThemeProvider>
      <CanvasThemeProvider>
        <EmbeddedPageEditor />
      </CanvasThemeProvider>
    </ThemeProvider>
  ),
  play: async ({ canvasElement }) => {
    await waitFor(
      async () => {
        const html = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
        await expect(html?.documentElement.classList.contains('dark')).toBe(true);
      },
      { timeout: 10_000 },
    );
  },
};
