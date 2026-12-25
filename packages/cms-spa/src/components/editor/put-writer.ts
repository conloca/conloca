/**
 * Saves a visual page by itself while it is edited on local files: a pause after typing sends the page, one save at a
 * time, and a version saved elsewhere is merged with what is not sent yet. It knows neither React nor Puck's store.
 */
import type { FieldConflict, JsonObject, JsonValue } from '@conloca/content-api';
import {
  type AnchorStep,
  applyAnchorValue,
  changedAnchors,
  deepEqual,
  formatAnchor,
  formatPlaceAnchor,
  mergeContent,
  parsePlaceAnchor,
  valueAtAnchor,
} from '@conloca/content-api/merge';
import type { Data } from '@puckeditor/core';
import type { SaveState } from '../../types.js';
import type { ConflictChoice } from '../conflicts/FieldConflictPicker.js';

export const PUT_WRITER_DEBOUNCE_MS = 1_000;
/** The server is on this computer: a save that found it stopped is sent again at least this often. */
const LONGEST_RETRY_MS = 5_000;

/** A version of the page on disk. */
export interface PageOnDisk {
  etag: string;
  data: Data;
}

export interface CurrentPage extends PageOnDisk {
  /** Another program has written the file without the changes of the save the read asked about. */
  lostWrite: boolean;
}

export type WriteAnswer =
  /** `merged`: other changes are in the file too. `stored`: the page as read after the save, where that was read. */
  | { kind: 'landed'; etag: string; merged: boolean; stored?: PageOnDisk }
  /** The page changed elsewhere and the server did not merge the save; nothing was written. */
  | { kind: 'stale' }
  /** The server answered that it will not store this; sending it again as it is would not help. */
  | { kind: 'refused'; message: string }
  /** No answer: the server is stopped or restarting. */
  | { kind: 'failed' };

export interface PutWriterOptions {
  initial: PageOnDisk;
  write: (data: Data, etag: string) => Promise<WriteAnswer>;
  /** The page as stored now, or null when it is gone. `ownWrite` names the last save that landed. */
  read: (ownWrite: string | undefined) => Promise<CurrentPage | null>;
  /** What a stored page gets before the editor shows it: the blocks' default props. */
  prepare: (data: Data) => Data;
  /** Why a page that is gone cannot be saved. */
  goneMessage: string;
}

export interface WriterState {
  status: SaveState;
  /** Something is not on disk yet. */
  pending: boolean;
  /** The fields changed on both sides that wait for a choice; nothing is sent while there are any. */
  conflicts: readonly FieldConflict[];
  /** Why the server refused the last save. */
  refusal: string | null;
}

export interface PutWriter {
  state: () => WriterState;
  subscribe: (listener: () => void) => () => void;
  /** The page as it is to be saved. */
  data(): Data;
  /** What the editor shows now; `edited` unless only default props or loaded data were filled in. */
  change(data: Data, edited: boolean): void;
  /** A field's change waits for its data to load before the editor hands it over; call the result once it has. */
  expectChange(): () => void;
  /** Changes made elsewhere wait to be shown. */
  waiting(): boolean;
  /** Hands over the page with those changes in, now shown; null when there is nothing new to show. */
  take(): Data | null;
  /** The page on disk may be at `etag` now. */
  observe(etag: string): void;
  resolve(anchor: string, choice: ConflictChoice): void;
  /** Sends what is not saved yet, also after a refusal; whether everything is on disk now. */
  flush(): Promise<boolean>;
  /** While `on`, nothing is sent, also by a flush. Afterwards the page is sent by itself, also after a refusal. */
  hold(on: boolean): void;
  dispose(): void;
}

type Field = JsonValue | undefined;

/** The page file with only what the writer sends, as JSON: loaded data may hold dates, which the merge refuses. */
function pageFile(data: Data): JsonValue {
  const file: JsonValue = JSON.parse(JSON.stringify({ type: 'puck', content: { puckData: data } }));
  return file;
}

function pageData(file: JsonValue): Data {
  // SAFETY: a merge of two files made by pageFile() answers a file of that shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  const { content } = file as { content: { puckData: Data } };
  return content.puckData;
}

function samePage(a: Data, b: Data): boolean {
  return a === b || deepEqual(pageFile(a), pageFile(b));
}

