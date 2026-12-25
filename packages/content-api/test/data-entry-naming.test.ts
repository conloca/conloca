import { describe, expect, it } from 'bun:test';
import {
  dataCollectionKeyLabel,
  dataEntryId,
  dataEntryStoredTitle,
  dataEntryTitle,
  isImageFieldName,
  isLongTextFieldName,
  RESERVED_DATA_ENTRY_IDS,
} from '../src/data-entry-naming.js';
import * as browserEntry from '../src/index.js';

describe('dataEntryId — the ID a new data entry gets from its title', () => {
  it('lowercases and joins words with hyphens', () => expect(dataEntryId('John Doe', []).id).toBe('john-doe'));
  it('writes Georgian in Latin letters', () => expect(dataEntryId('ნინო წულაკაური', []).id).toBe('nino-tsulakauri'));
  it('writes Russian in Latin letters', () => expect(dataEntryId('Привет мир', []).id).toBe('privet-mir'));
  it('writes Ukrainian and capital letters in Latin letters', () =>
    expect(dataEntryId('Їжак Єва Щука', []).id).toBe('yizhak-yeva-shchuka'));
  it('reads a decomposed й as й, not и', () => expect(dataEntryId('Й'.normalize('NFD'), []).id).toBe('y'));
  it('keeps the base letter of an accented letter', () => expect(dataEntryId('Über café', []).id).toBe('uber-cafe'));
  it('writes Latin letters that have no accent to drop in plain letters', () => {
    expect(dataEntryId('Straße', []).id).toBe('strasse');
    expect(dataEntryId('Bjørn', []).id).toBe('bjorn');
    expect(dataEntryId('Łukasz', []).id).toBe('lukasz');
  });
  it('writes Belarusian, Serbian and Macedonian letters in Latin letters', () => {
    expect(dataEntryId('Беларусь ў', []).id).toBe('belarus-u');
    expect(dataEntryId('Љубљана', []).id).toBe('ljubljana');
    expect(dataEntryId('Ѓорѓе Ќерка', []).id).toBe('gjorgje-kjerka');
  });
  it('names a source with nothing to keep untitled', () => {
    expect(dataEntryId('🎉', []).id).toBe('untitled');
    expect(dataEntryId('', []).id).toBe('untitled');
    expect(dataEntryId('🎉', ['untitled']).id).toBe('untitled-2');
  });
  it('adds -1 to a reserved name', () => {
    expect(dataEntryId('con', [])).toEqual({ id: 'con-1', reason: 'reserved' });
    expect(dataEntryId('New', []).id).toBe('new-1');
    expect(dataEntryId('lpt9', []).id).toBe('lpt9-1');
    expect(dataEntryId('con', ['Con-1'])).toEqual({ id: 'con-2', reason: 'taken' });
    expect(dataEntryId('con', ['con'])).toEqual({ id: 'con-1', reason: 'taken' });
    expect(RESERVED_DATA_ENTRY_IDS).toContain('com1');
    expect(RESERVED_DATA_ENTRY_IDS).toHaveLength(23);
  });
  it('takes the next free number when the name is taken in any letter case', () => {
    expect(dataEntryId('John Doe', ['JOHN-DOE'])).toEqual({ id: 'john-doe-2', reason: 'taken' });
    expect(dataEntryId('John Doe', ['john-doe', 'John-Doe-2']).id).toBe('john-doe-3');
    expect(dataEntryId('John Doe', ['other'])).toEqual({ id: 'john-doe', reason: null });
  });
  it('cuts a long name at a hyphen within 50 characters', () =>
    expect(dataEntryId(`${'a'.repeat(30)} ${'b'.repeat(30)}`, []).id).toBe('a'.repeat(30)));
  it('cuts a long name with no hyphen at 50 characters', () =>
    expect(dataEntryId('a'.repeat(60), []).id).toBe('a'.repeat(50)));
  it('cuts at 50 characters when the last hyphen would leave fewer than 20', () =>
    expect(dataEntryId(`a-${'b'.repeat(60)}`, []).id).toBe(`a-${'b'.repeat(48)}`));
  it('keeps a word that ends exactly at 50 characters', () =>
    expect(dataEntryId(`${'a'.repeat(50)} b`, []).id).toBe('a'.repeat(50)));
  it('always gives a valid data entry name', () => {
    for (const source of ['x', ' -- ', 'Ана & Бо!', 'ჰ', '😀 smile', 'a/b\\c.d']) {
      expect(dataEntryId(source, []).id).toMatch(/^[a-zA-Z0-9_-]+$/);
    }
  });
});

