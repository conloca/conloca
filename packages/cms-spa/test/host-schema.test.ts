import { describe, expect, it } from 'bun:test';
import fc from 'fast-check';
import { defineHostSchema, hostSchemaFieldNames, isHostSchema } from '../src/host-schema.js';
import { definePageSchema, toPageSchemaDescriptor } from '../src/page-schema-define.js';
import { fieldsOfHostSchema, isReadOnlyField } from '../src/utils/schema-fields.js';
import {
  articleFields,
  navigationFields,
  profileFields,
  publishedAtFields,
  starlightFields,
  teamMemberFields,
} from './fixtures/typia/host-schemas.js';

/**
 * Host schemas are generated validators + generated metadata. Everything below
 * runs compiler output from `test/fixtures/typia/host-schemas.ts`; the form
 * the editor renders is read from the metadata alone.
 */
describe('fieldsOfHostSchema — the form a generated host schema renders as', () => {
  it('maps every control-relevant JSON Schema shape to the FieldInfo the form switches on', () => {
    expect(fieldsOfHostSchema(profileFields)).toEqual({
      heroImage: { type: 'string', isOptional: true, isNullable: false },
      featured: { type: 'boolean', isOptional: false, isNullable: false },
      order: { type: 'number', isOptional: true, isNullable: false },
      audience: { type: 'enum', enumValues: ['dev', 'ops'], isOptional: false, isNullable: false },
      readingTime: { type: 'number', isOptional: false, isNullable: true },
      relatedSlugs: { type: 'array', stringItems: true, isOptional: true, isNullable: false },
      reviewedAt: { type: 'date', format: 'date-time', isOptional: true, isNullable: false },
      contact: { type: 'string', format: 'email', isOptional: true, isNullable: false },
      homepage: { type: 'string', format: 'url', isOptional: true, isNullable: false },
      rating: { type: 'number', isOptional: true, isNullable: false },
      badge: { type: 'object', isOptional: true, isNullable: false },
    });
  });

  it('says which lists hold only strings, and reads a group, alone or in a union, as an object', () => {
    expect(fieldsOfHostSchema(navigationFields)).toMatchObject({
      menu: { type: 'array', stringItems: false },
      seo: { type: 'object' },
      tags: { type: 'array', stringItems: true },
    });
    // A list beside other shapes holds what a text list cannot show.
    const { footer } = fieldsOfHostSchema(navigationFields);
    expect(footer && isReadOnlyField(footer)).toBe(true);
    expect(fieldsOfHostSchema(starlightFields).sidebar).toMatchObject({ type: 'object' });
    expect(fieldsOfHostSchema(teamMemberFields).office).toEqual({ type: 'object', isOptional: true, isNullable: true });
  });

  it('carries JSDoc descriptions and max lengths from the generated metadata', () => {
    expect(fieldsOfHostSchema(articleFields).author).toEqual({
      type: 'string',
      description: 'Byline shown on cards',
      isOptional: true,
      isNullable: false,
    });
    expect(fieldsOfHostSchema(articleFields).excerpt).toEqual({
      type: 'string',
      maxLength: 300,
      isOptional: true,
      isNullable: false,
    });
    expect(fieldsOfHostSchema(publishedAtFields).publishedAt).toEqual({
      type: 'date',
      format: 'date-time',
      description: 'When this goes live',
      isOptional: true,
      isNullable: false,
    });
  });

  it('falls back to a text input for a union with no single control', () => {
    expect(fieldsOfHostSchema(starlightFields).editUrl).toEqual({
      type: 'string',
      isOptional: true,
      isNullable: false,
    });
  });

  it('keeps declaration order and hands out the same record every call', () => {
    expect(Object.keys(fieldsOfHostSchema(articleFields))).toEqual([
      'author',
      'date',
      'excerpt',
      'featuredImage',
      'tags',
    ]);
    expect(fieldsOfHostSchema(articleFields)).toBe(fieldsOfHostSchema(articleFields));
  });
});

