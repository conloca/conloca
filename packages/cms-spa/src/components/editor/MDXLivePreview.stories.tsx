import { defineFragmentComponents, evaluateMDXToComponent } from '@conloca/mdx/render';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ReactNode, useEffect, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { ThemeProvider, useTheme } from '../../hooks/useTheme.js';
import { PAGE_PREVIEW_L0_CSS } from '../../sandbox-preview-styles.js';
import { type SiteRender, setSiteRender } from '../../site-render.js';
import { setSiteStyles } from '../../site-styles.js';
import { applyTheme, THEME_STORAGE_KEY } from '../../theme.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { MDXLivePreview } from './MDXLivePreview.js';
import { contrast } from './wcag-contrast.js';

const Callout = ({ children }: { children?: ReactNode }) => <aside className="story-callout">{children}</aside>;

function TypedPreview() {
  const [markdown, setMarkdown] = useState('');
  return (
    <div>
      <textarea aria-label="Source" value={markdown} onChange={(event) => setMarkdown(event.target.value)} />
      <MDXLivePreview markdown={markdown} debounceMs={50} />
    </div>
  );
}

const meta = {
  title: 'Editor/MDXLivePreview',
  component: TypedPreview,
  beforeEach: () => {
    setSiteStyles(['h2 { color: rgb(1, 2, 3) }']);
    setSiteRender({
      evaluate: evaluateMDXToComponent,
      vocabulary: defineFragmentComponents({ components: { Callout } }),
    });
    return () => {
      setSiteStyles([]);
      setSiteRender({});
    };
  },
} satisfies Meta<typeof TypedPreview>;

export default meta;

type Story = StoryObj<typeof meta>;

function previewDocument(canvasElement: HTMLElement): Document | null {
  return canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Fragment preview"]')?.contentDocument ?? null;
}

export const LivePreviewCarriesSiteStyles: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByLabelText('Source'));
    await userEvent.paste('## Hi\n\nBody text\n\n<Callout>hi</Callout>');

    await waitFor(() =>
      expect(previewDocument(canvasElement)?.querySelector('aside.story-callout')?.textContent).toBe('hi'),
    );
    const doc = previewDocument(canvasElement);
    const view = doc?.defaultView;
    if (!doc || !view) throw new Error('the preview frame has no document');
    await expect(doc.querySelector('style[data-conloca-preview-styles]')?.textContent).toContain(PAGE_PREVIEW_L0_CSS);
    const heading = doc.querySelector('h2');
    const paragraph = [...doc.querySelectorAll('p')].find((p) => p.textContent === 'Body text');
    const frame = view.frameElement;
    if (!heading || !paragraph || !frame) throw new Error('the preview has no h2, paragraph or frame');
    await expect(view.getComputedStyle(heading).color).toBe('rgb(1, 2, 3)');
    // Without a site frame our own look applies where the site's CSS is silent: the font, line height and ink.
    const text = view.getComputedStyle(paragraph);
    await expect(text.fontFamily).toContain('ui-sans-serif');
    await expect([text.fontSize, text.lineHeight, text.color]).toEqual(['16px', '27.2px', 'rgb(24, 24, 24)']);
    const source = canvas.getByLabelText('Source').parentElement;
    await expect(frame.getBoundingClientRect().left - (source?.getBoundingClientRect().left ?? 0)).toBe(24);
    await expect(canvasElement.querySelector('iframe.conloca-content-sandbox')).toBeNull();

    await userEvent.clear(canvas.getByLabelText('Source'));
    await userEvent.paste("import X from 'x'\n\n# Hi");
    await expect(await canvas.findByText('Preview unavailable')).toBeTruthy();
  },
};

const SITE_FONT = 'font-family: Georgia, serif; font-size: 19px; line-height: 1.5; letter-spacing: 0.2px;';
const SITE_TEXT = `${SITE_FONT} color: rgb(31, 58, 95);`;
/** Silent on every other element, which then has the browser's own look on the published page. */
const SITE_BLOCKS = 'h2 { margin: 20px 0; font-size: 30px; line-height: 1.1; }';
/** A column in a shell that fills the window. */
const SITE_SHELL = 'body { margin: 0; } .site-shell { min-height: 100vh; max-width: 480px; margin: 0 auto; }';

