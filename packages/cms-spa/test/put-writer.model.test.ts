/**
 * Random runs of the page writer against a server that merges like the real one, with an editor that shows changes
 * late. Both sides type, move, add, delete and regroup blocks, and the questions are answered in any order. A plain record of
 * what the user typed and chose is kept beside it: every field must end as that record says, and nothing may be gone
 * that nobody deleted. A failing run names its seed: `PUT_WRITER_SEED=<seed> bun test …` replays it.
 */
import { afterEach, beforeEach, expect, it, jest } from 'bun:test';
import type { FieldConflict, JsonValue } from '@conloca/content-api';
import { changedAnchors, deepEqual, mergeContent, valueAtAnchor } from '@conloca/content-api/merge';
import type { Data } from '@puckeditor/core';
import {
  type CurrentPage,
  createPutWriter,
  type PutWriter,
  type WriteAnswer,
} from '../src/components/editor/put-writer.js';

const RUNS = 1_000;
const STEPS = 45;

/** A block of the test page; a section has a slot. */
interface Block {
  type: string;
  props: { id: string; title: string; items?: Block[] };
}
/** Where a block sits: the list's anchor and the place in it. */
interface Spot {
  block: Block;
  list: string;
}

const heading = (id: string, title: string): Block => ({ type: 'Hero', props: { id, title } });
const section = (id: string, title: string, items: Block[]): Block => ({
  type: 'Section',
  props: { id, title, items },
});
const pageOf = (content: Block[]): Data => ({ root: { props: {} }, content });
// SAFETY: every page here is made of these blocks, and the merge keeps their shape.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
const blocksOf = (data: Data) => data.content as Block[];
const fileOf = (data: Data): JsonValue => JSON.parse(JSON.stringify({ type: 'puck', content: { puckData: data } }));

const withInner = (block: Block): Block[] => [block, ...(block.props.items ?? []).flatMap(withInner)];
/** Every block of the page by id, and the list it is in. */
function spots(data: Data): Map<string, Spot> {
  const found = new Map<string, Spot>();
  const visit = (blocks: Block[], list: string) => {
    for (const block of blocks) {
      const { id, items } = block.props;
      if (found.has(id)) throw new Error(`block ${id} is on the page twice`);
      found.set(id, { block, list });
      if (items) visit(items, id);
    }
  };
  visit(blocksOf(data), 'page');
  return found;
}

/** Where each block is, in page order. */
const layout = (page: Map<string, Spot>) => [...page].map(([id, { list }]) => `${id}@${list}`).join();

/** A copy of the page changed by `edit`, which gets the list of a section or of the page. */
function edited(data: Data, edit: (list: (id: string) => Block[], find: (id: string) => Block | undefined) => void) {
  const content = structuredClone(blocksOf(data));
  const all = () => content.flatMap(withInner);
  const find = (id: string) => all().find((block) => block.props.id === id);
  edit((id) => (id === 'page' ? content : (find(id)?.props.items ?? [])), find);
  return pageOf(content);
}
const retitled = (data: Data, id: string, title: string) =>
  edited(data, (_list, find) => {
    const block = find(id);
    if (block) block.props.title = title;
  });
const without = (data: Data, id: string) =>
  edited(data, (list) => {
    const from = list(spots(data).get(id)?.list ?? 'page');
    from.splice(
      from.findIndex((block) => block.props.id === id),
      1,
    );
  });
const inserted = (data: Data, block: Block, into: string, at: number) =>
  edited(data, (list) => void list(into).splice(at, 0, block));

/** mulberry32: a small seeded generator, so a failing run replays exactly. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

async function tick(ms: number) {
  // oxlint-disable-next-line no-await-in-loop -- each await lets one more link of the writer's promise chains run.
  for (let i = 0; i < 30; i++) await Promise.resolve();
  jest.advanceTimersByTime(ms);
  // oxlint-disable-next-line no-await-in-loop -- as above.
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

/** One file as the dev server keeps it: merges a stale save it knows the base of, and knows its own last save. */
class FakeServer {
  private readonly versions = new Map<string, Data>();
  head = 'v0';
  /** The version the writer has seen. */
  lastRead: Data;
  private count = 0;
  /** The last save, by the names its writer may hold, and what it changed. */
  private own: { names: string[]; base: JsonValue; values: [anchor: string, value: JsonValue | undefined][] } | null =
    null;
  stopped = false;
  refusing = false;
  /** Stops right after the next save landed, before its answer. */
  dropNextAnswer = false;
  /** While set, a save waits here: half of them before the file is written, half after. */
  slow: { until: Promise<void>; go: () => void; after: boolean } | null = null;
  private inFlight = 0;

