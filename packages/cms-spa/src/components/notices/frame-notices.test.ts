import { describe, expect, test } from 'bun:test';
import { decisionCount, type FrameNotice, frameNotices } from './frame-notices.js';

const notice = (id: string, kind: FrameNotice['kind']): FrameNotice => ({ id, kind, tone: 'warning', text: id });

describe('frameNotices', () => {
  test('frameNotices never folds held, unsaved, conflict or overwrite', () => {
    const rows = frameNotices([
      notice('live', 'live'),
      notice('cached', 'cached'),
      notice('overwrite', 'overwrite'),
      notice('conflicts', 'conflicts'),
      notice('unsaved', 'unsaved'),
      notice('held', 'held'),
    ]);
    expect(rows.pinned.map((pinned) => pinned.kind)).toEqual(['held', 'unsaved', 'conflicts', 'overwrite']);
    expect(rows.first?.id).toBe('cached');
    expect(rows.more.map((folded) => folded.id)).toEqual(['live']);
  });

  test('a single conflict says 1 field needs a decision', () => {
    expect(decisionCount(1)).toBe('1 field needs a decision');
    expect(decisionCount(3)).toBe('3 fields need a decision');
  });

  test('several overwrites become one line', () => {
    const first = notice('a', 'overwrite');
    const second = notice('b', 'overwrite');
    const rows = frameNotices([first, notice('held', 'held'), second]);
    expect(rows.pinned.map((pinned) => pinned.id)).toEqual(['held', 'overwrites']);
    expect(rows.pinned[1]?.text).toBe('2 fields changed by teammates');
    expect(rows.pinned[1]?.items).toEqual([first, second]);
    expect(rows.first).toBeNull();
  });

  test('the overwrite line keeps its key when two drop to one', () => {
    const first = notice('a', 'overwrite');
    const two = frameNotices([first, notice('b', 'overwrite')]).pinned[0];
    const one = frameNotices([first]).pinned[0];
    expect(one?.id).toBe(two?.id);
    expect(one?.text).toBe('a');
  });
});
