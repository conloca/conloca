import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { resolveObjectURL } from 'node:buffer';
import { act, renderHook } from '@testing-library/react';
import { configureUI } from '../ui-config.js';
import {
  clearMediaCache,
  collectMediaKeys,
  loadedMedia,
  MEDIA_CACHE_LIMIT,
  MEDIA_RETRY_AFTER_MS,
  mediaLoadState,
  mediaObjectUrl,
  useMediaCacheVersion,
  useMediaKeysVersion,
  useMediaObjectUrl,
} from './media-cache.js';
import type { MediaLoadInput } from './protocol.js';

const readHero = (width?: number) => collectMediaKeys(() => mediaObjectUrl('repo', 'hero.png', { width }));
let loads: MediaLoadInput[] = [];
let revoke: ReturnType<typeof spyOn<typeof URL, 'revokeObjectURL'>>;

/** Starts a load for each key, then lets every load land. */
async function loadKeys(keys: string[]) {
  for (const key of keys) mediaObjectUrl('serve', key);
  await Bun.sleep(0);
}

beforeEach(() => {
  loads = [];
  configureUI({
    loadMedia: async (input) => {
      loads.push(input);
      return new Blob(['png']);
    },
  });
  revoke = spyOn(URL, 'revokeObjectURL');
});

afterEach(() => {
  clearMediaCache();
  configureUI({});
  revoke.mockRestore();
});

