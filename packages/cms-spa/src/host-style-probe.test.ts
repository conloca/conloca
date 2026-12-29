/// <reference lib="dom" />
import { afterEach, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { createElement, useEffect } from 'react';
import {
  findFragment,
  findWrapperByClass,
  type HostProbe,
  keepUnchanged,
  type PageShell,
  probeHostStyles,
  readProbedPage,
  useProbedHostStyles,
} from './host-style-probe.js';
import { setSiteBaseUrl } from './ui-config.js';

function doc(html: string): Document {
  const d = document.implementation.createHTMLDocument('probe');
  d.body.innerHTML = html;
  return d;
}

describe('findWrapperByClass', () => {
  test('resolves the discovered class when present', () => {
    const d = doc('<main></main><article class="sl-markdown-content"><p>x</p></article>');
    expect(findWrapperByClass(d, 'sl-markdown-content')?.tagName).toBe('ARTICLE');
  });

  test('no discovered class: prefers the documented prose scope over <main>', () => {
    // Synthetic probe elements must land INSIDE the scope the host's prose
    // rules target (`.conloca-prose :where(h1) { … }`), or they measure
    // unscoped page defaults and the probe emits wrong values. Every
    // Conloca-rendered fragment page carries the scope class by
    // construction, even when wrapper discovery comes back empty.
    const d = doc('<main><div class="mdx-content conloca-prose"><h1>t</h1></div></main>');
    expect(findWrapperByClass(d, null)?.className).toContain('conloca-prose');
  });

  test('no discovered class and no prose scope: falls back to <main>', () => {
    const d = doc('<main><p>x</p></main>');
    expect(findWrapperByClass(d, null)?.tagName).toBe('MAIN');
  });

  test('discovered class missing from the document: same fallback ladder', () => {
    const d = doc('<div class="conloca-prose"></div>');
    expect(findWrapperByClass(d, 'gone-wrapper')?.className).toBe('conloca-prose');
  });

  test('nothing to stand on: null, so the probe settles empty instead of throwing', () => {
    const d = doc('<div id="app"></div>');
    expect(findWrapperByClass(d, null)).toBeNull();
  });
});

// An editor in a parent frame has no dev endpoints for the route's CSS and
// content wrapper, so the probe's page load must yield both, the way those
// endpoints yield them locally.
describe('readProbedPage', () => {
  test("finds the page's content wrapper and code-block chain by the dev endpoint's rule", () => {
    const d = doc(
      '<main><div class="sl-markdown-content"><h2>h</h2><p>a</p><div class="expressive-code"><figure class="frame"><pre>x</pre></figure></div></div></main>',
    );
    expect(readProbedPage(d, null, true).wrappers).toEqual({
      content: { tagName: 'div', className: 'sl-markdown-content' },
      codeBlock: [
        { tagName: 'div', className: 'expressive-code' },
        { tagName: 'figure', className: 'frame' },
      ],
    });
  });

  // Media-bound sheets and where the samples are measured are checked in the
  // browser (MdxEditorHostParity stories): Happy DOM leaves `sheet.media`
  // empty and cannot iterate a computed style.
  test("returns the page's stylesheets as one text", () => {
    const d = doc(
      '<style>.sl-markdown-content p { margin-top: 16px; }</style><style>.nav { color: red; }</style><main><p>a</p></main>',
    );
    expect(readProbedPage(d, null, true).styles).toEqual([
      '.sl-markdown-content p { margin-top: 16px; }\n.nav { color: red; }',
    ]);
  });

  test('an editor with dev endpoints asks for no discovery, so none is read', () => {
    const d = doc('<style>.x { color: red; }</style><main><div class="sl-markdown-content"><p>a</p></div></main>');
    const probe = readProbedPage(d, null, false);
    expect(probe.styles).toEqual([]);
    expect(probe.wrappers).toEqual({ content: null, codeBlock: null });
  });
});

const marked = (width: number) => `<div data-conloca-content-root data-width="${width}"><p>a</p></div>`;

// Happy DOM lays nothing out: here an element is as wide as the element holding it says in `data-width`. Real widths
// are checked in the browser (MdxEditorHostParity stories).
describe('the text column of the page', () => {
  afterEach(() => {
    mock.restore();
  });

  test.each([
    ['a marked element', `<main data-width="1200">${marked(832)}</main>`, 832],
    ['the first of two', `<main>${marked(640)}${marked(900)}</main>`, 640],
    ['one that is not laid out', `<main data-width="1200">${marked(0)}</main>`, null],
    ['a page without one (404, login)', '<main data-width="1200"><p>Not found</p></main>', null],
  ])('%s', (_, html, column) => {
    spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, 0, Number(this.parentElement?.dataset.width ?? 0), 0);
    });
    const d = doc(html);
    const before = d.body.innerHTML;
    expect(readProbedPage(d, null, false).column?.width ?? null).toBe(column);
    expect(d.body.innerHTML).toBe(before);
  });
});

