import { isScalar, Lexer, parseDocument, parse as parseYaml, visit, type visitor } from 'yaml';
import { lfLines, withLineEndsOf } from '../line-ends.js';
import { ISO_TIMESTAMP_RE } from '../mdx-frontmatter.js';
import type { JsonObject, JsonValue } from '../types.js';
import { entryLines } from '../yaml-lines.js';
import { blockRefs, bodyAnchor, parseAnchor } from './anchor.js';
import { diffBodyBlocks, joinTokens, mergeBodyBlocks, regionText, type Token, tokenizeBody } from './body.js';
import { diffJson, mergeJson } from './json.js';
import { deepEqual, isRecord, parseJson, type WalkContext } from './record.js';
import type { FieldConflict, MergeResult } from './types.js';

interface MdxParts {
  section: string;
  frontmatter: JsonObject | null;
  parsed: boolean;
  body: string;
}

const OPENING = /^---\r?\n/;
const CLOSING = /^---(?:\r?\n|$)(?:[ \t]*\r?\n)*/m;

/** The one anchor of a whole body, used when a diff exceeds the cost cap. */
function wholeBodyAnchor(baseTokens: Token[]): string {
  return bodyAnchor({ ref: blockRefs(baseTokens.map((t) => t.key)), start: 0, length: baseTokens.length });
}

/** Splits off the frontmatter section (through the closing `---` and the blank lines after it); `section + body === text`. */
export function splitMdx(text: string): MdxParts {
  const opening = OPENING.exec(text);
  const rest = opening ? text.slice(opening[0].length) : '';
  const closing = opening ? CLOSING.exec(rest) : null;
  if (!opening || !closing) return { section: '', frontmatter: null, parsed: true, body: text };
  const end = opening[0].length + closing.index + closing[0].length;
  let frontmatter: unknown;
  try {
    // YAML ends a line at a lone CR too, which this parser reads as text.
    frontmatter = parseYaml(lfLines(rest.slice(0, closing.index)), { logLevel: 'error' });
  } catch {
    frontmatter = undefined; // unparseable YAML stays one raw section
  }
  // Only JSON-shaped YAML merges per key; anything else (binary, a non-record root) stays one raw section.
  const parsed = parseJson(frontmatter)?.json;
  const record = isRecord(parsed) ? parsed : null;
  return { section: text.slice(0, end), frontmatter: record, parsed: record !== null, body: text.slice(end) };
}

/** Where a front matter section's YAML text sits in it: after the opening `---` line, up to the closing one. */
function yamlRange(section: string) {
  const start = OPENING.exec(section)?.[0].length ?? 0;
  return { start, end: start + (CLOSING.exec(section.slice(start))?.index ?? 0) };
}

/** One top-level key of a front matter section, with LF ends: the lines above it and its own. */
interface SectionEntry {
  /** The lines between it and the entry before: blank lines, comments set apart by one. */
  gap: string;
  /** The comment lines right above the key. */
  above: string;
  /** The key's own lines, without the comment after a one-line value. */
  body: string;
  /** The comment after a one-line value (` # note`), or ''. */
  comment: string;
}

/** A section's YAML by top-level key, in text order, and the lines after the last key. */
interface SectionLines {
  entries: Map<string, SectionEntry>;
  tail: string;
}

const NO_ENTRY: SectionEntry = { gap: '', above: '', body: '', comment: '' };

/** The lines of a section; null when its YAML is no block mapping. */
function sectionLines(section: string): SectionLines | null {
  const entries = new Map<string, SectionEntry>();
  if (section === '') return { entries, tail: '' };
  const { start, end } = yamlRange(section);
  const yaml = lfLines(section.slice(start, end));
  const lines = entryLines(yaml);
  if (lines === null) return null;
  let at = 0;
  for (const [key, line] of lines) {
    const own = yaml.slice(line.keyStart, line.end);
    const comment = own.includes('\n') ? '' : line.comment;
    const body = own.slice(0, own.length - comment.length);
    entries.set(key, { gap: yaml.slice(at, line.start), above: yaml.slice(line.start, line.keyStart), body, comment });
    at = line.end + 1;
  }
  return { entries, tail: yaml.slice(at) };
}

