import { describe, expect, spyOn, test } from 'bun:test';
import { SiteIndex } from '../src/site-index.js';
import type { ContentManifest } from '../src/types.js';

/** How often `run` goes through the entries of a map instead of asking it for one key. */
function walksThroughMaps(run: () => void): number {
  const walks = [
    spyOn(Map.prototype, Symbol.iterator),
    spyOn(Map.prototype, 'entries'),
    spyOn(Map.prototype, 'keys'),
    spyOn(Map.prototype, 'values'),
    spyOn(Map.prototype, 'forEach'),
  ];
  try {
    run();
    return walks.reduce((sum, walk) => sum + walk.mock.calls.length, 0);
  } finally {
    for (const walk of walks) walk.mockRestore();
  }
}

describe('SiteIndex optimization', () => {
  test('pathname lookups should go straight to the entry among many', () => {
    const siteIndex = new SiteIndex(['en', 'nl', 'de']);

    // Add many pages
    const manifests: ContentManifest[] = [];
    for (let i = 0; i < 1000; i++) {
      const manifest: ContentManifest = {
        id: `page-${i}`,
        type: 'puck',
        kind: 'page',
        site: 'shop',
        collection: 'pages',
        locales: {
          en: {
            locale: 'en',
            etag: 'test',
            created: '2023-01-01',
            modified: '2023-01-01',
            pathname: `/page-${i}`,
            meta: { title: `Page ${i}` },
          },
          nl: {
            locale: 'nl',
            etag: 'test',
            created: '2023-01-01',
            modified: '2023-01-01',
            pathname: `/pagina-${i}`,
            meta: { title: `Pagina ${i}` },
          },
        },
      };
      manifests.push(manifest);
      siteIndex.addContent(manifest, manifest.locales.en!, undefined);
    }

    const found: (string | undefined)[] = [];
    const walks = walksThroughMaps(() => {
      for (const { id } of manifests) found.push(siteIndex.getByPathname(`/${id}`, 'en')?.id);
    });
    expect(found).toEqual(manifests.map(({ id }) => id));
    // One key per lookup: a linear search would go through the entries.
    expect(walks).toBe(0);
  });

  test('pathname updates should maintain consistency', () => {
    const siteIndex = new SiteIndex(['en']);

    const manifest: ContentManifest = {
      id: 'test-page',
      type: 'puck',
      kind: 'page',
      site: 'shop',
      collection: 'pages',
      locales: {
        en: {
          locale: 'en',
          etag: 'v1',
          created: '2023-01-01',
          modified: '2023-01-01',
          pathname: '/old-path',
          meta: { title: 'Test Page' },
        },
      },
    };

    // Add initial content
    siteIndex.addContent(manifest, manifest.locales.en!, undefined);

    // Verify initial lookup
    const found = siteIndex.getByPathname('/old-path', 'en');
    expect(found?.id).toBe('test-page');

    // Update pathname using in-place update (how filesystem-content-api does it)
    // First modify the manifest in place
    manifest.locales.en = {
      ...manifest.locales.en!,
      etag: 'v2',
      modified: '2023-01-02',
      pathname: '/new-path',
      previousPathnames: { '/old-path': '2023-01-02' },
    };

    // Then call addContent with the same manifest object
    siteIndex.addContent(manifest, manifest.locales.en, undefined);

    // Old path should not find anything
    const foundOld = siteIndex.getByPathname('/old-path', 'en');
    expect(foundOld).toBeNull();

    // New path should work
    const foundNew = siteIndex.getByPathname('/new-path', 'en');
    expect(foundNew?.id).toBe('test-page');

    // Previous pathname lookup should work
    const foundPrevious = siteIndex.getByPreviousPathname('/old-path', 'en');
    expect(foundPrevious?.id).toBe('test-page');
  });
});
