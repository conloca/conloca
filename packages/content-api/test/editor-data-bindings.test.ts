import { describe, expect, test } from 'bun:test';
import { readEditorDataBindings } from '../src/editor-data-bindings.js';
import type { EditorDataBindings } from '../src/types.js';

describe('readEditorDataBindings', () => {
  test('reads back the bindings a site published, every route intact', () => {
    const bindings: EditorDataBindings = {
      siteName: 'default',
      locale: 'en',
      routes: {
        pages: { pages: { prefix: '/blog/', sort: 'title', limit: 3 }, locale: 'nl' },
        docs: { collections: ['team', 'faq'] },
        legal: {},
      },
    };

    expect(readEditorDataBindings(bindings)).toEqual(bindings);
  });

  test('drops a malformed route and keeps its neighbours', () => {
    const read = readEditorDataBindings({
      siteName: 'default',
      locale: 'en',
      routes: {
        pages: { pages: { prefix: '/' } },
        noPrefix: { pages: { sort: 'date-desc' } },
        unknownSort: { pages: { prefix: '/blog/', sort: 'newest' } },
        zeroLimit: { pages: { prefix: '/blog/', limit: 0 } },
        mixedCollections: { collections: ['team', 42] },
        numericLocale: { locale: 7 },
        notAnObject: 'pages',
      },
    });

    expect(read).toEqual({ siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/' } } } });
  });

  test('keeps only the fields a binding declares, never extra keys', () => {
    const read = readEditorDataBindings({
      siteName: 'default',
      locale: 'en',
      routes: { pages: { pages: { prefix: '/', extra: true }, script: 'alert(1)' } },
      extra: 'ignored',
    });

    expect(read).toEqual({ siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/' } } } });
  });

  test('gives nothing for a value that is not bindings at all', () => {
    expect(readEditorDataBindings(undefined)).toBeUndefined();
    expect(readEditorDataBindings('bindings')).toBeUndefined();
    expect(readEditorDataBindings(null)).toBeUndefined();
    expect(readEditorDataBindings([])).toBeUndefined();
  });

  test('gives nothing when the site, locale or route table is missing', () => {
    expect(readEditorDataBindings({ locale: 'en', routes: {} })).toBeUndefined();
    expect(readEditorDataBindings({ siteName: 'default', routes: {} })).toBeUndefined();
    expect(readEditorDataBindings({ siteName: 'default', locale: 'en' })).toBeUndefined();
    expect(readEditorDataBindings({ siteName: 'default', locale: 'en', routes: [] })).toBeUndefined();
  });

  test('keeps well-formed route entries in order, dropping a bad item and a non-string frame', () => {
    const read = readEditorDataBindings({
      siteName: 'default',
      locale: 'en',
      routes: {},
      entries: [
        { name: 'blog', collection: 'blog', frame: 'blog' },
        { name: 1 },
        { name: 'x', collection: 'x', frame: 2 },
      ],
    });

    expect(read).toEqual({
      siteName: 'default',
      locale: 'en',
      routes: {},
      entries: [
        { name: 'blog', collection: 'blog', frame: 'blog' },
        { name: 'x', collection: 'x' },
      ],
    });
  });

  test('leaves entries absent when the input has none', () => {
    const read = readEditorDataBindings({ siteName: 'default', locale: 'en', routes: {} });

    expect(read !== undefined && 'entries' in read).toBe(false);
  });

  test('keeps a fragment preview route, with and without entries', () => {
    const bare = { siteName: 'default', locale: 'en', routes: {}, fragmentPreviewRoute: '/blog/x' };
    const withEntries = { ...bare, entries: [{ name: 'blog', collection: 'blog' }] };

    expect(readEditorDataBindings(bare)).toEqual(bare);
    expect(readEditorDataBindings(withEntries)).toEqual(withEntries);
  });

  test('keeps named looks in order and drops a malformed list without losing the default or routes', () => {
    const base = { siteName: 'default', locale: 'en', routes: { pages: {} }, fragmentPreviewRoute: '/docs/' };
    const docs = { name: 'Docs', path: '/docs/' };
    const blog = { name: 'Blog', path: '/blog/' };
    const valid = { ...base, fragmentLooks: [docs, blog] };
    expect(readEditorDataBindings(valid)).toEqual(valid);
    for (const fragmentLooks of [
      blog,
      [docs],
      [docs, blog, null],
      [docs, { ...blog, name: 'Docs' }],
      [docs, { ...blog, name: ' ' }],
      [docs, { ...blog, path: 'blog' }],
    ]) {
      expect(readEditorDataBindings({ ...base, fragmentLooks })).toEqual(base);
    }
  });

  test('drops a fragment preview route that is not a site path', () => {
    const base = { siteName: 'default', locale: 'en', routes: {} };

    expect(readEditorDataBindings({ ...base, fragmentPreviewRoute: 1 })).toEqual(base);
    expect(readEditorDataBindings({ ...base, fragmentPreviewRoute: 'blog', entries: [] })).toEqual({
      ...base,
      entries: [],
    });
  });
});
