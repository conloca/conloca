import { describe, expect, it } from 'bun:test';
import type { ContentManifest } from '@conloca/content-api-client';
import {
  collectionOrder,
  type DataRow,
  groupDataRows,
  pageOf,
  recentRows,
  rowLocale,
  searchRows,
  sortRows,
} from '../src/components/data/data-page-model.js';
import type { DataSchemas } from '../src/page-schema-define.js';
import { profileFields } from './fixtures/typia/host-schemas.js';

interface LocaleFixture {
  title: string;
  modified: string;
  name?: string;
}

function entry(id: string, collection: string, locales: Record<string, LocaleFixture>): ContentManifest {
  return {
    id,
    type: 'json',
    kind: 'data',
    collection,
    locales: Object.fromEntries(
      Object.entries(locales).map(([locale, { title, modified, name }]) => [
        locale,
        { locale, name, etag: 'm.c', created: modified, modified, meta: { title } },
      ]),
    ),
  };
}

function row(id: string, locales: Record<string, { title: string; modified: string }>, name = id): DataRow {
  return {
    id,
    collection: 'authors',
    name,
    locales: Object.fromEntries(Object.entries(locales).map(([locale, version]) => [locale, { name, ...version }])),
  };
}

const ids = (rows: DataRow[]) => rows.map((listed) => listed.id);

describe('groupDataRows', () => {
  it('puts each entry under its collection with every locale’s name, title and edit time', () => {
    const groups = groupDataRows([
      entry('vx-1', 'authors', {
        en: { name: 'john-doe', title: 'John Doe', modified: '2026-11-01T00:00:00Z' },
        ka: { name: 'john-doe', title: 'ჯონ დოუ', modified: '2026-11-02T00:00:00Z' },
      }),
      entry('vx-2', 'faq', { en: { name: 'shipping', title: 'Shipping', modified: '2026-11-03T00:00:00Z' } }),
      entry('vx-3', 'authors', { en: { name: 'jane', title: 'Jane', modified: '2026-11-04T00:00:00Z' } }),
    ]);

    expect([...groups.keys()]).toEqual(['authors', 'faq']);
    expect(ids(groups.get('authors') ?? [])).toEqual(['vx-1', 'vx-3']);
    expect(groups.get('authors')?.[0]).toEqual({
      id: 'vx-1',
      collection: 'authors',
      name: 'john-doe',
      locales: {
        en: { name: 'john-doe', title: 'John Doe', modified: '2026-11-01T00:00:00Z' },
        ka: { name: 'john-doe', title: 'ჯონ დოუ', modified: '2026-11-02T00:00:00Z' },
      },
    });
  });

  it('names an entry whose files carry no name by its ID and skips empty locale slots', () => {
    const nameless = entry('vx-9', 'authors', { en: { title: 'Nameless', modified: '2026-11-01T00:00:00Z' } });
    nameless.locales.de = undefined;

    const [listed] = groupDataRows([nameless]).get('authors') ?? [];

    expect(listed?.name).toBe('vx-9');
    expect(listed?.locales).toEqual({ en: { name: 'vx-9', title: 'Nameless', modified: '2026-11-01T00:00:00Z' } });
  });
});

describe('recentRows', () => {
  it('keeps the 5 most recently edited of 7, newest first, counting the newest edit in any locale', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7].map((day) =>
      row(`day-${day}`, { en: { title: `Day ${day}`, modified: `2026-11-0${day}T00:00:00Z` } }),
    );
    // An old entry whose Georgian version was edited last counts as the newest.
    rows.push(
      row('translated', {
        en: { title: 'Translated', modified: '2026-10-01T00:00:00Z' },
        ka: { title: 'ნათარგმნი', modified: '2026-11-09T00:00:00Z' },
      }),
    );
    rows.splice(0, 1);

    expect(rows).toHaveLength(7);
    expect(ids(recentRows(rows))).toEqual(['translated', 'day-7', 'day-6', 'day-5', 'day-4']);
    expect(ids(recentRows(rows, 2))).toEqual(['translated', 'day-7']);
  });
});