describe('dataEntryTitle — the title read from the entry data alone', () => {
  it('skips long-text fields for the first short string', () =>
    expect(dataEntryTitle({ quote: 'Long words', author: 'Ana' })).toBe('Ana'));
  it('takes the titleField first', () =>
    expect(dataEntryTitle({ quote: 'Q', author: 'Ana' }, { titleField: 'quote' })).toBe('Q'));
  it('takes a field named title, name, label or heading next', () => {
    expect(dataEntryTitle({ shortBio: 'x', heading: 'H' })).toBe('H');
    expect(dataEntryTitle({ role: 'CEO', name: 'Ana' })).toBe('Ana');
    expect(dataEntryTitle({ heading: 'H', title: 'T' })).toBe('T');
  });
  it('gives nothing when no string is there', () => {
    expect(dataEntryTitle({ count: 3 })).toBeUndefined();
    expect(dataEntryTitle({})).toBeUndefined();
  });
  it('trims the value', () => expect(dataEntryTitle({ title: '  Hello  ' })).toBe('Hello'));
  it('passes over empty and non-string values at every step', () => {
    expect(dataEntryTitle({ quote: ' ', title: '', role: 'CEO' }, { titleField: 'quote' })).toBe('CEO');
    expect(dataEntryTitle({ order: 2, role: 'CEO' }, { titleField: 'order' })).toBe('CEO');
    expect(dataEntryTitle({ title: 'T' }, { titleField: 'missing' })).toBe('T');
  });
  it('takes a short label whose name ends in Text', () =>
    expect(dataEntryTitle({ buttonText: 'Buy', href: '/x' })).toBe('Buy'));
  it('passes over strings longer than 120 characters', () =>
    expect(dataEntryTitle({ intro: 'x'.repeat(121), role: 'CEO' })).toBe('CEO'));
  it('passes over a picture address for the first short string', () =>
    expect(dataEntryTitle({ heroImage: '/a.jpg', headline: 'Spring' })).toBe('Spring'));
});

describe('isImageFieldName', () => {
  it('knows a picture field by image in its name, in any letter case', () => {
    for (const name of ['image', 'heroImage', 'IMAGE_URL', 'imagePath']) expect(isImageFieldName(name)).toBe(true);
  });
  it('leaves an image description and other names alone', () => {
    for (const name of ['imageDescription', 'title', 'img']) expect(isImageFieldName(name)).toBe(false);
  });
});

describe('dataEntryStoredTitle — a data entry title as stored', () => {
  it('trims the title', () => expect(dataEntryStoredTitle('  Hello  ')).toBe('Hello'));
  it('cuts it to 120 characters', () => expect(dataEntryStoredTitle('a'.repeat(130))).toBe('a'.repeat(120)));
  it('never splits an emoji at the cut', () => {
    const title = dataEntryStoredTitle(`${'x'.repeat(119)}😀z`);
    expect(title).toBe(`${'x'.repeat(119)}😀`);
  });
  it('keeps 120 Georgian letters whole', () => {
    const georgian = 'ნ'.repeat(120);
    expect(dataEntryStoredTitle(`${georgian}ო`)).toBe(georgian);
  });
  it('gives an empty title for a blank one', () => expect(dataEntryStoredTitle('   ')).toBe(''));
});

describe('dataCollectionKeyLabel — a collection key in sentence case', () => {
  it.each([
    ['settings', 'Settings'],
    ['siteSettings', 'Site settings'],
    ['site-settings', 'Site settings'],
    ['site_settings', 'Site settings'],
    ['FAQ', 'FAQ'],
    ['FAQItems', 'FAQ items'],
  ])('names %p as %p', (key, label) => expect(dataCollectionKeyLabel(key)).toBe(label));
});

describe('isLongTextFieldName', () => {
  it('knows the long-text names in any letter case, also as a suffix', () => {
    for (const name of ['description', 'Content', 'BODY', 'text', 'quote', 'bio', 'summary', 'excerpt']) {
      expect(isLongTextFieldName(name)).toBe(true);
    }
    expect(isLongTextFieldName('message')).toBe(true);
    expect(isLongTextFieldName('details')).toBe(true);
    expect(isLongTextFieldName('shortBio')).toBe(true);
    expect(isLongTextFieldName('seo_description')).toBe(true);
    expect(isLongTextFieldName('Text')).toBe(true);
  });
  it('leaves other names short', () => {
    for (const name of ['title', 'name', 'author', 'role', 'bioLink', 'detail', 'buttonText', 'context', 'subtext']) {
      expect(isLongTextFieldName(name)).toBe(false);
    }
  });
});

describe('the browser entry', () => {
  it('re-exports the data entry naming rules', () => {
    expect(browserEntry.dataEntryId).toBe(dataEntryId);
    expect(browserEntry.dataEntryTitle).toBe(dataEntryTitle);
    expect(browserEntry.isLongTextFieldName).toBe(isLongTextFieldName);
    expect(browserEntry.dataEntryStoredTitle).toBe(dataEntryStoredTitle);
    expect(browserEntry.dataCollectionKeyLabel).toBe(dataCollectionKeyLabel);
    expect(browserEntry.RESERVED_DATA_ENTRY_IDS).toBe(RESERVED_DATA_ENTRY_IDS);
  });
});