describe('the generated validators a host schema carries', () => {
  it('accept a conforming entry and report a wrong field at its path', () => {
    expect(articleFields.validate({ author: 'Ada', tags: ['a'] }).success).toBe(true);
    const failure = articleFields.validate({ tags: 'not-an-array' });
    expect(failure.success).toBe(false);
    expect(failure.success === false && failure.errors.map((error) => error.path)).toEqual(['$input.tags']);
  });

  it('enforce generated constraints (MaxLength, Format, literal unions)', () => {
    expect(articleFields.validate({ excerpt: 'x'.repeat(301) }).success).toBe(false);
    expect(starlightFields.validate({ title: 'T', editUrl: 'not a url' }).success).toBe(false);
    expect(starlightFields.validate({ title: 'T', editUrl: false }).success).toBe(true);
    expect(starlightFields.validate({ title: 'T', template: 'landing' }).success).toBe(false);
  });

  it('a prune validator strips undeclared nested keys, the z.object() default', () => {
    const entry = { title: 'T', sidebar: { label: 'L', stray: 1 } };
    const result = starlightFields.validate(entry);
    expect(result.success && result.data.sidebar).toEqual({ label: 'L' });
  });

  it('accepts every entry built from the declared field types (property)', () => {
    fc.assert(
      fc.property(
        fc.record(
          { author: fc.string(), date: fc.string(), featuredImage: fc.string(), tags: fc.array(fc.string()) },
          { requiredKeys: [] },
        ),
        (entry) => {
          expect(articleFields.validate(entry).success).toBe(true);
        },
      ),
    );
  });
});

describe('defineHostSchema / definePageSchema declaration guards', () => {
  it('refuses metadata generated for a non-object type', () => {
    expect(() =>
      defineHostSchema({
        validate: articleFields.validate,
        metadata: { version: '3.1', components: {}, schema: { type: 'string' } },
      }),
    ).toThrow(/object type/);
  });

  it("coreFields 'none' requires the host schema to declare title", () => {
    expect(() => definePageSchema({ schema: articleFields, coreFields: { mode: 'none' } })).toThrow(/title/);
    expect(() => definePageSchema({ schema: starlightFields, coreFields: { mode: 'none' } })).not.toThrow();
  });

  it('wraps a bare host schema as a full-mode descriptor and passes a descriptor through', () => {
    expect(toPageSchemaDescriptor(articleFields)).toEqual({ schema: articleFields, coreFields: { mode: 'full' } });
    const descriptor = definePageSchema({ schema: starlightFields, coreFields: { mode: 'minimal' } });
    expect(toPageSchemaDescriptor(descriptor)).toBe(descriptor);
  });

  it('lists top-level field names from the metadata', () => {
    expect(hostSchemaFieldNames(starlightFields)).toEqual([
      'title',
      'description',
      'template',
      'draft',
      'editUrl',
      'sidebar',
    ]);
  });
});

describe('isHostSchema — telling a generated host schema from what a site bundle can export instead', () => {
  it('accepts a generated schema', () => {
    expect(isHostSchema(articleFields)).toBe(true);
  });

  it.each([
    ['a validator-library object with no metadata', { parse: () => ({}), shape: {} }],
    ['an object with a validator and no metadata', { validate: articleFields.validate }],
    ['metadata with no validator', { metadata: articleFields.metadata }],
    ['metadata of another JSON Schema version', { validate: articleFields.validate, metadata: { version: '3.0' } }],
    [
      'metadata with no components',
      { validate: articleFields.validate, metadata: { version: '3.1', schema: articleFields.metadata.schema } },
    ],
    ['null metadata', { validate: articleFields.validate, metadata: null }],
    [
      'metadata with no schema',
      { validate: articleFields.validate, metadata: { version: '3.1', components: articleFields.metadata.components } },
    ],
    [
      'metadata with null components',
      {
        validate: articleFields.validate,
        metadata: { version: '3.1', schema: articleFields.metadata.schema, components: null },
      },
    ],
    ['a validator that is not a function', { validate: 'yes', metadata: articleFields.metadata }],
    ['null', null],
    ['a string', 'article'],
  ])('refuses %s', (_name, value) => {
    expect(isHostSchema(value)).toBe(false);
  });
});