const entryText = (entry: SectionEntry) => `${entry.gap}${entry.above}${entry.body}${entry.comment}\n`;

/** The comments in a YAML text as the YAML lexer reads them, so a `#` in a quoted value or a block scalar is none. */
function comments(yaml: string): string {
  return [...new Lexer().lex(yaml)].filter((token) => token.startsWith('#')).join('\n');
}

/** Whether `kept` lacks a comment upstream changed against `base`. */
function losesComment(base: string, theirs: string, kept: string): boolean {
  if (theirs === base || theirs === kept) return false;
  const changed = comments(theirs);
  return changed !== comments(base) && changed !== comments(kept);
}

/** A stretch of the merged section: as the merge writes it, where ours wins, and as upstream's comments would have it. */
interface Stretch {
  ours: string;
  theirs: string;
}

/** The lines between or above keys, or a comment: the side that changed them, and ours where both did. */
function mergeStretch(base: string, ours: string, theirs: string): Stretch {
  if (ours === base) return { ours: theirs, theirs };
  return { ours, theirs: losesComment(base, theirs, ours) ? theirs : ours };
}

/** A key both sides hold whose merged lines are `body`, with the lines above it and the comment after it. */
function mergeEntry(base: SectionEntry, ours: SectionEntry, theirs: SectionEntry, body: string): Stretch {
  const gap = mergeStretch(base.gap, ours.gap, theirs.gap);
  const above = mergeStretch(base.above, ours.above, theirs.above);
  const oneLine = !body.includes('\n');
  const own = oneLine ? body + mergeStretch(base.comment, ours.comment, theirs.comment).ours : body;
  const upstream = theirs.body + theirs.comment;
  let other = own;
  if (losesComment(base.body + base.comment, upstream, own)) {
    // Upstream's comment goes after our value, or comes with upstream's lines when it sits inside them.
    other = oneLine && !losesComment(base.body, theirs.body, body) ? body + theirs.comment : upstream;
  }
  return { ours: `${gap.ours}${above.ours}${own}\n`, theirs: `${gap.theirs}${above.theirs}${other}\n` };
}

/**
 * Every key a side holds, in upstream's order unless ours moved keys; a key only the other side holds comes after the
 * key it follows there.
 */
function mergedOrder(base: SectionLines, ours: SectionLines, theirs: SectionLines): string[] {
  const [b, o, t] = [base.entries, ours.entries, theirs.entries];
  const shared = (side: typeof b) => [...side.keys()].filter((key) => b.has(key) && o.has(key) && t.has(key));
  const moved = b.size === 0 || !deepEqual(shared(o), shared(b));
  const order = [...(moved ? o : t).keys()];
  let at = 0;
  for (const key of (moved ? t : o).keys()) {
    const index = order.indexOf(key);
    if (index === -1) order.splice(at, 0, key);
    at = (index === -1 ? at : index) + 1;
  }
  return order;
}

interface Sides {
  b: MdxParts;
  o: MdxParts;
  t: MdxParts;
}

/**
 * The section of the `merged` values laid out line by line: each key's lines, the lines above it and its comment come
 * from the side that changed them against base, and from ours where both did. `clashed` holds the keys the user is
 * asked about already. Null when a side is no block mapping, or its lines do not read back as `merged` (YAML aliases).
 */