/** A block's id in an anchor. */
const blockIdPattern = /\[id=(?:[\w$:-]+|\["(?:[^"\\]|\\.)*"\])\]/g;

/** `anchor` as `file` names it: a block that one side moved is in another list on the other side. */
function anchorIn(file: JsonValue, anchor: string): string {
  if (anchor.endsWith('#place')) return anchor;
  let named = anchor;
  // The innermost block that `file` has counts.
  for (const { 0: id, index } of anchor.matchAll(blockIdPattern)) {
    const list = listOf(fieldAt(file, `${id}#place`));
    if (typeof list === 'string') named = list + anchor.slice(index);
  }
  return named;
}

function fieldAt(file: JsonValue, anchor: string): Field {
  const found = valueAtAnchor({ kind: 'vxjson', doc: file, anchor: anchorIn(file, anchor) });
  return found.found ? found.value : undefined;
}

/** `file` with `value` at `anchor`, or null where it has no such place. The blocks in `value` leave where they were. */
function setField(file: JsonValue, anchor: string, base: JsonValue, value: Field): JsonValue | null {
  let doc = file;
  for (const id of blocksIn(value).keys()) {
    const place = formatPlaceAnchor(id);
    // The block itself stays where it is in the list the anchor names.
    const list = anchor.endsWith(blockAnchor(id)) && anchorIn(doc, anchor.slice(0, -blockAnchor(id).length));
    if (listOf(fieldAt(doc, place)) !== list) doc = setField(doc, place, base, undefined) ?? doc;
  }
  const expected = fieldAt(doc, anchor);
  const target = { kind: 'vxjson', doc, anchor: anchorIn(doc, anchor), base } as const;
  const applied = applyAnchorValue({
    ...target,
    expected,
    value: anchor.endsWith('#place') ? placeIn(doc, value) : value,
  });
  return applied.ok ? applied.doc : null;
}

/** A block's `place` with its list as `file` names it. */
function placeIn(file: JsonValue, place: Field): Field {
  if (place === null || typeof place !== 'object' || Array.isArray(place) || typeof place.list !== 'string')
    return place;
  return { ...place, list: anchorIn(file, place.list) };
}

const blockAnchor = (id: string) => `[id=${/^[\w$:-]+$/.test(id) ? id : `[${JSON.stringify(id)}]`}]`;

/** The parts of a block; null for any other value. */
function blockOf(value: Field): { type: string; id: string; props: JsonObject } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { type, props } = value;
  if (typeof type !== 'string' || props === null || typeof props !== 'object' || Array.isArray(props)) return null;
  return typeof props.id === 'string' ? { type, id: props.id, props } : null;
}

/** The blocks in `value` by id, also those in slots. */
function blocksIn(value: Field, found = new Map<string, JsonValue>()): Map<string, JsonValue> {
  if (value === null || typeof value !== 'object') return found;
  const block = blockOf(value);
  if (block) found.set(block.id, value);
  for (const inner of Object.values(value)) blocksIn(inner, found);
  return found;
}

/** `value` without the blocks in its slots that `drop` names. */
function prune(value: JsonValue, drop: (id: string) => boolean): JsonValue {
  if (value === null || typeof value !== 'object') return value;
  if (!Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, prune(inner, drop)]));
  }
  const kept = value.filter((item) => {
    const block = blockOf(item);
    return block === null || !drop(block.id);
  });
  return kept.map((item) => prune(item, drop));
}

/** An anchor from its innermost block on: it stays the same when a block around that one moves. */
const tailOf = (anchor: string) => anchor.slice(Math.max(0, anchor.lastIndexOf('[id=')));

/** Where a block is: the anchor of its list, and the blocks around it from the outermost in. */
interface Spot {
  list: string;
  around: string[];
}

/** Where each block of `page` is, by id: in page order, and a block before those in it. */
function spotsIn(page: JsonValue): Map<string, Spot> {
  const spots = new Map<string, Spot>();
  const visit = (list: Field, steps: AnchorStep[], around: string[]) => {
    for (const item of Array.isArray(list) ? list : []) {
      const block = blockOf(item);
      if (!block) continue;
      const { id, props } = block;
      spots.set(id, { list: formatAnchor(steps, 'puck'), around });
      for (const [key, slot] of Object.entries(props)) {
        visit(slot, [...steps, { id }, { key: 'props' }, { key }], [...around, id]);
      }
    }
  };
  const top = [{ key: 'content' }, { key: 'puckData' }];
  visit(fieldAt(page, 'content'), [...top, { key: 'content' }], []);
  for (const [key, zone] of Object.entries(fieldAt(page, 'zones') ?? {})) {
    visit(zone, [...top, { key: 'zones' }, { key }], []);
  }
  return spots;
}

