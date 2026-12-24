import { diffArrays } from 'diff';

/** Diff cost cap for a text that mixes line ends; past it every line ends as the text's last one does. */
const MAX_EDIT_LENGTH = 1000;

/** `text` with LF line ends; a lone CR (an old Mac line end) is one too. */
export function lfLines(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/** The lines of `text`, each with the line end it is written with. */
const linesOf = (text: string): string[] => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];

/** The line end every line of `text` has, 'mixed' when they differ, null when it has none. */
export function lineEnds(text: string): '\n' | '\r\n' | 'mixed' | null {
  if (!text.includes('\r')) return text.includes('\n') ? '\n' : null;
  return /\r(?!\n)|(?:^|[^\r])\n/.test(text) ? 'mixed' : '\r\n';
}

const endOf = (line: string | undefined) => /(?:\r\n|\r|\n)$/.exec(line ?? '')?.[0];

/**
 * `text` with the line ends of `like`: all the same where those are; else a line `like` also holds keeps its own end,
 * one written over a line takes that line's, and an added one ends as the line before it.
 */
export function withLineEndsOf(like: string, text: string): string {
  const lf = text.replaceAll('\r\n', '\n');
  const ends = lineEnds(like);
  if (ends !== 'mixed') return ends === '\r\n' ? lf.replaceAll('\n', '\r\n') : lf;
  const likeLines = linesOf(like);
  const lines = linesOf(lfLines(lf));
  const changes = diffArrays(likeLines.map(lfLines), lines, { maxEditLength: MAX_EDIT_LENGTH });
  if (changes === undefined) return lines.join('').replaceAll('\n', endOf(like) ?? '\n');
  let end = endOf(likeLines[0]) ?? '\n';
  let out = '';
  let at = 0;
  // A changed run comes as its old lines, then its new ones.
  let replaced: string[] = [];
  for (const { value, added, removed } of changes) {
    if (added) {
      for (const [i, line] of value.entries()) {
        end = endOf(replaced[i]) ?? end;
        out += line.replace('\n', end);
      }
      replaced = [];
      continue;
    }
    const own = likeLines.slice(at, at + value.length);
    at += value.length;
    replaced = removed ? own : [];
    if (removed) continue;
    out += own.join('');
    end = endOf(own.at(-1)) ?? end;
  }
  return out;
}