describe('sortRows', () => {
  const georgian = [
    row('zebra', { en: { title: 'Zebra', modified: '2026-11-01T00:00:00Z' } }),
    row('tbilisi', { ka: { title: 'თბილისი', modified: '2026-11-02T00:00:00Z' } }),
    row('apple', { en: { title: 'apple', modified: '2026-11-03T00:00:00Z' } }),
    row('batumi', { ka: { title: 'ბათუმი', modified: '2026-11-04T00:00:00Z' } }),
  ];

  it('orders names by the page language’s collation: Georgian letters first in ka', () => {
    expect(ids(sortRows(georgian, { by: 'name', order: 'asc', locale: 'ka', defaultLocale: 'en' }))).toEqual([
      'batumi',
      'tbilisi',
      'apple',
      'zebra',
    ]);
    expect(ids(sortRows(georgian, { by: 'name', order: 'asc', locale: 'en', defaultLocale: 'ka' }))).toEqual([
      'apple',
      'zebra',
      'batumi',
      'tbilisi',
    ]);
    expect(ids(sortRows(georgian, { by: 'name', order: 'desc', locale: 'ka', defaultLocale: 'en' }))).toEqual([
      'zebra',
      'apple',
      'tbilisi',
      'batumi',
    ]);
  });

  it('sorts by the page language’s title, else the default language’s, else the entry name', () => {
    const rows = [
      row('a', { en: { title: 'Charlie', modified: '2026-11-01T00:00:00Z' } }),
      row('b', { en: { title: 'Delta', modified: '2026-11-01T00:00:00Z' }, de: { title: 'Alpha', modified: '' } }),
      row('c', { en: { title: '', modified: '2026-11-01T00:00:00Z' } }, 'bravo'),
      row('d', { fr: { title: 'Aardvark', modified: '2026-11-01T00:00:00Z' } }, 'echo'),
    ];

    expect(ids(sortRows(rows, { by: 'name', order: 'asc', locale: 'de', defaultLocale: 'en' }))).toEqual([
      'b',
      'c',
      'a',
      'd',
    ]);
  });

  it('falls back to the browser’s collation for a locale code Intl refuses', () => {
    expect(ids(sortRows(georgian, { by: 'name', order: 'asc', locale: 'en_US', defaultLocale: 'en_US' }))).toEqual([
      'apple',
      'batumi',
      'tbilisi',
      'zebra',
    ]);
  });

  it('sorts by the newest edit in any locale', () => {
    expect(ids(sortRows(georgian, { by: 'modified', order: 'desc', locale: 'en', defaultLocale: 'en' }))).toEqual([
      'batumi',
      'apple',
      'tbilisi',
      'zebra',
    ]);
    expect(ids(sortRows(georgian, { by: 'modified', order: 'asc', locale: 'en', defaultLocale: 'en' }))).toEqual([
      'zebra',
      'tbilisi',
      'apple',
      'batumi',
    ]);
  });

  it('leaves the given array as it was', () => {
    const before = ids(georgian);
    sortRows(georgian, { by: 'name', order: 'asc', locale: 'ka', defaultLocale: 'en' });
    expect(ids(georgian)).toEqual(before);
  });
});

describe('searchRows', () => {
  const rows = [
    row('vx-1', { en: { title: 'John Doe', modified: '' }, ka: { title: 'ჯონ დოუ', modified: '' } }, 'john-doe'),
    row('vx-2', { en: { title: 'Jane Roe', modified: '' } }, 'jane-roe'),
  ];

  it('matches the name (the ID people see) and any locale’s title, ignoring letter case', () => {
    expect(ids(searchRows(rows, 'JOHN-D'))).toEqual(['vx-1']);
    expect(ids(searchRows(rows, 'jane-roe'))).toEqual(['vx-2']);
    expect(ids(searchRows(rows, 'roe'))).toEqual(['vx-2']);
    expect(ids(searchRows(rows, 'დოუ'))).toEqual(['vx-1']);
    expect(ids(searchRows(rows, 'nobody'))).toEqual([]);
  });

  it('never matches the hidden content ID, except as the name of an entry whose files carry none', () => {
    expect(ids(searchRows(rows, 'vx'))).toEqual([]);
    const nameless = row('vx-3', { en: { title: '', modified: '' } });
    expect(ids(searchRows([...rows, nameless], 'vx'))).toEqual(['vx-3']);
  });

  it('returns every row for an empty query', () => {
    expect(ids(searchRows(rows, '  '))).toEqual(['vx-1', 'vx-2']);
  });
});

describe('rowLocale', () => {
  it("reads a row in the page's locale, else the default, else one it has", () => {
    const both = row('a', { en: { title: 'A', modified: '' }, nl: { title: 'A', modified: '' } });
    const dutch = row('b', { nl: { title: 'B', modified: '' } });

    expect(rowLocale(both, 'nl', 'en')).toBe('nl');
    expect(rowLocale(both, 'ka', 'en')).toBe('en');
    expect(rowLocale(dutch, 'ka', 'en')).toBe('nl');
  });
});

describe('pageOf', () => {
  const rows = Array.from({ length: 120 }, (_, index) => index);

  it('cuts 50 rows per page, counting pages from 1', () => {
    expect(pageOf(rows, 1)).toEqual(rows.slice(0, 50));
    expect(pageOf(rows, 3)).toEqual(rows.slice(100, 120));
    expect(pageOf(rows, 4)).toEqual([]);
    expect(pageOf(rows, 2, 10)).toEqual(rows.slice(10, 20));
  });
});

describe('collectionOrder', () => {
  it('lists declared collections in declaration order, then folders the site’s code does not describe', () => {
    const dataSchemas: DataSchemas = { testimonials: profileFields, authors: profileFields, faq: profileFields };

    expect(collectionOrder(dataSchemas, ['legacy', 'authors', 'constructor', 'testimonials'])).toEqual([
      { name: 'testimonials', declared: true },
      { name: 'authors', declared: true },
      { name: 'faq', declared: true },
      { name: 'legacy', declared: false },
      { name: 'constructor', declared: false },
    ]);
  });
});