/** `page` with its block `id` in the list that `model` has it in, behind the same block; null without that list. */
function moveInto(page: JsonValue, id: string, model: JsonValue): JsonValue | null {
  const [here, there] = [spotsIn(page), spotsIn(model)];
  const to = there.get(id);
  if (!here.has(id) || !to) return null;
  let after: string | null = null;
  for (const [other, { list }] of there) {
    if (other === id) break;
    if (list === to.list && tailOf(here.get(other)?.list ?? '') === tailOf(list)) after = other;
  }
  return setField(page, formatPlaceAnchor(id), page, { list: to.list, after });
}

/** The same, at the end of the page where `page` has no such list. */
function moveTo(page: JsonValue, id: string, model: JsonValue): JsonValue {
  return moveInto(page, id, model) ?? toEnd(page, id);
}

/** `page` with its block `id` at the end, outside every section. */
function toEnd(page: JsonValue, id: string): JsonValue {
  return setField(page, formatPlaceAnchor(id), page, { list: 'content', after: '' }) ?? page;
}

/** `base` with its block `id` in a list that no page has: wherever the two sides have it, they moved it there. */
function toNowhere(base: JsonValue, id: string): JsonValue {
  return setField(base, formatPlaceAnchor(id), base, { list: 'zones.nowhere', after: null }) ?? base;
}

/** `page` without its block `id`. */
function dropBlock(page: JsonValue, id: string): JsonValue {
  return setField(page, formatPlaceAnchor(id), page, undefined) ?? page;
}

/** `page` with the blocks that are around `id` in `model` taken out of it, to where `model` has them. */
function clearFor(page: JsonValue, id: string, model: JsonValue): JsonValue {
  let file = page;
  for (const outer of spotsIn(model).get(id)?.around ?? []) {
    if (spotsIn(file).get(outer)?.around.includes(id)) file = moveTo(file, outer, model);
  }
  return file;
}

/** The blocks that both sides still have, and what gives one its place that was in a block which is replaced. */
interface Shared {
  has: (id: string) => boolean;
  putBack: (file: JsonValue, id: string) => JsonValue;
}

/**
 * `page` with `value` for the whole block `anchor` names, where `model` has it if `page` does not. The shared blocks
 * have places of their own and are no part of the value.
 */
function setBlock(page: JsonValue, anchor: string, value: Field, model: JsonValue, shared: Shared): JsonValue | null {
  const taken = new Set<string>();
  const isInIt = ({ around }: Spot) => around.some((outer) => blockAnchor(outer) === tailOf(anchor));
  let file = page;
  for (const [id, spot] of spotsIn(page)) {
    if (!shared.has(id) || !isInIt(spot)) continue;
    // Not one that went with a block taken out before it.
    if (spot.around.some((outer) => taken.has(outer))) continue;
    file = toEnd(file, id);
    taken.add(id);
  }
  const spots = spotsIn(file);
  const isBeside = (id: string) => {
    const spot = spots.get(id);
    return spot !== undefined && shared.has(id) && blockAnchor(id) !== tailOf(anchor) && !isInIt(spot);
  };
  const written = setField(file, anchor, model, value === undefined ? value : prune(value, isBeside));
  if (written === null) return null;
  file = written;
  for (const id of taken) file = shared.putBack(file, id);
  return file;
}

/**
 * `base` and `page` with the sections that only `other` has, still empty, where blocks that `page` has too were moved
 * into them: the move is then one between lists that all three have.
 */
function withNewSections(base: JsonValue, page: JsonValue, other: JsonValue): [base: JsonValue, page: JsonValue] {
  let pages: [JsonValue, JsonValue] = [base, page];
  const [before, here] = [blocksIn(base), blocksIn(page)];
  for (const [id, section] of blocksIn(other)) {
    const isKnown = (inner: string) => inner !== id && here.has(inner);
    if (before.has(id) || ![...blocksIn(section).keys()].some(isKnown)) continue;
    const add = (to: JsonValue, added: JsonValue) => setField(to, `content${blockAnchor(id)}`, other, added) ?? to;
    if (here.has(id)) {
      // Both added it, so its fields and its place are changed on both sides: the base gets no more than its slots.
      pages = [toNowhere(add(pages[0], slotsOf(section)), id), pages[1]];
      continue;
    }
    const [inBase, inPage] = pages.map((file) =>
      moveInto(
        add(
          file,
          prune(section, () => true),
        ),
        id,
        other,
      ),
    );
    if (inBase !== null && inPage !== null) pages = [inBase, inPage];
  }
  return pages;
}

/**
 * `base` without the blocks that one side moved into a section that is not in `before`, and that the other side
 * deleted: they then count as added there, and stay.
 */
