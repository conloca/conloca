/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from 'bun:test';
import type { LocalizedEntry } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, getConfig, render, waitFor } from '@testing-library/react';
import { createRef, type Ref } from 'react';
import { CMSMDXEditor } from '../src/components/editor/CMSMDXEditor.js';
import {
  DRAFT_IMAGE_PLACEHOLDER,
  DRAFT_IMAGE_WAIT_MS,
  draftImageData,
} from '../src/components/editor/draft-media-config.js';
import { MDXContent } from '../src/components/puck/MDXContent.js';
import { ContentSandbox } from '../src/components/sandbox/ContentSandbox.js';
import { clearMediaCache } from '../src/frame/media-cache.js';
import type { MediaLoadInput } from '../src/frame/protocol.js';
import { setSiteRender } from '../src/site-render.js';
import { configureUI } from '../src/ui-config.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
let loads: MediaLoadInput[];
const loadMedia = mock(async (input: MediaLoadInput) => {
  loads.push(input);
  return new Blob([PNG], { type: 'image/png' });
});

/** An `Image` that loads every src: the editor shows an image only once its probe `Image` loads, which the test DOM never does. */
class LoadingImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_src: string) {
    queueMicrotask(() => this.onload?.());
  }
}
const realImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');

beforeEach(() => {
  loads = [];
  spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => new Response('', { status: 404 }), { preconnect: fetch.preconnect }),
  );
  Object.defineProperty(globalThis, 'Image', { value: LoadingImage, configurable: true, writable: true });
});

afterEach(() => {
  cleanup();
  mock.restore();
  if (realImage) Object.defineProperty(globalThis, 'Image', realImage);
  clearMediaCache();
  // configureUI merges, so the loader is cleared explicitly.
  configureUI({ loadMedia: undefined });
});

function renderEditor(markdown: string, ref?: Ref<MDXEditorMethods>) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CMSMDXEditor ref={ref} value={markdown} onChange={() => {}} previewRouteUrl="/" />
    </QueryClientProvider>,
  );
}

/**
 * Resolves once the `img`s in `container` satisfy `done`. It waits on the render itself, never on a clock: an image shows
 * only after its preview resolves and its probe loads, which can take longer than a polling deadline on a busy runner.
 * React renders outside `act` meanwhile, as in `waitFor`.
 */
function imagesShown(container: HTMLElement, done: (images: HTMLImageElement[]) => boolean): Promise<void> {
  const shown = () => done([...container.querySelectorAll('img')]);
  return getConfig().asyncWrapper(() => {
    if (shown()) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const observer = new MutationObserver(() => {
      if (!shown()) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src', 'class'],
    });
    return promise;
  });
}

/** Resolves once the first `img` in `container` has a src `matches` accepts. */
const firstImageShown = (container: HTMLElement, matches: (src: string) => boolean) =>
  imagesShown(container, ([first]) => matches(first?.getAttribute('src') ?? ''));

describe('an image in the MDX editor canvas', () => {
  test('shows the bytes the page loads through UIConfig.loadMedia, while the markdown keeps its /assets src', async () => {
    configureUI({ loadMedia });
    const ref = createRef<MDXEditorMethods>();
    const { container } = renderEditor('![Hero](/assets/media/hero.png)', ref);
    await firstImageShown(container, (src) => src.startsWith('blob:'));
    expect(loads).toEqual([{ route: 'repo', path: 'media/hero.png' }]);
    expect(ref.current?.getMarkdown()).toContain('](/assets/media/hero.png)');
  });

  test('shows the placeholder for an image from the repository that fails to load, as for a draft address', async () => {
    configureUI({ loadMedia: async () => Promise.reject(new Error('404')) });
    const { container } = renderEditor('![Hero](/assets/hero.png)\n\n![Upload](/api/v1/assets/serve/a.png)');
    await imagesShown(
      container,
      (images) => images.length === 2 && images.every((img) => img.getAttribute('src') === DRAFT_IMAGE_PLACEHOLDER),
    );
  });

  test('keeps its canonical src without a loader', async () => {
    const { container } = renderEditor('![Hero](/assets/media/hero.png)');
    await firstImageShown(container, (src) => src === '/assets/media/hero.png');
    expect(loads).toEqual([]);
  });
});

