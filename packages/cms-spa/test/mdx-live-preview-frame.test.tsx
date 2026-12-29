/// <reference lib="dom" />
import { afterAll, afterEach, beforeEach, describe, expect, mock, onTestFinished, spyOn, test } from 'bun:test';
import { defineFragmentComponents, evaluateMDXToComponent } from '@conloca/mdx/render';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import * as inlinePreviewFrame from '../src/components/editor/InlinePreviewFrame.js';
import { type FragmentPage, MDXLivePreview } from '../src/components/editor/MDXLivePreview.js';
import { setSiteRender } from '../src/site-render.js';
import { setDataBindings, setSiteBaseUrl } from '../src/ui-config.js';

const originalInlinePreviewFrame = { ...inlinePreviewFrame };

// Happy DOM loads only the first srcdoc frame of a file, so the frame renders inline here; the Chromium story
// FramedPreview covers the real frame document.
await mock.module('../src/components/editor/InlinePreviewFrame.js', () => ({
  ...originalInlinePreviewFrame,
  InlinePreviewFrame: ({ children }: { children: ReactNode }) => <div data-testid="preview">{children}</div>,
}));

// mock.module is process-wide: put the real frame back for later files.
afterAll(async () => {
  await mock.module('../src/components/editor/InlinePreviewFrame.js', () => originalInlinePreviewFrame);
});

const ENTRIES = [
  { name: 'pages', collection: 'pages' },
  { name: 'blog', collection: 'blog', frame: 'blog' },
];

const BlogFrame = ({ pathname, children }: { pathname: string; children: ReactNode }) => (
  <div className={pathname.startsWith('/blog/') ? 'page-shell' : 'page'} data-pathname={pathname}>
    {children}
  </div>
);
const DocsFrame = ({ children }: { children: ReactNode }) => <div className="docs">{children}</div>;

const Eyebrow = (props: ComponentProps<'h2'>) => <h2 data-eyebrow="" {...props} />;

const Broken = (): never => {
  throw new Error('frame blew up');
};

async function renderPreview(markdown: string) {
  const { findByTestId } = render(<MDXLivePreview markdown={markdown} debounceMs={0} />);
  const preview = await findByTestId('preview');
  await waitFor(() => expect(preview.querySelector('#__sandbox_root h2')).toBeTruthy());
  return preview;
}

const SITE = 'https://site.example';
const FRAGMENT = '<div class="post" data-conloca-content-root data-conloca-fragment="vx-post"></div>';

/** The preview of `vx-post` opened from `page`, whose published page answers with `body`. */
async function renderFromPage(page: FragmentPage, body: string, named = false, root = '#__sandbox_root') {
  setSiteBaseUrl(SITE);
  // Held off-document, so the page is not asked for over the network.
  const frames: HTMLIFrameElement[] = [];
  const append = document.body.appendChild.bind(document.body);
  const held = spyOn(document.body, 'appendChild').mockImplementation((node) => {
    if (!(node instanceof HTMLIFrameElement)) return append(node);
    frames.push(node);
    return document.createElement('div').appendChild(node);
  });
  onTestFinished(() => {
    held.mockRestore();
    setSiteBaseUrl('');
  });
  const { findByTestId, queryByTestId, getByText } = render(
    <MDXLivePreview
      markdown="## Hello"
      debounceMs={0}
      {...(named ? { namedPath: page.pathname } : { page, fragmentId: 'vx-post' })}
    />,
  );
  await waitFor(() => expect(frames).toHaveLength(1));
  // Until the page answers there is no look to show, not another one first.
  expect(queryByTestId('preview')).toBeNull();
  expect(getByText('Loading content')).toBeInTheDocument();
  const answer = document.implementation.createHTMLDocument('page');
  answer.body.innerHTML = body;
  // Happy DOM cannot list the properties of a computed style; nothing here is about their values.
  const style = Object.assign([], { getPropertyValue: () => '' });
  Object.defineProperty(answer, 'defaultView', {
    value: {
      document: answer,
      location: new URL(page.pathname, SITE),
      performance: { getEntriesByType: () => [] },
      getComputedStyle: () => style,
    },
  });
  Object.defineProperty(frames[0], 'contentDocument', { value: answer });
  act(() => {
    frames[0].dispatchEvent(new Event('load'));
  });
  const preview = await findByTestId('preview');
  expect(preview.querySelector(`${root} > h2`)?.textContent).toBe('Hello');
  return preview;
}

