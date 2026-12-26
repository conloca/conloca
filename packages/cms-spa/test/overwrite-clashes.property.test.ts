/**
 * "Overwrite theirs" over random sessions: a text, the author's saves, changes of another program, and the stored file.
 * The model knows each block by an id and never sees a diff, so it tells what a side changed on its own.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tokenizeBody } from '@conloca/content-api/merge';
import { FileSystemContentAPI } from '@conloca/content-api/node';
import fc from 'fast-check';
import { overwriteClashes, type StoredText, storedAfterReload } from '../src/components/editor/overwrite-clashes.js';
import { editedMarkdown } from '../src/live/markdown-binding.js';

/** Each seed runs 300 sessions. `OVERWRITE_SEEDS` runs that many seeds instead of the three of the normal suite. */
const { OVERWRITE_SEEDS: many } = process.env;
const SEEDS = many ? Array.from({ length: Number(many) }, (_, i) => 1409 + i) : [1409, 1412, 1425];

interface Block {
  id: number;
  kind: 'text' | 'list' | 'table';
  /** The paragraph, the list items or the table's cells, side by side, by an id of their own. */
  parts: { id: number; text: string }[];
}
type Doc = Block[];

let dir: string;
let files: FileSystemContentAPI;
let file: string;
let id: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'overwrite-clashes-'));
  await mkdir(join(dir, 'locks'));
  await mkdir(join(dir, 'content'));
  const sites = { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  await writeFile(join(dir, 'content', 'sites.json'), JSON.stringify(sites));
  files = await FileSystemContentAPI.create({
    contentRoot: join(dir, 'content'),
    lockDir: join(dir, 'locks'),
    validateDocumentMdx: async () => undefined,
  });
  const created = await files.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type: 'mdx',
    name: 'random',
    locales: { en: { meta: { title: 'Random' }, content: { mdx: 'Start\n' } } },
  });
  if (!created.id) throw new Error('the fragment was not created');
  ({ id } = created);
  file = join(dir, 'content/fragments/fragments/random.en.mdx');
});

afterAll(async () => {
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
});

/** A block's markdown: as a file has it, or in the form `editor` gives lists and tables. */
function blockMarkdown({ id: name, kind, parts }: Block, editor: boolean): string {
  if (kind === 'text') return parts.map((part) => part.text).join(' ');
  if (kind === 'list') return [`List ${name}`, ...parts.map((part) => `${editor ? '-' : '*'} ${part.text}`)].join('\n');
  const pad = editor ? 40 : 0;
  const row = (cells: string[]) => `| ${cells.map((cell) => cell.padEnd(pad)).join(' | ')} |`;
  return [
    row([`Table${name}`, ...parts.map(() => 'Value')]),
    editor
      ? row(Array.from({ length: parts.length + 1 }, () => '-'.repeat(pad)))
      : `|${'---|'.repeat(parts.length + 1)}`,
    row(['Row', ...parts.map((part) => part.text)]),
  ].join('\n');
}

const markdown = (doc: Doc, editor = false) => `${doc.map((block) => blockMarkdown(block, editor)).join('\n\n')}\n`;
/** What a text says, whatever its markers and spacing. */
const bareWords = (text: string) => (text.match(/\w+/g) ?? []).join(' ');
const says = (block: Block | undefined) => block && bareWords(blockMarkdown(block, false));
const byId = (doc: Doc, wanted: number) => doc.find((block) => block.id === wanted);
const withId = ({ kind, parts }: Block, name: number): Block => ({ id: name, kind, parts });