/** The render messages `ContentSandbox` posts into its frame once the frame reports loaded. */
async function renderMessages(content: string) {
  const { container } = render(<ContentSandbox content={content} />);
  const iframe = container.querySelector('iframe');
  const frameWindow = iframe?.contentWindow;
  if (!iframe || !frameWindow) throw new Error('the sandbox frame did not mount');
  const post = spyOn(frameWindow, 'postMessage').mockImplementation(() => {});
  fireEvent.load(iframe);
  await waitFor(() => expect(post).toHaveBeenCalled());
  return post.mock.calls.map(([message]: unknown[]) => message);
}

// A compiled MDX body names its image sources as string literals.
const COMPILED = 'return {default: () => _jsx("img", {src: "/assets/hero.png", alt: "Hero"})};';

describe('a draft image in the sandboxed HTML preview', () => {
  test('crosses as a data URL, since the opaque-origin frame cannot read the page blob URLs', async () => {
    configureUI({ loadMedia });
    const html = '<p><img src="/assets/hero.png" alt="Hero"></p>';
    const messages = await renderMessages(html);
    for (const message of messages) {
      expect(message).toMatchObject({
        mode: 'html',
        payload: html,
        images: { '/assets/hero.png': 'data:image/png;base64,iVBORw==' },
      });
    }
    expect(loads).toEqual([{ route: 'repo', path: 'hero.png' }]);
  });
});

function fragmentEntry(mdx: string): LocalizedEntry {
  return {
    id: 'fragment-img',
    kind: 'fragment',
    type: 'mdx',
    collection: 'fragments',
    localized: {
      locale: 'en',
      etag: 'e',
      created: '2026-01-01T00:00:00.000Z',
      modified: '2026-01-01T00:00:00.000Z',
      name: 'img',
      meta: { title: 'img' },
      content: { mdx },
    },
  };
}

describe('an image in an inline fragment', () => {
  beforeEach(() => {
    Reflect.deleteProperty(window, '__SITE_RENDER_STATE__');
  });
  afterEach(() => {
    Reflect.deleteProperty(window, '__SITE_RENDER_STATE__');
  });

  test('keeps its stored src without a loader', async () => {
    const { container } = render(<MDXContent entry={fragmentEntry('![x](/assets/a.png)')} />);
    await firstImageShown(container, (src) => src === '/assets/a.png');
    expect(loads).toEqual([]);
  });

  test('shows the placeholder, then the draft bytes once they load', async () => {
    const { promise, resolve } = Promise.withResolvers<Blob>();
    configureUI({ loadMedia: () => promise });
    const { container } = render(<MDXContent entry={fragmentEntry('![x](/api/v1/assets/serve/draft-a.png)')} />);
    await firstImageShown(container, (src) => src === DRAFT_IMAGE_PLACEHOLDER);
    resolve(new Blob([PNG], { type: 'image/png' }));
    await firstImageShown(container, (src) => src.startsWith('blob:'));
  });

  test('hands a site img override the shown src', async () => {
    const seen: unknown[] = [];
    const SiteImg = (props: { src?: string }) => {
      seen.push(props.src);
      return <img alt="" className="site-img" src={props.src} />;
    };
    setSiteRender({ vocabulary: defineFragmentComponents({ elements: { img: SiteImg } }) });
    configureUI({ loadMedia: () => Promise.withResolvers<Blob>().promise });
    const { container } = render(<MDXContent entry={fragmentEntry('![x](/assets/site-b.png)')} />);
    await imagesShown(container, (images) => images.some((img) => img.classList.contains('site-img')));
    expect(seen).toContain(DRAFT_IMAGE_PLACEHOLDER);
    expect(seen).not.toContain('/assets/site-b.png');
  });
});