const named = (id: string, text = '') =>
  `<div class="mdx-content" data-conloca-content-root data-conloca-fragment="${id}">${text}</div>`;

describe("a fragment's own element on the page", () => {
  const unnamed = '<div data-conloca-content-root></div>';

  test.each([
    ['the second of two', named('vx-a') + named('vx-b'), 'vx-b'],
    ['not a neighbour, when the page no longer shows it', named('vx-a'), null],
    [
      'not the one other marked element beside a neighbour',
      `<main data-conloca-content-root>${named('vx-a')}</main>`,
      null,
    ],
    ['the only marked element of an older build', unnamed, ''],
    ['none of several in an older build', unnamed + unnamed, null],
    ['none on a login page', '<main><p>Sign in</p></main>', null],
  ])('%s', (_, html, found) => {
    const element = findFragment(doc(html), 'vx-b');
    expect(element && (element.dataset.conlocaFragment ?? '')).toBe(found);
  });

  test("the editor copies the element the site marks around it, never a neighbour's", () => {
    const d = doc(
      `<div class="other" data-conloca-content-root><pre>x</pre></div>
       <article class="post" data-conloca-content-root>${named('vx-b', '<p>b</p>')}</article>${named('vx-c')}`,
    );
    const wrappers = (id: string) => readProbedPage(d, null, true, findFragment(d, id) ?? undefined).wrappers;
    expect(wrappers('vx-b')).toEqual({ content: { tagName: 'article', className: 'post' }, codeBlock: null });
    expect(wrappers('vx-c')).toEqual({ content: { tagName: 'div', className: 'mdx-content' }, codeBlock: null });
  });
});

function around(html: string) {
  const d = doc(html);
  const fragment = findFragment(d, 'vx-b');
  if (!fragment) throw new Error('the page shows no fragment');
  return readProbedPage(d, null, true, fragment).shell?.around;
}

describe('what the page has around the fragment', () => {
  type AroundElement = PageShell['around'][number];
  const own: AroundElement = {
    tagName: 'div',
    attributes: [
      ['class', 'mdx-content'],
      ['data-conloca-content-root', ''],
      ['data-conloca-fragment', 'vx-b'],
    ],
  };

  test('goes up to the page root, else to the body, neither included', () => {
    const band = `<section class="band"><h1>Title</h1>${named('vx-a')}${named('vx-b')}</section>`;
    const section: AroundElement = { tagName: 'section', attributes: [['class', 'band']] };
    const main: AroundElement = { tagName: 'main', attributes: [['id', 'top']] };
    expect(around(`<main id="top"><div data-conloca-page-root>${band}</div></main>`)).toEqual([section, own]);
    expect(around(`<main id="top">${band}</main>`)).toEqual([main, section, own]);
    expect(around(named('vx-b'))).toEqual([own]);
  });

  test("leaves out event handlers and names an element's attribute cannot be given", () => {
    const section =
      '<section onclick="go()" onMouseOver="go()" @click="go()" x-on:click="go()" data-on="1" style="color: red">';
    expect(around(`${section}${named('vx-b')}</section>`)?.[0].attributes).toEqual([
      ['data-on', '1'],
      ['style', 'color: red'],
    ]);
  });

  test("keeps the page's own html and body apart", () => {
    const d = doc(named('vx-b'));
    d.documentElement.setAttribute('data-theme', 'dark');
    d.body.className = 'ink';
    const shell = readProbedPage(d, null, true, findFragment(d, 'vx-b') ?? undefined).shell;
    expect([shell?.html, shell?.body]).toEqual([[['data-theme', 'dark']], [['class', 'ink']]]);
  });
});

