import { type HostSchema, type HostSchemaMetadata, resolveHostJsonSchema, rootObjectOf } from '../host-schema.js';

export interface FieldInfo {
  /** `object` is a group of fields (`seo: { title }`), alone or `| null`; the form shows it to read only for now. */
  type: 'string' | 'number' | 'boolean' | 'date' | 'array' | 'enum' | 'object';
  /** `date` is a calendar day (`2026-03-15`) with no time; the form keeps a text input for it. */
  format?: 'url' | 'email' | 'date-time' | 'date';
  description?: string;
  isOptional: boolean;
  isNullable: boolean;
  /** For enum types, the list of allowed values */
  enumValues?: string[];
  /** For string types, the max length constraint if defined */
  maxLength?: number;
  /** For arrays, whether every item is a string (or a string choice): the only list the form edits for now. */
  stringItems?: boolean;
}

/** A resolved form definition: one {@link FieldInfo} per field, in render order. */
export type FormFields = Record<string, FieldInfo>;

type JsonSchema = HostSchemaMetadata['schema'];

/** The control-relevant part of a field schema, after `$ref`s and `| null` are unwrapped. */
function describeField(
  metadata: HostSchemaMetadata,
  node: JsonSchema,
): Omit<FieldInfo, 'isOptional' | 'isNullable'> & {
  isNullable: boolean;
} {
  const resolved = resolveHostJsonSchema(metadata, node);
  const description = node.description ?? resolved?.description;
  const base = description === undefined ? {} : { description };
  if (!resolved) return { type: 'string', ...base, isNullable: false };

  if ('oneOf' in resolved) {
    const members = resolved.oneOf.map((member) => resolveHostJsonSchema(metadata, member));
    const isNullable = members.some((member) => member !== null && 'type' in member && member.type === 'null');
    const rest = members.filter((member) => !(member !== null && 'type' in member && member.type === 'null'));
    const constants = rest.flatMap((member) =>
      member !== null && 'const' in member && typeof member.const === 'string' ? [member.const] : [],
    );
    if (rest.length > 0 && constants.length === rest.length) {
      return { type: 'enum', enumValues: constants, ...base, isNullable };
    }
    const [only] = rest;
    if (rest.length === 1 && only) return { ...describeField(metadata, only), ...base, isNullable };
    // A union of unrelated shapes (`string | boolean`) has no single control; the text input is the same fallback an
    // unknown field always got, unless a member is a group or a list, which a text input would overwrite.
    const shapes = new Set(rest.map((member) => (member !== null && 'type' in member ? member.type : undefined)));
    if (shapes.has('object')) return { type: 'object', ...base, isNullable };
    if (shapes.has('array')) return { type: 'array', stringItems: false, ...base, isNullable };
    return { type: 'string', ...base, isNullable };
  }

  if ('const' in resolved) {
    return typeof resolved.const === 'string'
      ? { type: 'enum', enumValues: [resolved.const], ...base, isNullable: false }
      : { type: 'string', ...base, isNullable: false };
  }

  if (!('type' in resolved)) return { type: 'string', ...base, isNullable: false };
  switch (resolved.type) {
    case 'string': {
      if (resolved.format === 'date-time') return { type: 'date', format: 'date-time', ...base, isNullable: false };
      // A format and a length limit are independent constraints; the form keeps both.
      const limit = resolved.maxLength === undefined ? {} : { maxLength: resolved.maxLength };
      if (resolved.format === 'url' || resolved.format === 'uri') {
        return { type: 'string', format: 'url', ...base, ...limit, isNullable: false };
      }
      if (resolved.format === 'email') return { type: 'string', format: 'email', ...base, ...limit, isNullable: false };
      if (resolved.format === 'date') return { type: 'string', format: 'date', ...base, ...limit, isNullable: false };
      return { type: 'string', ...base, ...limit, isNullable: false };
    }
    case 'integer':
    case 'number':
      return { type: 'number', ...base, isNullable: false };
    case 'boolean':
      return { type: 'boolean', ...base, isNullable: false };
    case 'array':
      // A tuple (`prefixItems`) has no `items`; its places differ, so it is not a list the form edits.
      return {
        type: 'array',
        stringItems: 'items' in resolved && onlyStrings(metadata, resolved.items),
        ...base,
        isNullable: false,
      };
    case 'object':
      return { type: 'object', ...base, isNullable: false };
    case 'null':
      return { type: 'string', ...base, isNullable: true };
    default:
      return { type: 'string', ...base, isNullable: false };
  }
}

/** Whether `node` admits only strings: a string, a string literal, or a union of those. */
function onlyStrings(metadata: HostSchemaMetadata, node: JsonSchema): boolean {
  const resolved = resolveHostJsonSchema(metadata, node);
  if (!resolved) return false;
  if ('oneOf' in resolved) return resolved.oneOf.every((member) => onlyStrings(metadata, member));
  if ('const' in resolved) return typeof resolved.const === 'string';
  return 'type' in resolved && resolved.type === 'string';
}

// Metadata is generated once and never mutated, so the derived form is too:
// resolving it once keeps every render handing out the same record.
const fieldsByMetadata = new WeakMap<HostSchemaMetadata, FormFields>();

/**
 * The form generated JSON Schema metadata (`typia.json.schema<T>()`) renders
 * as: one {@link FieldInfo} per top-level property, in declaration order,
 * optional when the property is not `required`.
 */
export function fieldsOfMetadata(metadata: HostSchemaMetadata): FormFields {
  const cached = fieldsByMetadata.get(metadata);
  if (cached) return cached;
  const root = rootObjectOf(metadata);
  const required = new Set(root?.required ?? []);
  const fields: FormFields = {};
  for (const [name, node] of Object.entries(root?.properties ?? {})) {
    fields[name] = { ...describeField(metadata, node), isOptional: !required.has(name) };
  }
  fieldsByMetadata.set(metadata, fields);
  return fields;
}

/** The form a {@link HostSchema} renders as — its metadata's {@link fieldsOfMetadata}. */
export function fieldsOfHostSchema(schema: HostSchema): FormFields {
  return fieldsOfMetadata(schema.metadata);
}

/** Whether the form shows a field to read only for now: a group of fields, or a list of anything but text. */
export function isReadOnlyField(info: FieldInfo): boolean {
  return info.type === 'object' || (info.type === 'array' && !info.stringItems);
}

/** What a field the form shows to read only ({@link isReadOnlyField}) says for `value`. */
export function readOnlySummary(info: FieldInfo, value: unknown): string {
  const count = Array.isArray(value) ? value.length : 0;
  const summary = info.type === 'array' || Array.isArray(value) ? (count === 1 ? '1 item' : `${count} items`) : 'Group';
  return `${summary} · editing arrives soon`;
}

/** The label a choice shows: `PENDING`, `in_progress`, `camelCase` or `kebab-case` as a sentence-case phrase. */
export function formatEnumLabel(value: string): string {
  return value
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .replace(/-/g, ' ')
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
}

/** The label a form shows for field `name`: camelCase and snake_case in Title Case. */
export function formatFieldLabel(name: string): string {
  return name
    .replace(/([A-Z])/g, ' $1')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
}