function withoutRescued(
  base: JsonValue,
  ours: JsonValue,
  theirs: JsonValue,
  before: Map<string, JsonValue>,
): JsonValue {
  const [b, o, t] = [base, ours, theirs].map(spotsIn);
  let file = base;
  for (const [id, from] of b) {
    const [mine, other] = [o.get(id), t.get(id)];
    const to = mine ?? other;
    if (!to || (mine && other) || tailOf(from.list) === tailOf(to.list)) continue;
    if (to.around.some((outer) => !before.has(outer))) file = dropBlock(file, id);
  }
  return file;
}

/** The pages without the sections `withNewSections` put there that no block went into: the user was not shown them. */
function withoutUnused(
  base: JsonValue,
  page: JsonValue,
  before: Map<string, JsonValue>,
  had: Map<string, JsonValue>,
): [base: JsonValue, page: JsonValue] {
  let [under, over] = [base, page];
  const isEmpty = (file: JsonValue, id: string) => blocksIn(blocksIn(file).get(id)).size < 2;
  // The inner ones first.
  const added = [...blocksIn(under).keys()].filter((id) => !before.has(id));
  while (added.length > 0) {
    const id = added.pop() ?? '';
    if (!isEmpty(under, id) || (!had.has(id) && !isEmpty(over, id))) continue;
    under = dropBlock(under, id);
    if (!had.has(id)) over = dropBlock(over, id);
  }
  return [under, over];
}

/** `section` with nothing but its id and its slots, empty. */
function slotsOf(section: JsonValue): JsonValue {
  const block = blockOf(section);
  if (!block) return section;
  const { type, id, props } = block;
  const slots = Object.keys(props).filter((key) => blocksIn(props[key]).size > 0);
  return { type, props: { id, ...Object.fromEntries(slots.map((key) => [key, []])) } };
}

/** Puts a block of a base back in the list `page` has it in; where that is gone, neither side has it there any more. */
const stayIn = (page: JsonValue) => (file: JsonValue, id: string) => moveInto(file, id, page) ?? toNowhere(file, id);

/** Which list block `id` is in, whatever is around that. */
function keyIn(page: Map<string, Spot>, id: string): string | undefined {
  const spot = page.get(id);
  return spot && tailOf(spot.list);
}

/** The block whose slot the list is. */
const holderOf = ({ around }: Spot) => around[around.length - 1];

/** Whether `page` has the list of a block that is at `spot` on another page. */
const hasList = (page: Map<string, Spot>, spot: Spot) => spot.around.length === 0 || page.has(holderOf(spot));

interface AlignedPages {
  base: JsonValue;
  ours: JsonValue;
  theirs: JsonValue;
  /** The blocks whose place needs a choice; they are where ours has them. */
  asked: Set<string>;
  /** The blocks that ours moved into a section theirs deleted: they are there again if that section stays. */
  back: string[];
}

/**
 * The three pages with every block that both sides still have in the same list: the one that one side moved it to, or
 * ours where both moved it. The merge then compares its fields, and takes no move for a deletion.
 */
function alignPlaces(baseFile: JsonValue, oursFile: JsonValue, theirsFile: JsonValue): AlignedPages {
  let [base, ours] = withNewSections(baseFile, oursFile, theirsFile);
  let theirs = theirsFile;
  [base, theirs] = withNewSections(base, theirs, ours);
  const asked = new Set<string>();
  const back: string[] = [];
  let [b, o, t] = [base, ours, theirs].map(spotsIn);
  const refresh = () => {
    [b, o, t] = [base, ours, theirs].map(spotsIn);
  };
  /** Puts block `id` in one list on all three; false while that list is in the block itself on one of them. */
  const align = (id: string): boolean => {
    const [mine, other] = [o.get(id), t.get(id)];
    if (!mine || !other) return true;
    const [from, to, there] = [b, o, t].map((page) => keyIn(page, id));
    if (to === there && (from === undefined || from === to)) return true;
    const [inTheirs, inOurs] = [hasList(t, mine), hasList(o, other)];
    const isOurs = to === there || (inTheirs && (from !== to || !inOurs));
    if (isOurs || inOurs) {
      const holder = holderOf(isOurs ? mine : other);
      if ([b, o, t].some((page) => holder === id || page.get(holder)?.around.includes(id))) return false;
    }
    if (from !== to && to !== there) {
      if (!inTheirs) back.push(id);
      else if (inOurs && from !== there) asked.add(id);
    }
    if (!isOurs) ours = moveTo(ours, id, theirs);
    const list = keyIn(spotsIn(ours), id);
    if (from !== list) base = moveTo(base, id, ours);
    if (there !== list) theirs = moveTo(theirs, id, ours);
    refresh();
    return true;
  };
  let left = [...o.keys()].filter((id) => t.has(id));
  while (left.length > 0) {
    const stuck = left.filter((id) => !align(id));
    if (stuck.length === left.length) {
      // Sections were moved into each other. Ours stand, and the choice is about the one that was moved here.
      const isMovedHere = (id: string) => {
        const spot = o.get(id);
        return spot !== undefined && keyIn(o, id) !== keyIn(b, id) && hasList(t, spot);
      };
      const moved = stuck.find(isMovedHere) ?? stuck[0];
      asked.add(moved);
      theirs = clearFor(theirs, moved, ours);
      base = clearFor(base, moved, ours);
      refresh();
      align(moved);
      left = stuck.filter((id) => id !== moved);
    } else left = stuck;
  }
  return { base: withoutRescued(base, ours, theirs, blocksIn(baseFile)), ours, theirs, asked, back };
}