// A theme toggle re-probes the same page: unchanged styles and wrappers must
// keep their identity, or the editor reinjects the route sheet and rebuilds
// its plugins for nothing.
describe('keepUnchanged', () => {
  const wrappers = { content: { tagName: 'div', className: 'w' }, codeBlock: null };
  const column = { width: 640, margins: { start: 24, end: 24 }, css: 'c' };
  const shell: HostProbe['shell'] = { html: [['lang', 'en']], body: [], around: [], paper: 'red' };
  const prev = { css: 'a', prose: true, styles: ['S'], wrappers, column, shell };

  test('keeps the previous styles, wrappers, column and shell when their content is the same', () => {
    const probed = structuredClone({ ...prev, css: 'b' });
    const next = keepUnchanged(prev, probed);
    expect(next.css).toBe('b');
    expect(next.styles).toBe(prev.styles);
    expect(next.wrappers).toBe(prev.wrappers);
    expect(next.column).toBe(prev.column);
    expect(next.shell).toBe(prev.shell);
  });

  test('takes the new ones when their content differs', () => {
    const nextWrappers = { content: { tagName: 'div', className: 'v' }, codeBlock: null };
    const nextColumn = { ...column, width: 832 };
    const nextShell = { ...shell, paper: 'blue' };
    const probed = { ...prev, styles: ['T'], wrappers: nextWrappers, column: nextColumn, shell: nextShell };
    const next = keepUnchanged(prev, probed);
    expect(next.styles).toEqual(['T']);
    expect(next.wrappers).toBe(nextWrappers);
    expect(next.column).toBe(nextColumn);
    expect(next.shell).toBe(nextShell);
  });
});

/**
 * Captures successive hook snapshots without mounting the full editor.
 * The flash bug is "settled starts false while css is empty" — that is a
 * hook contract, so unit it here rather than through CMSMDXEditor.
 */
function ProbeSnapshot({
  routeUrl,
  wrapperClass,
  onSnap,
}: {
  routeUrl?: string;
  wrapperClass: string | null;
  onSnap: (snap: { css: string; settled: boolean }) => void;
}) {
  const { css, settled } = useProbedHostStyles(routeUrl, wrapperClass);
  useEffect(() => {
    onSnap({ css, settled });
  }, [css, settled, onSnap]);
  return null;
}

describe('useProbedHostStyles settled flag', () => {
  afterEach(() => {
    cleanup();
    mock.restore();
  });

  test('starts unsettled with empty css — callers must not treat empty as failure yet', () => {
    const snaps: Array<{ css: string; settled: boolean }> = [];
    render(
      createElement(ProbeSnapshot, {
        routeUrl: '/preview',
        wrapperClass: null,
        onSnap: (s) => snaps.push(s),
      }),
    );
    expect(snaps[0]).toEqual({ css: '', settled: false });
  });

  test('probes the route under the site base, not at the origin root', () => {
    setSiteBaseUrl('https://s.example/docs/');
    // Keep the probe frame out of the document: only its address matters, and loading it would reach for the network.
    const append = spyOn(document.body, 'appendChild').mockImplementation((node) => node);
    try {
      render(createElement(ProbeSnapshot, { routeUrl: '/blog/x', wrapperClass: null, onSnap: () => {} }));
      const probe = append.mock.calls.map(([node]) => node).find((node) => node instanceof HTMLIFrameElement);
      expect(probe?.getAttribute('src')).toBe('https://s.example/docs/blog/x');
    } finally {
      append.mockRestore();
      setSiteBaseUrl('');
    }
  });

  test('no probe source settles empty immediately (definitive: nothing to probe)', async () => {
    const snaps: Array<{ css: string; settled: boolean }> = [];
    render(
      createElement(ProbeSnapshot, {
        wrapperClass: null,
        onSnap: (s) => snaps.push(s),
      }),
    );
    await waitFor(() => {
      expect(snaps.at(-1)).toEqual({ css: '', settled: true });
    });
  });

  test('settles true with css once the iframe probe resolves', async () => {
    const snaps: Array<{ css: string; settled: boolean }> = [];
    render(
      createElement(ProbeSnapshot, {
        routeUrl: 'about:blank',
        wrapperClass: 'prose',
        onSnap: (s) => snaps.push(s),
      }),
    );
    expect(snaps[0]).toEqual({ css: '', settled: false });
    await waitFor(() => {
      const last = snaps.at(-1);
      expect(last?.settled).toBe(true);
    });
    const last = snaps.at(-1)!;
    // Either a real stylesheet or definitive empty is fine — the contract
    // under test is that settled flips only after the probe finishes, not
    // that happy-dom can measure every CSS property identically to Chrome.
    expect(last.settled).toBe(true);
    expect(typeof last.css).toBe('string');
  });
});