const arbEdit = fc.record({
  op: fc.constantFrom(
    'edit',
    'edit',
    'edit',
    'edit',
    'rewrite',
    'insert',
    'insert',
    'delete',
    'back',
    'back',
    'move',
    'copy',
    'add',
    'drop',
    'shift',
  ),
  at: fc.nat(20),
  part: fc.nat(5),
  /** What an edit makes of a cell or an item: a wording of its own, or one that others have too. */
  word: fc.constantFrom('', 'Yes', 'No'),
  kind: fc.constantFrom<Block['kind']>('text', 'text', 'text', 'list', 'table'),
});
type Edit = typeof arbEdit extends fc.Arbitrary<infer T> ? T : never;
const arbEdits = (minLength: number, maxLength: number) => fc.array(arbEdit, { minLength, maxLength });
const arbSession = fc.record({
  opened: fc.array(fc.constantFrom<Block['kind']>('text', 'text', 'text', 'list', 'table'), { maxLength: 5 }),
  saves: fc.array(fc.record({ mine: arbEdits(1, 3), theirs: arbEdits(0, 1) }), { maxLength: 3 }),
  mine: arbEdits(1, 3),
  theirs: arbEdits(1, 4),
});

/** Makes blocks and changes them, each new wording one that was never there, but for cells and items that are equal. */
function writer() {
  let next = 0;
  const wording = (name: number) => `the text p${name} w${name} v${next++}`;
  const block = (kind: Block['kind']): Block => {
    const names = Array.from({ length: kind === 'text' ? 1 : 3 }, () => next++);
    const parts = names.map((name, i) => {
      const equal = kind === 'table' || (kind === 'list' && i > 0);
      return { id: name, text: equal ? 'Yes' : wording(name) };
    });
    return { id: next++, kind, parts };
  };
  /** `doc` after `edits`; `back` puts a block of an earlier `older` text back. */
  const change = (doc: Doc, edits: Edit[], older: Doc, copies: boolean): Doc => {
    let out = doc;
    for (const { op, at, part, word, kind } of edits) {
      const index = at % Math.max(1, out.length);
      const target = out[index];
      const put = (changed: Block[]) => (out = [...out.slice(0, index), ...changed, ...out.slice(index + 1)]);
      if (op === 'insert' || !target) {
        const place = at % (out.length + 1);
        out = [...out.slice(0, place), block(kind), ...out.slice(place)];
      } else if (op === 'edit' || op === 'rewrite') {
        const p = part % target.parts.length;
        const parts = target.parts.map((old, i) => {
          if (i !== p) return old;
          if (word && target.kind !== 'text') return { ...old, text: word };
          return { ...old, text: op === 'edit' ? wording(old.id) : `rewritten${next++}` };
        });
        put([{ ...target, parts }]);
      } else if (op === 'delete') put([]);
      else if (op === 'move') {
        const rest = out.filter((_, i) => i !== index);
        const place = part % (rest.length + 1);
        out = [...rest.slice(0, place), target, ...rest.slice(place)];
      } else if (op === 'copy' && copies) put([target, withId(target, next++)]);
      else if (op === 'add' && target.kind !== 'text') {
        const name = next++;
        put([{ ...target, parts: [...target.parts, { id: name, text: wording(name) }] }]);
      } else if (op === 'drop' && target.parts.length > 1) put([{ ...target, parts: target.parts.slice(1) }]);
      else if (op === 'shift') {
        const moved = target.parts[part % target.parts.length];
        if (moved) put([{ ...target, parts: [...target.parts.filter((one) => one !== moved), moved] }]);
      } else if (op === 'back' && older.length > 0) {
        const old = older[at % older.length];
        if (!old) continue;
        if (byId(out, old.id)) out = out.map((now) => (now.id === old.id ? old : now));
        else {
          const place = Math.min(at % older.length, out.length);
          out = [...out.slice(0, place), old, ...out.slice(place)];
        }
      }
    }
    return out;
  };
  return { block, change, newId: () => next++ };
}

/**
 * The blocks of `written`, a text of the other side, as its bare text tells them: of copies, the first that still says
 * what the block said is that block; a paragraph with no word left of the one it was is a new one; a block put in where
 * one was taken out, both alone between the same two, is that one; and any other is new, unless it is on the author's
 * `screen` too or, being on neither, in an `older` text.
 */
