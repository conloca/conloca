import { describe, expect, it } from 'bun:test';
import { cellView, dataColumns, isShortTextField, titleFieldOf } from '../src/components/data/data-columns.js';
import type { HostSchema } from '../src/host-schema.js';
import { defineDataSchema } from '../src/page-schema-define.js';
import type { FieldInfo } from '../src/utils/schema-fields.js';
import {
  bioFields,
  heroFields,
  siteSettingsFields,
  teamMemberFields,
  testimonialFields,
} from './fixtures/typia/host-schemas.js';
import { pinTimeZone } from './time-zone.js';

const text: FieldInfo = { type: 'string', isOptional: true, isNullable: false };
const list: FieldInfo = { type: 'array', isOptional: true, isNullable: false };
const date: FieldInfo = { type: 'date', format: 'date-time', isOptional: true, isNullable: false };
const calendarDay: FieldInfo = { ...text, format: 'date' };

/** What a stale site bundle can export where the editor expects a generated schema. */
const outdatedSchema: HostSchema = JSON.parse('{"validate":null,"metadata":{"version":"3.0"}}');

describe('isShortTextField — a string short enough to name an entry', () => {
  it('takes a plain string and one limited to 120 characters', () => {
    expect(isShortTextField('author', text)).toBe(true);
    expect(isShortTextField('author', { ...text, maxLength: 120 })).toBe(true);
    expect(isShortTextField('buttonText', text)).toBe(true);
  });

  it('refuses a string limited to more than 120 characters', () => {
    expect(isShortTextField('tagline', { ...text, maxLength: 500 })).toBe(false);
  });

  it('refuses long-text names, formats, choices and non-strings', () => {
    expect(isShortTextField('quote', text)).toBe(false);
    expect(isShortTextField('shortBio', text)).toBe(false);
    expect(isShortTextField('homepage', { ...text, format: 'url' })).toBe(false);
    expect(isShortTextField('contact', { ...text, format: 'email' })).toBe(false);
    expect(isShortTextField('audience', { ...text, type: 'enum', enumValues: ['dev'] })).toBe(false);
    expect(isShortTextField('joined', date)).toBe(false);
    expect(isShortTextField('birthday', calendarDay)).toBe(false);
    expect(isShortTextField('tags', list)).toBe(false);
  });

  it('refuses a picture field, so a file path never names an entry', () => {
    expect(isShortTextField('heroImage', text)).toBe(false);
    expect(isShortTextField('imageDescription', text)).toBe(false);
  });
});

describe('titleFieldOf — the field whose value names an entry', () => {
  it('skips a long first field, with the hint and without it', () => {
    expect(titleFieldOf(testimonialFields)).toBe('author');
    expect(titleFieldOf(defineDataSchema({ ...testimonialFields, titleField: 'author' }))).toBe('author');
  });

  it('follows the titleField hint over every other rule', () => {
    expect(titleFieldOf(defineDataSchema({ ...teamMemberFields, titleField: 'role' }))).toBe('role');
  });

  it('takes a field named name over an earlier short field', () => {
    expect(titleFieldOf(teamMemberFields)).toBe('name');
  });

  it('takes the first short string when no field has a naming name, all fields optional', () => {
    expect(titleFieldOf(siteSettingsFields)).toBe('siteName');
  });

  it('passes over a picture field for the first short string', () => {
    expect(titleFieldOf(heroFields)).toBe('headline');
  });

  it('ignores a titleField hint the schema does not declare', () => {
    const handWritten = { ...testimonialFields, titleField: 'missing' };

    expect(titleFieldOf(handWritten)).toBe('author');
  });

  it('has none when every string is long text', () => {
    expect(titleFieldOf(bioFields)).toBeUndefined();
  });

  it('has none for a schema that is not a generated host schema', () => {
    expect(titleFieldOf(outdatedSchema)).toBeUndefined();
  });
});

