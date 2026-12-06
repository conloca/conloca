import type { JsonArray, JsonValue } from '@conloca/content-api';
import {
  isImageFieldName,
  isLongTextFieldName,
  MAX_TITLE_LENGTH,
  TITLE_FIELD_NAMES,
} from '@conloca/content-api/data-entry-naming';
import { dataCollectionHints, type HostSchema, isHostSchema } from '../../host-schema.js';
import { type FieldInfo, type FormFields, fieldsOfHostSchema } from '../../utils/schema-fields.js';

/** How many fields the table shows after the title when the schema has no `columns` hint. */
const DEFAULT_COLUMN_COUNT = 3;

/**
 * Whether a field holds text short enough to name an entry: a string with no choices, web address, email or date
 * format, no length limit above 120, and a name that is neither long text (`quote`, `shortBio`) nor a picture
 * (`heroImage`: a file path must never become an ID or a title).
 */
export function isShortTextField(name: string, info: FieldInfo): boolean {
  return (
    info.type === 'string' &&
    info.format === undefined &&
    (info.maxLength ?? 0) <= MAX_TITLE_LENGTH &&
    !isLongTextFieldName(name) &&
    !isImageFieldName(name)
  );
}

/** The schema's fields, or `null` when it is not a generated host schema (a stale site bundle). */
function fieldsOf(schema: HostSchema): FormFields | null {
  return isHostSchema(schema) ? fieldsOfHostSchema(schema) : null;
}

/** The title field of a host schema whose fields are already read. */
function titleFieldIn(schema: HostSchema, fields: FormFields): string | undefined {
  const names = Object.keys(fields);
  const { titleField } = dataCollectionHints(schema);
  if (titleField !== undefined && names.includes(titleField)) return titleField;
  return (
    TITLE_FIELD_NAMES.find((name) => names.includes(name) && fields[name]?.type === 'string') ??
    Object.entries(fields).find(([name, info]) => isShortTextField(name, info))?.[0]
  );
}

/**
 * The field whose value names an entry: the `titleField` hint, else a string field named `title`, `name`, `label` or
 * `heading`, else the first short text field ({@link isShortTextField}). `undefined` when none fits; the row then
 * shows its `meta.title` or ID.
 */
export function titleFieldOf(schema: HostSchema): string | undefined {
  const fields = fieldsOf(schema);
  return fields ? titleFieldIn(schema, fields) : undefined;
}

/**
 * The fields a collection's table shows, in order: the title field when there is one ({@link titleFieldOf}), then
 * the `columns` hint (fields the schema does not declare and repeats left out), else the next three fields that fit
 * a cell — anything but a list or a group of fields.
 */
export function dataColumns(schema: HostSchema): string[] {
  const fields = fieldsOf(schema);
  if (!fields) return [];
  const titleField = titleFieldIn(schema, fields);
  const names = Object.keys(fields).filter((name) => name !== titleField);
  const { columns } = dataCollectionHints(schema);
  const others = columns
    ? [...new Set(columns)].filter((name) => names.includes(name))
    : names
        .filter((name) => fields[name]?.type !== 'array' && fields[name]?.type !== 'object')
        .slice(0, DEFAULT_COLUMN_COUNT);
  return titleField === undefined ? others : [titleField, ...others];
}

/** What a table cell shows for one value. */
export type CellView =
  | { kind: 'text'; text: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'image'; src: string }
  | { kind: 'list'; text: string }
  | { kind: 'empty' };

/**
 * `locale`'s date format; a code Intl refuses (`en_US`) gets the browser's own. A calendar day is read at UTC
 * midnight, so it is shown in UTC too, or it would show as the day before west of Greenwich.
 */
function dateFormatFor(locale: string, calendarDay: boolean): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = calendarDay ? { timeZone: 'UTC' } : {};
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    return new Intl.DateTimeFormat(undefined, options);
  }
}

/** A list's cell text: its first two strings and how many more (`a, b +2`), else how many items it holds. */
function listText(items: JsonArray): string {
  if (items.every((item) => typeof item === 'string')) {
    return items.slice(0, 2).join(', ') + (items.length > 2 ? ` +${items.length - 2}` : '');
  }
  return items.length === 1 ? '1 item' : `${items.length} items`;
}

/**
 * How field `name`'s value shows in a table cell: a yes/no as a boolean, a picture field's address as an image, a
 * date or calendar day in `locale`, a list as its first values, and blank text, a missing value or a group of fields as empty.
 */
export function cellView(
  name: string,
  info: FieldInfo | undefined,
  value: JsonValue | undefined,
  locale: string,
): CellView {
  if (typeof value === 'boolean') return { kind: 'bool', value };
  if (typeof value === 'number') return { kind: 'text', text: String(value) };
  if (Array.isArray(value)) return value.length > 0 ? { kind: 'list', text: listText(value) } : { kind: 'empty' };
  if (typeof value !== 'string' || value.trim() === '') return { kind: 'empty' };
  if (isImageFieldName(name)) return { kind: 'image', src: value };
  const calendarDay = info?.format === 'date';
  const time = info?.type === 'date' || calendarDay ? Date.parse(value) : Number.NaN;
  return { kind: 'text', text: Number.isNaN(time) ? value : dateFormatFor(locale, calendarDay).format(time) };
}