const SiteShell = ({ children }: { children: ReactNode }) => <main className="site-shell prose">{children}</main>;

/** What a reader sees of the text: each element's type, ink, spacing and column. */
function readText(doc: Document | null | undefined): string[] {
  return ['h2', 'h3', 'p', 'a', 'code', 'ul', 'li'].map((tag) => {
    const element = doc?.querySelector(`.conloca-prose ${tag}`);
    const style = element && doc?.defaultView?.getComputedStyle(element);
    if (!style) throw new Error(`no ${tag}`);
    const { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, color, margin, padding, width } = style;
    const type = [fontFamily, fontSize, fontWeight, lineHeight, letterSpacing, color, style.textDecoration];
    return [tag, ...type, margin, padding, width].join(' | ');
  });
}

const WHITE = 'rgb(255, 255, 255)';

/** The colour around the preview's frame, once the frame's own page shows that colour or lets it through. */
function readPaper(doc: Document | null): string {
  const pane = doc?.defaultView?.frameElement?.parentElement;
  if (!doc?.defaultView || !pane) throw new Error('the preview has no frame');
  const paper = getComputedStyle(pane).backgroundColor;
  const inside = doc.defaultView.getComputedStyle(doc.body).backgroundColor;
  if (inside !== paper && inside !== 'rgba(0, 0, 0, 0)') throw new Error(`${inside} in a pane of ${paper}`);
  return paper;
}

const SAMPLE = '## Title\n\nText with a [link](/x) and `code`\n\n- Item\n\n### Smaller title';

/** One framed routing entry, for a site render that has a frame named `page`. */
function installFramedEntry(): () => void {
  const previous = getUIConfig();
  configureUI({
    ...previous,
    dataBindings: {
      siteName: 'default',
      locale: 'en',
      routes: {},
      entries: [{ name: 'pages', collection: 'pages', frame: 'page' }],
    },
  });
  return () => configureUI(previous);
}

/**
 * The preview in the `editor` theme and the page the site publishes, both under `css`: the text has to look the same
 * in the two, on the page's `paper`.
 */
function publishedPageStory(css: string, paper = WHITE, editor: 'light' | 'dark' = 'light'): Story {
  const html = `<!doctype html><style>${css}</style><main class="site-shell prose"><div class="mdx-content conloca-prose">
<h2>Title</h2><p>Text with a <a href="/x">link</a> and <code>code</code></p><ul><li>Item</li></ul>
<h3>Smaller title</h3></div></main>`;
  return {
    render: () => (
      <div style={{ width: 700 }}>
        <MDXLivePreview markdown={SAMPLE} debounceMs={0} />
        <iframe title="Published page" srcDoc={html} style={{ width: 700, height: 400 }} />
      </div>
    ),
    beforeEach: () => {
      setSiteStyles([css]);
      setSiteRender({ evaluate: evaluateMDXToComponent, frames: { page: SiteShell } });
      applyTheme(editor);
      const restore = installFramedEntry();
      return () => {
        restore();
        applyTheme('light');
      };
    },
    play: async ({ canvasElement }) => {
      const page = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Published page"]');
      await waitFor(() => expect(readText(previewDocument(canvasElement))).toEqual(readText(page?.contentDocument)));

      await waitFor(() => expect(readPaper(previewDocument(canvasElement))).toBe(paper));
      const paragraph = previewDocument(canvasElement)?.querySelector('p');
      if (!paragraph) throw new Error('the preview has no paragraph');
      await expect(contrast(getComputedStyle(paragraph).color, paper)).toBeGreaterThanOrEqual(4.5);

      // The shell fills the frame and the frame follows its content; neither may push the other.
      const frame = previewDocument(canvasElement)?.defaultView?.frameElement;
      await new Promise((resolve) => setTimeout(resolve, 100));
      const settled = frame?.clientHeight;
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect(frame?.clientHeight).toBe(settled);
    },
  };
}

export const SiteTextOnBody: Story = publishedPageStory(`${SITE_SHELL} body { ${SITE_TEXT} } ${SITE_BLOCKS}`);

export const SiteTextOnConlocaProse: Story = publishedPageStory(
  `${SITE_SHELL} .conloca-prose { ${SITE_TEXT} } ${SITE_BLOCKS}`,
);