// Hold the real frames off-document so no network or automatic load races the test.
function captureFrames() {
  const holder = document.createElement('div');
  const frames: HTMLIFrameElement[] = [];
  const append = document.body.appendChild.bind(document.body);
  spyOn(document.body, 'appendChild').mockImplementation((node) => {
    if (node instanceof HTMLIFrameElement && node.matches('iframe[data-conloca-probe-iframe]')) {
      frames.push(node);
      return holder.appendChild(node);
    }
    return append(node);
  });
  return frames;
}

function editor(url: string, wrapper: string | null = null, options: Parameters<typeof useProbedHostStyles>[2] = {}) {
  return renderHook(() => useProbedHostStyles(url, wrapper, options));
}

async function load(
  frame: HTMLIFrameElement,
  page = doc('<style>.page { color: red; }</style><main><p>Page</p></main>'),
) {
  Object.defineProperty(frame, 'contentDocument', { value: page });
  // The probe reads the page two paints after its load. The frame is gone before React shows the answer, so waiting
  // for the frame alone can read an editor too early; `act` ends only once every waiting editor has shown it.
  const painted = Promise.withResolvers<number>();
  await act(async () => {
    frame.dispatchEvent(new Event('load'));
    requestAnimationFrame(() => requestAnimationFrame(painted.resolve));
    await painted.promise;
  });
  expect(frame.parentElement).toBeNull();
}

