/**
 * The naming rules for data entries, shared by the editor, the CLI and agent tools so all of them name an entry
 * alike: an entry's title, read from its data and as stored, the ID a new entry gets, and a collection's name made
 * from its key.
 */

import type { JsonObject, JsonValue } from './types.js';

/** IDs a new entry never gets as they are: `new`, and Windows device names, which no Windows checkout can hold. */
export const RESERVED_DATA_ENTRY_IDS: readonly string[] = [
  'new',
  'con',
  'nul',
  'aux',
  'prn',
  ...['com', 'lpt'].flatMap((device) => Array.from({ length: 9 }, (_, index) => `${device}${index + 1}`)),
];

const MAX_ID_LENGTH = 50;
const MIN_CUT_ID_LENGTH = 20;
/** The longest title an entry stores, in code points; a longer string field is long text, not a name. */
export const MAX_TITLE_LENGTH = 120;
/** The field names that name an entry when no `titleField` says otherwise, in the order they are tried. */
export const TITLE_FIELD_NAMES: readonly string[] = ['title', 'name', 'label', 'heading'];
// `text` only as the whole name: `buttonText` and `altText` are short labels.
const LONG_TEXT_FIELD_NAME = /^text$|(description|content|body|quote|bio|summary|excerpt|message|details)$/i;

/**
 * Georgian (national romanisation), Russian/Ukrainian, Serbian/Macedonian letters, and Latin letters with no accent
 * to drop, in plain Latin letters, by their lowercase form.
 */
const LATIN_LETTERS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    ა: 'a',
    ბ: 'b',
    გ: 'g',
    დ: 'd',
    ე: 'e',
    ვ: 'v',
    ზ: 'z',
    თ: 't',
    ი: 'i',
    კ: 'k',
    ლ: 'l',
    მ: 'm',
    ნ: 'n',
    ო: 'o',
    პ: 'p',
    ჟ: 'zh',
    რ: 'r',
    ს: 's',
    ტ: 't',
    უ: 'u',
    ფ: 'p',
    ქ: 'k',
    ღ: 'gh',
    ყ: 'q',
    შ: 'sh',
    ჩ: 'ch',
    ც: 'ts',
    ძ: 'dz',
    წ: 'ts',
    ჭ: 'ch',
    ხ: 'kh',
    ჯ: 'j',
    ჰ: 'h',
    а: 'a',
    б: 'b',
    в: 'v',
    г: 'g',
    д: 'd',
    е: 'e',
    ё: 'yo',
    ж: 'zh',
    з: 'z',
    и: 'i',
    й: 'y',
    к: 'k',
    л: 'l',
    м: 'm',
    н: 'n',
    о: 'o',
    п: 'p',
    р: 'r',
    с: 's',
    т: 't',
    у: 'u',
    ф: 'f',
    х: 'kh',
    ц: 'ts',
    ч: 'ch',
    ш: 'sh',
    щ: 'shch',
    ъ: '',
    ы: 'y',
    ь: '',
    э: 'e',
    ю: 'yu',
    я: 'ya',
    ґ: 'g',
    є: 'ye',
    і: 'i',
    ї: 'yi',
    љ: 'lj',
    њ: 'nj',
    ђ: 'dj',
    ћ: 'c',
    џ: 'dz',
    ј: 'j',
    ѓ: 'gj',
    ќ: 'kj',
    ѕ: 'dz',
    ß: 'ss',
    æ: 'ae',
    ø: 'o',
    œ: 'oe',
    ł: 'l',
    đ: 'd',
    ð: 'd',
    þ: 'th',
    ı: 'i',
  }),
);

function toLatin(text: string): string {
  return text.replace(/\p{L}/gu, (letter) => LATIN_LETTERS.get(letter.toLowerCase()) ?? letter);
}

/** A string value trimmed, `undefined` when it is not a string or is blank. */
function textOf(value: JsonValue | undefined): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

