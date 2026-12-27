/** The marker of a numbered item: a digit, or letters with punctuation. A bullet can be a bare letter in a symbol font. */
const NUMBERED = /\p{N}|\p{L}\p{P}/u;

/** `html` with each list item of the Word desktop app as a list of its own, as Word web copies it; null without any. */
function withWebLists(html: string): string | null {
  const pasted = new DOMParser().parseFromString(html, 'text/html');
  let found = false;
  for (const paragraph of pasted.querySelectorAll('p[style*="mso-list"]')) {
    const level = /mso-list:\s*l\d+\s+level(\d+)/.exec(paragraph.getAttribute('style') ?? '')?.[1];
    const marker = paragraph.querySelector('[style*="mso-list:Ignore"]');
    // A table cell cannot hold a list: there the marker stays as text.
    if (!level || !marker || paragraph.closest('table')) continue;
    const shown = marker.textContent.trim();
    const list = pasted.createElement(NUMBERED.test(shown) ? 'ol' : 'ul');
    // "3." and "1.3." both go on at 3.
    const number = /(\d+)\D*$/.exec(shown)?.[1];
    if (number) list.setAttribute('start', number);
    const item = pasted.createElement('li');
    item.setAttribute('data-aria-level', level);
    marker.remove();
    item.append(...paragraph.childNodes);
    list.append(item);
    paragraph.replaceWith(list);
    found = true;
  }
  return found ? pasted.documentElement.outerHTML : null;
}

/**
 * The Word desktop app copies a list as paragraphs: the level is only in its own `mso-list` property, the number or
 * bullet is text. Makes them lists in what the handlers after this one read from the paste `event`. An importer would
 * be too late: Lexical first writes the pasted style sheet into the style attributes, which drops unknown properties.
 */
export function readDesktopLists(event: Event): void {
  const copied = event instanceof ClipboardEvent ? event.clipboardData : null;
  const html = copied?.getData('text/html');
  const lists = html?.includes('mso-list') ? withWebLists(html) : null;
  if (!copied || !lists) return;
  // The browser lets nobody write to the clipboard data of a paste.
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', copied.getData('text/plain'));
  clipboardData.setData('text/html', lists);
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
}
