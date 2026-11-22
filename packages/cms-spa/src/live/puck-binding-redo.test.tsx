import { expect, it } from 'bun:test';
import type { Data } from '@puckeditor/core';
import type * as Y from 'yjs';
import { createFakeDocChannel } from '../../test/fake-doc-channel.js';
import { createPuckBinding, type PuckBinding, readPuckData } from './puck-binding.js';

const PAGE: Data = {
  root: { props: { title: 'Page' } },
  content: [
    { type: 'Text', props: { id: 't1', body: '<p>Hello</p>' } },
    { type: 'Text', props: { id: 't2', body: '<p>far</p>' } },
  ],
};

const withBody = (data: Data, id: string, body: string): Data => ({
  ...data,
  content: data.content.map((block) => (block.props.id === id ? { ...block, props: { ...block.props, body } } : block)),
});

const bodies = (doc: Y.Doc) => readPuckData(doc).content.map((block) => block.props.body);

async function open() {
  const fake = createFakeDocChannel({ puckData: PAGE });
  const live = await fake.channel.open({ kind: 'puck', id: 'p', locale: 'en' });
  const binding = createPuckBinding(live, PAGE);
  return { fake, live, binding };
}

// Puck hands every change over with `zones: {}`, the shape it holds whatever it was shown.
const handOver = (binding: PuckBinding, data: Data) => binding.change({ ...data, zones: {} });

/** The bridge shows Puck the doc after a change it did not make, and Puck echoes what it was shown. */
function reseedAndEcho(binding: PuckBinding): void {
  const shown = binding.reseed();
  if (!shown) throw new Error('held');
  handOver(binding, shown);
}

/** The user types `body` into t1 as one undo step. */
function type(binding: PuckBinding, body: string): void {
  handOver(binding, withBody(binding.shadow, 't1', body));
  binding.undo.stopCapturing();
}

// Seen in the browser as a lost key after Undo, Redo: the echo of the re-seed after the Undo wrote `zones` (the doc
// lost it with the Undo) as this user's change, which emptied the redo stack.
it('Redo brings back the edit Undo took back, after Puck echoes the re-seed', async () => {
  const { live, binding } = await open();
  type(binding, '<p>Helloq</p>');
  binding.undo.undo();
  reseedAndEcho(binding);
  binding.undo.redo();
  expect(bodies(live.doc)).toEqual(['<p>Helloq</p>', '<p>far</p>']);
});

it('Redo twice brings back both edits two Undos took back, each Undo and Redo echoed', async () => {
  const { live, binding } = await open();
  type(binding, '<p>Helloq</p>');
  type(binding, '<p>Helloqr</p>');
  const steps: [() => void, string][] = [
    [() => binding.undo.undo(), '<p>Helloq</p>'],
    [() => binding.undo.undo(), '<p>Hello</p>'],
    [() => binding.undo.redo(), '<p>Helloq</p>'],
    [() => binding.undo.redo(), '<p>Helloqr</p>'],
  ];
  for (const [step, body] of steps) {
    step();
    reseedAndEcho(binding);
    expect(bodies(live.doc)[0]).toBe(body);
  }
});

it("Undo and Redo take back and bring back only the user's edit while a teammate keeps typing", async () => {
  const { fake, live, binding } = await open();
  let theirs = 'far';
  /** The teammate types one more key into t2; Puck is re-seeded with it and echoes it. */
  const teammateTypes = (key: string) => {
    theirs += key;
    fake.parentEdit(live.docKey, (doc) => {
      doc.getMap<Y.Map<Y.Map<unknown>>>('blocks').get('t2')?.get('props')?.set('body', `<p>${theirs}</p>`);
    });
    reseedAndEcho(binding);
  };
  type(binding, '<p>Helloq</p>');
  teammateTypes('a');
  binding.undo.undo();
  // Undo takes back the user's key and none of the teammate's.
  expect(bodies(live.doc)).toEqual(['<p>Hello</p>', '<p>fara</p>']);
  reseedAndEcho(binding);
  teammateTypes('b');
  binding.undo.redo();
  // Redo brings back exactly the user's key, over the teammate's newer keys.
  expect(bodies(live.doc)).toEqual(['<p>Helloq</p>', '<p>farab</p>']);
  reseedAndEcho(binding);
  teammateTypes('c');
  binding.undo.undo();
  expect(bodies(live.doc)).toEqual(['<p>Hello</p>', '<p>farabc</p>']);
  reseedAndEcho(binding);
  // Nothing of the teammate's is on the user's stack: a further Undo takes back nothing.
  binding.undo.undo();
  expect(bodies(live.doc)).toEqual(['<p>Hello</p>', '<p>farabc</p>']);
});