/**
 * Whether a field of this name holds long text, in any letter case: `text`, or a name that is or ends in
 * `description`, `content`, `body`, `quote`, `bio`, `summary`, `excerpt`, `message` or `details` (`shortBio`).
 */
export function isLongTextFieldName(name: string): boolean {
  return LONG_TEXT_FIELD_NAME.test(name);
}

/** Whether a field of this name holds a picture, in any letter case: it contains `image` and not `description`. */
export function isImageFieldName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.includes('image') && !lower.includes('description');
}

/**
 * The title of a data entry read from its data alone, trimmed: the `titleField` value, else a field named
 * `title`, `name`, `label` or `heading`, else the first string of at most 120 characters whose field name is
 * neither long text nor a picture (a file path must never become an ID or a title). A step whose value is not a
 * string, or is empty once trimmed, passes to the next; `undefined` when no step gives one.
 */
export function dataEntryTitle(data: Readonly<JsonObject>, options: { titleField?: string } = {}): string | undefined {
  for (const key of [options.titleField, ...TITLE_FIELD_NAMES]) {
    const text = key === undefined ? undefined : textOf(data[key]);
    if (text !== undefined) return text;
  }
  for (const [key, value] of Object.entries(data)) {
    const text = textOf(value);
    if (text !== undefined && text.length <= MAX_TITLE_LENGTH && !isLongTextFieldName(key) && !isImageFieldName(key)) {
      return text;
    }
  }
  return undefined;
}

/**
 * A data entry title as stored: trimmed, then cut to at most 120 characters by code point, so an emoji is never
 * split. A blank title gives `''`, which a write refuses: callers decide what stands in for it.
 */
export function dataEntryStoredTitle(title: string): string {
  return Array.from(title.trim()).slice(0, MAX_TITLE_LENGTH).join('');
}

/**
 * A data collection's key in sentence case, its name when it has no label: `siteSettings`, `site-settings` and
 * `site_settings` all give `Site settings`; an all-caps word such as `FAQ` stays.
 */
export function dataCollectionKeyLabel(key: string): string {
  const sentence = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => (word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase()))
    .join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** The ID {@link dataEntryId} gives a new data entry, and why a number was added to it, if one was. */
export interface DataEntryIdResult {
  id: string;
  reason: 'taken' | 'reserved' | null;
}

/**
 * The ID a new data entry gets from `source`, its title: Georgian, Cyrillic and other Latin-like letters
 * written in plain Latin, accents dropped, lowercase words joined by `-` (any other letter or sign ends a word), at
 * most 50 characters cut at a hyphen unless that leaves fewer than 20. Nothing left gives `untitled`.
 *
 * A reserved name gets `-1` (`reason: 'reserved'`); a name in `taken` (any letter case, as on a case-insensitive
 * disk) gets the first free `-2`, `-3`… (`reason: 'taken'`, also when the name is reserved too); `reason` is `null`
 * when no number was added.
 */
export function dataEntryId(source: string, taken: readonly string[]): DataEntryIdResult {
  // Before accent removal for letters spelled their own way (й y, ѓ gj); after it for what is left (ў → у → u).
  const plain = toLatin(source.normalize('NFC')).normalize('NFKD').replace(/\p{M}/gu, '');
  const slug = toLatin(plain)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const hyphen = slug.lastIndexOf('-', MAX_ID_LENGTH);
  const cut = slug.length <= MAX_ID_LENGTH ? slug : slug.slice(0, hyphen >= MIN_CUT_ID_LENGTH ? hyphen : MAX_ID_LENGTH);
  const base = cut || 'untitled';
  const takenIds = new Set(taken.map((id) => id.toLowerCase()));
  const reserved = RESERVED_DATA_ENTRY_IDS.includes(base);
  if (!reserved && !takenIds.has(base)) return { id: base, reason: null };
  let number = reserved ? 1 : 2;
  while (takenIds.has(`${base}-${number}`)) number++;
  const reason = number > 1 || takenIds.has(base) ? 'taken' : 'reserved';
  return { id: `${base}-${number}`, reason };
}
