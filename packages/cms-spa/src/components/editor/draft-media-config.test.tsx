import { expect, test } from 'bun:test';
import type { Config } from '@puckeditor/core';
import { act, getConfig, render, waitFor } from '@testing-library/react';
import { startTransition, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { clearMediaCache, loadedMedia, MEDIA_CACHE_LIMIT } from '../../frame/media-cache.js';
import { configureUI } from '../../ui-config.js';
import { DRAFT_IMAGE_PLACEHOLDER, withDraftMediaRendering } from './draft-media-config.js';

test('an image evicted before its block subscribes is fetched again and shown', async () => {
  const hero = Promise.withResolvers<Blob>();
  const bytes = new Blob(['image']);
  let heroLoads = 0;
  configureUI({
    loadMedia: async ({ path }) => (path === 'hero.png' && ++heroLoads === 1 ? hero.promise : bytes),
  });
  const config: Config = {
    components: {
      Hero: {
        fields: { src: { type: 'text' } },
        render: ({ src }) => {
          useLayoutEffect(() => {
            // Finish the hero and evict it in microtasks before this transition's passive subscriptions.
            hero.resolve(bytes);
            void loadedMedia('repo', 'hero.png').then(() =>
              Promise.all(Array.from({ length: MEDIA_CACHE_LIMIT }, (_, i) => loadedMedia('repo', `${i}.png`))),
            );
          }, []);
          return <img alt="hero" src={src} />;
        },
      },
    },
  };
  const Block = withDraftMediaRendering(config).components.Hero.render;
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await getConfig().asyncWrapper(async () => {
      startTransition(() =>
        root.render(
          <Block
            id="hero"
            src="/assets/hero.png"
            puck={{ isEditing: true, metadata: {}, dragRef: null, renderDropZone: () => null }}
          />,
        ),
      );
      await waitFor(() => {
        expect(container.querySelector('img')?.getAttribute('src')).toStartWith('blob:');
        expect(heroLoads).toBe(2);
      });
    });
  } finally {
    act(() => root.unmount());
    clearMediaCache();
    configureUI({});
  }
});

test('one image load redraws only its block; clearing redraws all ten', async () => {
  const loads = Array.from({ length: 10 }, (_, i) => ({ id: String(i), ...Promise.withResolvers<Blob>() }));
  const counts = loads.map(() => 0);
  configureUI({ loadMedia: ({ path }) => loads[Number.parseInt(path, 10)].promise });
  const config: Config = {
    components: {
      Image: {
        fields: { src: { type: 'text' } },
        render: ({ id, src }) => {
          counts[Number(id)] += 1;
          return <img alt={id} src={src} />;
        },
      },
    },
  };
  const Block = withDraftMediaRendering(config).components.Image.render;
  const puck = { isEditing: true, metadata: {}, dragRef: null, renderDropZone: () => null };
  const page = render(loads.map(({ id }) => <Block key={id} id={id} src={`/assets/${id}.png`} puck={puck} />));
  try {
    const before = [...counts];
    await act(async () => {
      loads[3].resolve(new Blob(['image']));
    });
    expect(counts).toEqual(before.map((n, i) => n + Number(i === 3)));
    expect(page.getByAltText('3').getAttribute('src')).toStartWith('blob:');
    act(clearMediaCache);
    expect(counts).toEqual(before.map((n, i) => n + 1 + Number(i === 3)));
    expect(page.getByAltText('3').getAttribute('src')).toBe(DRAFT_IMAGE_PLACEHOLDER);
  } finally {
    page.unmount();
    clearMediaCache();
    configureUI({});
  }
});
