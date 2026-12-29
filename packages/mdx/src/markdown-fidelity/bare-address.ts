import type * as Mdast from 'mdast';
import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown';
import { defaultHandlers, type Handle, type Info, type State } from 'mdast-util-to-markdown';

/** A bare web address, up to a space, `<` or the end of a link's text. One that starts with `www.` can be an email's. */
const ADDRESS = /(?:https?:\/\/(?=[\p{L}\p{N}])|(?<![\p{L}\p{M}\p{N}])www\.(?![\w.+-]*@))(?:(?!\][([])[^\s<])+/giu;
const OPENING = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
]);

/** The end of the address at `start` in `text` that `run` is, without the punctuation of the sentence around it. */
function addressEnd(run: string, start: number): number {
  let address = run;
  for (;;) {
    const last = address.slice(-1);
    const opening = OPENING.get(last);
    if (opening ? address.split(opening).length >= address.split(last).length : !/[!"',.:;?]/.test(last)) break;
    address = address.slice(0, -1);
  }
  return start + address.length;
}

/** The bare web addresses in `text` as `[start, end]`. */
function webAddresses(text: string): [start: number, end: number][] {
  return Array.from(text.matchAll(ADDRESS), ({ 0: run, index }) => [index, addressEnd(run, index)]);
}

/** A web or email address while it is typed, so with a mark right after `https://` too. */
const TYPED_ADDRESS = /(?:https?:\/\/|(?<![\p{L}\p{M}\p{N}])(?:www\.|[\p{L}\p{N}][^\s<@/:()[\]]*@))[^\s<]+/giu;

/** Whether one address in `text`, typed or being typed, holds the characters at `from` and `to`. */
export function inTypedAddress(text: string, from: number, to = from): boolean {
  for (const { 0: run, index } of text.matchAll(TYPED_ADDRESS)) {
    if (index <= from && to < addressEnd(run, index)) return true;
  }
  return false;
}

/** Whether `text` starts with an address. The name of an email may start with underscores. */
export const startsWithAddress = (text: string) => text.replace(/^_+/, '').search(TYPED_ADDRESS) === 0;

/** The addresses in `text` that hold a character markdown would escape. */
const escapedAddresses = (text: string, state: State) =>
  webAddresses(text).filter(([start, end]) => {
    const address = text.slice(start, end);
    return state.safe(address, { before: '', after: text[end] ?? '' }) !== address;
  });

const target = (address: string) => (/^www/i.test(address) ? `http://${address}` : address);

const FORMATS = new Set<string>(['strong', 'emphasis', 'delete', 'highlight']);

/** Whether `node` is formatted text that has a link of `bareAddressHandler` right inside its marker on that side. */
function linkInsideMarker(node: Mdast.Nodes | undefined, side: 'start' | 'end', state: State): boolean {
  if (!node || !FORMATS.has(node.type) || !('children' in node)) return false;
  const inner = node.children[side === 'start' ? 0 : node.children.length - 1];
  if (inner?.type !== 'text') return linkInsideMarker(inner, side, state);
  const edge = side === 'start' ? 0 : inner.value.length;
  return escapedAddresses(inner.value, state).some((address) => address.includes(edge));
}

/** A letter to the parser, which reads an emoji as two of them. */
const LETTER = '(?:[^\\s\\p{P}\\p{S}]|[\\u{10000}-\\u{10FFFF}])';
const FIRST_LETTER = new RegExp(`^${LETTER}`, 'u');
const LAST_LETTER = new RegExp(`${LETTER}$`, 'u');
const encoded = (letter: string) => `&#x${letter.codePointAt(0)?.toString(16).toUpperCase()};`;

/**
 * Writes a bare web address that holds an escaped character as a link: the page takes a backslash into a bare address,
 * while a link means the same whatever stands beside it. All other text is escaped as usual.
 */
export const bareAddressHandler: Handle = (node: Mdast.Text, parent: Mdast.Parents | undefined, state, info) => {
  const { value } = node;
  if (state.stack.includes('label')) return state.safe(value, info);
  let written = '';
  let at = 0;
  let { before } = info;
  for (const [start, end] of escapedAddresses(value, state)) {
    const address = value.slice(start, end);
    const link: Mdast.Link = { type: 'link', url: target(address), children: [{ type: 'text', value: address }] };
    written += state.safe(value.slice(at, start), { ...info, before, after: '[' });
    written += state.handle(link, parent, state, info);
    at = end;
    before = ')';
  }
  written += state.safe(value.slice(at), { ...info, before });
  // Between a letter and a link no marker opens or closes, so the letter is written as bold already writes a plain one.
  const siblings: Mdast.Nodes[] = parent?.children ?? [];
  const index = siblings.indexOf(node);
  if (linkInsideMarker(siblings[index - 1], 'end', state)) written = written.replace(FIRST_LETTER, encoded);
  if (linkInsideMarker(siblings[index + 1], 'start', state)) written = written.replace(LAST_LETTER, encoded);
  return written;
};

/**
 * The stock bold handler writes `&#xNaN;` beside an empty text when punctuation, here a link, is right inside its marker.
 * The editor leaves such a text where it moves a space out of bold italic; the italic marker is what is really there.
 */
export const strongHandler: Handle = Object.assign(
  (node: Mdast.Strong, parent: Mdast.Parents | undefined, state: State, info: Info) =>
    defaultHandlers.strong(node, parent, state, {
      ...info,
      before: info.before || (linkInsideMarker(node, 'start', state) ? '_' : ''),
      after: info.after || (linkInsideMarker(node, 'end', state) ? '_' : ''),
    }),
  { peek: defaultHandlers.strong.peek },
);

/** The address a link was written for by `bareAddressHandler`: its text is its target, with a character escaped. */
function writtenAddress(node: Mdast.Nodes): string | undefined {
  if (node.type !== 'link' || node.title || node.children.length !== 1) return undefined;
  const [text] = node.children;
  if (text.type !== 'text' || node.url !== target(text.value)) return undefined;
  const { start, end } = text.position ?? {};
  return (end?.offset ?? 0) - (start?.offset ?? 0) > text.value.length ? text.value : undefined;
}

/** Reads the links `bareAddressHandler` writes as the text they were typed as, unless what is beside one would join it. */
function readAddresses(node: Mdast.Nodes) {
  if (!('children' in node)) return;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    readAddresses(child);
    const address = writtenAddress(child);
    if (address === undefined) continue;
    const [previous, next] = [node.children[i - 1], node.children[i + 1]];
    const before = previous?.type === 'text' ? previous.value : '';
    const text = before + address + (next?.type === 'text' ? next.value : '');
    const [start, end] = [before.length, before.length + address.length];
    if (!webAddresses(text).some(([from, to]) => from === start && to === end)) continue;
    // One text from here on, so that an address after it is judged with all of it.
    const joined = Number(previous?.type === 'text') + Number(next?.type === 'text') + 1;
    node.children.splice(previous?.type === 'text' ? --i : i, joined, { type: 'text', value: text });
  }
}

export const bareAddressFromMarkdown: FromMarkdownExtension = { transforms: [(tree) => readAddresses(tree)] };