function asRead(from: Doc, written: Doc, screen: Doc, older: Doc, newId: () => number): Doc {
  const known = (block: Block | undefined) => !block || byId(from, block.id) !== undefined;
  const placeOf = (wanted: Block) => written.findIndex((block) => says(block) === says(wanted));
  const to = written.map((block, i) => {
    const same = from.find((old) => says(old) === says(block));
    if (same) return withId(block, placeOf(same) === i ? same.id : newId());
    const was = byId(from, block.id);
    if (!was) {
      const own = byId(screen, block.id);
      return (own ? [own] : older).some((one) => says(one) === says(block)) ? block : withId(block, newId());
    }
    if (placeOf(was) !== -1) return withId(block, newId());
    if (was.kind !== 'text') return block;
    const words = new Set(says(was)?.split(' '));
    const left = says(block)?.split(' ') ?? [];
    return left.some((word) => words.has(word)) ? block : withId(block, newId());
  });
  return to.map((block, i) => {
    if (byId(from, block.id) || !known(to[i - 1]) || !known(to[i + 1])) return block;
    const start = to[i - 1] ? from.findIndex((old) => old.id === to[i - 1]?.id) + 1 : 0;
    const end = to[i + 1] ? from.findIndex((old) => old.id === to[i + 1]?.id) : from.length;
    const [only] = from.slice(start, end);
    return only && end - start === 1 && !byId(to, only.id) ? withId(block, only.id) : block;
  });
}

const read = async () => {
  await files.reindex([file], { handleDeletions: true });
  const entry = await files.getLocalized(id, 'en');
  if (!entry) throw new Error('the fragment is gone');
  return { etag: entry.localized.etag, mdx: entry.localized.content.mdx ?? '' };
};
const put = async (doc: Doc) => {
  const [head] = /^---\n[\s\S]*?\n---\n/.exec(await readFile(file, 'utf8')) ?? [];
  await writeFile(file, `${head}\n${markdown(doc)}`);
};
const store = (etag: string, mdx: string) =>
  files.updateLocalized({ id, locale: 'en', etag, data: { content: { mdx } } });

/** The blocks of the file `text` as the model's: each is one of a side's. */
function blocksOf(text: string, ...sides: Doc[]): Doc {
  const known = new Map(sides.flat().map((each) => [says(each), each]));
  return tokenizeBody(text)
    .filter((token) => token.key !== '')
    .map((token) => {
      const found = known.get(bareWords(token.key));
      if (!found) throw new Error(`the file has a block of neither side: ${token.key}`);
      return found;
    });
}

type Outcome = 'merged' | 'asked again' | 'kept their other changes' | 'replaced their version';