export const SiteTextInACascadeLayer: Story = publishedPageStory(
  `${SITE_SHELL} @layer site { body { ${SITE_TEXT} } ${SITE_BLOCKS} }`,
);

const DARK_PAGE = `${SITE_FONT} background: rgb(10, 10, 10); color: rgb(237, 237, 237);`;
const DARK_SITE = `${SITE_SHELL} body { ${DARK_PAGE} transition: background-color 1s; } ${SITE_BLOCKS}`;

export const DarkSiteInTheLightEditor: Story = publishedPageStory(DARK_SITE, 'rgb(10, 10, 10)');
export const DarkSiteInTheDarkEditor: Story = publishedPageStory(DARK_SITE, 'rgb(10, 10, 10)', 'dark');
export const DarkSiteInACascadeLayer: Story = publishedPageStory(
  `${SITE_SHELL} @layer site { html { ${DARK_PAGE} } ${SITE_BLOCKS} }`,
  'rgb(10, 10, 10)',
);

/** The browser's own dark page: the site names the scheme and neither colour. */
const DARK_SCHEME_SITE = `${SITE_SHELL} @layer site { :root { color-scheme: dark; ${SITE_FONT} } ${SITE_BLOCKS} }`;
export const DarkSchemeInTheLightEditor: Story = publishedPageStory(DARK_SCHEME_SITE, 'rgb(18, 18, 18)');
export const DarkSchemeInTheDarkEditor: Story = publishedPageStory(DARK_SCHEME_SITE, 'rgb(18, 18, 18)', 'dark');
export const LightSiteInTheDarkEditor: Story = publishedPageStory(
  `${SITE_SHELL} :root { color-scheme: light dark; } body { ${SITE_TEXT} } ${SITE_BLOCKS}`,
  WHITE,
  'dark',
);

/** The shape Tailwind and its typography plugin compile to: a reset and the prose class, each in a layer. */
const PROSE_SITE = `@layer base, utilities;
@layer base {
  * { margin: 0; padding: 0; }
  html { line-height: 1.5; font-family: Georgia, serif; }
  h2 { font-size: inherit; font-weight: inherit; }
  a { color: inherit; }
}
@layer utilities {
  .prose { font-size: 1rem; line-height: 1.75; color: rgb(55, 65, 81); }
  .prose :where(p) { margin-block: 1.25em; }
  .prose :where(h2) { margin-block: 2em 1em; font-size: 1.5em; font-weight: 700; line-height: 1.33; }
  .prose :where(ul) { padding-inline-start: 1.625em; }
}
${SITE_SHELL}`;

export const SiteTextFromTheProseClass: Story = publishedPageStory(PROSE_SITE);

/** A preview that keeps our own headings, links and spacing, with the text in `font`. */
function ownLookStory(frames: SiteRender['frames'], css: string, font: string): Story {
  return {
    render: () => <MDXLivePreview markdown={SAMPLE} debounceMs={0} />,
    beforeEach: () => {
      setSiteStyles([css]);
      setSiteRender({ evaluate: evaluateMDXToComponent, frames });
      return installFramedEntry();
    },
    play: async ({ canvasElement }) => {
      await waitFor(() => expect(previewDocument(canvasElement)?.querySelector('li')?.textContent).toBe('Item'));
      const doc = previewDocument(canvasElement);
      const read = (tag: string) => {
        const element = doc?.querySelector(tag);
        if (!element) throw new Error(`no ${tag}`);
        return getComputedStyle(element);
      };
      const heading = read('h2');
      await expect([heading.fontSize, heading.fontWeight, heading.margin]).toEqual(['28px', '700', '21px 0px']);
      await expect(read('p').margin).toBe('12px 0px');
      await expect([read('ul').margin, read('ul').paddingLeft]).toEqual(['12px 0px', '24px']);
      await expect(read('a').color).toBe('rgb(11, 87, 208)');
      await expect(read('p').fontFamily).toContain(font);
    },
  };
}