describe('dataColumns — the fields a collection table shows', () => {
  it('is the title then the next three displayable fields, skipping lists and groups', () => {
    expect(dataColumns(teamMemberFields)).toEqual(['name', 'role', 'featured', 'joined']);
    expect(dataColumns(testimonialFields)).toEqual(['author', 'quote', 'company', 'photoImage']);
  });

  it('follows the columns hint after the title', () => {
    expect(dataColumns(defineDataSchema({ ...teamMemberFields, columns: ['email', 'headshotImage'] }))).toEqual([
      'name',
      'email',
      'headshotImage',
    ]);
  });

  it('drops hinted columns the schema does not declare, repeats and the title, and keeps a hinted list', () => {
    const handWritten = { ...teamMemberFields, columns: ['email', 'nope', 'email', 'name', 'links'] };

    expect(dataColumns(handWritten)).toEqual(['name', 'email', 'links']);
  });

  it('is only the other columns when no field names the entry', () => {
    expect(dataColumns(bioFields)).toEqual(['bio']);
  });

  it('is empty for a schema that is not a generated host schema', () => {
    expect(dataColumns(outdatedSchema)).toEqual([]);
  });
});

describe('cellView — how a value shows in a table cell', () => {
  it('shows text and numbers as text', () => {
    expect(cellView('author', text, 'Ana', 'en')).toEqual({ kind: 'text', text: 'Ana' });
    expect(cellView('order', { ...text, type: 'number' }, 3, 'en')).toEqual({ kind: 'text', text: '3' });
    expect(cellView('author', undefined, 'Ana', 'en')).toEqual({ kind: 'text', text: 'Ana' });
  });

  it('shows a yes/no value as a boolean', () => {
    expect(cellView('featured', { ...text, type: 'boolean' }, false, 'en')).toEqual({ kind: 'bool', value: false });
  });

  it('shows a picture field as an image', () => {
    expect(cellView('headshotImage', text, '/images/ana.jpg', 'en')).toEqual({
      kind: 'image',
      src: '/images/ana.jpg',
    });
  });

  it('shows a list of strings as its first two values and how many more', () => {
    expect(cellView('tags', list, ['a'], 'en')).toEqual({ kind: 'list', text: 'a' });
    expect(cellView('tags', list, ['a', 'b'], 'en')).toEqual({ kind: 'list', text: 'a, b' });
    expect(cellView('tags', list, ['a', 'b', 'c', 'd'], 'en')).toEqual({ kind: 'list', text: 'a, b +2' });
  });

  it('counts a list of anything else', () => {
    const links = [{ url: '/a' }, { url: '/b' }, { url: '/c' }];

    expect(cellView('links', list, links, 'en')).toEqual({ kind: 'list', text: '3 items' });
    expect(cellView('links', list, [{ url: '/a' }], 'en')).toEqual({ kind: 'list', text: '1 item' });
  });

  it.each([
    ['an object', { city: 'Tbilisi' }],
    ['an empty list', []],
    ['an empty string', ''],
    ['blank text', '  '],
    ['null', null],
    ['nothing', undefined],
  ])('shows %s as empty', (_name, value) => {
    expect(cellView('office', text, value, 'en')).toEqual({ kind: 'empty' });
  });
});

describe('cellView — a date in a table cell', () => {
  pinTimeZone('UTC');

  it('shows a date in the given locale', () => {
    expect(cellView('joined', date, '2026-03-15T12:00:00Z', 'en-US')).toEqual({ kind: 'text', text: '3/15/2026' });
    expect(cellView('joined', date, '2026-03-15T12:00:00Z', 'de')).toEqual({ kind: 'text', text: '15.3.2026' });
  });

  it('shows a date the locale code cannot format in the browser locale, and an unreadable date as typed', () => {
    expect(cellView('joined', date, '2026-03-15T12:00:00Z', 'en_US')).toMatchObject({ kind: 'text' });
    expect(cellView('joined', date, 'soon', 'en')).toEqual({ kind: 'text', text: 'soon' });
  });
});

describe('cellView — a calendar day in a table cell, west of Greenwich', () => {
  pinTimeZone('Etc/GMT+12');

  it('shows the day as stored, in the given locale', () => {
    expect(cellView('birthday', calendarDay, '2026-03-15', 'en-US')).toEqual({ kind: 'text', text: '3/15/2026' });
    expect(cellView('birthday', calendarDay, '2026-03-15', 'de')).toEqual({ kind: 'text', text: '15.3.2026' });
  });
});