  constructor(
    initial: Data,
    private readonly wrote: (before: Data, now: Data, sent: Data, answered: boolean) => void,
  ) {
    this.versions.set(this.head, initial);
    this.lastRead = initial;
  }

  page(): Data {
    const page = this.versions.get(this.head);
    if (!page) throw new Error('no head');
    return page;
  }

  private store(page: Data): string {
    this.count += 1;
    const etag = `v${this.count}`;
    this.versions.set(etag, page);
    return etag;
  }

  writeElsewhere(page: Data) {
    this.head = this.store(page);
  }

  hold(after: boolean) {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.slow = { until: promise, go: resolve, after };
  }

  release() {
    this.slow?.go();
    this.slow = null;
  }

  /** Forgets every older version, as after a restart. */
  restart() {
    for (const etag of this.versions.keys()) if (etag !== this.head) this.versions.delete(etag);
    this.own = null;
  }

  private lost(etag: string): boolean {
    const { own } = this;
    if (!own?.names.includes(etag)) return false;
    const doc = fileOf(this.page());
    return own.values.some(([anchor, value]) => {
      const now = valueAtAnchor({ kind: 'vxjson', doc, anchor, base: own.base });
      return !deepEqual(now.found ? now.value : undefined, value);
    });
  }

  async read(ownWrite: string | undefined): Promise<CurrentPage> {
    await Promise.resolve();
    if (this.stopped) throw new TypeError('fetch failed');
    const lostWrite = ownWrite !== undefined && this.lost(ownWrite);
    if (lostWrite) this.own = null;
    this.lastRead = this.page();
    return { etag: this.head, data: structuredClone(this.page()), lostWrite };
  }

  async write(data: Data, etag: string): Promise<WriteAnswer> {
    this.inFlight += 1;
    if (this.inFlight > 1) throw new Error('two saves at a time');
    const { slow } = this;
    await (slow?.after ? undefined : slow?.until);
    const answer = this.answer(structuredClone(data), etag);
    await (slow?.after ? slow.until : undefined);
    this.inFlight -= 1;
    return answer;
  }

  private answer(sent: Data, etag: string): WriteAnswer {
    if (this.stopped) return { kind: 'failed' };
    if (this.refusing) return { kind: 'refused', message: 'refused' };
    const base = this.versions.get(etag);
    if (!base || this.lost(etag)) return { kind: 'stale' };
    const before = this.page();
    const merged = etag !== this.head;
    let next = sent;
    if (merged) {
      const sides = { base: fileOf(base), ours: fileOf(sent), theirs: fileOf(before) };
      const result = mergeContent({ kind: 'vxjson', ...sides });
      if (result.kind === 'conflict') return { kind: 'stale' };
      // SAFETY: a merge of page files answers a page file.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
      next = (result.value as { content: { puckData: Data } }).content.puckData;
    }
    this.wrote(before, next, sent, !this.dropNextAnswer);
    this.head = this.store(next);
    this.lastRead = next;
    const answered = merged ? this.store(sent) : this.head;
    const [was, now] = [fileOf(before), fileOf(next)];
    this.own = {
      names: [this.head, answered],
      base: was,
      values: changedAnchors({ kind: 'vxjson', base: was, next: now }).map((anchor) => {
        const value = valueAtAnchor({ kind: 'vxjson', doc: now, anchor, base: was });
        return [anchor, value.found ? value.value : undefined];
      }),
    };
    if (this.dropNextAnswer) {
      this.dropNextAnswer = false;
      return { kind: 'failed' };
    }
    return { kind: 'landed', etag: answered, merged };
  }
}

/**
 * What a title, or the list a block is in, must end as: the `text` the user gave it; or, where they took the other
 * version, one of those given to it there since.
 */
type Claim = { text: string } | { oneOf: Set<string> };
type Part = 'title' | 'list';