async function run({
  opened,
  saves,
  mine,
  theirs,
}: typeof arbSession extends fc.Arbitrary<infer T> ? T : never): Promise<Outcome> {
  const { block, change, newId } = writer();
  const first = opened.map(block);
  await put(first);
  let { etag, mdx } = await read();
  let stored: StoredText = { mdx, shown: markdown(first, true), opened: mdx };
  let saved = first;
  const older = [...first];
  const neverStored: string[] = [];
  /** The opened wording of each block that the author wrote since, undefined where there was none. */
  const written = new Map<number, string | undefined>();

  for (const step of saves) {
    const screen = change(saved, step.mine, older, false);
    const other = asRead(saved, change(saved, step.theirs, older, false), screen, older, newId);
    // oxlint-disable-next-line no-await-in-loop -- one session, step by step
    if (step.theirs.length > 0) await put(other);
    const sent = editedMarkdown(stored.mdx, stored.shown, markdown(screen, true));
    // oxlint-disable-next-line no-await-in-loop -- one session, step by step
    const answer = await store(etag, sent);
    if (!answer.success || !answer.etag) return 'merged';
    older.push(...screen);
    for (const each of new Set([...saved, ...screen].map((one) => one.id))) {
      const [before, now] = [saved, screen].map((doc) => says(byId(doc, each)));
      if (before === now) continue;
      if (!written.has(each)) written.set(each, before);
      if (written.get(each) === now) written.delete(each);
    }
    stored = { mdx: sent, shown: markdown(screen, true), opened: stored.opened };
    // oxlint-disable-next-line no-await-in-loop -- one session, step by step
    ({ etag, mdx } = await read());
    const now = blocksOf(mdx, other, screen);
    if (mdx !== sent) {
      neverStored.push(sent);
      for (const each of now) if (says(byId(screen, each.id)) !== says(each)) written.delete(each.id);
      stored = { mdx, shown: markdown(now, true), opened: storedAfterReload(stored, mdx).opened };
    }
    saved = now;
  }

  const screen = change(saved, mine, older, false);
  const other = asRead(saved, change(saved, theirs, older, true), screen, older, newId);
  await put(other);
  const content = markdown(screen, true);
  const refused = await store(etag, editedMarkdown(stored.mdx, stored.shown, content));
  if (refused.success) return 'merged';
  const now = await read();
  expect(refused.currentEtag).toBe(now.etag);
  const merged = overwriteClashes(stored, content, now.mdx);
  const answer = await store(now.etag, merged ?? editedMarkdown(stored.mdx, stored.shown, content));
  if (!answer.success) {
    // The server takes a text it only ever stored merged for a save that was lost: it writes nothing and asks again.
    expect(neverStored).toContain(now.mdx);
    expect(answer.reason).toBe('stale_write');
    expect((await read()).mdx).toBe(now.mdx);
    return 'asked again';
  }
  const onDisk = tokenizeBody((await read()).mdx)
    .map((token) => bareWords(token.key))
    .filter(Boolean);
  if (merged === null) {
    expect(onDisk).toEqual(screen.map((each) => says(each) ?? ''));
    return 'replaced their version';
  }

  const expected: string[] = [];
  for (const each of new Set([...saved, ...screen, ...other].map((one) => one.id))) {
    const [was, own, their] = [saved, screen, other].map((doc) => byId(doc, each));
    let stays = own;
    if (says(their) !== says(was)) {
      if (says(own) === says(was)) {
        // Also a block the author put in, when what they took out is back in its place.
        const undone = [...written].some(([old, text]) => text === says(their) && !byId(saved, old));
        const setBack =
          written.has(each) &&
          (!their || written.get(each) === says(their) || (written.get(each) === undefined && undone));
        // What one side wrote and the other deleted can be neither kept nor dropped for certain.
        if (setBack && !(own && their)) throw new Error('promised over a block that one of them had deleted');
        if (!setBack) stays = their;
      } else if (own && their && was && was.kind !== 'text') {
        for (const part of new Set([...was.parts, ...their.parts].map((one) => one.id))) {
          const [before, mineNow, theirNow] = [was, own, their].map(
            (one) => one.parts.find((old) => old.id === part)?.text,
          );
          if (theirNow !== before && mineNow === before)
            throw new Error(`promised, but lost their "${theirNow ?? `deletion of ${before}`}"`);
        }
      }
    }
    const text = says(stays);
    if (text) expected.push(text);
  }
  expect(onDisk.toSorted()).toEqual(expected.toSorted());
  if (!theirs.some(({ op }) => op === 'move' || op === 'back')) {
    const shown = screen.map((each) => says(each) ?? '');
    expect(onDisk.filter((text) => shown.includes(text))).toEqual(shown.filter((text) => onDisk.includes(text)));
  }
  return 'kept their other changes';
}

test.each(SEEDS)(
  'stores what the author sees once, and what the window promises to keep of theirs (seed %d)',
  async (seed) => {
    const outcomes = {
      merged: 0,
      'asked again': 0,
      'kept their other changes': 0,
      'replaced their version': 0,
    };
    const sessions = fc.asyncProperty(arbSession, async (session) => {
      outcomes[await run(session)]++;
    });
    await fc.assert(sessions, { numRuns: 300, seed });
    if (many) console.info(outcomes);
    expect(outcomes['kept their other changes']).toBeGreaterThan(10);
    expect(outcomes['replaced their version']).toBeGreaterThan(10);
  },
  0,
);