describe('the media object-URL cache', () => {
  test('a miss starts one load; the URL arrives for every later reader', async () => {
    expect(mediaObjectUrl('repo', 'hero.png')).toBeUndefined();
    expect(mediaObjectUrl('repo', 'hero.png')).toBeUndefined();
    await Bun.sleep(0);
    expect(loads).toEqual([{ route: 'repo', path: 'hero.png' }]);
    expect(mediaObjectUrl('repo', 'hero.png')).toStartWith('blob:');
  });

  test('a thumbnail and full-size detail get distinct object URLs and collected keys', async () => {
    expect(readHero(320).keys).not.toEqual(readHero().keys);
    await Promise.all([loadedMedia('repo', 'hero.png', { width: 320 }), loadedMedia('repo', 'hero.png')]);
    expect(readHero(320).value).toStartWith('blob:');
    expect(readHero().value).toStartWith('blob:');
    expect(readHero().value).not.toBe(readHero(320).value);
    expect(loads).toEqual([
      { route: 'repo', path: 'hero.png', width: 320 },
      { route: 'repo', path: 'hero.png' },
    ]);
  });

  test('a mounted reader switching from thumbnail to detail never shows the thumbnail as the original', async () => {
    const { result, rerender, unmount } = renderHook<string | undefined, { width?: number }>(
      ({ width }) => useMediaObjectUrl('repo', 'hero.png', { width }),
      { initialProps: { width: 320 } },
    );
    try {
      await act(async () => {
        await loadedMedia('repo', 'hero.png', { width: 320 });
      });
      const thumbnail = result.current;
      expect(thumbnail).toStartWith('blob:');
      rerender({});
      expect(result.current).toBeUndefined();
      await act(async () => {
        await loadedMedia('repo', 'hero.png');
      });
      expect(result.current).toStartWith('blob:');
      expect(result.current).not.toBe(thumbnail);
      rerender({ width: 320 });
      expect(result.current).toBe(thumbnail);
    } finally {
      unmount();
    }
  });

  test('serve and repo bytes of one path are separate entries', async () => {
    mediaObjectUrl('serve', 'hero.png');
    mediaObjectUrl('repo', 'hero.png');
    await Bun.sleep(0);
    expect(loads).toEqual([
      { route: 'serve', path: 'hero.png' },
      { route: 'repo', path: 'hero.png' },
    ]);
    const served = mediaObjectUrl('serve', 'hero.png');
    const repo = mediaObjectUrl('repo', 'hero.png');
    expect(served).toStartWith('blob:');
    expect(repo).toStartWith('blob:');
    expect(served).not.toBe(repo);
  });

  test('the 301st image evicts the least recently used and revokes its URL', async () => {
    const created = spyOn(URL, 'createObjectURL');
    const keys = Array.from({ length: MEDIA_CACHE_LIMIT }, (_, index) => `k${index}`);
    await loadKeys(keys);
    // Read without refreshing: the URL k1's bytes got when they landed
    const second = String(created.mock.results[1]?.value);
    created.mockRestore();
    const first = mediaObjectUrl('serve', 'k0');
    await loadKeys([`k${MEDIA_CACHE_LIMIT}`]);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith(second);
    expect(mediaObjectUrl('serve', 'k0')).toBe(first);
    expect(mediaObjectUrl('serve', `k${MEDIA_CACHE_LIMIT}`)).toStartWith('blob:');
  });

  test('reports a load as loading, then loaded or failed', async () => {
    expect(mediaLoadState('repo', 'hero.png')).toEqual({ status: 'loading' });
    await Bun.sleep(0);
    expect(mediaLoadState('repo', 'hero.png')).toEqual({
      status: 'loaded',
      url: defined(mediaObjectUrl('repo', 'hero.png')),
    });
    configureUI({ loadMedia: async () => Promise.reject(new Error('404')) });
    mediaLoadState('repo', 'gone.png');
    await Bun.sleep(0);
    expect(mediaLoadState('repo', 'gone.png')).toEqual({ status: 'failed' });
    configureUI({});
    expect(mediaLoadState('repo', 'never.png')).toBeUndefined();
  });

  test(`a failed load is tried again on the first read after ${MEDIA_RETRY_AFTER_MS} ms, and listeners hear when`, async () => {
    jest.useFakeTimers();
    let calls = 0;
    configureUI({
      loadMedia: async () => {
        calls += 1;
        throw new Error('404');
      },
    });
    const { result, unmount } = renderHook(() => useMediaCacheVersion());
    try {
      expect(mediaLoadState('repo', 'gone.png')).toEqual({ status: 'loading' });
      await act(() => settled('gone.png'));
      expect(mediaLoadState('repo', 'gone.png')).toEqual({ status: 'failed' });
      expect(calls).toBe(1);
      const failedVersion = result.current;
      act(() => {
        jest.advanceTimersByTime(MEDIA_RETRY_AFTER_MS - 1);
      });
      expect(mediaLoadState('repo', 'gone.png')).toEqual({ status: 'failed' });
      expect(result.current).toBe(failedVersion);
      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(result.current).toBe(failedVersion + 1);
      expect(mediaLoadState('repo', 'gone.png')).toEqual({ status: 'loading' });
      await act(() => settled('gone.png'));
      expect(calls).toBe(2);
      act(() => clearMediaCache());
      await act(() => settled('gone.png'));
      expect(calls).toBe(3);
    } finally {
      unmount();
      jest.useRealTimers();
    }
  });

  test('clearing revokes every URL, and a load that lands after the clear is discarded', async () => {
    await loadKeys(['old.png']);
    const old = mediaObjectUrl('serve', 'old.png');
    const pending = Promise.withResolvers<Blob>();
    configureUI({
      loadMedia: (input) => {
        loads.push(input);
        return pending.promise;
      },
    });
    mediaObjectUrl('serve', 'hero.png');
    clearMediaCache();
    expect(revoke).toHaveBeenCalledWith(defined(old));
    pending.resolve(new Blob(['old bytes']));
    await Bun.sleep(0);
    expect(mediaObjectUrl('serve', 'hero.png')).toBeUndefined();
    expect(loads.filter((input) => input.path === 'hero.png')).toHaveLength(2);
  });

  test('after switching paths, only the new failure notifies the reader', async () => {
    const first = Promise.withResolvers<Blob>();
    const second = Promise.withResolvers<Blob>();
    configureUI({ loadMedia: ({ path }) => (path === 'first' ? first : second).promise });
    const { result, rerender, unmount } = renderHook(
      (path: string) => {
        const { keys, value } = collectMediaKeys(() => mediaLoadState('repo', path));
        useMediaKeysVersion(keys);
        return value;
      },
      { initialProps: 'first' },
    );
    try {
      rerender('second');
      const pending = result.current;
      await act(async () => {
        first.resolve(new Blob());
      });
      expect(result.current).toBe(pending);
      await act(async () => {
        second.reject(new Error('missing'));
      });
      expect(result.current).toEqual({ status: 'failed' });
    } finally {
      unmount();
    }
  });

  test('without a loader nothing is loaded', () => {
    configureUI({});
    expect(mediaObjectUrl('serve', 'a.png')).toBeUndefined();
    expect(loads).toEqual([]);
  });

  test('awaiting the bytes shares the one load and URL of the synchronous readers', async () => {
    expect(mediaObjectUrl('repo', 'hero.png')).toBeUndefined();
    const loaded = await loadedMedia('repo', 'hero.png');
    expect(loads).toEqual([{ route: 'repo', path: 'hero.png' }]);
    expect(loaded?.url).toBe(mediaObjectUrl('repo', 'hero.png'));
    expect(await loaded?.blob.text()).toBe('png');
    configureUI({ loadMedia: undefined });
    expect(await loadedMedia('repo', 'other.png')).toBeUndefined();
  });

  test('an observed URL stays usable under eviction pressure', async () => {
    const { result, unmount } = renderHook(() => {
      const { keys, value } = collectMediaKeys(() => mediaObjectUrl('serve', 'hero'));
      useMediaKeysVersion(keys);
      return value;
    });
    try {
      await act(async () => {
        await loadedMedia('serve', 'hero');
      });
      const url = defined(result.current);
      await act(async () => {
        await Promise.all(Array.from({ length: MEDIA_CACHE_LIMIT }, (_, i) => loadedMedia('serve', `other${i}`)));
      });
      expect(revoke).not.toHaveBeenCalledWith(url);
      expect(result.current).toBe(url);
      expect(await resolveObjectURL(url)?.text()).toBe('png');
    } finally {
      unmount();
    }
  });

  test('a page displaying more than the limit stays loaded and releases the excess on unmount', async () => {
    const paths = Array.from({ length: MEDIA_CACHE_LIMIT + 1 }, (_, i) => `visible${i}`);
    const { result, unmount } = renderHook(() => {
      const { keys, value } = collectMediaKeys(() => paths.map((path) => mediaObjectUrl('serve', path)));
      useMediaKeysVersion(keys);
      return value;
    });
    try {
      await act(async () => {
        await Promise.all(paths.map((path) => loadedMedia('serve', path)));
      });
      expect(result.current.every((url) => url?.startsWith('blob:'))).toBe(true);
      expect(loads.map(({ path }) => path)).toEqual(paths);
      expect(revoke).not.toHaveBeenCalled();
    } finally {
      unmount();
    }
    await Promise.resolve();
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  test('a thumbnail whose entry was evicted keeps its URL and asks for no new load', async () => {
    const { result, rerender, unmount } = renderHook(() => useMediaObjectUrl('serve', 'k0'));
    expect(result.current).toBeUndefined();
    await act(() => Bun.sleep(0));
    const shown = result.current;
    expect(shown).toStartWith('blob:');
    await act(() => loadKeys(Array.from({ length: MEDIA_CACHE_LIMIT }, (_, index) => `other${index}`)));
    expect(revoke).toHaveBeenCalledWith(defined(shown));
    rerender();
    expect(result.current).toBe(shown);
    expect(loads.filter((input) => input.path === 'k0')).toHaveLength(1);
    unmount();
  });
});

/** Waits until the load of `path` on the repo route settles, whichever way. */
async function settled(path: string): Promise<void> {
  await loadedMedia('repo', path);
}

/** Narrows a URL the test already read, so a missing one fails on the assertion that uses it. */
function defined(url: string | undefined): string {
  expect(url).toBeDefined();
  return url ?? '';
}