/** An answer the two pages cannot hold, for just that question: it goes into the merged page. */
interface Answer extends FieldConflict {
  value: Field;
}

/** The list a block's place names. */
function listOf(place: Field): Field {
  return place !== null && typeof place === 'object' && 'list' in place ? place.list : undefined;
}

/** `page` with an answer in it; where the block's new list is in the block itself, that goes where `other` has it. */
function setAnswer(page: JsonValue, anchor: string, base: JsonValue, value: Field, other: JsonValue) {
  const id = parsePlaceAnchor(anchor);
  if (id === null) return setField(page, anchor, base, value);
  const isThere = listOf(placeIn(page, value)) === listOf(fieldAt(page, anchor));
  return isThere ? page : setField(clearFor(page, id, other), anchor, base, value);
}

interface MergedPages {
  data: Data;
  open: FieldConflict[];
}

/**
 * The changes made to `base` in `ours` and in `theirs`, in one page. `settle` answers the value for a field changed on
 * both sides, or null to leave it open; an open field holds ours.
 */
function mergePages(
  base: Data,
  ours: Data,
  theirs: Data,
  settle: (conflict: FieldConflict) => { value: Field } | null,
): MergedPages {
  const [baseFile, oursFile, theirsFile] = [pageFile(base), pageFile(ours), pageFile(theirs)];
  const { asked, back, ...pages } = alignPlaces(baseFile, oursFile, theirsFile);
  const merged = mergeContent({ kind: 'vxjson', ...pages });
  let doc = merged.value;
  const conflicts = merged.kind === 'merged' ? [] : merged.conflicts;
  for (const id of asked) {
    const anchor = formatPlaceAnchor(id);
    const [from, mine, other] = [baseFile, doc, theirsFile].map((file) => fieldAt(file, anchor));
    conflicts.push({ anchor, base: from, ours: mine, theirs: other });
  }
  const left: FieldConflict[] = [];
  for (const conflict of conflicts) {
    const settled = settle(conflict);
    const applied = settled && setAnswer(doc, conflict.anchor, baseFile, settled.value, theirsFile);
    if (applied === null) left.push(conflict);
    else doc = applied;
  }
  for (const id of back) doc = moveInto(doc, id, oursFile) ?? doc;
  const open = left.map(({ anchor, base: from, ours: mine, theirs: other }) => ({
    anchor: anchorIn(doc, anchor),
    base: from,
    ours: anchor.endsWith(']') ? fieldAt(doc, anchor) : mine,
    theirs: other,
  }));
  return { data: pageData(doc), open };
}

/** An older page `before` was made from, with the change from `before` to `after` in it: an undo step kept current. */
export function carryChange(before: Data, older: Data, after: Data): Data {
  return mergePages(before, older, after, () => null).data;
}

/** `before` with the changes from `before` to `after`, but for those that `ours` still holds and `theirs` lost. */
function withoutLost(before: Data, after: Data, ours: Data, theirs: Data): Data {
  const [from, to, mine, other] = [pageFile(before), pageFile(after), pageFile(ours), pageFile(theirs)];
  const [was, is, there] = [from, to, other].map((file) => blocksIn(file));
  let [file] = withNewSections(from, from, to);
  // Of the new sections, those that `theirs` lost stay out.
  for (const id of blocksIn(file).keys()) {
    if (!was.has(id) && !there.has(id)) file = dropBlock(file, id);
  }
  const moved = new Set([...was.keys()].filter((id) => is.has(id)).map(blockAnchor));
  for (const anchor of changedAnchors({ kind: 'vxjson', base: file, next: to })) {
    // A whole block that both have was moved, which the anchor of its place says.
    if (moved.has(tailOf(anchor))) continue;
    const value = fieldAt(to, anchor);
    const isIn = (page: JsonValue) => {
      const now = fieldAt(page, anchor);
      // Of a block's place only the list counts: the block before it there may be another one.
      return anchor.endsWith('#place') ? deepEqual(listOf(now), listOf(value)) : deepEqual(now, value);
    };
    if (isIn(other) || !isIn(mine)) file = setField(file, anchor, from, value) ?? file;
  }
  return pageData(file);
}