describe('the draft image data of a preview update', () => {
  const BOTH = 'return [_jsx("img", {src: "/assets/hero.png"}), _jsx("img", {src: "/assets/other.png"})];';

  afterEach(() => {
    jest.useRealTimers();
  });

  test(`gives an image still loading after ${DRAFT_IMAGE_WAIT_MS} ms the placeholder`, async () => {
    configureUI({
      loadMedia: (input) => (input.path === 'other.png' ? new Promise<Blob>(() => {}) : loadMedia(input)),
    });
    // The first read warms the cache, so under fake timers only the stalled image is outstanding.
    await draftImageData(COMPILED);
    jest.useFakeTimers();
    const pending = draftImageData(BOTH);
    // Fake timers hold Bun.sleep too, so microtask turns let the cached image settle before the wait runs out.
    for (let turn = 0; turn < 20; turn++) {
      // oxlint-disable-next-line no-await-in-loop -- each turn must settle before the next.
      await Promise.resolve();
    }
    jest.advanceTimersByTime(DRAFT_IMAGE_WAIT_MS);
    expect(await pending).toEqual({
      '/assets/hero.png': 'data:image/png;base64,iVBORw==',
      '/assets/other.png': DRAFT_IMAGE_PLACEHOLDER,
    });
  });

  test('collects an MDX component prop and an HTML src attribute as well as an img src', async () => {
    configureUI({ loadMedia });
    const data = 'data:image/png;base64,iVBORw==';
    expect(await draftImageData('_jsx(Card, {image: "/assets/hero.png", title: "Hello"})')).toEqual({
      '/assets/hero.png': data,
    });
    expect(await draftImageData('<p><img src="/assets/other.png" alt="x"></p>')).toEqual({ '/assets/other.png': data });
  });

  test(`gives a draft address and a repository image not loaded within ${DRAFT_IMAGE_WAIT_MS} ms the placeholder`, async () => {
    configureUI({ loadMedia: () => new Promise<Blob>(() => {}) });
    jest.useFakeTimers();
    const pending = draftImageData(
      '[_jsx("img", {src: "/api/v1/assets/serve/a.png"}), _jsx("img", {src: "/assets/b.png"})]',
    );
    jest.advanceTimersByTime(DRAFT_IMAGE_WAIT_MS);
    expect(await pending).toEqual({
      '/api/v1/assets/serve/a.png': DRAFT_IMAGE_PLACEHOLDER,
      '/assets/b.png': DRAFT_IMAGE_PLACEHOLDER,
    });
  });

  test('encodes each loaded image once across updates', async () => {
    configureUI({ loadMedia });
    const read = spyOn(FileReader.prototype, 'readAsDataURL');
    await draftImageData(COMPILED);
    expect(await draftImageData(COMPILED)).toEqual({ '/assets/hero.png': 'data:image/png;base64,iVBORw==' });
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('gives only the image whose bytes cannot be read the placeholder', async () => {
    configureUI({ loadMedia: async (input) => new Blob([PNG], { type: `image/${input.path}` }) });
    // A reader that fails only on the bytes of other.png.
    spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, blob: Blob) {
      const failed = blob.type === 'image/other.png';
      if (!failed) Object.defineProperty(this, 'result', { value: 'data:image/png;base64,iVBORw==' });
      queueMicrotask(() => this.dispatchEvent(new ProgressEvent(failed ? 'error' : 'load')));
    });
    expect(await draftImageData(BOTH)).toEqual({
      '/assets/hero.png': 'data:image/png;base64,iVBORw==',
      '/assets/other.png': DRAFT_IMAGE_PLACEHOLDER,
    });
  });
});