/** The record of what the user typed, chose and saw, which the writer is held against. */
class Model {
  /** By block and part, as `a.title`. */
  private readonly claims = new Map<string, Claim>();
  /** What the user's changes are changes to; giving just that again leaves no change. */
  private readonly known = new Map<string, Set<string>>();
  /** The same before the last save: what that save changed is a change to this again where the file lost it. */
  private readonly older = new Map<string, Set<string>>();
  /** What a save changed whose answer was lost: until the next one, undoing it looks like no change. */
  private readonly unanswered = new Map<string, string>();
  /** The blocks of a list in the order last chosen, while nothing was moved, added or deleted since. */
  order: { list: string; ids: string[] } | null = null;
  /** Every block the user has seen; `deleted` holds those somebody deleted, or dropped by a choice. */
  private readonly blocks = new Set<string>();
  private readonly deleted = new Set<string>();
  /** Every block that was in the file once: a section that was not is new there. */
  private readonly stored = new Set<string>();
  /** The new section another program moved a block into, by that block: a deletion here does not reach it there. */
  private readonly rescued = new Map<string, string>();
  /** The texts the user typed or chose for a title, and those they were shown or asked about. */
  private readonly typed = new Map<string, Set<string>>();
  private readonly seen = new Map<string, Set<string>>();

  constructor(start: Data) {
    this.shown(start);
    this.stores(start);
  }

  private stores(page: Data) {
    for (const id of spots(page).keys()) this.stored.add(id);
  }

  /** Whether the user moved a block into a section of theirs that is not in the file yet: nothing elsewhere drops it. */
  private isRescue(part: string | undefined, claim: Claim) {
    return part === 'list' && 'text' in claim && claim.text !== 'page' && !this.stored.has(claim.text);
  }

  private note(record: Map<string, Set<string>>, key: string, text: string) {
    record.set(key, (record.get(key) ?? new Set()).add(text));
  }

  texts(id: string) {
    return [...(this.typed.get(id) ?? []), ...(this.seen.get(id) ?? [])];
  }

  shown(page: Data, read = page, open: readonly FieldConflict[] = []) {
    const [found, isAsked] = [spots(page), askedAbout(open)];
    // A block that was only moved may be gone; one that was typed in may not, which check() says.
    for (const id of this.blocks) {
      const claim = this.claims.get(`${id}.list`);
      if (claim && !found.has(id) && !this.isRescue('list', claim)) this.claims.delete(`${id}.list`);
    }
    for (const [id, spot] of found) {
      this.blocks.add(id);
      this.note(this.seen, id, spot.block.props.title);
      for (const part of PARTS) {
        const claim = this.claims.get(`${id}.${part}`);
        if ((claim && 'text' in claim) || isAsked(id, part)) continue;
        this.known.set(`${id}.${part}`, new Set([partOf(spot, part)]));
        const other = spots(read).get(id);
        if (other) this.note(this.known, `${id}.${part}`, partOf(other, part));
      }
    }
  }

  private gives(id: string, part: Part, text: string) {
    const key = `${id}.${part}`;
    // Nothing can stay in a section that is deleted elsewhere.
    const isOpen = part === 'title' || !this.deleted.has(text);
    if (!isOpen || this.unanswered.has(key) || this.known.get(key)?.has(text)) this.claims.delete(key);
    else this.claims.set(key, { text });
  }

  /** The user takes the other version of a part, or what became of it since they were asked. */
  private takes(id: string, part: Part, text: string, other: Data) {
    const now = spots(other).get(id);
    const both = [text, ...(now ? [partOf(now, part)] : [])];
    this.known.set(`${id}.${part}`, new Set(both));
    this.claims.set(`${id}.${part}`, { oneOf: new Set(both) });
  }

  types(id: string, title: string) {
    this.note(this.typed, id, title);
    this.note(this.seen, id, title);
    this.gives(id, 'title', title);
  }

  moves(id: string, list: string) {
    // Deleting a block elsewhere goes before moving it here.
    if (this.deleted.has(id)) this.claims.delete(`${id}.list`);
    else this.gives(id, 'list', list);
    this.order = null;
  }

  adds(id: string, title: string, list: string) {
    this.blocks.add(id);
    this.types(id, title);
    this.moves(id, list);
  }

  private drops(id: string) {
    this.deleted.add(id);
    this.order = null;
    for (const part of PARTS) this.claims.delete(`${id}.${part}`);
    this.closes(id);
  }

  /** The list of a deleted section can hold nothing. */
  private closes(id: string) {
    for (const [key, claim] of this.claims) {
      if (key.endsWith('.list') && ('text' in claim ? claim.text === id : claim.oneOf.has(id))) this.claims.delete(key);
    }
  }

  /** Deletes a block with those in it but `kept`, also those the user chose to have there but does not see yet. */
  deletes(block: Block, saved: Block | undefined, kept: Block | null) {
    const stay = new Set((kept ? withInner(kept) : []).map(({ props }) => props.id));
    for (const { props } of [block, ...(saved ? [saved] : [])].flatMap(withInner)) {
      if (this.blocks.has(props.id) && !stay.has(props.id)) this.drops(props.id);
    }
  }

