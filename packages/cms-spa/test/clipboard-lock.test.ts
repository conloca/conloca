import { expect, it } from 'bun:test';
import { freeClipboard, holdClipboard } from '../.storybook/clipboard-lock.js';

/** Asks for the clipboard as `turn`, and notes in `log` when it gets it or is refused. */
const ask = (log: string[], turn: string) =>
  holdClipboard(turn).then(
    () => log.push(turn),
    () => log.push(`${turn} refused`),
  );

it('gives the clipboard to one story at a time, in the order they asked', async () => {
  const log: string[] = [];
  const asked = ['a', 'b', 'c'].map((turn) => ask(log, turn));
  await asked[0];
  await Bun.sleep(1);
  expect(log).toEqual(['a']);
  freeClipboard('a');
  await asked[1];
  await Bun.sleep(1);
  expect(log).toEqual(['a', 'b']);
  freeClipboard('b');
  await asked[2];
  expect(log).toEqual(['a', 'b', 'c']);
  freeClipboard('c');
});

it('skips a story that ended while it waited', async () => {
  const log: string[] = [];
  const asked = ['holds', 'ended', 'next'].map((turn) => ask(log, turn));
  await asked[0];
  freeClipboard('ended');
  await Bun.sleep(1);
  expect(log).toEqual(['holds']);
  freeClipboard('holds');
  await Promise.all(asked);
  expect(log).toEqual(['holds', 'ended refused', 'next']);
  freeClipboard('next');
});

it('frees nothing for a story whose turn is over', async () => {
  const log: string[] = [];
  const asked = ['late', 'holds', 'waits'].map((turn) => ask(log, turn));
  freeClipboard('late');
  await asked[1];
  freeClipboard('late');
  await Bun.sleep(1);
  expect(log).toEqual(['late refused', 'holds']);
  freeClipboard('holds');
  await asked[2];
  freeClipboard('waits');
});
