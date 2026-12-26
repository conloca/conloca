import { describe, expect, test } from 'bun:test';
import type { UpdateResult } from '@conloca/content-api-client';
import { ApplyClashError, withTheirs } from './apply-clash.js';
import { PageSettingsChangedError, pageSettingsSaveError } from './pageMetadata.js';

describe('page settings preserve actionable server refusals', () => {
  const cases: [NonNullable<UpdateResult['reason']>, string][] = [
    ['pathname_taken', 'That pathname is already in use. Please choose a different one.'],
    ['pathname_in_redirects', 'That pathname redirects to another page. Please choose a different one.'],
    ['not_found', 'This entry no longer exists. It may have already been deleted.'],
  ];
  for (const [reason, message] of cases) {
    test(`explains ${reason} even without a server error object`, () => {
      expect(pageSettingsSaveError({ success: false, reason }).message).toBe(message);
    });
    test(`does not replace ${reason} with a generic transport error`, () => {
      expect(pageSettingsSaveError({ success: false, reason, error: new Error('Request failed') }).message).toBe(
        message,
      );
    });
  }
  test('a stale write says nothing typed was lost, and hands over the page as it is now once that was read', () => {
    const stale = { success: false, reason: 'stale_write', error: new Error('Conflict') } as const;
    expect(pageSettingsSaveError(stale).message).toContain('your changes are still here');
    const page = { title: 'Theirs', pathname: '/', description: '', publishDate: null, unpublishDate: null };
    const error = pageSettingsSaveError(
      { ...stale, conflictDetails: { metaChanged: true, contentChanged: false, changedBy: 'Maria' } },
      { page, etag: 'newer' },
    );
    expect(error).toBeInstanceOf(PageSettingsChangedError);
    expect(error).toMatchObject({ latest: { page, etag: 'newer' }, message: expect.stringContaining('Maria') });
  });
  test('unclassified write failures retain the server explanation', () => {
    expect(
      pageSettingsSaveError({ success: false, reason: 'write_error', error: new Error('Storage unavailable') }).message,
    ).toBe('Storage unavailable');
  });
});

const clashOf = (anchor: string, theirs: string) => ({ anchor, base: 'base', ours: 'ours', theirs });

describe('withTheirs', () => {
  test('loads a top-level field under its form key', () => {
    expect(withTheirs({ title: 'ours' }, [clashOf('meta.title', 'theirs'), clashOf('category', 'news')])).toEqual({
      title: 'theirs',
      category: 'news',
    });
  });
  test('loads a nested field inside its branch and keeps the siblings', () => {
    const values = { seo: { robots: 'index', other: 1 } };
    expect(withTheirs(values, [clashOf('meta.seo.robots', 'noindex')])).toEqual({
      seo: { robots: 'noindex', other: 1 },
    });
    expect(values.seo.robots).toBe('index');
  });
  test('leaves a field inside a list alone, as no form key names it', () => {
    expect(withTheirs({ tags: ['a'] }, [clashOf('tags[id=x]', 'b')])).toEqual({ tags: ['a'] });
  });
  test('removes a nested field they deleted', () => {
    const deleted = { anchor: 'meta.seo.robots', base: 'index', ours: 'x', theirs: undefined };
    expect(withTheirs({ seo: { robots: 'index', other: 1 } }, [deleted])).toEqual({ seo: { other: 1 } });
  });
});

describe('ApplyClashError', () => {
  test("names the page's last other editor when the server knows them", () => {
    expect(new ApplyClashError([clashOf('meta.title', 'x')], 'Maria').message).toBe(
      'Title changed while you were editing (last edited by Maria). Check it and apply again.',
    );
  });
  test('names a field by its last plain key, and one inside a list by its list', () => {
    expect(new ApplyClashError([clashOf('meta.seo.robots', 'noindex'), clashOf('meta.tags[id=x]', 'b')]).message).toBe(
      'Robots and Tags changed while you were editing. Check them and apply again.',
    );
  });
});
