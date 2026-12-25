/**
 * Saves a visual page by itself while it is edited on local files: a pause after typing sends the page, one save at a
 * time, and a version saved elsewhere is merged with what is not sent yet. It knows neither React nor Puck's store.
 */
import type { FieldConflict, JsonValue } from '@conloca/content-api';
import { applyAnchorValue, changedAnchors, deepEqual, mergeContent, valueAtAnchor } from '@conloca/content-api/merge';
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
    const place = `${blockAnchor(id)}#place`;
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

/** The blocks in `value` by id, also those in slots. */
function blocksIn(value: Field, found = new Map<string, JsonValue>()): Map<string, JsonValue> {
  if (value === null || typeof value !== 'object') return found;
  if (!Array.isArray(value) && typeof value.type === 'string') {
    const { props } = value;
    const id = props !== null && typeof props === 'object' && !Array.isArray(props) ? props.id : undefined;
    if (typeof id === 'string') found.set(id, value);
  }
  for (const inner of Object.values(value)) blocksIn(inner, found);
  return found;
}

/** `page` with the blocks in the one `anchor` names that `other` has too, taken out of it to where `other` has them. */
function takeOut(page: JsonValue, anchor: string, other: JsonValue): JsonValue {
  const there = blocksIn(other);
  let file = page;
  for (const id of blocksIn(fieldAt(page, anchor)).keys()) {
    // Not the block itself, nor one that went with a block taken out before it.
    const block = blocksIn(fieldAt(file, anchor)).get(id);
    if (block === undefined || !there.has(id) || anchor.endsWith(blockAnchor(id))) continue;
    const list = listOf(fieldAt(other, `${blockAnchor(id)}#place`));
    const put = (into: string) => setField(file, into + blockAnchor(id), other, block);
    file = (typeof list === 'string' ? put(list) : null) ?? put('content') ?? file;
  }
  return file;
}

/**
 * `page` with what `other` still has taken out of the blocks that `other` deleted since `base`. The merge would take a
 * block for deleted as well that one side moved into a section the other side deleted.
 */
function outOfDeleted(page: JsonValue, other: JsonValue, base: JsonValue): JsonValue {
  const [there, before] = [blocksIn(other), blocksIn(base)];
  let file = page;
  for (const id of blocksIn(page).keys()) {
    if (!there.has(id) && before.has(id)) file = takeOut(file, `content${blockAnchor(id)}`, other);
  }
  return file;
}

/** An answer the two pages cannot hold, for just that question: it goes into the merged page. */
interface Answer extends FieldConflict {
  value: Field;
}

/** The list a block's place names. */
function listOf(place: Field): Field {
  return place !== null && typeof place === 'object' && 'list' in place ? place.list : undefined;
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
  const merged = mergeContent({
    kind: 'vxjson',
    base: baseFile,
    ours: outOfDeleted(oursFile, theirsFile, baseFile),
    theirs: outOfDeleted(theirsFile, oursFile, baseFile),
  });
  if (merged.kind === 'merged') return { data: pageData(merged.value), open: [] };
  let doc = merged.value;
  const open: FieldConflict[] = [];
  for (const conflict of merged.conflicts) {
    const settled = settle(conflict);
    if (!settled) {
      open.push(conflict);
      continue;
    }
    const applied = setField(doc, conflict.anchor, baseFile, settled.value);
    if (applied === null) open.push(conflict);
    else doc = applied;
  }
  return { data: pageData(doc), open };
}

/** An older page `before` was made from, with the change from `before` to `after` in it: an undo step kept current. */
export function carryChange(before: Data, older: Data, after: Data): Data {
  return mergePages(before, older, after, () => null).data;
}

/** `before` with the changes from `before` to `after`, but for those that `ours` still holds and `theirs` lost. */
function withoutLost(before: Data, after: Data, ours: Data, theirs: Data): Data {
  const [from, to, mine, other] = [pageFile(before), pageFile(after), pageFile(ours), pageFile(theirs)];
  let file = from;
  for (const anchor of changedAnchors({ kind: 'vxjson', base: from, next: to })) {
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
    const answer = answers.get(anchor);
    if (answer && deepEqual(answer.ours, ours) && deepEqual(answer.theirs, other)) return answer;
    return deepEqual(fieldAt(pageFile(filled), anchor), ours) ? { value: other } : null;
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
    const from = pageFile(base.data);
    // The other version was seen where a question was answered, and was not where one is open.
    const fields = new Map([...answers.values()].map(({ anchor, theirs: seen }) => [anchor, seen]));
    for (const { anchor } of open) fields.set(anchor, fieldAt(from, anchor));
    let file = pageFile(version.data);
    // Places last: the block that moves may be a field of its own.
    for (const places of [false, true]) {
      for (const [anchor, value] of fields) {
        if (anchor.endsWith('#place') !== places) continue;
        // A block whose old list is gone counts as put on the page by both sides, so its question stays too.
        file = setField(file, anchor, from, value) ?? setField(file, anchor, from, undefined) ?? file;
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
      const [from, other] = [pageFile(base.data), pageFile(theirs.data)];
      const chosen = setField(outOfDeleted(pageFile(mine), other, from), anchor, from, value);
      if (chosen !== null) mine = pageData(chosen);
      // The other version has been seen: from here on it is what mine is a change to, or what I go on with. Only with
      // the choice in the page, though: without it, the user's own would count as changed after the other version. An
      // order also changes with the blocks moved in and out, so its answer is kept as such.
      if (chosen !== null && !anchor.endsWith('#order')) {
        const under = anchor.endsWith(']') ? takeOut(from, anchor, other) : from;
        const seen = setField(under, anchor, from, conflict.theirs);
        if (seen !== null) moveBase(base.etag, pageData(seen));
      }
      combine();
      const left = open.find((candidate) => candidate.anchor === anchor);
      if (left) {
        answers.set(anchor, { ...left, value });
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
