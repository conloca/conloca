/** Only a plain decimal marker can be numbered by Markdown without changing what the reader sees. */
const DECIMAL = /^(0|[1-9]\d{0,8})[.)]$/;

/** Word can use the same letter as a number and as a bullet on different levels of one list. */
function bulletLevels(pasted: Document): Map<string, boolean> {
  const levels = new Map<string, boolean>();
  for (const style of pasted.querySelectorAll('style')) {
    for (const [, key, declarations] of style.textContent.matchAll(/@list\s+(l\d+:level\d+)\s*\{([^{}]*)\}/gi)) {
      const format = declarations?.match(/(?:^|;)\s*mso-level-number-format\s*:\s*([\w-]+)/i)?.[1];
      if (key && format) levels.set(key.toLowerCase(), format.toLowerCase() === 'bullet');
    }
  }
  return levels;
}

/** Without a level definition, Word's symbol fonts and the hollow bullet in Courier identify letter-shaped bullets. */
function looksLikeBullet(marker: Element, shown: string): boolean {
  if (!/[\p{L}\p{N}]/u.test(shown)) return true;
  if (!/^\p{L}$/u.test(shown)) return false;
  return (
    marker.closest('[style*="Wingdings" i], [style*="Webdings" i], [style*="Symbol" i]') !== null ||
    (shown === 'o' && marker.closest('[style*="Courier" i]') !== null)
  );
}

/**
 * Makes each list item of the Word desktop app a list of its own, as Word web copies it. A clause number stays in front
 * of its paragraph, as text; so does every marker unless the place `holdsLists`.
 */
function convertDesktopItems(pasted: Document, holdsLists: boolean): boolean {
  const levels = bulletLevels(pasted);
  let found = false;
  for (const paragraph of pasted.querySelectorAll('p[style*="mso-list"]')) {
    if (paragraph.closest('table')) continue;
    const [, id, level, lfo] =
      /mso-list:\s*(l\d+)\s+level(\d+)(?:\s+(lfo\d+))?/.exec(paragraph.getAttribute('style') ?? '') ?? [];
    const marker = paragraph.querySelector('[style*="mso-list:Ignore"]');
    if (!id || !level || !marker) continue;
    found = true;
    const shown = marker.textContent.trim();
    const bullet = levels.get(`${id}:level${level}`) ?? looksLikeBullet(marker, shown);
    const number = bullet ? undefined : DECIMAL.exec(shown)?.[1];
    if (!number && !bullet) {
      marker.textContent = `${shown} `;
      continue;
    }
    const list = pasted.createElement(number ? 'ol' : 'ul');
    if (number) {
      list.setAttribute('start', number);
      list.setAttribute('data-word-list', `${id}:${lfo ?? ''}`);
    }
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
