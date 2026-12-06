import type { DataCollectionEntry } from '@conloca/content-api-client';
import type { IValidation } from '@typia/interface';
import type { HostSchema } from '../host-schema.js';
import { fieldsOfHostSchema, formatEnumLabel, formatFieldLabel, isReadOnlyField } from './schema-fields.js';

type Values = DataCollectionEntry['data'];

/**
 * The build's objections to `values` as a data entry of `schema`, or null when it accepts them.
 *
 * Only the verdict is read: a pruning validator (`typia.plain.createValidatePrune`) drops undeclared
 * keys from what it validates, so it gets a copy and the caller stores `values` as they are, keys
 * written outside the form included.
 */
function entryFailures(schema: HostSchema, values: Values): IValidation.IError[] | null {
  const result = schema.validate(structuredClone(values));
  return result.success ? null : result.errors;
}

/** The argument of type tag `tag` in what the schema expected (`MaxLength<5>` → `5`), or undefined. */
const tagOf = (expected: string, tag: string) => new RegExp(`\\b${tag}<"?([^>"]*)"?>`).exec(expected)?.[1];

/** Why one value is refused, in plain words, read off the type the schema expected there; the first rule that fits wins. */
function reasonFor(error: IValidation.IError, nested: boolean): string {
  const { expected } = error;
  if (error.value === undefined || tagOf(expected, 'MinLength') === '1') return 'Required';
  const maxLength = tagOf(expected, 'MaxLength');
  if (maxLength) return `Use ${maxLength} characters or fewer`;
  const minLength = tagOf(expected, 'MinLength');
  if (minLength) return `Use at least ${minLength} characters`;
  const format = tagOf(expected, 'Format');
  if (format === 'email') return 'Enter an email address, like name@example.com';
  if (format === 'url' || format === 'uri') return 'Enter a full web address, starting with https://';
  if (format === 'date-time') return 'Enter a date and time';
  if (format === 'date') return 'Enter a date, like 2026-03-15';
  const minimum = tagOf(expected, 'Minimum');
  if (minimum) return `Enter ${minimum} or more`;
  const maximum = tagOf(expected, 'Maximum');
  if (maximum) return `Enter ${maximum} or less`;
  const above = tagOf(expected, 'ExclusiveMinimum');
  if (above) return `Enter more than ${above}`;
  const below = tagOf(expected, 'ExclusiveMaximum');
  if (below) return `Enter less than ${below}`;
  const step = tagOf(expected, 'MultipleOf');
  if (step) return `Enter a multiple of ${step}`;
  if (/\bType<"uint/.test(expected) && typeof error.value === 'number' && error.value < 0) return 'Enter 0 or more';
  if (/\bType<"u?int/.test(expected)) return 'Enter a whole number';
  // Outside quotes, so a choice named "number" is not taken for a number.
  const bare = expected.replace(/"[^"]*"/g, '""');
  if (/\bnumber\b/.test(bare)) return 'Enter a number';
  if (/\bboolean\b/.test(bare)) return 'Choose yes or no';
  // A union of string literals, `| undefined` on an optional field: `("dev" | "ops" | undefined)`.
  const members = (/^\((.*)\)$/.exec(expected)?.[1] ?? expected).split(' | ');
  const choices = members.filter((member) => member !== 'undefined' && member !== 'null');
  if (choices.length > 0 && choices.every((choice) => /^"[^"]*"$/.test(choice))) {
    return `Choose one of: ${choices.map((choice) => formatEnumLabel(choice.slice(1, -1))).join(', ')}`;
  }
  if (/\bPattern</.test(expected)) return "This isn't in the format this field needs";
  return nested ? "Something inside this field can't be saved as it is" : "This value can't be saved as it is";
}

/** The message for a field the form shows to read only: the user cannot fix it here. */
const onlyTheSiteCode = (field: string) => `Only the site's code can change ${formatFieldLabel(field)} for now`;

/** Whether `schema`'s form shows field `name` to read only (a group, or a list of anything but text). */
function isLocked(schema: HostSchema, name: string): boolean {
  const info = fieldsOfHostSchema(schema)[name];
  return info !== undefined && isReadOnlyField(info);
}

/** `names` in the order `schema`'s form shows them; names it does not declare go last. */
function inFormOrder(schema: HostSchema, names: string[]): string[] {
  const order = Object.keys(fieldsOfHostSchema(schema));
  return [...order.filter((name) => names.includes(name)), ...names.filter((name) => !order.includes(name))];
}

/**
 * Why the build would reject each top-level field of `values`, in plain words, by field name in form order; null when
 * it accepts them. A field the form shows to read only says that only the site's code can change it.
 */
function entryProblems(schema: HostSchema, values: Values): Map<string, string> | null {
  const failures = entryFailures(schema, values);
  if (!failures) return null;
  const found = new Map<string, string>();
  for (const error of failures) {
    // shortcut: a key written in brackets (`$input["a b"]`) is not matched; the entry is still refused, unnamed.
    const [, field, inside] = /^\$input\.([^.[]+)(.*)$/.exec(error.path) ?? [];
    if (field === undefined || found.has(field)) continue;
    found.set(field, isLocked(schema, field) ? onlyTheSiteCode(field) : reasonFor(error, Boolean(inside)));
  }
  return new Map(inFormOrder(schema, [...found.keys()]).map((name) => [name, found.get(name) ?? '']));
}

/** Why the build would reject `values` as a data entry of `schema`, naming the fields to fix; null when it accepts them. */
export function validateEntryData(schema: HostSchema, values: Values): string | null {
  const problems = entryProblems(schema, values);
  if (!problems) return null;
  const names = [...problems.keys()];
  const fix = names.filter((name) => !isLocked(schema, name)).map(formatFieldLabel);
  if (fix.length > 0) return `Not saved: fix ${fix.join(', ')}`;
  const locked = names.map(formatFieldLabel);
  if (locked.length > 0) return `Not saved: only the site's code can change ${locked.join(', ')} for now`;
  return "Not saved: this entry can't be saved as it is";
}

/** Why the build would reject each field of `values`, in plain words, by field name in form order; empty when it accepts them. */
export function entryFieldErrors(schema: HostSchema, values: Values): Record<string, string> {
  return Object.fromEntries(entryProblems(schema, values) ?? []);
}

/** What a form over an entry with held values shows: each held field's message, and the field to fix first. */
export interface HeldProblems {
  /** By held key in form order: its own problem, or, held over a problem in another field, that field to fix first. */
  fields: Record<string, string>;
  /** The first field in form order whose value is refused, by label; `locked` when only the site's code can change it. */
  fix: { label: string; locked: boolean } | null;
}

/** The {@link HeldProblems} of `values`, with keys `held` held back unwritten. */
export function heldProblems(schema: HostSchema, values: Values, held: string[]): HeldProblems {
  if (held.length === 0) return { fields: {}, fix: null };
  const problems = entryProblems(schema, values) ?? new Map<string, string>();
  const [first] = problems.keys();
  const fix = first === undefined ? null : { label: formatFieldLabel(first), locked: isLocked(schema, first) };
  const elsewhere =
    first === undefined
      ? "This value can't be saved as it is"
      : fix?.locked
        ? onlyTheSiteCode(first)
        : `Not saved: fix ${formatFieldLabel(first)} first`;
  return {
    fields: Object.fromEntries(inFormOrder(schema, held).map((key) => [key, problems.get(key) ?? elsewhere])),
    fix,
  };
}