describe('the fragment live preview in the editor frame', () => {
  beforeEach(() => {
    Reflect.deleteProperty(window, '__SITE_RENDER_STATE__');
    setSiteRender({ evaluate: evaluateMDXToComponent, frames: { blog: BlogFrame } });
    setDataBindings({
      siteName: 'default',
      locale: 'en',
      routes: {},
      entries: ENTRIES,
      fragmentPreviewRoute: '/blog/x',
    });
  });
  afterEach(() => {
    cleanup();
    setDataBindings(undefined);
    Reflect.deleteProperty(window, '__SITE_RENDER_STATE__');
  });

  test('renders the fragment inside the first framed entry, at the fragment preview route', async () => {
    const doc = await renderPreview('## Hello');
    const root = doc.querySelector('.page-shell > [data-conloca-page-root] > #__sandbox_root');
    expect(root?.querySelector('h2')?.textContent).toBe('Hello');
  });

  test("opened from a page, uses the frame of the page's collection at the page's address", async () => {
    const entries = [{ name: 'docs', collection: 'docs', frame: 'docs' }, ...ENTRIES];
    setDataBindings({ siteName: 'default', locale: 'en', routes: {}, entries, fragmentPreviewRoute: '/blog/x' });
    setSiteRender({ evaluate: evaluateMDXToComponent, frames: { docs: DocsFrame, blog: BlogFrame } });
    // The frame gives what the layout has around the page root, the page what it has inside.
    const body = `<div class="layout"><div data-conloca-page-root><article class="body">${FRAGMENT}</article></div></div>`;
    const doc = await renderFromPage({ pathname: '/blog/fr/post', collection: 'blog' }, body);
    expect(doc.querySelector('.docs, .layout')).toBeNull();
    const frame = doc.querySelector('.page-shell');
    expect(frame?.getAttribute('data-pathname')).toBe('/blog/fr/post');
    expect(frame?.querySelector('[data-conloca-page-root] > article.body > .post > h2')).toBeTruthy();
  });

  test("opened from a page whose route has no frame, borrows no other route's", async () => {
    const body = `<main class="site"><details>${FRAGMENT}</details></main>`;
    const doc = await renderFromPage({ pathname: '/about', collection: 'pages' }, body);
    expect(doc.querySelector('[data-conloca-page-root]')).toBeNull();
    // Closed on the page, it would hide the text here too.
    expect(doc.querySelector('main.site > details[open] > .post > h2')).toBeTruthy();
  });

  test.each([
    [
      '/blog/first',
      `<div data-conloca-page-root="" data-conloca-page-route="blog">${FRAGMENT}</div>`,
      true,
      '#__sandbox_root',
    ],
    [
      '/blog/layout',
      '<main><div data-conloca-page-root="" data-conloca-page-route="blog"><p>Text</p></div></main>',
      true,
      '[data-conloca-page-root]',
    ],
    [
      '/blog/bare',
      '<div data-conloca-page-root="" data-conloca-page-route="blog"><p>Text</p></div>',
      true,
      '[data-conloca-page-root]',
    ],
    ['/docs/', '<main><article class="docs"><p>Text</p></article></main>', false, '#__sandbox_root'],
  ] as const)('a named page uses only its own frame: %s', async (pathname, body, framed, root) => {
    const entries = [{ name: 'guides', collection: 'pages', frame: 'guides' }, ...ENTRIES];
    setDataBindings({ siteName: 'default', locale: 'en', routes: {}, entries });
    setSiteRender({ evaluate: evaluateMDXToComponent, frames: { guides: DocsFrame, blog: BlogFrame } });
    const doc = await renderFromPage({ pathname, collection: 'pages' }, body, true, root);
    expect(doc.querySelector('.docs > [data-conloca-page-root]')).toBeNull();
    expect(doc.querySelector('[data-conloca-page-root]') !== null).toBe(framed);
    expect(doc.querySelector('.page-shell')?.getAttribute('data-pathname')).toBe(framed ? pathname : undefined);
  });

  test('shows element overrides from the vocabulary', async () => {
    setSiteRender({
      evaluate: evaluateMDXToComponent,
      frames: { blog: BlogFrame },
      vocabulary: defineFragmentComponents({ elements: { h2: Eyebrow } }),
    });
    const doc = await renderPreview('## Hello');
    expect(doc.querySelector('h2')?.hasAttribute('data-eyebrow')).toBe(true);
  });

  test('renders bare when no entry declares a frame', async () => {
    setDataBindings({ siteName: 'default', locale: 'en', routes: {}, entries: ENTRIES.slice(0, 1) });
    const doc = await renderPreview('## Hello');
    expect(doc.querySelector('[data-conloca-page-root]')).toBeNull();
  });

  test('a frame that throws leaves the preview bare and logs once', async () => {
    const error = spyOn(console, 'error').mockImplementation(() => {});
    setSiteRender({ evaluate: evaluateMDXToComponent, frames: { blog: Broken } });
    try {
      const doc = await renderPreview('## Hello');
      expect(doc.querySelector('[data-conloca-page-root]')).toBeNull();
      expect(doc.querySelector('#__sandbox_root h2')?.textContent).toBe('Hello');
      expect(error.mock.calls.filter((call) => String(call[0]).includes('editor frame of route')).length).toBe(1);
    } finally {
      error.mockRestore();
    }
  });
});