// Without the site's wrapper its reset would leave one flat block of text.
export const LayeredResetWithoutAFrame: Story = ownLookStory({}, PROSE_SITE, 'Georgia, serif');
export const LayeredResetWithAFrameThatThrows: Story = ownLookStory(
  {
    page: () => {
      throw new Error('the site frame failed');
    },
  },
  PROSE_SITE,
  'Georgia, serif',
);
export const FramedSiteWithoutCss: Story = ownLookStory({ page: SiteShell }, '', 'ui-sans-serif');

export const SiteColumnOnBody: Story = publishedPageStory(`body { ${SITE_TEXT} max-width: 480px; } ${SITE_BLOCKS}`);

/** In the 420px track of a grid, light on a dark band of its own; the type comes from `html`, `body` and the window. */
const BAND_CSS = `body { margin: 0; } .site { font-size: 18px; } .ink { ${SITE_TEXT} } ${SITE_BLOCKS}
.shell { display: grid; grid-template-columns: 1fr 420px 1fr; min-height: 100vh; padding: 0 40px; }
.band { grid-column: 2; background: rgb(20, 24, 40); color: rgb(240, 240, 250); }
[data-theme="dark"] .band { background: rgb(60, 10, 30); color: rgb(255, 230, 200); }
.band > details > div > * { margin: 7px 0; }
@media (min-width: 600px) { .shell .band h2 { font-size: 40px; } }`;
const BAND_PAGE = `<!doctype html><html class="site"><head><style>${BAND_CSS}</style></head><body class="ink">
<main class="shell"><section class="band" onclick="void 0"><details><summary>More</summary>
<div class="mdx-content conloca-prose" data-conloca-content-root data-conloca-fragment="vx-post">
<h2>Title</h2><p>Text with a <a href="/x">link</a> and <code>code</code></p><ul><li>Item</li></ul>
<h3>Smaller title</h3></div></details></section></main></body></html>`;

function OpenedFromAPage({ markdown = SAMPLE, named = false }: { markdown?: string; named?: boolean }) {
  const [pathname, setPathname] = useState<string>();
  const { setTheme } = useTheme();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([BAND_PAGE], { type: 'text/html' }));
    setPathname(url);
    return () => URL.revokeObjectURL(url);
  }, []);
  return (
    <div style={{ overflow: 'hidden' }}>
      <button type="button" onClick={() => setTheme('dark')}>
        Use dark theme
      </button>
      <div data-testid="pane" style={{ width: 500 }}>
        {pathname && (
          <MDXLivePreview
            markdown={markdown}
            debounceMs={0}
            page={named ? null : { pathname, collection: 'pages' }}
            fragmentId={named ? undefined : 'vx-post'}
            namedPath={named ? pathname : undefined}
          />
        )}
      </div>
      <iframe
        title="Published page"
        srcDoc={BAND_PAGE.replace('<details>', '<details open>')}
        style={{ width: '100vw', height: 400 }}
      />
    </div>
  );
}

