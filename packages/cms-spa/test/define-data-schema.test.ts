import { describe, expect, it } from 'bun:test';
import type { HostSchema } from '../src/host-schema.js';
import {
  type DataSchemas,
  dataCollectionHints,
  dataCollectionLabel,
  defineDataSchema,
} from '../src/page-schema-define.js';
import { type ProfileFields, profileFields } from './fixtures/typia/host-schemas.js';

describe('defineDataSchema — collection hints a site puts on a data schema', () => {
  it('hands label, single, titleField and columns back to the editor', () => {
    const schema = defineDataSchema({
      ...profileFields,
      label: 'Profiles',
      single: true,
      titleField: 'audience',
      columns: ['featured', 'order'],
    });

    expect(dataCollectionHints(schema)).toEqual({
      label: 'Profiles',
      single: true,
      titleField: 'audience',
      columns: ['featured', 'order'],
    });
  });

  it('refuses a title field or column the schema does not declare', () => {
    // @ts-expect-error -- a column must name a field of the entry type
    expect(() => defineDataSchema({ ...profileFields, columns: ['featured', 'nope'] })).toThrow(
      'defineDataSchema: no field "nope"',
    );
    // @ts-expect-error -- the title field must name a field of the entry type
    expect(() => defineDataSchema({ ...profileFields, titleField: 'missing' })).toThrow(
      'defineDataSchema: no field "missing"',
    );
  });

  it('still refuses what defineHostSchema refuses', () => {
    // @ts-expect-error -- validate must be a generated validator
    expect(() => defineDataSchema({ ...profileFields, validate: 'not a function' })).toThrow('defineHostSchema');
  });

  it('fits a DataSchemas registry and takes only a string field as the title', () => {
    const schemas: DataSchemas = {
      profiles: defineDataSchema<ProfileFields>({ ...profileFields, titleField: 'heroImage' }),
    };
    // @ts-expect-error -- `order` is a number, so it cannot title an entry
    defineDataSchema<ProfileFields>({ ...profileFields, titleField: 'order' });

    expect(dataCollectionHints(schemas.profiles)).toEqual({ titleField: 'heroImage' });
  });
});

describe('dataCollectionHints — reading hints from whatever schema object the site shipped', () => {
  it('reads none from a plain host schema', () => {
    expect(dataCollectionHints(profileFields)).toEqual({});
  });

  it('leaves out every hint of the wrong type', () => {
    const handWritten = { ...profileFields, label: 3, single: 'yes', titleField: ['name'], columns: ['name', 2] };

    expect(dataCollectionHints(handWritten)).toEqual({});
  });

  it.each(['null', '"authors"', '3'])(
    'reads none from %s, which a stale site bundle can export as a schema',
    (json) => {
      // The registry reaches the editor untyped at runtime; parsing JSON stands in for that boundary.
      const shipped: HostSchema = JSON.parse(json);

      expect(dataCollectionHints(shipped)).toEqual({});
      expect(dataCollectionLabel('siteSettings', shipped)).toBe('Site settings');
    },
  );
});

describe('dataCollectionLabel — the name a data collection goes by in the editor and in build errors', () => {
  it('uses the label hint, trimmed', () => {
    expect(dataCollectionLabel('settings', defineDataSchema({ ...profileFields, label: '  Site settings ' }))).toBe(
      'Site settings',
    );
  });

  it.each(['', '  '])('falls back to the key when the label is %p', (label) => {
    expect(dataCollectionLabel('siteSettings', defineDataSchema({ ...profileFields, label }))).toBe('Site settings');
  });

  it.each([
    ['settings', 'Settings'],
    ['siteSettings', 'Site settings'],
    ['site-settings', 'Site settings'],
    ['site_settings', 'Site settings'],
    ['FAQ', 'FAQ'],
  ])('names %p as %p in sentence case without a label', (key, label) => {
    expect(dataCollectionLabel(key, profileFields)).toBe(label);
  });
});