  /** The page changes elsewhere: what the user had saved there gives way, what was not saved yet does not. */
  elsewhere(before: Data, now: Data) {
    const [was, is] = [spots(before), spots(now)];
    for (const [id, spot] of is) {
      if (was.has(id)) continue;
      // A block that is back is given its text and its list anew.
      for (const part of PARTS) {
        const claim = this.claims.get(`${id}.${part}`);
        this.note(this.known, `${id}.${part}`, partOf(spot, part));
        if (claim && 'oneOf' in claim) claim.oneOf.add(partOf(spot, part));
      }
    }
    for (const [id, old] of was) {
      const next = is.get(id);
      if (next && next.list !== old.list) {
        if (next.list === 'page' || was.has(next.list)) this.rescued.delete(id);
        else this.rescued.set(id, next.list);
      }
      for (const part of PARTS) {
        const claim = this.claims.get(`${id}.${part}`);
        const [from, to] = [partOf(old, part), next && partOf(next, part)];
        if (from === to) continue;
        for (const text of this.older.get(`${id}.${part}`) ?? []) this.note(this.known, `${id}.${part}`, text);
        // Both sides giving a part the same is no change of the user's either.
        if (to !== undefined) this.note(this.known, `${id}.${part}`, to);
        if (!claim || (to === undefined && this.isRescue(part, claim))) continue;
        // Deleting a block goes before moving it, unless into a new section, and not before typing in it.
        if (to === undefined && (part === 'list' || 'oneOf' in claim)) this.claims.delete(`${id}.${part}`);
        else if ('oneOf' in claim && to !== undefined) claim.oneOf.add(to);
        else if ('text' in claim && claim.text === from) this.claims.delete(`${id}.${part}`);
      }
      if (!next) {
        this.deleted.add(id);
        this.closes(id);
      }
    }
    if (layout(was) !== layout(is)) this.order = null;
    this.stores(now);
  }

  /** A save of the editor changed the file: only as the user typed or chose, over what they saw. */
  saved(before: Data, now: Data, sent: Data, answered: boolean) {
    const [was, is] = [spots(before), spots(now)];
    for (const id of was.keys()) {
      if (is.has(id)) continue;
      if (!this.deleted.has(id)) throw new Error(`the save drops ${id}, which nobody deleted`);
      const into = this.rescued.get(id);
      if (into && !this.blocks.has(into) && !this.deleted.has(into)) {
        throw new Error(`the save drops ${id}, moved elsewhere into ${into}, which the user has not seen`);
      }
    }
    this.stores(now);
    if (answered) {
      for (const [key, text] of this.unanswered) this.note(this.known, key, text);
      this.unanswered.clear();
    }
    // Giving a saved part what it has already is no change, whichever side it is from.
    for (const [id, spot] of spots(sent)) {
      for (const part of PARTS) this.note(this.known, `${id}.${part}`, partOf(spot, part));
    }
    for (const [id, next] of is) {
      const old = was.get(id);
      const [from, to] = [old?.block.props.title, next.block.props.title];
      if (old && from !== undefined && from !== to && !(this.typed.get(id)?.has(to) && this.seen.get(id)?.has(from))) {
        throw new Error(`the save puts ${to} over ${from} in ${id}, which the user did not choose over it`);
      }
      for (const part of PARTS) {
        const text = partOf(next, part);
        if (old && partOf(old, part) === text) continue;
        this.older.set(`${id}.${part}`, this.known.get(`${id}.${part}`) ?? new Set());
        if (answered) this.known.set(`${id}.${part}`, new Set([text]));
        else this.unanswered.set(`${id}.${part}`, text);
      }
    }
  }

