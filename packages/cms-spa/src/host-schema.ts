import { dataCollectionKeyLabel } from '@conloca/content-api/data-entry-naming';
import type { IJsonSchemaUnit, IValidation } from '@typia/interface';

/**
 * The contract a site's `pageSchemas` / `dataSchemas` entries are written in.
 *
 * A site's content schema is dynamic from this package's point of view — it is
 * declared in the host's own source and only reaches the CMS at runtime — so the
 * CMS cannot generate anything for it. The host does, with Typia, where the type
 * lives:
 *
 * ```ts
 * import typia from 'typia';
 *
 * interface BlogFields {
 *   // A JSDoc comment here becomes the field's help text in the editor.
 *   excerpt?: string;
 * }
 *
 * export const articleFields = defineHostSchema<BlogFields>({
 *   validate: typia.createValidate<BlogFields>(),
 *   metadata: typia.json.schema<BlogFields>(),
 * });
 * ```
 *
 * Both members are compiler output for the same `T`: `validate` is what the
 * build validates stored entries with (`@conloca/astro-cms`'s loader), and
 * `metadata` is the JSON Schema the editor renders its form from. Nothing here
 * re-describes the shape by hand, and the `T` parameter ties the two together at
 * compile time.
 *
 * `typia.plain.createValidatePrune<T>()` is the Zod-`z.object()` equivalent for
 * `validate`: on success it also drops undeclared nested keys. Plain
 * `typia.createValidate<T>()` keeps them.
 */
export interface HostSchema<T extends object = object> {
  /** A generated Typia validator for `T` (`typia.createValidate<T>()` or `typia.plain.createValidatePrune<T>()`). */
  readonly validate: (input: unknown) => IValidation<T>;
  /** Generated JSON Schema metadata for `T` (`typia.json.schema<T>()`). */
  readonly metadata: IJsonSchemaUnit<'3.1', T>;
}

/** The value type a {@link HostSchema} validates — the `z.infer` of this contract. */
export type HostSchemaType<S> = S extends HostSchema<infer T> ? T : never;

/**
 * Typed identity for a {@link HostSchema}. Refuses at declaration time what the
 * editor and the loader could not use: a validator that is not a function, or
 * metadata whose root is not an object type (content entries are records).
 */
export function defineHostSchema<T extends object>(schema: HostSchema<T>): HostSchema<T> {
  if (typeof schema.validate !== 'function') {
    throw new Error('defineHostSchema: `validate` must be a generated Typia validator (typia.createValidate<T>()).');
  }
  if (schema.metadata?.version !== '3.1' || rootObjectOf(schema.metadata) === null) {
    throw new Error(
      'defineHostSchema: `metadata` must be `typia.json.schema<T>()` (JSON Schema 3.1) for an object type T.',
    );
  }
  return schema;
}

/** How the editor presents a data collection, read off its schema with {@link dataCollectionHints}. */
export interface DataCollectionHints {
  /** The collection's name in the editor. */
  readonly label?: string;
  /** The collection holds one entry (site settings, a footer) rather than a list. */
  readonly single?: boolean;
  /** The field whose value names an entry in lists. */
  readonly titleField?: string;
  /** The fields shown as list columns, in order. */
  readonly columns?: readonly string[];
}

/** The keys of `T` whose values are strings. */
type StringKeys<T> = { [K in keyof T]-?: NonNullable<T[K]> extends string ? K : never }[keyof T] & string;

/**
 * {@link defineHostSchema} for a data collection, plus {@link DataCollectionHints}. Field names are
 * checked against `T` at the call and against the metadata at runtime, then kept as plain strings so
 * the result still fits a `DataSchemas` registry.
 */
export function defineDataSchema<T extends object>(
  schema: HostSchema<T> & {
    label?: string;
    single?: boolean;
    titleField?: StringKeys<T>;
    columns?: ReadonlyArray<keyof T & string>;
  },
): HostSchema<T> & DataCollectionHints {
  defineHostSchema(schema);
  const fields = hostSchemaFieldNames(schema);
  for (const field of [schema.titleField, ...(schema.columns ?? [])]) {
    if (field !== undefined && !fields.includes(field)) throw new Error(`defineDataSchema: no field "${field}"`);
  }
  return schema;
}