function fullHeightStory(fromPage: boolean): Story {
  const markdown = '<Callout>Full height</Callout>\n\nEnd of fragment';
  return {
    beforeEach: () => {
      setSiteRender({
        evaluate: evaluateMDXToComponent,
        vocabulary: defineFragmentComponents({
          components: {
            Callout: () => (
              <aside style={{ minHeight: '100vh' }}>
                <button type="button">Full height</button>
              </aside>
            ),
          },
        }),
      });
    },
    render: () => (
      <ThemeProvider>
        {fromPage ? <OpenedFromAPage markdown={markdown} /> : <MDXLivePreview markdown={markdown} />}
      </ThemeProvider>
    ),
    play: async ({ canvasElement }) => {
      // Only the browser test runner provides native key presses, not the Storybook UI.
      const { userEvent: real } = await import('vitest/browser');
      const { start, end, frame } = await waitFor(() => {
        const doc = previewDocument(canvasElement);
        const button = doc?.querySelector('button');
        const paragraph = doc?.querySelector('p');
        const iframe = doc?.defaultView?.frameElement;
        if (!button || !paragraph || !iframe?.clientHeight) throw new Error('Missing preview content');
        return { start: button, end: paragraph, frame: iframe };
      });
      const pane = fromPage ? within(canvasElement).getByTestId('pane') : canvasElement;
      const body = end.ownerDocument.body;
      await waitFor(() => expect(getComputedStyle(body).overflowY).toMatch(/^(auto|scroll)$/));
      await waitFor(() => expect(body.getBoundingClientRect().width).toBeLessThanOrEqual(pane.clientWidth));
      await expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
      const height = frame.clientHeight;
      await expect(height).toBeLessThanOrEqual(window.innerHeight);
      await expect(end.getBoundingClientRect().top).toBeGreaterThanOrEqual(height);
      // A hidden overflow box would still respond to scrollIntoView, but not to a reader pressing End.
      start.focus();
      await real.keyboard('{End}');
      await waitFor(() => expect(end.getBoundingClientRect().bottom).toBeLessThanOrEqual(height + 1));
      await expect(end.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
      await expect(frame.clientHeight).toBe(height);
    },
  };
}

export const FullHeightBlockFromPage: Story = fullHeightStory(true);
export const FullHeightBlockFromList: Story = fullHeightStory(false);

/** As the page shows it, in a pane narrower than the page's breakpoint, and in the editor's theme. */
export const LookOfThePageItWasOpenedFrom: Story = {
  beforeEach: () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    return () => {
      localStorage.removeItem(THEME_STORAGE_KEY);
      applyTheme('light');
    };
  },
  render: () => (
    <ThemeProvider>
      <OpenedFromAPage />
    </ThemeProvider>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Published page"]');
    const expectThePage = async (theme: 'light' | 'dark', paper: string) => {
      await waitFor(() => page?.contentDocument?.documentElement.setAttribute('data-theme', theme));
      await waitFor(() => expect(readText(previewDocument(canvasElement))).toEqual(readText(page?.contentDocument)), {
        timeout: 5000,
      });
      await waitFor(() => expect(readPaper(previewDocument(canvasElement))).toBe(paper));
    };
    await expectThePage('light', 'rgb(20, 24, 40)');

    // A narrower pane narrows the text, not the window its breakpoints are for.
    canvas.getByTestId('pane').style.width = '300px';
    const read = (tag: string) => {
      const doc = previewDocument(canvasElement);
      const element = doc?.querySelector(`#__sandbox_root ${tag}`);
      if (!element) throw new Error(`no ${tag}`);
      return getComputedStyle(element);
    };
    await waitFor(() => expect(read('p').width).toBe('252px'));
    await expect(read('h2').fontSize).toBe('40px');
    canvas.getByTestId('pane').style.width = '500px';

    await userEvent.click(canvas.getByText('Use dark theme'));
    await expectThePage('dark', 'rgb(60, 10, 30)');
  },
};

export const NamedPageLook: Story = {
  ...LookOfThePageItWasOpenedFrom,
  render: () => (
    <ThemeProvider>
      <OpenedFromAPage named />
    </ThemeProvider>
  ),
};

const ArticleFrame = ({ pathname, children }: { pathname: string; children: ReactNode }) => (
  <div className={pathname.startsWith('/blog/') ? 'page-shell' : 'page'}>{children}</div>
);

export const FramedPreview: Story = {
  beforeEach: () => {
    setSiteStyles(['.page-shell h2 { color: rgb(4, 5, 6) }']);
    setSiteRender({ evaluate: evaluateMDXToComponent, frames: { blog: ArticleFrame } });
    // The UI config is module state shared across stories, so put back whatever was installed.
    const previous = getUIConfig();
    configureUI({
      ...previous,
      dataBindings: {
        siteName: 'default',
        locale: 'en',
        routes: {},
        entries: [
          { name: 'pages', collection: 'pages' },
          { name: 'blog', collection: 'blog', frame: 'blog' },
        ],
        fragmentPreviewRoute: '/blog/x',
      },
    });
    return () => configureUI(previous);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByLabelText('Source'));
    await userEvent.paste('## Framed');

    await waitFor(() =>
      expect(
        previewDocument(canvasElement)?.querySelector('.page-shell > [data-conloca-page-root] h2')?.textContent,
      ).toBe('Framed'),
    );
    const doc = previewDocument(canvasElement);
    const heading = doc?.querySelector('h2');
    if (!doc?.defaultView || !heading) throw new Error('the preview has no heading');
    await expect(doc.defaultView.getComputedStyle(heading).color).toBe('rgb(4, 5, 6)');
  },
};