function layOut(merged: JsonObject, { b, o, t }: Sides, clashed: ReadonlySet<string>): Stretch | null {
  const [base, ours, theirs] = [b, o, t].map((side) => sectionLines(side.section));
  if (!base || !ours || !theirs) return null;
  let rewritten: SectionLines | null | undefined;
  const bodyOf = (key: string, value: JsonValue | undefined): string => {
    const [was, own, upstream] = [base, ours, theirs].map((side) => side.entries.get(key)?.body);
    const isTheirs = deepEqual(t.frontmatter?.[key], value);
    if (deepEqual(o.frontmatter?.[key], value) && !(isTheirs && own === was)) return own ?? '';
    if (isTheirs) return upstream ?? '';
    // Both sides changed parts of the value.
    rewritten ??= sectionLines(rewriteSection(o.section, merged));
    return rewritten?.entries.get(key)?.body ?? '';
  };
  // A key added under a comment base had there takes the comment with it; where each side added one, it is written once.
  const shared = [...[...base.entries.values()].map((entry) => entry.gap + entry.above), base.tail].filter(comments);
  const taken = new Set<string>();
  const addedText = (entry: SectionEntry): string => {
    const text = entryText(entry);
    const lead = shared.find((lines) => (entry.gap + entry.above).startsWith(lines));
    if (lead === undefined) return text;
    if (taken.has(lead)) return text.slice(lead.length);
    taken.add(lead);
    return text;
  };
  const out: Stretch = { ours: '', theirs: '' };
  const add = (stretch: Stretch) => {
    out.ours += stretch.ours;
    out.theirs += stretch.theirs;
  };
  for (const key of mergedOrder(base, ours, theirs)) {
    const was = base.entries.get(key);
    const own = ours.entries.get(key);
    const upstream = theirs.entries.get(key);
    if (Object.hasOwn(merged, key)) {
      if (own && upstream) add(mergeEntry(was ?? NO_ENTRY, own, upstream, bodyOf(key, merged[key])));
      else {
        const entry = own ?? upstream ?? NO_ENTRY;
        const text = was ? entryText(entry) : addedText(entry);
        add({ ours: text, theirs: text });
      }
    } else if (upstream) {
      // The merge drops the key with the comments on it. A clash on the key itself already asks about those.
      const lines = clashed.has(key) ? upstream.gap : entryText(upstream);
      const before = was && (clashed.has(key) ? was.gap : entryText(was));
      if (losesComment(before ?? '', lines, '')) add({ ours: '', theirs: lines });
    }
  }
  add(mergeStretch(base.tail, ours.tail, theirs.tail));
  const [wasEnd, ownEnd, upstreamEnd] = [b, o, t].map(({ section }) => lfLines(section.slice(yamlRange(section).end)));
  const end = (ownEnd === wasEnd ? upstreamEnd : ownEnd) || ownEnd || upstreamEnd;
  const finish = (yaml: string) => withLineEndsOf(o.section || t.section, `---\n${yaml}${end}`);
  const section = finish(out.ours);
  const other = out.theirs === out.ours ? section : finish(out.theirs);
  return deepEqual(splitMdx(section).frontmatter, merged) && splitMdx(other).parsed
    ? { ours: section, theirs: other }
    : null;
}

/** The section of the `merged` values: {@link layOut}, or one side's or a rewritten section where that cannot read one. */
function mergeSection(merged: JsonObject, sides: Sides, clashed: ReadonlySet<string>): Stretch {
  const laid = Object.keys(merged).length === 0 ? null : layOut(merged, sides, clashed);
  if (laid) return laid;
  const { b, o, t } = sides;
  let ours: string;
  if (deepEqual(t.frontmatter, merged) && comments(o.section) === comments(b.section)) ours = t.section;
  else if (deepEqual(o.frontmatter, merged)) ours = o.section;
  else ours = rewriteSection(o.section || t.section, merged);
  return { ours, theirs: losesComment(b.section, t.section, ours) ? t.section : ours };
}

/** The section a page without front matter gets when a key is added: the doc and anchor writes must agree on it. */
export const EMPTY_SECTION = '---\n---\n';