  /** The user answers a question about the page `mine` in the editor and the version `other` read last. */
  chooses(question: FieldConflict, choice: 'mine' | 'theirs' | { value: string }, mine: Data, other: Data, now: Data) {
    const { anchor, ours, theirs } = question;
    const { id, part } = named(anchor);
    if (part === 'title') {
      const text = choice === 'mine' ? ours : choice === 'theirs' ? theirs : choice.value;
      if (typeof text !== 'string' || typeof theirs !== 'string') throw new Error(`${anchor} has lost its text`);
      this.note(this.seen, id, theirs);
      this.note(this.typed, id, text);
      this.note(this.seen, id, text);
      this.takes(id, 'title', theirs, now);
      if (text !== theirs) this.gives(id, 'title', text);
    } else if (part === 'list') {
      this.takes(id, 'list', listIn(theirs), now);
      if (choice === 'mine') this.gives(id, 'list', listIn(ours));
    } else if (part === 'order') {
      // Asked about a version that has changed since, the answer may not be the last word.
      const list = id === 'page' ? blocksOf(now) : spots(now).get(id)?.block.props.items;
      const asked = idsIn(theirs);
      if (list?.map(({ props }) => props.id).join() === asked.join()) {
        this.order = { list: id, ids: choice === 'mine' ? idsIn(ours) : asked };
      }
    } else {
      for (const { props } of blocksOfSide(theirs)) this.note(this.seen, props.id, props.title);
      const kept = blocksOfSide(choice === 'mine' ? ours : theirs);
      for (const { props } of blocksOfSide(choice === 'mine' ? theirs : ours)) {
        if (kept.some((block) => block.props.id === props.id)) continue;
        // A block only moved into the dropped one is still where the chosen side has it.
        if (props.id !== id && spots(choice === 'mine' ? mine : other).has(props.id))
          this.claims.delete(`${props.id}.list`);
        else this.drops(props.id);
      }
      // Taking a section takes what was moved into it.
      const taken = choice === 'theirs' ? spots(other).get(id)?.block : undefined;
      for (const { props } of taken ? withInner(taken) : []) this.claims.delete(`${props.id}.list`);
      for (const { props } of kept) {
        // Asked about a version that has changed since, it may be gone there.
        if (choice === 'mine' || spots(now).has(props.id)) {
          this.blocks.add(props.id);
          this.deleted.delete(props.id);
        }
        if (choice === 'mine' && !spots(other).has(props.id)) this.known.delete(`${props.id}.title`);
        this.note(this.typed, props.id, props.title);
        if (choice === 'theirs') this.takes(props.id, 'title', props.title, now);
      }
      this.order = null;
    }
  }

  /** Throws unless `page` holds everything as the user typed or chose it, but for what `open` still asks about. */
  check(page: Data, open: readonly FieldConflict[]) {
    const [found, isAsked] = [spots(page), askedAbout(open)];
    const wrong: string[] = [];
    for (const id of this.blocks) {
      if (!found.has(id) && !this.deleted.has(id) && !isAsked(id, 'block'))
        wrong.push(`${id} is gone, and nobody deleted it`);
    }
    for (const [key, claim] of this.claims) {
      const [id = '', part] = key.split('.');
      const spot = found.get(id);
      const now = spot && partOf(spot, part === 'list' ? 'list' : 'title');
      if (isAsked(id, part === 'list' ? 'list' : 'title')) continue;
      // A block deleted elsewhere while it was only moved here is gone, but not from a new section; nor is one typed in.
      if (now === undefined && !this.isRescue(part, claim) && (part === 'list' || 'oneOf' in claim)) continue;
      if ('text' in claim ? now !== claim.text : now !== undefined && !claim.oneOf.has(now)) {
        wrong.push(`${key} is ${now}, not ${'text' in claim ? claim.text : [...claim.oneOf].join(' or ')}`);
      }
    }
    const { order } = this;
    if (order && !isAsked(order.list, 'order')) {
      const inList = (id: string) => found.get(id)?.list === order.list;
      const now = [...found.keys()].filter((id) => inList(id) && order.ids.includes(id));
      const chosen = order.ids.filter(inList);
      if (now.join() !== chosen.join()) wrong.push(`the order is ${now.join()}, not ${chosen.join()}`);
    }
    if (wrong.length > 0) throw new Error(wrong.join('; '));
  }
}

const PARTS: Part[] = ['title', 'list'];
const partOf = ({ block, list }: Spot, part: Part) => (part === 'title' ? block.props.title : list);

interface Named {
  id: string;
  part: Part | 'order' | 'block';
}

/** The block and the part of it an anchor names. */
function named(anchor: string): Named {
  const id = /.*\[id=(\w+)\]/.exec(anchor)?.[1] ?? 'page';
  if (anchor.endsWith('.props.title')) return { id, part: 'title' };
  if (anchor.endsWith('#place')) return { id, part: 'list' };
  if (anchor.endsWith('#order')) return { id, part: 'order' };
  if (anchor.endsWith(']')) return { id, part: 'block' };
  throw new Error(`a question about ${anchor}`);
}
/** Whether one of the questions is about a part of a block, or about a block it is in. */
function askedAbout(open: readonly FieldConflict[]) {
  const asked = open.map(({ anchor, ours, theirs }) => {
    const { id, part } = named(anchor);
    return { part, ids: [id, ...[ours, theirs].flatMap(blocksOfSide).map(({ props }) => props.id)] };
  });
  return (id: string, part: Named['part']) =>
    asked.some((question) => question.ids.includes(id) && (question.part === part || question.part === 'block'));
}