const takeTheirs = (conflict: FieldConflict) => ({ value: conflict.theirs });

/**
 * The editor's page (`shown`) is `base` with the user's changes. A newer version on disk (`theirs`) waits beside it
 * until the editor has shown it, and while a field in it needs a choice; `held` is both together, which is what a save
 * sends.
 */
export function createPutWriter(options: PutWriterOptions): PutWriter {
  const { write, read, prepare } = options;
  let base = options.initial;
  let theirs: PageOnDisk | null = null;
  let shown = options.initial.data;
  let held = shown;
  /** `shown` without the user's unsaved changes: a field still as here was filled in by the editor, not typed. */
  let filled = shown;
  /** Counts the user's changes; all are saved while `saved` has caught up. */
  let edits = 0;
  let saved = 0;
  let open: FieldConflict[] = [];
  /** `shown` with the choices in that the editor does not show yet: each is a change like one the user typed. */
  let mine = shown;
  /** Answers given since the editor was last shown the page; none is left once it is. */
  const answers = new Map<string, Answer>();
  /** The last save that landed and what it was made on, to put it back in when another program lost it. */
  let landed: { etag: string; base: PageOnDisk; filled: Data } | null = null;
  let savedOnce = false;
  /** The version on disk was not read yet since it may have changed. */
  let behind = false;
  let cycle: Promise<void> | null = null;
  let refusal: string | null = null;
  /** The last save was refused; nothing is sent until the next edit or flush. */
  let paused = false;
  let onHold = false;
  /** The server did not answer the last time. */
  let failing = false;
  /** Tries in a row that brought nothing, for the time to the next one. */
  let tries = 0;
  let expected = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let published: WriterState = { status: 'idle', pending: false, conflicts: open, refusal };
  const listeners = new Set<() => void>();

  const dirty = () => edits !== saved;
  const awaitsChange = () => expected > 0 && !disposed;
  const canSend = () => dirty() && open.length === 0 && !onHold && !disposed;

  function status(pending: boolean): SaveState {
    if (open.length > 0) return 'conflict';
    if (refusal !== null || (failing && pending)) return 'error';
    if (pending) return 'saving';
    return savedOnce ? 'saved' : 'idle';
  }

  function publish() {
    const pending = dirty() || expected > 0;
    const next: WriterState = { status: status(pending), pending, conflicts: open, refusal };
    const changed =
      next.status !== published.status ||
      next.pending !== published.pending ||
      next.conflicts !== published.conflicts ||
      next.refusal !== published.refusal;
    if (changed) published = next;
    // Told also when only the page to show changed: the editor asks `waiting()`.
    for (const listener of listeners) listener();
  }

  function arm(ms: number) {
    clearTimeout(timer);
    timer = undefined;
    if (disposed) return;
    timer = setTimeout(() => {
      timer = undefined;
      pump();
    }, ms);
  }

  function backOff() {
    const delay = Math.min(LONGEST_RETRY_MS, 500 * 2 ** tries);
    tries += 1;
    arm(delay);
  }

  function settle(conflict: FieldConflict): { value: Field } | null {
    const { anchor, ours, theirs: other } = conflict;
    const answer = answers.get(tailOf(anchor));
    if (answer && deepEqual(answer.ours, ours) && deepEqual(answer.theirs, other)) return answer;
    const before = fieldAt(pageFile(filled), anchor);
    // A block that is in it no more was moved or deleted, which is not a change to what is left.
    const left = blocksIn(ours);
    const isGone = (id: string) => !left.has(id);
    const same = before !== undefined && anchor.endsWith(']') ? prune(before, isGone) : before;
    return deepEqual(same, ours) ? { value: other } : null;
  }

  /** Brings `held` and the open choices up to date after either side changed. */
  function combine() {
    let clashes: FieldConflict[] = [];
    if (!theirs) held = mine;
    else if (!dirty()) held = theirs.data;
    else {
      ({ data: held, open: clashes } = mergePages(base.data, mine, theirs.data, settle));
    }
    // The same list while nothing in it changed, so the pickers do not render on every key.
    if (JSON.stringify(clashes) !== JSON.stringify(open)) open = clashes;
  }

  /** From here on the user's changes are changes to `data`, which took in something from elsewhere. */
  function moveBase(etag: string, data: Data) {
    if (landed) {
      // What the last save was made on takes that in as well, or putting the save back would take it out.
      const under = { etag: landed.base.etag, data: carryChange(base.data, landed.base.data, data) };
      landed = { etag: landed.etag, base: under, filled: carryChange(base.data, landed.filled, data) };
    }
    filled = dirty() ? prepare(mergePages(base.data, filled, data, takeTheirs).data) : mine;
    base = { etag, data };
  }

  /** The editor shows all of `version` now, but for the fields that wait for a choice. */
  function rebase(version: PageOnDisk) {
    const [from, own] = [pageFile(base.data), pageFile(shown)];
    let file = pageFile(version.data);
    const [here, there] = [blocksIn(own), blocksIn(file)];
    const shared: Shared = { has: (id) => here.has(id) && there.has(id), putBack: stayIn(from) };
    // Places last: the block that moves may be a field of its own.
    for (const places of [false, true]) {
      for (const { anchor } of open) {
        if (anchor.endsWith('#place') !== places) continue;
        const value = fieldAt(from, anchor);
        const id = parsePlaceAnchor(anchor);
        if (anchor.endsWith(']')) file = setBlock(file, anchor, value, from, shared) ?? file;
        else if (id === null) file = setField(file, anchor, from, value) ?? file;
        // The question about a block without an old place, or whose old list is gone, stays too.
        else file = (value && setAnswer(file, anchor, from, value, own)) ?? toNowhere(file, id);
      }
    }
    moveBase(version.etag, pageData(file));
    answers.clear();
    if (open.length === 0) theirs = null;
  }

  function start(work: Promise<void>) {
    cycle = work.then(() => {
      cycle = null;
      publish();
      // Typed since, a pause ends in a save of its own.
      if (timer === undefined) pump();
    });
  }

  function pump() {
    if (disposed || cycle) return;
    if (behind) {
      start(look(dirty()));
      return;
    }
    if (paused || !canSend()) return;
    clearTimeout(timer);
    timer = undefined;
    if (!theirs && saved !== -1 && samePage(shown, filled)) {
      // Undone before it was saved: nothing to send.
      saved = edits;
      refusal = null;
      publish();
      return;
    }
    start(send());
  }

  function noAnswer() {
    failing = true;
    backOff();
  }

  /** Reads the version on disk and takes it in. `own`: whether a save of this editor should be in it. */
  async function look(own: boolean): Promise<void> {
    let current: CurrentPage | null;
    try {
      current = await read(own ? landed?.etag : undefined);
    } catch {
      behind = true;
      noAnswer();
      return;
    }
    behind = false;
    failing = false;
    if (!current) {
      if (dirty()) refuse(options.goneMessage);
      return;
    }
    const { lostWrite, ...version } = current;
    if (lostWrite && landed) {
      // The file lost the last save. What it does not hold any more counts as unsaved again, against the version it was
      // made on, unless the user changed it since.
      const page = withoutLost(landed.base.data, base.data, mine, version.data);
      ({ base, filled } = landed);
      saved = -1;
      landed = null;
      moveBase(base.etag, page);
    } else if (version.etag === (theirs ?? base).etag) return;
    else if (!dirty()) landed = null;
    theirs = version;
    combine();
  }

  function refuse(message: string) {
    refusal = message;
    paused = true;
  }

  async function send(): Promise<void> {
    const from = theirs ?? base;
    const [sent, sentMine, sentEdits, sentBase] = [held, mine, edits, base];
    const answer = await write(sent, from.etag);
    if (answer.kind === 'failed') {
      // Sent again by itself now, so an earlier refusal is no longer why the page is not saved.
      refusal = null;
      noAnswer();
      return;
    }
    failing = false;
    if (answer.kind === 'refused') {
      refuse(answer.message);
      return;
    }
    if (answer.kind === 'stale') {
      await look(true);
      // Nothing newer to merge with, or changed again and again: not at once.
      if (tries > 0 || (theirs ?? base).etag === from.etag) backOff();
      else tries += 1;
      return;
    }
    refusal = null;
    tries = 0;
    saved = sentEdits;
    savedOnce = true;
    landed = { etag: answer.etag, base, filled };
    const alone = !answer.merged && (!answer.stored || answer.stored.etag === answer.etag);
    const now = { etag: answer.etag, data: alone && answer.stored ? answer.stored.data : sent };
    if (theirs) {
      // The editor still shows the page without the changes this save already holds. What it was shown, and what was
      // chosen, while the save ran counts as seen.
      base = { etag: base.etag, data: carryChange(sentBase.data, sentMine, base.data) };
      theirs = now;
      filled = base.data;
    } else {
      base = now;
      filled = sent;
    }
    combine();
    if (!alone) await look(true);
  }

  return {
    state: () => published,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    data: () => held,

    change(data, edited) {
      if (edited) {
        edits += 1;
        paused = false;
      }
      // The user's change goes before a choice in the same field, which they made before it.
      mine = mine === shown ? data : mergePages(shown, data, mine, () => null).data;
      shown = data;
      if (!dirty()) filled = mine;
      combine();
      if (edited && dirty() && open.length === 0) arm(PUT_WRITER_DEBOUNCE_MS);
      publish();
    },

    expectChange() {
      expected += 1;
      publish();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        expected -= 1;
        publish();
      };
    },

    waiting: () => theirs !== null && held !== shown,

    take() {
      if (!theirs || held === shown) return null;
      const next = prepare(held);
      const same = samePage(next, shown);
      shown = same ? shown : next;
      mine = shown;
      held = shown;
      rebase(theirs);
      return same ? null : next;
    },

    observe(etag) {
      if (disposed || etag === (theirs ?? base).etag) return;
      behind = true;
      pump();
    },

    resolve(anchor, choice) {
      const conflict = open.find((candidate) => candidate.anchor === anchor);
      if (!conflict || !theirs) return;
      const value = choice === 'mine' ? conflict.ours : choice === 'theirs' ? conflict.theirs : choice.value;
      const other = pageFile(theirs.data);
      const [was, had] = [pageFile(base.data), pageFile(mine)];
      const isBlock = anchor.endsWith(']');
      // These answers may put a block where the other version has it.
      const [from, own] = isBlock || anchor.endsWith('#place') ? withNewSections(was, had, other) : [was, had];
      const [inValue, here, there] = [value, own, other].map((file) => blocksIn(file));
      const has = (id: string) => here.has(id) && there.has(id);
      const putBack = (file: JsonValue, id: string) =>
        (inValue.has(id) ? moveInto(file, id, own) : null) ?? moveTo(file, id, other);
      const chosen = isBlock
        ? setBlock(own, anchor, value, other, { has, putBack })
        : setAnswer(own, anchor, from, value, other);
      // The other version has been seen: from here on it is what mine is a change to, or what I go on with. Only with
      // the choice in the page, though: without it, the user's own would count as changed after the other version. An
      // order also changes with the blocks moved in and out, so its answer is kept as such.
      let seen: JsonValue | null = null;
      if (chosen !== null && !anchor.endsWith('#order')) {
        seen = isBlock
          ? setBlock(from, anchor, conflict.theirs, other, { has, putBack: stayIn(from) })
          : setAnswer(from, anchor, from, conflict.theirs, other);
        // Chosen with the block around it, a block deleted elsewhere stays: that deletion was seen too.
        for (const id of isBlock ? inValue.keys() : []) {
          if (seen !== null && !there.has(id)) seen = dropBlock(seen, id);
        }
      }
      if (chosen !== null) {
        const before = blocksIn(was);
        const [under, over] = withoutUnused(seen ?? was, chosen, before, blocksIn(had));
        mine = pageData(over);
        // The new sections in it are new no more, so what was moved into them is left out now.
        if (seen !== null) moveBase(base.etag, pageData(withoutRescued(under, over, other, before)));
      }
      combine();
      const left = open.find((candidate) => tailOf(candidate.anchor) === tailOf(anchor));
      if (left) {
        answers.set(tailOf(anchor), { ...left, value });
        combine();
      }
      if (open.length === 0) arm(0);
      publish();
    },

    async flush() {
      paused = false;
      while (awaitsChange()) {
        // oxlint-disable-next-line no-await-in-loop -- waits for the fields' data, one change at a time.
        await new Promise<void>((resolve) => {
          const stop = this.subscribe(() => {
            if (expected > 0) return;
            stop();
            resolve();
          });
        });
      }
      while (canSend()) {
        failing = false;
        pump();
        // oxlint-disable-next-line no-await-in-loop -- one save at a time: each starts from the version the last one returned.
        await cycle;
        if (failing || paused) return false;
      }
      return !published.pending;
    },

    hold(on) {
      const released = onHold && !on;
      onHold = on;
      if (!released) return;
      paused = false;
      arm(PUT_WRITER_DEBOUNCE_MS);
    },

    dispose() {
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
