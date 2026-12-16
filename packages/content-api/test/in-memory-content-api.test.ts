import { describe, expect, test } from 'bun:test';
import { InMemoryContentAPI } from '../src/in-memory-content-api.js';
import type { CreateContentInput } from '../src/types.js';
import { createContentAPITestSuite } from './content-api.shared-tests.js';
import { assertDefined, getCreatedId } from './test-helpers.js';

// Run the shared conformance suite against InMemoryContentAPI. The in-memory
// impl serves as the reference backend for the contract: anything that
// passes here must also pass against the filesystem impl.
createContentAPITestSuite('InMemoryContentAPI', async () => {
  const api = new InMemoryContentAPI({
    sites: {
      shop: {
        locales: ['en', 'nl', 'de'],
        defaultLocale: 'en',
        domains: {
          en: 'shop.com',
          nl: 'shop.nl',
          de: 'shop.de',
        },
      },
      corporate: {
        locales: ['en', 'nl'],
        defaultLocale: 'en',
        domains: {
          en: 'corporate.com',
          nl: 'corporate.nl',
        },
      },
    },
    globalLocales: ['en', 'nl', 'de', 'fr', 'es'],
  });

  let counter = 0;
  return {
    api,
    uniq: () => `${Date.now().toString(36)}-${++counter}`,
    cleanup: async () => {
      api.clear();
    },
  };
});

describe('InMemoryContentAPI native MDX pages', () => {
  test('refuse reserved file fields as document metadata on create, new language and update, as on the filesystem', async () => {
    const api = new InMemoryContentAPI({
      sites: { docs: { locales: ['en', 'de'], defaultLocale: 'en' } },
      globalLocales: ['en', 'de'],
    });
    const page: CreateContentInput = {
      kind: 'page',
      type: 'mdx',
      site: 'docs',
      collection: 'pages',
      locales: { en: { pathname: '/guide', meta: { title: 'Guide', id: 'forged' }, content: { mdx: '# Guide' } } },
    };
    expect(await api.createContent(page)).toMatchObject({ success: false, reason: 'invalid_document' });

    const id = getCreatedId(
      await api.createContent({ ...page, locales: { en: { ...page.locales.en, meta: { title: 'Guide' } } } }),
    );
    expect(
      await api.addLocale({ id, locale: 'de', meta: { title: 'Anleitung', modified: 'x' }, content: { mdx: '# A' } }),
    ).toMatchObject({ success: false, reason: 'invalid_document' });
    const current = await api.getLocalized(id, 'en');
    assertDefined(current);
    expect(current.localized.mdxPageSource).toBe('native');
    expect(
      await api.updateLocalized({
        id,
        locale: 'en',
        etag: current.localized.etag,
        data: { meta: { previousPathnames: { '/old': '2026-01-01' } } },
      }),
    ).toMatchObject({ success: false, reason: 'invalid_document' });
  });
});
