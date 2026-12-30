import type * as Mdast from 'mdast';
import { defaultHandlers, type Handle } from 'mdast-util-to-markdown';

type Format = Mdast.Strong | Mdast.Emphasis | Mdast.Delete;

const FORMATS = new Set<string>(['strong', 'emphasis', 'delete', 'highlight']);

/** The spaces at that end of `node`, inside its formatting too, and what is left of it: null when they were all it had. */
function takeSpaces<T extends Mdast.Nodes>(node: T, side: 'start' | 'end'): [spaces: string, rest: T | null] {
  if (node.type === 'text') {
    const value = side === 'start' ? node.value.trimStart() : node.value.trimEnd();
    const taken = node.value.length - value.length;
    const spaces = side === 'start' ? node.value.slice(0, taken) : node.value.slice(value.length);
    return [spaces, value ? { ...node, value } : null];
  }
  if (!FORMATS.has(node.type) || !('children' in node)) return ['', node];
  const children: Mdast.Nodes[] = [...node.children];
  let spaces = '';
  while (children.length > 0) {
    const at = side === 'start' ? 0 : children.length - 1;
    const [taken, rest] = takeSpaces(children[at], side);
    spaces = side === 'start' ? spaces + taken : taken + spaces;
    if (rest) {
      children[at] = rest;
      return [spaces, { ...node, children }];
    }
    children.splice(at, 1);
  }
  return [spaces, null];
}

/**
 * `write`, with the spaces at the ends of the formatted text written outside its markers, and no markers around spaces
 * alone: markers with a space right inside them, or with nothing, are read as text. The library does this for the text
 * right inside bold or italic only, and leaves the formatting it emptied.
 */
function spacesOutside(marker: '*' | '_' | '~' | '=', write: Handle): Handle {
  return Object.assign<Handle, { peek: Handle }>(
    (node: Format, parent, state, info) => {
      const [start, rest] = takeSpaces(node, 'start');
      const [end, text] = rest ? takeSpaces(rest, 'end') : ['', null];
      if (!text) return state.safe(start, info);
      return [
        state.safe(start, { ...info, after: marker }),
        write(text, parent, state, { ...info, before: start.slice(-1) || info.before, after: end[0] ?? info.after }),
        state.safe(end, { ...info, before: marker }),
      ].join('');
    },
    { peek: () => marker },
  );
}

const between =
  (marker: '~~' | '=='): Handle =>
  (node: Mdast.Delete, _parent, state, info) =>
    marker + state.containerPhrasing(node, { ...info, before: marker, after: marker }) + marker;

export const strongHandler = spacesOutside('*', defaultHandlers.strong);
export const emphasisHandler = spacesOutside('_', defaultHandlers.emphasis);
export const deleteHandler = spacesOutside('~', between('~~'));
export const highlightHandler = spacesOutside('=', between('=='));