/**
 * The hints a data schema carries; a value of the wrong type (a hand-written schema object) is left out, and so is
 * every hint of a schema that is no object at all (a stale site bundle can export `null` where the types promise one).
 */
export function dataCollectionHints(schema: HostSchema): DataCollectionHints {
  if (typeof schema !== 'object' || schema === null) return {};
  return {
    ...('label' in schema && typeof schema.label === 'string' && { label: schema.label }),
    ...('single' in schema && typeof schema.single === 'boolean' && { single: schema.single }),
    ...('titleField' in schema && typeof schema.titleField === 'string' && { titleField: schema.titleField }),
    ...('columns' in schema &&
      Array.isArray(schema.columns) &&
      schema.columns.every((column): column is string => typeof column === 'string') && {
        columns: schema.columns,
      }),
  };
}

/**
 * A data collection's name in the editor and in build errors: its `label` hint, else its key in sentence case
 * (`siteSettings`, `site-settings` and `site_settings` all → `Site settings`; an all-caps word such as `FAQ` stays).
 */
export function dataCollectionLabel(key: string, schema: HostSchema): string {
  return dataCollectionHints(schema).label?.trim() || dataCollectionKeyLabel(key);
}

/**
 * Whether a value is a generated host schema. A site's `dataSchemas` / `pageSchemas` reach the
 * editor at runtime from the site's own bundle, so an entry written before the generated
 * contract (a validator-library object, a hand-written descriptor) can arrive where the types
 * promise a {@link HostSchema}; reading its `metadata` then throws. Check before reading.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- this is the boundary check that turns an untyped bundle export into a HostSchema.
export function isHostSchema(value: unknown): value is HostSchema {
  if (typeof value !== 'object' || value === null) return false;
  if (!('validate' in value) || typeof value.validate !== 'function') return false;
  if (!('metadata' in value)) return false;
  const { metadata } = value;
  return (
    typeof metadata === 'object' &&
    metadata !== null &&
    'version' in metadata &&
    metadata.version === '3.1' &&
    'schema' in metadata &&
    typeof metadata.schema === 'object' &&
    metadata.schema !== null &&
    'components' in metadata &&
    typeof metadata.components === 'object' &&
    metadata.components !== null
  );
}

/** Generated JSON Schema metadata, whatever type it was generated for. */
export type HostSchemaMetadata = IJsonSchemaUnit.IV3_1<unknown>;
type JsonSchema = HostSchemaMetadata['schema'];
type JsonObjectSchema = Extract<JsonSchema, { type: 'object' }>;

/** `$ref`s generated by `typia.json.schema` all point into the unit's own components. */
const SCHEMA_REF_PREFIX = '#/components/schemas/';

/**
 * Follow a generated `$ref` to its component. Returns the schema unchanged when
 * it is not a reference, and `null` for a reference the unit does not carry.
 */
export function resolveHostJsonSchema(
  metadata: HostSchemaMetadata,
  node: JsonSchema,
): Exclude<JsonSchema, { $ref: string }> | null {
  let current: JsonSchema | undefined = node;
  // A named type can only alias another named type a bounded number of times.
  for (let hops = 0; current && '$ref' in current; hops++) {
    if (hops > 16 || !current.$ref.startsWith(SCHEMA_REF_PREFIX)) return null;
    current = metadata.components.schemas?.[current.$ref.slice(SCHEMA_REF_PREFIX.length)];
  }
  return current ?? null;
}

/** The object schema at the root of generated metadata, or `null` when the root is not an object. */
export function rootObjectOf(metadata: HostSchemaMetadata): JsonObjectSchema | null {
  const root = resolveHostJsonSchema(metadata, metadata.schema);
  return root && 'type' in root && root.type === 'object' ? root : null;
}

/** The top-level field names a host schema declares, in declaration order. */
export function hostSchemaFieldNames(schema: HostSchema): string[] {
  return Object.keys(rootObjectOf(schema.metadata)?.properties ?? {});
}