describe('probe cache', () => {
  afterEach(() => {
    cleanup();
    mock.restore();
    jest.useRealTimers();
  });

  test('a second editor of the same page, wrapper class and theme reuses the answer without an iframe', async () => {
    const frames = captureFrames();
    const first = editor('/reuse', 'prose', { theme: 'light', discover: true });
    await load(frames[0]);
    expect(first.result.current.styles).toEqual(['.page { color: red; }']);
    first.unmount();

    const renders: (HostProbe & { settled: boolean })[] = [];
    renderHook(() => renders.push(useProbedHostStyles('/reuse', 'prose', { theme: 'light', discover: true })));
    expect(renders[0]?.settled).toBe(true);
    expect(renders[0]?.styles).toEqual(['.page { color: red; }']);
    expect(frames).toHaveLength(1);
  });

  test('an editor opened before the first one shows the answer has the styles from its first render', async () => {
    const frames = captureFrames();
    const first = editor('/unshown', null, { discover: true });
    const renders: HostProbe[] = [];
    // React shows nothing until the outer `act` ends: the page is read, the first editor still has no styles.
    await act(async () => {
      await load(frames[0]);
      expect(first.result.current.styles).toEqual([]);
      renderHook(() => renders.push(useProbedHostStyles('/unshown', null, { discover: true })));
    });
    expect(first.result.current.styles).toEqual(['.page { color: red; }']);
    expect(renders[0]?.styles).toEqual(['.page { color: red; }']);
    expect(frames).toHaveLength(1);
  });

  test('an aborted probe is not kept: the next editor probes again', async () => {
    const frames = captureFrames();
    editor('/remount').unmount();
    const next = editor('/remount');
    expect(frames).toHaveLength(2);
    expect(frames[0]?.parentElement).toBeNull();
    // The aborted promise settles after the replacement started. A third editor still joins the replacement.
    await act(async () => {});
    const third = editor('/remount');
    expect(frames).toHaveLength(2);
    await load(frames[1]);
    expect(next.result.current.settled).toBe(true);
    expect(third.result.current.settled).toBe(true);
    // An empty answer from a readable page is still a successful read.
    expect(editor('/remount').result.current.settled).toBe(true);
    expect(frames).toHaveLength(2);
  });

  test('a probe that timed out after 10 s is not kept', async () => {
    jest.useFakeTimers();
    const frames = captureFrames();
    const first = editor('/timeout');
    await act(async () => jest.advanceTimersByTime(9_999));
    expect(first.result.current.settled).toBe(false);
    await act(async () => jest.advanceTimersByTime(1));
    expect(first.result.current.settled).toBe(true);
    expect(frames[0]?.parentElement).toBeNull();
    first.unmount();
    const next = editor('/timeout');
    expect(next.result.current.settled).toBe(false);
    expect(frames).toHaveLength(2);
  });

  test('a loaded page stays readable beyond the load deadline while its paints are suspended', async () => {
    jest.useFakeTimers();
    const paints: FrameRequestCallback[] = [];
    spyOn(globalThis, 'requestAnimationFrame').mockImplementation((paint) => paints.push(paint));
    const frames = captureFrames();
    const first = editor('/delayed-paint', null, { discover: true });
    Object.defineProperty(frames[0], 'contentDocument', { value: doc('<style>.page { color: blue; }</style>') });
    frames[0].dispatchEvent(new Event('load'));

    const resumePaint = async () => {
      await act(async () => jest.advanceTimersByTime(10_001));
      expect(first.result.current.settled).toBe(false);
      const paint = paints.shift();
      if (!paint) throw new Error('No paint was scheduled');
      await act(async () => paint(performance.now()));
    };
    await resumePaint();
    await resumePaint();
    first.unmount();
    const next = editor('/delayed-paint', null, { discover: true });
    expect(next.result.current.styles).toEqual(['.page { color: blue; }']);
    expect(next.result.current.settled).toBe(true);
    expect(frames).toHaveLength(1);
  });

  test('a probe whose iframe fired error is not kept', async () => {
    const frames = captureFrames();
    const first = editor('/error');
    await act(async () => {
      frames[0].dispatchEvent(new Event('error'));
    });
    expect(first.result.current.settled).toBe(true);
    const next = editor('/error');
    first.unmount();
    expect(next.result.current.settled).toBe(false);
    expect(frames).toHaveLength(2);
    expect(frames[1].parentElement).not.toBeNull();
  });

  test('two editors waiting on one running probe share it; it is aborted only when both have left', () => {
    const frames = captureFrames();
    const first = editor('/share');
    const second = editor('/share');
    expect(frames).toHaveLength(1);
    frames[0].dispatchEvent(new Event('load'));
    first.unmount();
    expect(frames[0]?.parentElement).not.toBeNull();
    second.unmount();
    expect(frames[0]?.parentElement).toBeNull();
  });

  test.each(['theme', 'page', 'wrapper', 'discover'] as const)('another %s probes again', async (input) => {
    const frames = captureFrames();
    const url = `/key-${input}`;
    const first = editor(url, null, { theme: 'light' });
    await load(frames[0]);
    first.unmount();
    const next = editor(input === 'page' ? `${url}/other` : url, input === 'wrapper' ? 'prose' : null, {
      theme: input === 'theme' ? 'dark' : 'light',
      discover: input === 'discover',
    });
    expect(next.result.current.settled).toBe(false);
    expect(frames).toHaveLength(2);
  });

  test('a page that cannot be read is not kept', async () => {
    const frames = captureFrames();
    const first = editor('/unreadable');
    Object.defineProperty(frames[0], 'contentDocument', {
      get() {
        throw new DOMException('unreadable', 'SecurityError');
      },
    });
    frames[0].dispatchEvent(new Event('load'));
    await waitFor(() => expect(first.result.current.settled).toBe(true));
    first.unmount();
    editor('/unreadable');
    expect(frames).toHaveLength(2);
  });

  describe("for one fragment's look", () => {
    const SITE = 'https://site.example';
    const FRAGMENT = '<div data-conloca-content-root data-conloca-fragment="vx-b"></div>';
    /** A page as its frame has it: where it ended, and what the server answered. */
    const answer = (html: string, path: string, responseStatus?: number) => {
      const page = doc(html);
      // Happy DOM cannot list the properties of a computed style; nothing here is about their values.
      const style = Object.assign([], { getPropertyValue: () => '' });
      Object.defineProperty(page, 'defaultView', {
        value: {
          location: new URL(path, SITE),
          performance: { getEntriesByType: () => [responseStatus === undefined ? {} : { responseStatus }] },
          getComputedStyle: () => style,
        },
      });
      return page;
    };

    const UNNAMED = '<div data-conloca-content-root></div>';

    test.each([
      ['missing', '/named', '<main>Missing</main>', 404],
      ['redirect', '/login', FRAGMENT, 200],
      ['other origin', 'https://other.example/named', FRAGMENT, 200],
      ['login', '/named', '<main><form><input type="password"></form></main>', 200],
    ] as const)('a named look retries a %s page instead of keeping it', async (name, path, html, status) => {
      const frames = captureFrames();
      const url = `${SITE}/named?${name}`;
      const first = editor(url, null, { namedLook: true });
      await load(frames[0], answer(html, path, status));
      expect(first.result.current).toMatchObject({ noLook: 'unreadable', settled: true, shell: null });
      first.unmount();
      editor(url, null, { namedLook: true });
      expect(frames).toHaveLength(2);
    });

    test('switching back ignores both superseded reads, even when the first answers last', async () => {
      const frames = captureFrames();
      const { result, rerender } = renderHook(
        (path: string) => useProbedHostStyles(`${SITE}${path}`, null, { namedLook: true }),
        { initialProps: '/blog' },
      );
      rerender('/docs');
      rerender('/blog');
      await load(
        frames[2],
        answer(`<div data-conloca-page-root="" data-conloca-page-route="posts">${FRAGMENT}</div>`, '/blog'),
      );
      await load(frames[1], answer(FRAGMENT, '/docs', 404));
      await load(frames[0], answer(FRAGMENT, '/blog', 404));
      expect(result.current.shell?.frame).toBe('posts');
      expect(result.current.noLook).toBeUndefined();
    });

    test('a failed named page clears the previous page rather than showing the wrong look', async () => {
      const frames = captureFrames();
      const { result, rerender } = renderHook(
        (path: string) => useProbedHostStyles(`${SITE}${path}`, null, { namedLook: true }),
        { initialProps: '/previous' },
      );
      await load(frames[0], answer(FRAGMENT, '/previous', 200));
      expect(result.current.shell).not.toBeNull();
      rerender('/unavailable');
      await load(frames[1], answer(FRAGMENT, '/unavailable', 404));
      expect(result.current).toMatchObject({ noLook: 'unreadable', settled: true, shell: null, styles: [], css: '' });
    });

    test.each([
      ['marked', `<main>${marked(480)}${marked(740)}</main>`, 'div', 480],
      ['discovered', '<main><article class="prose" data-width="560"><p>A</p><p>B</p></article></main>', 'article', 560],
      ['utility', '<main><article class="md:prose-lg" data-width="560"><p>A</p></article></main>', 'article', 560],
      [
        'shared class',
        '<aside class="prose" data-width="320"></aside><main><article class="prose" data-width="560"><p>A</p></article></main>',
        'article',
        560,
      ],
      [
        'public article',
        '<form hidden><input type="password"></form><main><article class="prose" data-width="560"><p>A</p></article></main>',
        'article',
        560,
      ],
      ['main', '<main data-width="900"><p>A</p></main>', 'main', null],
    ] as const)(
      'a named look shares the %s element and its column with the preview',
      async (name, html, tag, width) => {
        spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
          return new DOMRect(0, 0, Number(this.parentElement?.dataset.width ?? 0), 0);
        });
        const frames = captureFrames();
        const url = `${SITE}/sample?${name}`;
        const first = editor(url, null, { namedLook: true });
        const preview = editor(url, null, { namedLook: true, discover: true });
        await load(frames[0], answer(html, '/sample', 200));
        expect(frames).toHaveLength(1);
        expect(first.result.current.column?.width ?? null).toBe(width);
        expect(preview.result.current.shell?.around.at(-1)?.tagName).toBe(tag);
        editor(url, null, { discover: true });
        expect(frames).toHaveLength(2);
      },
    );

    test.each([
      ['answers with an error', '/look', FRAGMENT, 404, 'unreadable'],
      ['sent the frame on to a login', '/login', FRAGMENT, 200, 'unreadable'],
      ['ended at another origin', 'https://other.example/look', FRAGMENT, 200, 'unreadable'],
      ['shows no fragment', '/look', '<main></main>', 200, 'not-shown'],
      ['shows other fragments', '/look', FRAGMENT.replace('vx-b', 'vx-a'), 200, 'not-shown'],
      ['shows several without their ids', '/look', UNNAMED + UNNAMED, 200, 'not-shown'],
    ])('a page that %s settles nothing, says why and is not kept', async (name, path, html, status, noLook) => {
      const frames = captureFrames();
      const url = `${SITE}/look?${encodeURIComponent(name)}`;
      const first = editor(url, null, { discover: true, fragmentId: 'vx-b' });
      await load(frames[0], answer(html, path, status));
      expect(first.result.current).toMatchObject({ noLook, settled: false });
      first.unmount();
      expect(editor(url, null, { discover: true, fragmentId: 'vx-b' }).result.current.noLook).toBeUndefined();
      expect(frames).toHaveLength(2);
    });

    test.each([
      ['with a trailing slash', '/fine/', 200],
      ['whose status the browser does not tell', '/fine', undefined],
    ])('a page %s is read, and kept for this fragment only', async (name, path, status) => {
      const frames = captureFrames();
      const url = `${SITE}/fine?${encodeURIComponent(name)}`;
      const first = editor(url, null, { discover: true, fragmentId: 'vx-b' });
      await load(frames[0], answer(FRAGMENT, path, status));
      expect(first.result.current).toMatchObject({ noLook: undefined, settled: true });
      expect(editor(url, null, { discover: true, fragmentId: 'vx-b' }).result.current.settled).toBe(true);
      expect(frames).toHaveLength(1);
      editor(url, null, { discover: true, fragmentId: 'vx-c' });
      editor(url, null, { discover: true });
      expect(frames).toHaveLength(3);
    });

    test.each([{ namedLook: true }, { fragmentId: 'vx-b' }])('a silent page times out for %j', async (options) => {
      jest.useFakeTimers();
      captureFrames();
      const { result } = editor('/silent', null, { discover: true, ...options });
      await act(async () => jest.advanceTimersByTime(10_000));
      expect(result.current).toMatchObject({ noLook: 'unreadable', settled: 'namedLook' in options });
    });

    test('nothing is read or settled while the page is still being looked up', () => {
      const frames = captureFrames();
      const { result } = renderHook(() => useProbedHostStyles(null, null));
      expect(result.current.settled).toBe(false);
      expect(frames).toHaveLength(0);
    });
  });

  test('an already aborted request does not open a probe iframe', async () => {
    const frames = captureFrames();
    const controller = new AbortController();
    controller.abort();
    const result = probeHostStyles('/aborted', null, null, false, controller.signal);
    expect(frames).toHaveLength(0);
    expect((await result).read).toBe(false);
  });
});