/** `section` with only the changed keys rewritten, so key order, quoting and comments survive. */
export function rewriteSection(section: string, merged: JsonObject): string {
  const { start, end } = yamlRange(section);
  const raw = section.slice(start, end);
  const yamlText = lfLines(raw);
  const doc = parseDocument(yamlText, { logLevel: 'error' });
  const current = doc.toJS();
  for (const key of Object.keys(isRecord(current) ? current : {})) if (!Object.hasOwn(merged, key)) doc.delete(key);
  // Same timestamp quoting as the writer, so a reader never turns a written timestamp into a Date; a value the merge
  // leaves alone keeps the quoting it was written with.
  const quoteTimestamps: visitor = {
    Scalar(_key, node) {
      if (typeof node.value === 'string' && ISO_TIMESTAMP_RE.test(node.value)) node.type = 'QUOTE_SINGLE';
    },
  };
  for (const [key, value] of Object.entries(merged)) {
    if (isRecord(current) && Object.hasOwn(current, key) && deepEqual(current[key], value)) continue;
    const node = doc.get(key, true);
    // Keep the scalar's quote style (e.g. single-quoted timestamps).
    if (isScalar(node) && (value === null || typeof value !== 'object')) {
      node.value = value;
      visit(node, quoteTimestamps);
    } else {
      const created = doc.createNode(value);
      visit(created, quoteTimestamps);
      doc.set(key, created);
    }
  }
  // No re-wrapping and no re-indenting of untouched values; the YAML lines keep the section's line endings.
  const yaml = doc.toString({ lineWidth: 0, indentSeq: !/^-( |$)/m.test(yamlText) });
  return section.slice(0, start) + withLineEndsOf(raw, yaml) + section.slice(end);
}

/** Merges frontmatter fields as JSON and the body as blocks; the result keeps every untouched byte. */
export function mergeMdxFile(base: string, ours: string, theirs: string): MergeResult {
  if (ours === theirs || theirs === base) return { kind: 'merged', value: ours };
  if (ours === base) return { kind: 'merged', value: theirs };
  const b = splitMdx(base);
  const o = splitMdx(ours);
  const t = splitMdx(theirs);
  const conflicts: FieldConflict[] = [];

  let section: string;
  if (o.section === t.section || t.section === b.section) section = o.section;
  else if (o.section === b.section) section = t.section;
  else if (b.parsed && o.parsed && t.parsed) {
    const ctx: WalkContext = { fileType: undefined, conflicts, clearedRoots: ['frontmatter'] };
    const fm = (side: MdxParts) => side.frontmatter ?? undefined;
    const merged = mergeJson([{ key: 'frontmatter' }], fm(b), fm(o), fm(t), ctx);
    section = '';
    if (isRecord(merged)) {
      const clashed = new Set<string>();
      for (const { anchor } of conflicts) {
        const step = parseAnchor(anchor, undefined)?.[1];
        if (step && 'key' in step) clashed.add(step.key);
      }
      const sections = mergeSection(merged, { b, o, t }, clashed);
      section = sections.ours;
      // Ours wins where both changed one comment, or where our change took one with it, so the merge says so.
      if (sections.theirs !== section) {
        conflicts.push({ anchor: 'frontmatter', base: b.section, ours: o.section, theirs: sections.theirs });
      }
    }
  } else {
    conflicts.push({ anchor: 'frontmatter', base: b.section, ours: o.section, theirs: t.section });
    section = o.section;
  }

  const baseTokens = tokenizeBody(b.body);
  const body = mergeBodyBlocks(baseTokens, tokenizeBody(o.body), tokenizeBody(t.body));
  let bodyText: string;
  if (body) {
    bodyText = joinTokens(body.tokens);
    conflicts.push(...body.conflicts);
  } else {
    bodyText = o.body;
    conflicts.push({
      anchor: wholeBodyAnchor(baseTokens),
      base: regionText(baseTokens),
      ours: regionText(tokenizeBody(o.body)),
      theirs: regionText(tokenizeBody(t.body)),
    });
  }

  const value = section + bodyText;
  return conflicts.length === 0 ? { kind: 'merged', value } : { kind: 'conflict', value, conflicts };
}

/** The anchors `next` changed against `base`: frontmatter keys (or the raw section) and body regions, as merged. */
export function diffMdx(base: string, next: string): string[] {
  const b = splitMdx(base);
  const n = splitMdx(next);
  const out: string[] = [];
  if (b.parsed && n.parsed) {
    const ctx = { fileType: undefined, clearedRoots: ['frontmatter'] };
    diffJson([{ key: 'frontmatter' }], b.frontmatter ?? undefined, n.frontmatter ?? undefined, ctx, out);
  } else if (b.section !== n.section) out.push('frontmatter');
  const baseTokens = tokenizeBody(b.body);
  const regions = diffBodyBlocks(baseTokens, tokenizeBody(n.body));
  out.push(...(regions ?? [wholeBodyAnchor(baseTokens)]));
  return out;
}
