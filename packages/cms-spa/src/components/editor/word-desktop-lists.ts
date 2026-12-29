/** The marker of a numbered item: a digit, or letters with punctuation. A bullet can be a bare letter in a symbol font. */
const NUMBERED = /\p{N}|\p{L}\p{P}/u;

/** A number of several parts, such as 1.1 or 2.3(a). Markdown cannot number a list that way. */
const CLAUSE = /[\p{L}\p{N}]\p{P}+[\p{L}\p{N}]/u;

const ROMAN = new Map(Object.entries({ i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }));
const ROMAN_NUMERAL = /^m*(c[md]|d?c{0,3})(x[cl]|l?x{0,3})(i[xv]|v?i{0,3})$/;

/**
 * What the letters of a marker count to, in Word's number `format` of their level: (c) is 3, (bb) 28 and (iv) 4. The
 * words around them, as in "Article I." or "I. Teil", are no number.
 */
function lettersCount(shown: string, format: string | undefined): number | undefined {
  if (format !== 'alpha' && format !== 'roman') return undefined;
  const number = format === 'alpha' ? /^([a-z])\1*$/ : ROMAN_NUMERAL;
  // The last word that can be one: "Cl. IV." is 4, not 150.
  let letters = '';
  for (const [word] of shown.toLowerCase().matchAll(/\p{L}+/gu)) if (number.test(word)) letters = word;
  if (!letters) return undefined;
  if (format === 'alpha') return (letters.length - 1) * 26 + letters.charCodeAt(0) - 96;
  const values = Array.from(letters, (letter) => ROMAN.get(letter) ?? 0);
  return values.reduce((sum, value, at) => sum + (value < (values[at + 1] ?? 0) ? -value : value), 0);
}

/**
 * Makes each list item of the Word desktop app a list of its own, as Word web copies it. A clause number stays in front
 * of its paragraph, as text; so does every marker unless the place `holdsLists`.
 */
function convertDesktopItems(pasted: Document, holdsLists: boolean): boolean {
  let found = false;
  const styles = Array.from(pasted.querySelectorAll('style'), (style) => style.textContent).join('\n');
  /** By list, the last item at each level down to the item before, with its `lfo`: another one can count anew. */
  const counts = new Map<string, ({ lfo?: string; number: number } | undefined)[]>();
  for (const paragraph of pasted.querySelectorAll(':is(p, h1, h2, h3, h4, h5, h6)[style*="mso-list"]')) {
    const [, id, level, lfo] =
      /mso-list:\s*(l\d+)\s+level(\d+)(?:\s+(lfo\d+))?/.exec(paragraph.getAttribute('style') ?? '') ?? [];
    const marker = paragraph.querySelector('[style*="mso-list:Ignore"]');
    if (!id || !level || !marker) continue;
    const shown = marker.textContent.trim();
    // "3." goes on at 3, and so does "(c)": the style sheet tells the letter i from the numeral. "Article Three." is
    // the one after "Article Two.".
    const format = new RegExp(`@list ${id}:level${level}\\s*\\{[^}]*mso-level-number-format:\\s*(alpha|roman)-`).exec(
      styles,
    );
    const items = counts.get(id)?.slice(0, Number(level)) ?? [];
    const before = items[Number(level) - 1];
    const number = Number(
      /(\d+)\D*$/.exec(shown)?.[1] ??
        lettersCount(shown, format?.[1]) ??
        (before && before.lfo === lfo ? before.number + 1 : 1),
    );
    items[Number(level) - 1] = { lfo, number };
    counts.set(id, items);
    // A heading keeps its marker as text, and so does a table cell, which cannot hold a list.
    if (!paragraph.matches('p') || paragraph.closest('table')) continue;
    found = true;
    if (CLAUSE.test(shown)) {
      marker.textContent = `${shown} `;
      continue;
    }
    const list = pasted.createElement(NUMBERED.test(shown) ? 'ol' : 'ul');
    if (list.matches('ol')) list.setAttribute('start', String(number));
    const item = pasted.createElement('li');
    item.setAttribute('data-aria-level', level);
    if (holdsLists) marker.remove();
    item.append(...paragraph.childNodes);
    list.append(item);
    paragraph.replaceWith(list);
  }
  return found;
}