const isSame = (a: FieldConflict, b: FieldConflict) =>
  a.anchor === b.anchor && deepEqual(a.ours, b.ours) && deepEqual(a.theirs, b.theirs);

type Side = FieldConflict['ours'];

/** The block a question is about as one side has it, then those in it; none where that side deleted it. */
function blocksOfSide(side: Side): Block[] {
  if (side === null || typeof side !== 'object' || Array.isArray(side)) return [];
  const { type, props } = side;
  if (typeof type !== 'string' || props === null || typeof props !== 'object' || Array.isArray(props)) return [];
  const { id, title, items } = props;
  if (typeof id !== 'string' || typeof title !== 'string') return [];
  return [{ type, props: { id, title } }, ...(Array.isArray(items) ? items.flatMap(blocksOfSide) : [])];
}

const idsIn = (side: Side) => (Array.isArray(side) ? side.filter((id) => typeof id === 'string') : []);

function listIn(side: Side): string {
  const list = side !== null && typeof side === 'object' && 'list' in side ? side.list : undefined;
  if (typeof list !== 'string') throw new Error('a place without a list');
  return list === 'content' ? 'page' : named(list.slice(0, list.lastIndexOf(']') + 1)).id;
}

async function run(seed: number) {
  const rand = random(seed);
  const int = (n: number) => Math.floor(rand() * n);
  const one = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error('nothing to choose from');
    return item;
  };
  const log: string[] = [];
  let counter = 0;
  const fresh = (prefix: string) => `${prefix}${++counter}`;
  const start = pageOf([
    section('s', 'v0', []),
    heading('a', 'v0'),
    heading('b', 'v0'),
    section('t', 'v0', [heading('c', 'v0')]),
  ]);
  /** The blocks both sides work on most, so that they clash; and how often the editor shows a change at once. */
  const busy = [one(['a', 'b', 's']), one(['a', 'b', 'c'])] as const;
  const promptly = one([0, 0.6, 0.95]);
  const model = new Model(start);
  const server = new FakeServer(start, (...write) => model.saved(...write));
  let editor = start;
  /** The questions answered since anything else happened: the same one must not come back. */
  let answered: FieldConflict[] = [];
  /** The titles that were asked about: both sides change these again. */
  const settled: string[] = [];
  const failed: unknown[] = [];
  const writer: PutWriter = createPutWriter({
    initial: { etag: server.head, data: editor },
    prepare: (data) => data,
    goneMessage: 'gone',
    async write(data, etag) {
      try {
        return await server.write(data, etag);
      } catch (error) {
        failed.push(error);
        return { kind: 'failed' };
      }
    },
    read: (ownWrite) => server.read(ownWrite),
  });

  const show = () => {
    const asked = () => writer.state().conflicts.map(({ anchor }) => named(anchor));
    const before = asked();
    const next = writer.take();
    if (!next) return;
    editor = next;
    writer.change(next, false);
    // Only texts: with a section shown that the user did not have, where the blocks in it go is another question.
    const gone = before.find(({ id, part }) => part === 'title' && !asked().some((left) => left.id === id));
    if (gone) throw new Error(`showing the page drops the question about ${gone.part} of ${gone.id}`);
    model.shown(next, server.lastRead, writer.state().conflicts);
  };
  const pick = (which?: string) => {
    const conflicts = writer.state().conflicts.filter(({ anchor }) => !which || named(anchor).id === which);
    if (conflicts.length === 0) return;
    const open = one(conflicts);
    const { id, part } = named(open.anchor);
    if (part === 'title') settled.push(id);
    const choice = one([
      'mine',
      'theirs',
      part === 'title' ? { value: one([fresh('w'), fresh('w'), ...model.texts(id)]) } : 'theirs',
    ] as const);
    model.chooses(open, choice, editor, server.lastRead, server.page());
    writer.resolve(open.anchor, typeof choice === 'string' ? choice : { kind: 'value', value: choice.value });
    log.push(
      `answer ${typeof choice === 'string' ? choice : choice.value} on ${open.anchor}, not ${JSON.stringify(open.theirs)}`,
    );
    // An answer about a block changes what a question about the one around it is about, and the reverse.
    const around = part === 'block' ? [spots(server.lastRead).get(id), spots(editor).get(id)] : [];
    const inside = new Set(around.flatMap((spot) => (spot ? withInner(spot.block) : [])).map(({ props }) => props.id));
    answered = answered.filter(({ anchor }) => !inside.has(named(anchor).id));
    answered = [...answered.filter((earlier) => !askedAbout([earlier])(id, 'block')), open];
    const back = writer.state().conflicts.find((again) => again.anchor === open.anchor);
    if (back) throw new Error(`${open.anchor} is asked about again at once`);
  };

  /** A change either side may make to a page: any, or `what` to block `which`. */
  const changed = (
    page: Data,
    mine: boolean,
    what = one(['type', 'type', 'type', 'type', 'move', 'move', 'order', 'add', 'delete', 'regroup']),
    which?: string,
  ): Data => {
    const found = spots(page);
    const ids = [...found.keys()];
    const lists = ['page', ...ids.filter((id) => found.get(id)?.block.props.items)];
    const headings = ids.filter((id) => !found.get(id)?.block.props.items);
    if (ids.length === 0) return page;
    const both = busy.filter((id) => found.has(id) && what !== 'delete');
    const id =
      which ?? one(both.length > 0 && rand() < 0.7 ? both : what === 'move' && headings.length > 0 ? headings : ids);
    const spot = found.get(id);
    if (!spot) return page;
    const { block, list } = spot;
    if (what === 'type') {
      const text =
        rand() < (mine && settled.includes(id) ? 0.6 : 0.3)
          ? one(model.texts(id).concat('v0'))
          : fresh(mine ? 'm' : 'F');
      if (text === block.props.title) return page;
      if (mine) model.types(id, text);
      log.push(`${mine ? 'type' : 'elsewhere'} ${id}=${text}`);
      return retitled(page, id, text);
    }
    if (what === 'add') {
      const name = fresh(mine ? 'n' : 'x');
      const added = rand() < 0.5 ? heading(name, 'new') : section(name, 'new', []);
      const into = one(lists);
      if (mine) model.adds(added.props.id, 'new', into);
      log.push(`${mine ? 'add' : 'elsewhere adds'} ${added.props.id} in ${into}`);
      return inserted(page, added, into, int(3));
    }
    if (what === 'delete') {
      if (ids.length < 5) return page;
      if (mine) model.deletes(block, spots(writer.data()).get(id)?.block, null);
      log.push(`${mine ? 'delete' : 'elsewhere deletes'} ${id}`);
      return without(page, id);
    }
    if (what === 'regroup') {
      // In one step: a new section, a block from an old one into it, and the old one deleted.
      const full = ids.flatMap((old) => found.get(old)?.block ?? []).filter(({ props }) => props.items?.length);
      if (full.length === 0) return page;
      const old = one(full);
      const kept = one(old.props.items ?? []);
      const added = section(fresh(mine ? 'n' : 'x'), 'new', [kept]);
      if (mine) {
        model.adds(added.props.id, 'new', 'page');
        model.moves(kept.props.id, added.props.id);
        model.deletes(old, spots(writer.data()).get(old.props.id)?.block, kept);
      }
      log.push(`${mine ? 'regroup' : 'elsewhere regroups'} ${kept.props.id} from ${old.props.id} to ${added.props.id}`);
      return inserted(without(page, old.props.id), added, 'page', int(3));
    }
    const own = new Set(withInner(block).map(({ props }) => props.id));
    const into = what === 'order' ? list : one(lists.filter((to) => !own.has(to)));
    if (mine && into !== list) model.moves(id, into);
    if (mine) model.order = null;
    const at = int(4);
    log.push(`${mine ? 'move' : 'elsewhere moves'} ${id} to ${into}@${at}`);
    return inserted(without(page, id), block, into, at);
  };
  const edit = (what?: string, which?: string) => {
    const next = changed(editor, true, what, which);
    if (next === editor) return;
    editor = next;
    answered = [];
    writer.change(editor, true);
  };
  const elsewhere = (which?: readonly string[]) => {
    const before = server.page();
    let now = before;
    if (which) for (const id of which) now = changed(now, false, 'type', id);
    else if (rand() < 0.05) {
      now = start;
      log.push('elsewhere puts the first version back');
    } else for (let i = int(3); i >= 0; i--) now = changed(now, false);
    model.elsewhere(before, now);
    answered = [];
    server.writeElsewhere(now);
    if (rand() < 0.8) writer.observe(server.head);
  };

  const steps: (() => void | Promise<void>)[] = [
    ...Array.from({ length: 6 }, () => () => edit()),
    ...Array.from({ length: 3 }, () => () => elsewhere()),
    ...Array.from({ length: 2 }, () => () => {
      if (settled.length > 0) elsewhere([one(settled)]);
    }),
    () => {
      if (settled.length > 0) edit('type', one(settled));
    },
    ...Array.from({ length: 6 }, () => () => pick()),
    ...Array.from({ length: 4 }, () => () => {
      log.push('show');
      show();
    }),
    () => {
      log.push('observe');
      writer.observe(server.head);
    },
    () => {
      server.stopped = !server.stopped;
      if (server.stopped && rand() < 0.5) server.restart();
      log.push(server.stopped ? 'server stops' : 'server returns');
    },
    () => {
      server.refusing = !server.refusing;
      log.push(`refusing ${server.refusing}`);
    },
    () => {
      server.dropNextAnswer = true;
      log.push('next answer is lost');
    },
    ...Array.from({ length: 2 }, () => () => {
      if (server.slow) server.release();
      else server.hold(rand() < 0.5);
      log.push(server.slow ? `saves wait ${server.slow.after ? 'after' : 'before'} the write` : 'saves go on');
    }),
    ...Array.from({ length: 2 }, () => () => {
      log.push('flush');
      void writer.flush();
    }),
    ...[0, 500, 1_000, 5_000].map((ms) => async () => {
      log.push(`advance ${ms}`);
      await tick(ms);
    }),
  ];

  const check = () => {
    if (failed.length > 0) throw failed[0];
    const { conflicts, pending } = writer.state();
    const again = conflicts.find((open) => answered.some((earlier) => isSame(earlier, open)));
    if (again) throw new Error(`${again.anchor} is asked about again`);
    model.check(writer.data(), conflicts);
    if (!pending && !writer.waiting()) model.check(server.page(), conflicts);
  };

  try {
    // Every other run starts with both sides in the same two blocks, of which some were also moved here. The question
    // about the first is answered, and both sides go on in it, while the other stays open.
    if (rand() < 0.5) {
      for (const id of busy) {
        edit('type', id);
        if (rand() < 0.6) edit('move', id);
      }
      elsewhere(busy);
      const [first] = busy;
      const next = [() => elsewhere([first]), () => edit('type', first), () => pick(first), () => pick(first), show];
      for (let i = int(16); i > 0; i--) {
        one(next)();
        // oxlint-disable-next-line no-await-in-loop -- the steps of a run follow one another.
        await tick(0);
        check();
        if (rand() < promptly) show();
      }
    }
    for (let i = 0; i < STEPS; i++) {
      // oxlint-disable-next-line no-await-in-loop -- the steps of a run follow one another.
      await one(steps)();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await tick(0);
      check();
      if (rand() < promptly) show();
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await tick(0);
      check();
    }
    log.push('heal');
    server.release();
    Object.assign(server, { stopped: false, refusing: false, dropNextAnswer: false });
    writer.observe(server.head);
    for (let round = 0; round < 20 && (round < 2 || writer.state().pending || writer.waiting()); round++) {
      // oxlint-disable-next-line no-await-in-loop -- each round needs the last one's answers.
      await tick(5_000);
      while (writer.state().conflicts.length > 0) {
        pick();
        if (rand() < 0.5) show();
        check();
      }
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await writer.flush();
      show();
      check();
    }
    expect(writer.state()).toMatchObject({ pending: false, conflicts: [] });
    expect(editor).toEqual(server.page());
    // Nothing but the blocks: no list of the writer's own ends in the file.
    expect(Object.keys(server.page())).toEqual(Object.keys(start));
    model.check(server.page(), []);
  } catch (error) {
    throw new Error(`seed ${seed} failed after: ${log.join(' → ')}\n${String(error)}`, { cause: error });
  } finally {
    writer.dispose();
  }
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it(`ends with every field as last typed or chosen, and loses no block, over ${RUNS} random runs`, async () => {
  const replay = Number(process.env.PUT_WRITER_SEED);
  const seeds = replay > 0 ? [replay] : Array.from({ length: RUNS }, (_, i) => i + 1);
  // oxlint-disable-next-line no-await-in-loop -- the runs share the fake clock.
  for (const seed of seeds) await run(seed);
});
