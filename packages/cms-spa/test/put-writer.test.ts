import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import type { Data } from '@puckeditor/core';
import {
  type CurrentPage,
  carryChange,
  createPutWriter,
  PUT_WRITER_DEBOUNCE_MS,
  type PutWriter,
  type WriteAnswer,
} from '../src/components/editor/put-writer.js';

/** A page whose blocks are `id: title`, in key order. */
function page(titles: Record<string, string>): Data {
  return {
    root: { props: {} },
    content: Object.entries(titles).map(([id, title]) => ({ type: 'Hero', props: { id, title } })),
  };
}

const titles = (data: Data | undefined) =>
  Object.fromEntries((data?.content ?? []).map((block) => [block.props.id, block.props.title]));

const TITLE_A = 'content[id=a].props.title';
const GONE = 'The page is gone.';

let writer: PutWriter;
let writes: { data: Data; etag: string }[];
let answers: ((answer: WriteAnswer) => void)[];
/** The version on disk; an Error is a server that does not answer. */
let disk: CurrentPage | null | Error;
let reads: (string | undefined)[];

function make(initial: Data, prepare: (data: Data) => Data = (data) => data) {
  writer = createPutWriter({
    initial: { etag: 'e1', data: initial },
    prepare,
    goneMessage: GONE,
    write(data, etag) {
      writes.push({ data, etag });
      const { promise, resolve } = Promise.withResolvers<WriteAnswer>();
      answers.push(resolve);
      return promise;
    },
    async read(ownWrite) {
      reads.push(ownWrite);
      if (disk instanceof Error) throw disk;
      return structuredClone(disk);
    },
  });
}