/** The number `list` starts at as it is shown; undefined for roman numerals, which a clause may show as digits. */
function shownStart({ start, style }: HTMLOListElement): string | undefined {
  if (!style.listStyleType || style.listStyleType === 'decimal') return String(start);
  if (start > 26) return undefined;
  if (style.listStyleType === 'lower-alpha') return String.fromCharCode(96 + start);
  return style.listStyleType === 'upper-alpha' ? String.fromCharCode(64 + start) : undefined;
}

/**
 * Makes each clause of Word web a paragraph with its number in front. Word web copies the pattern of a number, such as
 * `%1.%2`, and how far the item's own level has counted: the rest comes from the items before it. Without those the
 * number is not known, and the item stays in its list.
 */
function convertWebClauses(pasted: Document): boolean {
  let found = false;
  /** By list, the numbers shown at each level down to the last item. */
  const counts = new Map<string | null, (string | undefined)[]>();
  // Each item is in a list of its own.
  for (const item of pasted.querySelectorAll('ol > li[data-leveltext]:only-child')) {
    const list = item.parentElement;
    const text = item.querySelector('p');
    const level = Number(item.getAttribute('data-aria-level'));
    if (!(list instanceof HTMLOListElement) || !text || !level) continue;
    const id = item.getAttribute('data-listid');
    const numbers = counts.get(id)?.slice(0, level - 1) ?? [];
    numbers[level - 1] = shownStart(list);
    counts.set(id, numbers);
    const pattern = item.getAttribute('data-leveltext') ?? '';
    const parts = Array.from(pattern.matchAll(/%(\d)/g), ([, at]) => numbers[Number(at) - 1]);
    if (parts.length < 2 || parts.includes(undefined)) continue;
    text.prepend(`${pattern.replace(/%\d/g, () => parts.shift() ?? '')} `);
    list.replaceWith(...item.childNodes);
    found = true;
  }
  return found;
}

/**
 * Takes the comments of the Word desktop app out: the mark after the words each is about (`[AB1]` and a space), and the
 * list of their texts below the document.
 */
function dropComments(pasted: Document): boolean {
  const comments = pasted.querySelectorAll(
    '.msocomanchor, .msocomoff, .msocomtxt, [style*="mso-special-character:comment"], [style*="mso-element:comment-list"]',
  );
  for (const comment of comments) comment.remove();
  return comments.length > 0;
}

/**
 * The Word desktop app copies a list as paragraphs: the level is only in its own `mso-list` property, the number or
 * bullet is text. Makes them lists in what the handlers after this one read from the paste `event`, and the clauses of
 * both Word apps numbered paragraphs, and takes comments out. An importer would be too late: Lexical first writes the
 * pasted style sheet into the style attributes, which drops unknown properties. A place that `holdsLists` is false for
 * makes lines of the items, each with its number or bullet still in front.
 */
export function readWordMarkup(event: Event, holdsLists: boolean): void {
  const copied = event instanceof ClipboardEvent ? event.clipboardData : null;
  const html = copied?.getData('text/html');
  if (!copied || !html) return;
  const changes: ((pasted: Document, holdsLists: boolean) => boolean)[] = [];
  if (/mso-?com/i.test(html)) changes.push(dropComments);
  if (html.includes('mso-list')) changes.push(convertDesktopItems);
  else if (/data-leveltext="[^"]*%\d[^"]*%\d/.test(html)) changes.push(convertWebClauses);
  if (changes.length === 0) return;
  const pasted = new DOMParser().parseFromString(html, 'text/html');
  // Each of them, not up to the first that finds something.
  if (!changes.map((change) => change(pasted, holdsLists)).includes(true)) return;
  // The browser lets nobody write to the clipboard data of a paste.
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', copied.getData('text/plain'));
  clipboardData.setData('text/html', pasted.documentElement.outerHTML);
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
}
