import type { JsonValue } from '@conloca/content-api';

const REASON_LABELS = new Map([
  ['discard', 'Discarded'],
  ['reset', 'Discarded by a reset'],
  ['delete', 'Deleted'],
  ['pick', 'Not chosen in a clash'],
  ['overwrite', 'Overwritten while editing'],
  ['superseded', 'Older GitHub value'],
  ['upstream', 'Replaced by a GitHub push'],
  ['stale', 'Unsynced edits from an older tab'],
  ['unbased', 'Saved by an older editor'],
  ['refused', 'Not saved after an access change'],
  ['clashed', 'Kept from a clash'],
]);

/** Why a version was set aside, in the Recent versions list's words; a reason this editor doesn't know reads `Saved copy`. */
export function versionReasonLabel(reason: string): string {
  return REASON_LABELS.get(reason) ?? 'Saved copy';
}

/** The status after a restore; `kept` are the fields that changed since the version and kept their newer value. */
export function restoredMessage(label: string, kept: string[]): string {
  if (kept.length === 0) return `Restored ${label}.`;
  return kept.length === 1
    ? `Restored ${label}. 1 field kept its newer value. The version stays in this list.`
    : `Restored ${label}. ${kept.length} fields kept their newer value. The version stays in this list.`;
}

/** Fields of a page file that name or date it, and hold none of its text. */
const NOT_TEXT = new Set(['id', 'type', 'created', 'modified']);

/** Rich text as its reader sees it, a line per paragraph; a field that is not markup from end to end stays as typed. */
function plainText(value: string): string {
  if (!/^\s*<[a-z][\s\S]*>\s*$/i.test(value)) return value;
  const lines = value.replace(/<(?:br|\/p|\/li|\/h[1-6]|\/pre|\/blockquote)\b[^>]*>/gi, '\n$&');
  return (new DOMParser().parseFromString(lines, 'text/html').body.textContent ?? '').trim();
}

function textsIn(value: JsonValue): string[] {
  if (typeof value === 'string') return [plainText(value)];
  if (typeof value !== 'object' || value === null) return [];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  return Object.entries(value).flatMap(([key, field]) => (NOT_TEXT.has(key) ? [] : textsIn(field)));
}

/** A document as written, its front matter without the fences and the lines that hold no text. */
function documentText(file: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(file);
  if (head === null) return file;
  const fields = (head[1] ?? '').split(/\r?\n/).filter((line) => !NOT_TEXT.has(line.split(':', 1)[0] ?? ''));
  return [...fields, '', file.slice(head[0].length)].join('\n').trim();
}

/** A kept version's file as text to read and copy: a document as written, a page or an entry as its fields' texts. */
export function versionText(file: string): string {
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(file);
  } catch {
    return documentText(file);
  }
  return typeof parsed === 'object' ? textsIn(parsed).filter(Boolean).join('\n') : file;
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** A day as the version copy writes it, `5 Dec 2026`. */
export function versionDay(at: number): string {
  return DAY.format(at);
}