async function settle() {
  // oxlint-disable-next-line no-await-in-loop -- each await lets one more link of the writer's promise chains run.
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Advances fake time by `ms`, letting promise chains run before and after. */
async function tick(ms: number) {
  await settle();
  jest.advanceTimersByTime(ms);
  await settle();
}

async function answer(index: number, value: WriteAnswer) {
  answers[index]?.(value);
  await settle();
}

const landed = (etag: string): WriteAnswer => ({ kind: 'landed', etag, merged: false });
const merged = (etag: string): WriteAnswer => ({ kind: 'landed', etag, merged: true });
const onDisk = (etag: string, data: Data, lostWrite = false): CurrentPage => ({ etag, data, lostWrite });
const type = (data: Data) => writer.change(data, true);

/** The title of block `a` changed here and elsewhere. */
async function clash() {
  make(page({ a: 'Base', b: 'Base' }));
  type(page({ a: 'Mine', b: 'Base' }));
  disk = onDisk('x1', page({ a: 'Theirs', b: 'Base' }));
  writer.observe('x1');
  await settle();
}

/** A section whose slot holds the blocks `inside`, with the blocks `beside` after it. */
const section = (inside: Record<string, string>, beside: Record<string, string> = {}): Data => ({
  root: { props: {} },
  content: [{ type: 'Section', props: { id: 's', items: page(inside).content } }, ...page(beside).content],
});

const pageOf = (...content: Data['content']): Data => ({ root: { props: {} }, content });
const text = (id: string, title: string): Data['content'][number] => ({ type: 'Hero', props: { id, title } });
const box = (id: string, ...items: Data['content']): Data['content'][number] => ({
  type: 'Section',
  props: { id, items },
});

/** `data` with a default filled in for its first block. */
const withDefault = ({ content: [first, ...rest], ...data }: Data): Data => ({
  ...data,
  content: [{ ...first, props: { ...first.props, align: 'left' } }, ...rest],
});

const questions = () => writer.state().conflicts.map(({ anchor }) => anchor);

const zoned = (data: Data, blocks: Record<string, string>): Data => ({ ...data, zones: { z: page(blocks).content } });

/** `mine` is typed over `opened` while `other` is saved elsewhere. */
async function clashOf(opened: Data, mine: Data, other: Data) {
  make(opened);
  type(mine);
  disk = onDisk('x1', other);
  writer.observe('x1');
  await settle();
}

const block = (props: Record<string, string>): Data => ({
  root: { props: {} },
  content: [{ type: 'Hero', props: { id: 'a', ...props } }],
});

beforeEach(() => {
  jest.useFakeTimers();
  writes = [];
  answers = [];
  reads = [];
  disk = null;
});

afterEach(() => {
  writer.dispose();
  jest.useRealTimers();
});

describe('when a page is sent', () => {
  it('sends the last text once typing pauses, from the version the page was opened at', async () => {
    make(page({ a: '' }));
    type(page({ a: 'One' }));
    await tick(PUT_WRITER_DEBOUNCE_MS - 1);
    type(page({ a: 'Two' }));
    await tick(PUT_WRITER_DEBOUNCE_MS - 1);
    expect(writes).toEqual([]);
    expect(writer.state()).toMatchObject({ status: 'saving', pending: true });
    await tick(1);
    expect(writes).toEqual([{ data: page({ a: 'Two' }), etag: 'e1' }]);
    await answer(0, landed('e2'));
    expect(writer.state()).toMatchObject({ status: 'saved', pending: false });
  });

  it('sends nothing for data the editor filled in on opening, and nothing for an edit undone before the pause', async () => {
    make(page({ a: 'Base' }));
    const filled: Data = { ...page({ a: 'Base' }), zones: {} };
    writer.change(filled, false);
    await tick(60_000);
    type(page({ a: 'Typed' }));
    type(filled);
    await tick(60_000);
    expect(writes).toEqual([]);
    expect(writer.state()).toMatchObject({ status: 'idle', pending: false });
  });

  it('has one save at a time; the next starts from the version the last returned and holds what was typed since', async () => {
    make(page({ a: '' }));
    type(page({ a: 'One' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    type(page({ a: 'Two' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    type(page({ a: 'Three' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    expect(writes).toHaveLength(1);
    await answer(0, landed('e2'));
    expect(writes[1]).toEqual({ data: page({ a: 'Three' }), etag: 'e2' });
    // Its own save alone in the file is not read back and never shown to the editor as a change.
    expect(reads).toEqual([]);
    expect(writer.waiting()).toBe(false);
  });

  it('flush sends at once and answers when everything typed meanwhile is on disk too', async () => {
    make(page({ a: '' }));
    type(page({ a: 'One' }));
    const flushed = writer.flush();
    expect(writes).toHaveLength(1);
    type(page({ a: 'Two' }));
    await answer(0, landed('e2'));
    await answer(1, landed('e3'));
    expect(await flushed).toBe(true);
    expect(titles(writes[1]?.data)).toEqual({ a: 'Two' });
  });

  it('flush waits for a change whose data still loads', async () => {
    make(page({ a: '' }));
    const arrived = writer.expectChange();
    expect(writer.state().pending).toBe(true);
    const flushed = writer.flush();
    await settle();
    expect(writes).toEqual([]);
    type(page({ a: 'Loaded' }));
    arrived();
    await settle();
    await answer(0, landed('e2'));
    expect(await flushed).toBe(true);
    expect(titles(writes[0]?.data)).toEqual({ a: 'Loaded' });
  });
});

describe('a page changed elsewhere', () => {
  it('waits for the editor to show a change to another field and is kept by the save', async () => {
    make(page({ a: 'Base', b: 'Base' }));
    type(page({ a: 'Mine', b: 'Base' }));
    disk = onDisk('x1', page({ a: 'Base', b: 'Theirs' }));
    writer.observe('x1');
    await settle();
    expect(writer.waiting()).toBe(true);
    // Not shown yet: typing goes on over the page without it, and the save holds both.
    type(page({ a: 'Mine too', b: 'Base' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    expect(writes).toEqual([{ data: page({ a: 'Mine too', b: 'Theirs' }), etag: 'x1' }]);
    await answer(0, landed('x2'));
    expect(titles(writer.take() ?? undefined)).toEqual({ a: 'Mine too', b: 'Theirs' });
    expect(writer.waiting()).toBe(false);
    type(page({ a: 'Last', b: 'Theirs' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    expect(writes[1]).toEqual({ data: page({ a: 'Last', b: 'Theirs' }), etag: 'x2' });
  });

  it('is shown as it is on disk while nothing is typed, and nothing is sent for it', async () => {
    make(page({ a: 'Base' }), (data) => ({ ...data, zones: {} }));
    disk = onDisk('x1', page({ a: 'Theirs' }));
    writer.observe('x1');
    await settle();
    expect(writer.take()).toEqual({ ...page({ a: 'Theirs' }), zones: {} });
    await tick(60_000);
    expect(writes).toEqual([]);
    expect(writer.state().pending).toBe(false);
  });

  it('shows what a save was merged with, also when reading it fails at first', async () => {
    make(page({ a: 'Base', b: 'Base' }));
    type(page({ a: 'Mine', b: 'Base' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    disk = new Error('no server');
    await answer(0, merged('w2'));
    // Its own text is on disk: a failed read makes it no less saved.
    expect(writer.state()).toMatchObject({ status: 'saved', pending: false });
    expect(writer.waiting()).toBe(false);
    disk = onDisk('x2', page({ a: 'Mine', b: 'Theirs' }));
    await tick(5_000);
    expect(titles(writer.take() ?? undefined)).toEqual({ a: 'Mine', b: 'Theirs' });
  });

  it('merges by itself with a version the server could not merge, without writing again and again at once', async () => {
    make(page({ a: 'Base', b: '0' }));
    type(page({ a: 'Mine', b: '0' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    for (let i = 1; i <= 4; i++) {
      disk = onDisk(`x${i}`, page({ a: 'Base', b: String(i) }));
      // oxlint-disable-next-line no-await-in-loop -- each round needs the last one's answer.
      await answer(writes.length - 1, { kind: 'stale' });
    }
    expect(writes).toHaveLength(2);
    await tick(5_000);
    expect(writes).toHaveLength(3);
    expect(titles(writes[1]?.data)).toEqual({ a: 'Mine', b: '1' });
  });

  it('keeps what was typed since a save that another program then partly overwrote', async () => {
    make(page({ a: 'Base', b: 'Base' }));
    type(page({ a: 'Saved', b: 'Saved' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    await answer(0, landed('e2'));
    type(page({ a: 'Base', b: 'Saved' }));
    disk = onDisk('x3', page({ a: 'Saved', b: 'Base' }), true);
    writer.observe('x3');
    await tick(PUT_WRITER_DEBOUNCE_MS);
    expect(writes[1]).toEqual({ data: page({ a: 'Base', b: 'Saved' }), etag: 'x3' });
  });

  it('puts its last save back in when another program wrote the file without it', async () => {
    make(page({ a: 'Base', b: 'Base' }));
    type(page({ a: 'Saved', b: 'Base' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    await answer(0, landed('e2'));
    type(page({ a: 'Saved', b: 'Next' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    disk = onDisk('x3', page({ a: 'Base', b: 'Base', c: 'Theirs' }), true);
    await answer(1, { kind: 'stale' });
    expect(reads).toEqual(['e2']);
    expect(writes[2]).toEqual({ data: page({ a: 'Saved', b: 'Next', c: 'Theirs' }), etag: 'x3' });
  });
});

describe('the same field changed on both sides', () => {
  it('asks, sends nothing until it is answered, and says so to a flush', async () => {
    await clash();
    expect(writer.state()).toMatchObject({
      status: 'conflict',
      conflicts: [{ anchor: TITLE_A, base: 'Base', ours: 'Mine', theirs: 'Theirs' }],
    });
    type(page({ a: 'Mine', b: 'Typed on' }));
    await tick(60_000);
    expect(await writer.flush()).toBe(false);
    expect(writes).toEqual([]);
  });

  it.each([
    ['mine', 'Mine'],
    ['theirs', 'Theirs'],
    [{ kind: 'value', value: 'Both' }, 'Both'],
  ] as const)('sends the choice %p with what was typed elsewhere before it', async (choice, title) => {
    await clash();
    type(page({ a: 'Mine', b: 'Typed on' }));
    writer.resolve(TITLE_A, choice);
    expect(writer.state().conflicts).toEqual([]);
    await tick(0);
    expect(writes).toEqual([{ data: page({ a: title, b: 'Typed on' }), etag: 'x1' }]);
    await answer(0, landed('x2'));
    expect(titles(writer.data())).toEqual({ a: title, b: 'Typed on' });
    expect(writer.state()).toMatchObject({ status: 'saved', pending: false });
  });

  it('offers what is typed in the field meanwhile as mine', async () => {
    await clash();
    type(page({ a: 'Mine, longer', b: 'Base' }));
    expect(writer.state().conflicts[0]).toMatchObject({ ours: 'Mine, longer', theirs: 'Theirs' });
    writer.resolve(TITLE_A, 'mine');
    await tick(0);
    expect(titles(writes[0]?.data).a).toBe('Mine, longer');
  });

  it('asks again when the field changes elsewhere once more after the choice', async () => {
    await clash();
    writer.resolve(TITLE_A, 'mine');
    await tick(0);
    disk = onDisk('x2', page({ a: 'Theirs again', b: 'Base' }));
    await answer(0, { kind: 'stale' });
    expect(writer.state().conflicts).toMatchObject([{ ours: 'Mine', theirs: 'Theirs again' }]);
    expect(writes).toHaveLength(1);
  });

  it.each([
    ['mine', 'Mine'],
    ['theirs', 'Theirs'],
    [{ kind: 'value', value: 'Both' }, 'Both'],
  ] as const)('sends the choice %p for a block that was also moved elsewhere', async (choice, title) => {
    await clashOf(section({}, { a: 'Base' }), section({}, { a: 'Mine' }), section({ a: 'Theirs' }));
    writer.resolve('content[id=s].props.items[id=a].props.title', choice);
    await tick(0);
    expect(writes).toEqual([{ data: section({ a: title }), etag: 'x1' }]);
  });

  it('keeps what is typed after the choice in a block that was also moved elsewhere', async () => {
    await clashOf(section({}, { a: 'Base' }), section({}, { a: 'Mine' }), section({ a: 'Theirs' }));
    writer.resolve('content[id=s].props.items[id=a].props.title', 'theirs');
    type(section({}, { a: 'Typed on' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    expect(writes).toEqual([{ data: section({ a: 'Typed on' }), etag: 'x1' }]);
  });

  it.each([
    ['mine', ['b', 'a', 'd', 'c']],
    ['theirs', ['c', 'b', 'a', 'd']],
  ] as const)('sends the choice %p between two orders when a block was also added elsewhere', async (choice, ids) => {
    const [a, b, c, d] = ['A', 'B', 'C', 'D'];
    await clashOf(page({ a, b, c }), page({ b, a, c }), page({ c, b, a, d }));
    writer.resolve('content#order', choice);
    await tick(0);
    expect(writes.map(({ data }) => data.content.map((item) => item.props.id))).toEqual([[...ids]]);
  });

  it('keeps the chosen order when a block is added here before the editor shows it', async () => {
    const [a, b, c, e] = ['A', 'B', 'C', 'E'];
    await clashOf(page({ a, b, c }), page({ b, a, c }), page({ c, b, a }));
    writer.resolve('content#order', 'theirs');
    type(page({ b, a, c, e }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    // The new block stays behind the one it was put behind, as in every merge.
    expect(writes).toEqual([{ data: page({ c, e, b, a }), etag: 'x1' }]);
  });

  it.each([
    ['mine', { inside: { a: 'A', X: 'X' }, zone: {} }],
    ['theirs', { inside: { X: 'X' }, zone: { a: 'A' } }],
  ] as const)('sends the choice %p between two places a block was moved to', async (choice, { inside, zone }) => {
    await clashOf(
      zoned(section({}, { a: 'A' }), {}),
      zoned(section({ a: 'A' }), {}),
      zoned(section({ X: 'X' }), { a: 'A' }),
    );
    writer.resolve('[id=a]#place', choice);
    await tick(0);
    expect(writes).toEqual([{ data: zoned(section(inside), zone), etag: 'x1' }]);
  });

  it('sends the last choice when the field changed elsewhere again before the editor showed the first', async () => {
    await clash();
    writer.resolve(TITLE_A, { kind: 'value', value: 'Both' });
    disk = onDisk('x2', page({ a: 'Theirs again', b: 'Base' }));
    await tick(0);
    await answer(0, { kind: 'stale' });
    expect(writer.state().conflicts).toMatchObject([{ ours: 'Both', theirs: 'Theirs again' }]);
    writer.resolve(TITLE_A, 'theirs');
    await tick(5_000);
    expect(titles(writes[1]?.data)).toEqual({ a: 'Theirs again', b: 'Base' });
  });

  describe('while a question about a block moved here stays open', () => {
    const IN_S = 'content[id=s].props.items[id=b].props.title';
    let editor: Data;
    const show = () => {
      editor = writer.take() ?? editor;
      writer.change(editor, false);
    };
    const goOn = (data: Data) => {
      editor = data;
      type(data);
      show();
    };
    const elsewhere = async (etag: string, data: Data) => {
      disk = onDisk(etag, data);
      writer.observe(etag);
      await settle();
      show();
    };
    const pick = (anchor: string, choice: Parameters<PutWriter['resolve']>[1]) => {
      writer.resolve(anchor, choice);
      show();
    };
    const shownTitle = () => editor.content.find((item) => item.props.id === 'a')?.props.title;

    /** `a` changed on both sides, then `b`, which was also moved into the section here. */
    beforeEach(async () => {
      make(section({}, { a: 'Base', b: 'Base' }));
      goOn(section({}, { a: 'Mine', b: 'Base' }));
      await elsewhere('x1', section({}, { a: 'Theirs', b: 'Base' }));
      goOn(section({ b: 'Mine' }, { a: 'Mine' }));
      await elsewhere('x2', section({}, { a: 'Theirs', b: 'Theirs' }));
      expect(writer.state().conflicts.map(({ anchor }) => anchor)).toEqual([IN_S, TITLE_A]);
    });

    it('keeps the other version chosen over an earlier answer that was shown', async () => {
      pick(TITLE_A, { kind: 'value', value: 'Both' });
      expect(shownTitle()).toBe('Both');
      await elsewhere('x3', section({}, { a: 'Theirs again', b: 'Theirs' }));
      expect(writer.state().conflicts[1]).toMatchObject({ anchor: TITLE_A, ours: 'Both', theirs: 'Theirs again' });
      pick(TITLE_A, 'theirs');
      expect(shownTitle()).toBe('Theirs again');
      pick(IN_S, 'mine');
      await tick(0);
      expect(writes).toEqual([{ data: section({ b: 'Mine' }, { a: 'Theirs again' }), etag: 'x3' }]);
    });

    it('keeps the text typed again after the other version was chosen and shown', async () => {
      pick(TITLE_A, 'theirs');
      expect(shownTitle()).toBe('Theirs');
      goOn(section({ b: 'Mine' }, { a: 'Mine' }));
      expect(shownTitle()).toBe('Mine');
      pick(IN_S, 'mine');
      await tick(PUT_WRITER_DEBOUNCE_MS);
      expect(writes).toEqual([{ data: section({ b: 'Mine' }, { a: 'Mine' }), etag: 'x2' }]);
    });
  });

  it('keeps a value typed back after the choice, before the editor showed it', async () => {
    await clash();
    writer.resolve(TITLE_A, 'theirs');
    type(page({ a: 'Mine, longer', b: 'Base' }));
    type(page({ a: 'Mine', b: 'Base' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    expect(titles(writes[0]?.data).a).toBe('Mine');
  });

  it.each([
    ['here', section({ a: 'Mine' }), page({ a: 'Theirs' })],
    ['elsewhere', page({ a: 'Mine' }), section({ a: 'Theirs' })],
  ])('asks about the text of a block moved %s into a section the other side deleted', async (_side, mine, other) => {
    await clashOf(section({}, { a: 'Base' }), mine, other);
    expect(writer.state().conflicts).toMatchObject([{ anchor: TITLE_A, ours: 'Mine', theirs: 'Theirs' }]);
    writer.resolve(TITLE_A, { kind: 'value', value: 'Both' });
    await tick(0);
    expect(writes).toEqual([{ data: page({ a: 'Both' }), etag: 'x1' }]);
  });

  describe('after sections were regrouped', () => {
    const opened = pageOf(box('s', text('a', 'Base'), text('x', 'Base')), text('b', 'Base'));
    /** `a` moved into a new section and the old one deleted, in one step; `x` goes with the old one. */
    const regrouped = (a: string, b: string) => pageOf(box('n', text('a', a)), text('b', b));
    const typed = (a: string, b: string) => pageOf(box('s', text('a', a), text('x', 'Base')), text('b', b));

    it.each([
      ['elsewhere, with typing in another block', typed('Base', 'Typed'), regrouped('Base', 'Base'), ['Base', 'Typed']],
      [
        'elsewhere, with typing in the moved block',
        typed('Typed', 'Base'),
        regrouped('Base', 'Base'),
        ['Typed', 'Base'],
      ],
      ['here, with typing in another block', regrouped('Base', 'Base'), typed('Base', 'Typed'), ['Base', 'Typed']],
      ['here, with typing in the moved block', regrouped('Base', 'Base'), typed('Typed', 'Base'), ['Typed', 'Base']],
    ] as const)('asks nothing about a section replaced %s', async (_side, mine, other, [a, b]) => {
      await clashOf(opened, mine, other);
      expect(writer.state().conflicts).toEqual([]);
      await tick(PUT_WRITER_DEBOUNCE_MS);
      expect(writes).toEqual([{ data: regrouped(a, b), etag: 'x1' }]);
    });

    const [a, x, b] = ['a', 'x', 'b'].map((id) => text(id, 'Base'));

    it.each([
      ['both sides replace the section', pageOf(box('n1', a), b), pageOf(box('n2', x), b), ['n1', 'n2']],
      ['the section is only deleted elsewhere', pageOf(box('n1', a), b), pageOf(b), ['n1']],
      ['the section is only deleted here', pageOf(b), pageOf(box('n2', x), b), ['n2']],
    ] as const)('keeps each block in its new section when %s', async (_case, mine, other, sections) => {
      await clashOf(opened, mine, other);
      expect(questions()).toEqual([]);
      const inside = { n1: a, n2: x };
      const both = pageOf(...sections.map((id) => box(id, inside[id])), b);
      expect(writer.data()).toEqual(both);
      await tick(PUT_WRITER_DEBOUNCE_MS);
      expect(writes).toEqual([{ data: both, etag: 'x1' }]);
      // Undoing here, once that is shown, brings the old section back with both.
      const { content } = carryChange(mine, opened, both);
      expect(content.find(({ props }) => props.id === 's')).toEqual(box('s', a, x));
    });

    it.each([
      ['mine', pageOf(box('n2', x), box('n1', a), box('t', b))],
      ['theirs', pageOf(box('n2', x, b), box('n1', a), box('t'))],
    ] as const)('keeps them there after the choice %p for another block', async (choice, expected) => {
      await clashOf(
        pageOf(box('s', a, x), b, box('t')),
        pageOf(box('n1', a), box('t', b)),
        pageOf(box('n2', x, b), box('t')),
      );
      expect(questions()).toEqual(['[id=b]#place']);
      writer.resolve('[id=b]#place', choice);
      await tick(0);
      expect(writes).toEqual([{ data: expected, etag: 'x1' }]);
    });

    it('asks nothing about a section replaced elsewhere in which the editor only filled in a default', async () => {
      make(opened);
      writer.change(withDefault(opened), false);
      type(withDefault(typed('Base', 'Typed')));
      disk = onDisk('x1', regrouped('Base', 'Base'));
      writer.observe('x1');
      await settle();
      expect(questions()).toEqual([]);
      expect(writer.data()).toEqual(regrouped('Base', 'Typed'));
    });

    it('asks only about the text when both sides typed in the moved block', async () => {
      await clashOf(opened, typed('Mine', 'Base'), regrouped('Theirs', 'Base'));
      expect(writer.state().conflicts).toMatchObject([
        { anchor: 'content[id=n].props.items[id=a].props.title', ours: 'Mine', theirs: 'Theirs' },
      ]);
      writer.resolve('content[id=n].props.items[id=a].props.title', 'mine');
      await tick(0);
      expect(writes).toEqual([{ data: regrouped('Mine', 'Base'), etag: 'x1' }]);
    });

    it.each([
      ['mine', pageOf(box('t', box('s', text('a', 'A'))))],
      ['theirs', pageOf(box('s', text('a', 'A'), box('t')))],
    ] as const)('settles two sections moved into each other with the choice %p', async (choice, expected) => {
      await clashOf(
        pageOf(box('s', text('a', 'A')), box('t')),
        pageOf(box('t', box('s', text('a', 'A')))),
        pageOf(box('s', text('a', 'A'), box('t'))),
      );
      expect(questions()).toEqual(['[id=s]#place']);
      writer.resolve('[id=s]#place', choice);
      expect(questions()).toEqual([]);
      await tick(0);
      expect(writes).toEqual([{ data: expected, etag: 'x1' }]);
    });

    it.each([
      ['mine', pageOf(text('b', 'Base'), box('s', text('x', 'Typed'), box('n', text('a', 'Base'))))],
      ['theirs', pageOf(text('a', 'Base'), text('b', 'Base'))],
    ] as const)(
      'puts a block where the choice %p has it when its new section went elsewhere',
      async (choice, expected) => {
        await clashOf(
          pageOf(text('a', 'Base'), text('b', 'Base'), box('s', text('x', 'Base'))),
          pageOf(text('b', 'Base'), box('s', text('x', 'Typed'), box('n', text('a', 'Base')))),
          pageOf(text('a', 'Base'), text('b', 'Base')),
        );
        expect(questions()).toEqual(['content[id=s]']);
        writer.resolve('content[id=s]', choice);
        await tick(0);
        expect(writes).toEqual([{ data: expected, etag: 'x1' }]);
      },
    );

    it('does not ask again about a text answered while the question about its section is open', async () => {
      await clashOf(
        pageOf(text('b', 'Base'), box('s', text('x', 'Base'))),
        pageOf(text('b', 'Mine')),
        pageOf(box('s', text('x', 'Theirs'), text('b', 'Theirs'))),
      );
      const show = () => writer.change(writer.take() ?? writer.data(), false);
      show();
      writer.resolve('content[id=b].props.title', 'mine');
      show();
      expect(questions()).toEqual(['content[id=s]']);
      writer.resolve('content[id=s]', 'theirs');
      await tick(0);
      expect(writes).toEqual([{ data: pageOf(box('s', text('x', 'Theirs'), text('b', 'Mine'))), etag: 'x1' }]);
    });
  });

  it('does not ask about a default the editor filled in: the value set elsewhere stands', async () => {
    make(block({ title: 'Base' }));
    writer.change(block({ title: 'Base', align: 'left' }), false);
    type(block({ title: 'Mine', align: 'left' }));
    disk = onDisk('x1', block({ title: 'Base', align: 'right' }));
    writer.observe('x1');
    await settle();
    expect(writer.state().conflicts).toEqual([]);
    expect(writer.data()).toEqual(block({ title: 'Mine', align: 'right' }));
  });
});

describe('a save that fails', () => {
  it('is sent again by itself until the server answers; the state says it is not saved', async () => {
    make(page({ a: '' }));
    type(page({ a: 'One' }));
    const flushed = writer.flush();
    await answer(0, { kind: 'failed' });
    expect(await flushed).toBe(false);
    expect(writer.state()).toMatchObject({ status: 'error', pending: true, refusal: null });
    for (let i = 1; i < 6; i++) {
      // oxlint-disable-next-line no-await-in-loop -- each try needs the last one's answer.
      await tick(5_000);
      expect(writes).toHaveLength(i + 1);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await answer(i, { kind: 'failed' });
    }
    await tick(5_000);
    await answer(6, landed('e2'));
    expect(writer.state()).toMatchObject({ status: 'saved', pending: false });
  });

  it('is not sent again when the server refused it, until the next edit or a flush', async () => {
    make(page({ a: '' }));
    type(page({ a: 'One' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    await answer(0, { kind: 'refused', message: 'Read-only disk' });
    await tick(60_000);
    expect(writes).toHaveLength(1);
    expect(writer.state()).toMatchObject({ status: 'error', pending: true, refusal: 'Read-only disk' });
    type(page({ a: 'Two' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    await answer(1, { kind: 'refused', message: 'Read-only disk' });
    const flushed = writer.flush();
    await answer(2, landed('e2'));
    expect(await flushed).toBe(true);
    expect(writer.state()).toMatchObject({ status: 'saved', refusal: null });
  });

  it('is held back while the page is closed, and sent by itself afterwards, also when it was refused before', async () => {
    make(page({ a: '' }));
    type(page({ a: 'One' }));
    writer.hold(true);
    await tick(60_000);
    expect(await writer.flush()).toBe(false);
    expect(writes).toEqual([]);
    expect(writer.state().pending).toBe(true);
    writer.hold(false);
    await tick(PUT_WRITER_DEBOUNCE_MS);
    expect(writes).toHaveLength(1);

    // This save was on its way when the page closed again.
    writer.hold(true);
    await answer(0, { kind: 'refused', message: 'No access' });
    await tick(60_000);
    expect(writes).toHaveLength(1);
    writer.hold(false);
    await tick(PUT_WRITER_DEBOUNCE_MS);
    await answer(1, landed('e2'));
    expect(writes.map(({ data }) => titles(data))).toEqual([{ a: 'One' }, { a: 'One' }]);
    expect(writer.state()).toMatchObject({ status: 'saved', pending: false, refusal: null });
  });

  it('says that the page is gone and keeps the text', async () => {
    make(page({ a: '' }));
    type(page({ a: 'One' }));
    await tick(PUT_WRITER_DEBOUNCE_MS);
    await answer(0, { kind: 'stale' });
    await tick(60_000);
    expect(writer.state()).toMatchObject({ refusal: GONE, pending: true });
    expect(titles(writer.data())).toEqual({ a: 'One' });
    expect(writes).toHaveLength(1);
  });
});

it('carries a change from elsewhere into an undo step without losing what the step takes back', () => {
  const before = page({ a: 'Typed', b: 'Base' });
  const after = page({ a: 'Typed', b: 'Theirs' });
  expect(titles(carryChange(before, page({ a: 'Base', b: 'Base' }), after))).toEqual({ a: 'Base', b: 'Theirs' });
});
