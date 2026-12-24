import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { tokenizeBody } from '../../src/merge/body.js';
import { applyAnchorValue, MDX_MAX_EDIT_LENGTH, mergeContent } from '../../src/merge/index.js';
import { splitMdx } from '../../src/merge/mdx.js';

const h = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 16);
const fm = (title: string) => `---\ntitle: ${title}\nmodified: '2026-11-05T09:00:00.000Z'\n---\n\n`;
const mdx = (base: string, ours: string, theirs: string) => mergeContent({ kind: 'mdx', base, ours, theirs });
const section = (z: string, a: string, m: string) => `---\nzeta: ${z}\nalpha: ${a}\nmodified: '${m}'\n---\n\nA`;
const indented = (title: string, extra: string) => `---\ntitle: ${title}\ntags:\n  - a\n  - b\n${extra}---\n\nA`;
const page = (yaml: string) => `---\n${yaml}---\n\nA`;
const list = (a: string, b: string) => `- ${a}\n\n- ${b}`;
const bigBody = (p: string) => Array.from({ length: 3000 }, (_, i) => `${p}${i}`).join('\n\n');
const crlf = (title: string, description: string) =>
  `---\r\ntitle: ${title}\r\ndescription: ${description}\r\n---\r\n\r\nA`;

describe('tokenizeBody and splitMdx', () => {
  it('splits into byte-exact tokens with normalized keys', () => {
    const body = '\n\nA\r\n\r\nB\n \n\nC\n';
    const tokens = tokenizeBody(body);
    expect(tokens.map((t) => t.raw).join('')).toBe(body);
    expect(tokens.map((t) => t.key)).toEqual(['A', 'B', 'C']);
    expect(tokenizeBody('')).toEqual([]);
  });
  it('splits a frontmatter section from the body', () => {
    const text = `${fm('T')}Body`;
    expect(splitMdx(text)).toEqual({
      section: fm('T'),
      frontmatter: { title: 'T', modified: '2026-11-05T09:00:00.000Z' },
      parsed: true,
      body: 'Body',
    });
    expect(splitMdx('---\n[\n---\nX')).toEqual({
      section: '---\n[\n---\n',
      frontmatter: null,
      parsed: false,
      body: 'X',
    });
    expect(splitMdx('No front')).toEqual({ section: '', frontmatter: null, parsed: true, body: 'No front' });
  });
});

describe('mergeContent kind mdx', () => {
  it('merges frontmatter fields separately from the body', () => {
    expect(mdx(`${fm('T')}One\n\nTwo\n`, `${fm('T2')}One\n\nTwo\n`, `${fm('T')}One\n\nTwo changed\n`)).toEqual({
      kind: 'merged',
      value: `${fm('T2')}One\n\nTwo changed\n`,
    });
  });
  it('does not clash when a paragraph is inserted above an edit', () => {
    expect(mdx('A\n\nB\n\nC', 'A\n\nNEW\n\nB\n\nC', 'A\n\nB\n\nC2')).toEqual({
      kind: 'merged',
      value: 'A\n\nNEW\n\nB\n\nC2',
    });
  });
  it('anchors a same-block clash on the base block hash and keeps ours', () => {
    expect(mdx('A\n\nB', 'A\n\nB1', 'A\n\nB2')).toEqual({
      kind: 'conflict',
      value: 'A\n\nB1',
      conflicts: [{ anchor: `body#${h('B')}`, base: 'B', ours: 'B1', theirs: 'B2' }],
    });
  });
  it('suffixes repeated base blocks and multi-block regions', () => {
    expect(mdx('X\n\nA\n\nX', 'X\n\nA\n\nX1', 'X\n\nA\n\nX2')).toEqual({
      kind: 'conflict',
      value: 'X\n\nA\n\nX1',
      conflicts: [{ anchor: `body#${h('X')}~1`, base: 'X', ours: 'X1', theirs: 'X2' }],
    });
    expect(mdx('A\n\nB\n\nC', 'A\n\nQ', 'A\n\nR')).toEqual({
      kind: 'conflict',
      value: 'A\n\nQ',
      conflicts: [{ anchor: `body#${h('B')}+2`, base: 'B\n\nC', ours: 'Q', theirs: 'R' }],
    });
  });
  it('anchors an insert/insert clash on the preceding base block', () => {
    expect(mdx('A\n\nB', 'A\n\nX\n\nB', 'A\n\nY\n\nB')).toEqual({
      kind: 'conflict',
      value: 'A\n\nX\n\nB',
      conflicts: [{ anchor: `body@after#${h('A')}`, base: '', ours: 'X', theirs: 'Y' }],
    });
    expect(mdx('A', 'X\n\nA', 'Y\n\nA')).toEqual({
      kind: 'conflict',
      value: 'X\n\nA',
      conflicts: [{ anchor: 'body@start', base: '', ours: 'X', theirs: 'Y' }],
    });
  });
  it('folds a clean insert next to a conflict region into it', () => {
    // Ours' insert at 3 is its own hunk, after the clash over base [1, 3).
    expect(mdx('A\n\nB\n\nC\n\nD', 'A\n\nB1\n\nC\n\nN\n\nD', 'A\n\nX\n\nD')).toEqual({
      kind: 'conflict',
      value: 'A\n\nB1\n\nC\n\nN\n\nD',
      conflicts: [{ anchor: `body#${h('B')}+2`, base: 'B\n\nC', ours: 'B1\n\nC\n\nN', theirs: 'X\n\nN' }],
    });
    // Theirs' insert at 1 is its own hunk, before the clash over base [1, 3).
    expect(mdx('A\n\nB\n\nC', 'A\n\nQ', 'A\n\nN\n\nB\n\nC2')).toEqual({
      kind: 'conflict',
      value: 'A\n\nN\n\nQ',
      conflicts: [{ anchor: `body#${h('B')}+2`, base: 'B\n\nC', ours: 'N\n\nQ', theirs: 'N\n\nB\n\nC2' }],
    });
  });
  it('folds a clean replace touching a conflict region into it', () => {
    // Theirs' D→D2 is its own hunk right after the clash over base [1, 3).
    expect(mdx('A\n\nB\n\nC\n\nD', 'A\n\nQ\n\nD', 'A\n\nB2\n\nC\n\nD2')).toEqual({
      kind: 'conflict',
      value: 'A\n\nQ\n\nD2',
      conflicts: [{ anchor: `body#${h('B')}+3`, base: 'B\n\nC\n\nD', ours: 'Q\n\nD2', theirs: 'B2\n\nC\n\nD2' }],
    });
  });
  it('keeps a clean edit apart from a conflict when a base block lies between them', () => {
    expect(mdx('A\n\nB\n\nC\n\nD\n\nE', 'A\n\nB1\n\nC\n\nD\n\nE', 'A\n\nB2\n\nC\n\nD2\n\nE')).toEqual({
      kind: 'conflict',
      value: 'A\n\nB1\n\nC\n\nD2\n\nE',
      conflicts: [{ anchor: `body#${h('B')}`, base: 'B', ours: 'B1', theirs: 'B2' }],
    });
  });
  it('anchors a frontmatter clash as frontmatter.<key>', () => {
    const r = mdx(`${fm('T')}A`, `${fm('T2')}A`, `${fm('T3')}A`);
    expect(r).toEqual({
      kind: 'conflict',
      value: `${fm('T2')}A`,
      conflicts: [{ anchor: 'frontmatter.title', base: 'T', ours: 'T2', theirs: 'T3' }],
    });
  });
  it('treats null and a missing frontmatter meta key as cleared', () => {
    const r = mdx(
      '---\ntitle: T\ndescription: D\n---\n\nA',
      '---\ntitle: T\ndescription: null\n---\n\nA',
      '---\ntitle: T2\ndescription: D\n---\n\nA',
    );
    expect(r).toEqual({ kind: 'merged', value: '---\ntitle: T2\n---\n\nA' });
  });
  it('never clashes on modified in frontmatter', () => {
    const r = mdx(
      `${fm('T')}A\n\nB`,
      `${fm('T').replace('09:00', '10:00')}A1\n\nB`,
      `${fm('T').replace('09:00', '11:00')}A\n\nB1`,
    );
    expect(r).toEqual({ kind: 'merged', value: `${fm('T').replace('09:00', '11:00')}A1\n\nB1` });
  });
  it('keeps merging the body when one side has unparseable YAML', () => {
    expect(mdx(`${fm('T')}A\n\nB`, '---\n[\n---\n\nA1\n\nB', `${fm('T2')}A\n\nB2`)).toEqual({
      kind: 'conflict',
      value: '---\n[\n---\n\nA1\n\nB2',
      conflicts: [{ anchor: 'frontmatter', base: fm('T'), ours: '---\n[\n---\n\n', theirs: fm('T2') }],
    });
  });
  it('does not clash every block when one side uses CRLF', () => {
    expect(mdx('A\n\nB\n\nC', 'A\r\n\r\nB1\r\n\r\nC', 'A\n\nB\n\nC2')).toEqual({
      kind: 'merged',
      value: 'A\r\n\r\nB1\r\n\r\nC2',
    });
  });
  it('ignores a final line break difference on the last block', () => {
    expect(mdx('A\n\nB', 'A\n\nB\n', 'A\n\nB2').kind).toBe('merged');
    expect(mdx('A\n\nB\n', 'A\n\nB', 'A\n\nB2\n')).toEqual({ kind: 'merged', value: 'A\n\nB2\n' });
  });
  it('keeps blocks apart when the edited last block gains a follower', () => {
    expect(mdx('A\n\nB', 'A\n\nB\n\nC', 'A\n\nB2')).toEqual({ kind: 'merged', value: 'A\n\nB2\n\nC' });
  });
  it('keeps key order and quoting when rewriting merged frontmatter', () => {
    expect(
      mdx(
        section('1', '1', '2026-01-01T00:00:00.000Z'),
        section('2', '1', '2026-01-02T00:00:00.000Z'),
        section('1', '2', '2026-01-01T00:00:00.000Z'),
      ),
    ).toEqual({ kind: 'merged', value: section('2', '2', '2026-01-02T00:00:00.000Z') });
  });
  it('keeps CRLF line endings when rewriting merged frontmatter', () => {
    expect(mdx(crlf('T', 'D'), crlf('T1', 'D'), crlf('T', 'D2'))).toEqual({ kind: 'merged', value: crlf('T1', 'D2') });
  });
  it('quotes a timestamp added by one side when the frontmatter is rewritten', () => {
    expect(
      mdx(
        '---\ntitle: T\n---\n\nA',
        '---\ntitle: T2\n---\n\nA',
        "---\ntitle: T\nmodified: '2026-01-02T00:00:00.000Z'\n---\n\nA",
      ),
    ).toEqual({
      kind: 'merged',
      value: "---\ntitle: T2\nmodified: '2026-01-02T00:00:00.000Z'\n---\n\nA",
    });
  });
  it('keeps the quoting of dates and date-times the merge leaves alone', () => {
    const dates = "date: 2024-01-01\nquoted: '2024-01-01'\nat: 2024-01-01T10:00:00Z\n";
    expect(
      mdx(
        `---\ntitle: T\n${dates}---\n\nA`,
        `---\ntitle: T2\n${dates}---\n\nA`,
        `---\ntitle: T\n${dates}x: 1\n---\n\nA`,
      ),
    ).toEqual({ kind: 'merged', value: `---\ntitle: T2\n${dates}x: 1\n---\n\nA` });
  });
  it.each([
    ['ours changed another key', 'title: T2', 'x: 1\n'],
    ['only ours changed the front matter', 'title: T2', ''],
  ])('keeps the lines upstream commented on a key whose value it left alone (%s)', (_name, oursTitle, theirsAdds) => {
    const base = '---\ntitle: T\ndate: 2024-01-01\nd: x\n---\n\nA';
    const theirs = `---\ntitle: T\n# upstream note\ndate: 2024-01-01 # inline\nd: x\n${theirsAdds}---\n\nA`;
    expect(mdx(base, base.replace('title: T', oursTitle), theirs)).toEqual({
      kind: 'merged',
      value: theirs.replace('title: T', oursTitle),
    });
  });
  describe('upstream comments the merge keeps where it can place them', () => {
    const base = '---\ntitle: T\ndate: 2024-01-01\nd: x\n---\n\nA';
    const ours = base.replace('title: T', 'title: T2');
    it.each([
      ['a comment set apart by a blank line', 'date: 2024-01-01\n', 'date: 2024-01-01\n\n# loose note\n\n'],
      ['a comment after the last key', 'd: x\n', 'd: x\n# the end\n'],
      ['comments on a key whose value ours changed', 'title: T\n', '# about the title\ntitle: T # inline\n'],
      ['a key upstream added, with its comment', 'd: x\n', 'd: x\n# added upstream\nadded: 1\n'],
    ])('%s', (_name, from, to) => {
      const theirs = base.replace(from, to);
      expect(mdx(base, ours, theirs)).toEqual({ kind: 'merged', value: theirs.replace('title: T', 'title: T2') });
    });
    it('in a CRLF file, with its line ends', () => {
      const theirs = base.replace('date: 2024-01-01\n', '# upstream note\ndate: 2024-01-01 # inline\n');
      const [b, o, t, merged] = [base, ours, theirs, theirs.replace('title: T', 'title: T2')].map((text) =>
        text.replaceAll('\n', '\r\n'),
      );
      expect(mdx(b ?? '', o ?? '', t ?? '')).toEqual({ kind: 'merged', value: merged });
    });
  });
  describe('reports a clash where an upstream comment cannot be kept', () => {
    const base = '---\ntitle: T # inline\ndate: 2024-01-01\ntags:\n  - a\n---\n\nA';
    it.each([
      [
        'ours deleted the key it sits above',
        'date: 2024-01-01\n',
        '',
        'date: 2024-01-01\n',
        '# when\ndate: 2024-01-01\n',
      ],
      [
        'ours deleted the key it sits after',
        'date: 2024-01-01\n',
        '',
        'date: 2024-01-01\n',
        'date: 2024-01-01 # when\n',
      ],
      [
        'ours changed the same comment',
        'title: T # inline',
        'title: T # mine',
        'title: T # inline',
        'title: T # theirs',
      ],
      ['ours changed the comment lines above', 'title: T', '# mine\ntitle: T', 'title: T', '# theirs\ntitle: T'],
      ['ours changed a multi-line value', '  - a\n', '  - b\n', '  - a\n', '  # theirs\n  - a\n'],
      ['ours changed the comment after the last key', '  - a\n', '  - a\n# mine\n', '  - a\n', '  - a\n# theirs\n'],
    ])('%s', (_name, from, mine, upstreamFrom, upstreamTo) => {
      const ours = base.replace(from, mine);
      const theirs = base.replace(upstreamFrom, upstreamTo);
      const r = mdx(base, ours, theirs);
      // Ours wins: the merged text is ours, the clash only says so.
      expect(r.value).toBe(ours);
      expect(r.kind === 'conflict' && r.conflicts).toEqual([
        {
          anchor: 'frontmatter',
          base: splitMdx(base).section,
          ours: splitMdx(ours).section,
          theirs: splitMdx(theirs).section,
        },
      ]);
    });
    it('but not where both sides made the same comment change', () => {
      const both = base.replace('title: T # inline', '# note\ntitle: T # same');
      expect(mdx(base, both.replace('  - a', '  - b'), both)).toEqual({
        kind: 'merged',
        value: both.replace('  - a', '  - b'),
      });
    });
    it.each([
      ['ours deleted a commented key upstream left alone', '# about d\nd: x\n', ''],
      ['ours changed a comment upstream left alone', 'title: T # c\n', 'title: T2 # mine\n'],
    ])('nor where %s', (_name, from, mine) => {
      const start = '---\ntitle: T # c\n# about d\nd: x\ne: 1\n---\n\nA';
      const ours = start.replace(from, mine);
      expect(mdx(start, ours, start.replace('e: 1', 'e: 2'))).toEqual({
        kind: 'merged',
        value: ours.replace('e: 1', 'e: 2'),
      });
    });
  });
  describe('front matter lines both sides changed', () => {
    it.each([
      [
        'a key upstream added in the middle',
        't: 1\nd: 1\n',
        't: 2\nd: 1\n',
        't: 1\nn: 1\nd: 1\n',
        't: 2\nn: 1\nd: 1\n',
      ],
      ['a key upstream added first', 't: 1\nd: 1\n', 't: 1\nd: 2\n', 'n: 1\nt: 1\nd: 1\n', 'n: 1\nt: 1\nd: 2\n'],
      [
        'a key upstream added under a comment set apart by a blank line',
        't: 1\nd: 1\n',
        't: 2\nd: 1\n',
        't: 1\n\n# apart\n\nn: 1\nd: 1\n',
        't: 2\n\n# apart\n\nn: 1\nd: 1\n',
      ],
      [
        'a key upstream added last under a comment set apart',
        't: 1\nd: 1\n',
        't: 2\nd: 1\n',
        't: 1\nd: 1\n\n# apart\n\nn: 1\n',
        't: 2\nd: 1\n\n# apart\n\nn: 1\n',
      ],
      [
        'a key upstream added after one ours deleted',
        't: 1\nd: 1\ne: 1\n',
        't: 1\ne: 1\n',
        't: 1\nd: 1\nn: 1\ne: 1\n',
        't: 1\nn: 1\ne: 1\n',
      ],
      [
        'a key each side added at one place',
        't: 1\nd: 1\n',
        't: 1\no: 1\nd: 1\n',
        't: 1\nn: 1\nd: 1\n',
        't: 1\no: 1\nn: 1\nd: 1\n',
      ],
      ['an order upstream changed', 't: 1\nd: 1\n', 't: 2\nd: 1\n', 'd: 1\nt: 1\n', 'd: 1\nt: 2\n'],
      ['an order ours changed', 't: 1\nd: 1\n', 'd: 1\nt: 1\n', 't: 1\nn: 1\nd: 1\n', 'd: 1\nt: 1\nn: 1\n'],
      [
        'the comment after the last key, once, when upstream adds a key under it',
        't: 1\nd: 1\n# end\n',
        't: 2\nd: 1\n# end\n',
        't: 1\nd: 1\n# end\nadded: 1\n',
        't: 2\nd: 1\n# end\nadded: 1\n',
      ],
      [
        'the comment after the last key, once, when each side adds a key under it',
        't: 1\n# end\n',
        't: 1\n# end\no: 1\n',
        't: 1\n# end\nn: 1\n',
        't: 1\n# end\no: 1\nn: 1\n',
      ],
      ['a comment ours removed after a value', 't: T # c\nd: 1\n', 't: T\nd: 1\n', 't: T # c\nd: 2\n', 't: T\nd: 2\n'],
      [
        'a comment ours removed on the key upstream changed',
        't: T # c\nd: 1\n',
        't: T\nd: 1\n',
        't: U # c\nd: 1\n',
        't: U\nd: 1\n',
      ],
      ['a comment ours removed above a key', '# c\nt: T\nd: 1\n', 't: T\nd: 1\n', '# c\nt: T\nd: 2\n', 't: T\nd: 2\n'],
      ['a comment ours removed at the end', 't: T\nd: 1\n# c\n', 't: T\nd: 1\n', 't: T\nd: 2\n# c\n', 't: T\nd: 2\n'],
      [
        'a comment each side changed on one key',
        't: T # c\nd: 1\n',
        '# o\nt: T # c\nd: 1\n',
        't: T # n\nd: 1\n',
        '# o\nt: T # n\nd: 1\n',
      ],
      [
        'spacing neither side changed',
        't:   T\nd: 1\ntags: [ a,  b ]\n',
        't:   T\nd: 2\ntags: [ a,  b ]\n',
        't:   T\nd: 1\ntags: [ a,  b ]\nn: 1\n',
        't:   T\nd: 2\ntags: [ a,  b ]\nn: 1\n',
      ],
    ])('keeps %s', (_name, base, ours, theirs, merged) => {
      expect(mdx(page(base), page(ours), page(theirs))).toEqual({ kind: 'merged', value: page(merged) });
    });
    it('keeps an upstream comment on a file both sides created', () => {
      expect(mdx('', page('t: 1\no: 1\n'), page('# note\nt: 1\n'))).toMatchObject({
        value: page('# note\nt: 1\no: 1\n'),
      });
    });
    it('keeps ours and says so where both sides changed one comment, though every value is theirs', () => {
      const [base, ours, theirs] = ['t: T # c\nd: 1\n', 't: T # o\nd: 1\n', 't: T # n\nd: 2\n'].map(page);
      const r = mdx(base ?? '', ours ?? '', theirs ?? '');
      expect(r.value).toBe(page('t: T # o\nd: 2\n'));
      expect(r.kind === 'conflict' && r.conflicts.map((c) => [c.anchor, c.theirs])).toEqual([
        ['frontmatter', '---\nt: T # n\nd: 2\n---\n\n'],
      ]);
    });

    const MIXED = 't: 1\r\nd: 1\n# c\r\ne: 1\n';
    it.each([
      [
        'an upstream edit',
        MIXED.replace('t: 1', 't: 2'),
        MIXED.replace('e: 1', 'e: 2'),
        MIXED.replace('t: 1', 't: 2').replace('e: 1', 'e: 2'),
      ],
      [
        'a key upstream added',
        MIXED.replace('t: 1', 't: 2'),
        MIXED.replace('d: 1\n', 'd: 1\nn: 1\n'),
        MIXED.replace('t: 1', 't: 2').replace('d: 1\n', 'd: 1\nn: 1\n'),
      ],
    ])('keeps the line end of each line of a front matter that mixes them, with %s', (_name, ours, theirs, merged) => {
      expect(mdx(page(MIXED), page(ours), page(theirs))).toEqual({ kind: 'merged', value: page(merged) });
    });
    it('keeps the mixed line ends when a picked value is written', () => {
      expect(
        applyAnchorValue({ kind: 'mdx', doc: page(MIXED), anchor: 'frontmatter.d', expected: 1, value: 2 }),
      ).toEqual({
        ok: true,
        doc: page(MIXED.replace('d: 1', 'd: 2')),
      });
    });

    it('merges a front matter with a lone CR line end line by line', () => {
      const base = 't: T # c\rd: 1\ne: 1\n';
      const theirs = '# note\nt: T # c\rd: 2\ne: 1\n';
      expect(mdx(page(base), page(base.replace('e: 1', 'e: 2')), page(theirs))).toEqual({
        kind: 'merged',
        value: page(theirs.replace('e: 1', 'e: 2')),
      });
    });
    it('reports a clash where a comment upstream added to a flow mapping is lost', () => {
      const [base, ours, theirs] = ['{t: 1, d: 1}\n', '{t: 2, d: 1}\n', '# note\n{t: 1, d: 1}\n'].map(page);
      const r = mdx(base ?? '', ours ?? '', theirs ?? '');
      expect(r.value).toBe(ours ?? '');
      expect(r.kind === 'conflict' && r.conflicts.map((c) => c.anchor)).toEqual(['frontmatter']);
      expect(mdx(base ?? '', ours ?? '', page('{t: 1, d: 2}\n'))).toEqual({
        kind: 'merged',
        value: page('{ t: 2, d: 2 }\n'),
      });
    });

    it('reports one clash for a key ours deleted and upstream changed and commented', () => {
      const r = mdx(page('t: 1\nd: 1\n'), page('t: 1\n'), page('t: 1\n# note\nd: 2\n'));
      expect(r).toEqual({
        kind: 'conflict',
        value: page('t: 1\n'),
        conflicts: [{ anchor: 'frontmatter.d', base: 1, ours: undefined, theirs: 2 }],
      });
    });
    it('puts upstream comments back over a clash without undoing the other edits of ours', () => {
      const base = page('t: 1 # c\nd: 1\ntags:\n  - a\ne: 1\n');
      const ours = page('t: 2 # o\ntags:\n  - a\ne: 2\n');
      const theirs = page('t: 1 # n\n# when\nd: 1\ntags:\n  - a\ne: 1\nx: 1\n');
      const r = mdx(base, ours, theirs);
      const merged = page('t: 2 # o\ntags:\n  - a\ne: 2\nx: 1\n');
      expect(r.value).toBe(merged);
      const [clash, ...others] = r.kind === 'conflict' ? r.conflicts : [];
      expect(others).toEqual([]);
      const picked = applyAnchorValue({
        kind: 'mdx',
        doc: r.value,
        anchor: clash?.anchor ?? '',
        expected: splitMdx(merged).section,
        value: clash?.theirs,
      });
      expect(picked).toEqual({ ok: true, doc: page('t: 2 # n\n# when\nd: 1\ntags:\n  - a\ne: 2\nx: 1\n') });
    });
  });
  it('leaves untouched frontmatter values byte for byte when rewriting', () => {
    const long = 'word '.repeat(30).trim();
    const fmText = (title: string, extra: string) =>
      `---\ntitle: ${title}\ndescription: ${long}\ntags:\n- a\n- b\n${extra}---\n\nA`;
    expect(mdx(fmText('T', ''), fmText('T2', ''), fmText('T', 'x: 1\n'))).toEqual({
      kind: 'merged',
      value: fmText('T2', 'x: 1\n'),
    });
    expect(mdx(indented('T', ''), indented('T2', ''), indented('T', 'x: 1\n'))).toEqual({
      kind: 'merged',
      value: indented('T2', 'x: 1\n'),
    });
  });
  it('keeps a re-indented first line of a block', () => {
    expect(mdx('A\n\nB\n\nC', 'A\n\n  B\n\nC', 'A\n\nB\n\nC2')).toEqual({ kind: 'merged', value: 'A\n\n  B\n\nC2' });
  });
  it('leaves no dangling separator when the last block is deleted', () => {
    expect(mdx('A\n\nB\n\nC', 'A2\n\nB\n\nC', 'A\n\nB')).toEqual({ kind: 'merged', value: 'A2\n\nB' });
    expect(mdx('A\n\nB\n', 'A2\n\nB\n', 'A\n')).toEqual({ kind: 'merged', value: 'A2\n' });
  });
  it('keeps a loose list as one block', () => {
    expect(mdx(`${list('a', 'b')}\n\nP`, `${list('a2', 'b')}\n\nP`, `${list('a', 'b')}\n\nP2`)).toEqual({
      kind: 'merged',
      value: `${list('a2', 'b')}\n\nP2`,
    });
    expect(mdx(`P\n\n${list('a', 'b')}`, `P\n\n${list('a1', 'b')}`, `P\n\n${list('a', 'b2')}`)).toEqual({
      kind: 'conflict',
      value: `P\n\n${list('a1', 'b')}`,
      conflicts: [
        { anchor: `body#${h(list('a', 'b'))}`, base: list('a', 'b'), ours: list('a1', 'b'), theirs: list('a', 'b2') },
      ],
    });
  });
  it('keeps a fence with blank lines and a JSX element as one block each', () => {
    const body = 'a\n\n```\nx\n\ny\n```\n\n<Box>\n\ntext\n\n</Box>\n\nb\n';
    expect(tokenizeBody(body).map((t) => t.key)).toEqual(['a', '```\nx\n\ny\n```', '<Box>\n\ntext\n\n</Box>', 'b']);
  });
  it('caps diff cost and reports one whole-body conflict', () => {
    const r = mdx(bigBody('b'), bigBody('o'), bigBody('t'));
    expect(r.kind === 'conflict' && r.conflicts).toEqual([
      { anchor: `body#${h('b0')}+3000`, base: bigBody('b'), ours: bigBody('o'), theirs: bigBody('t') },
    ]);
    expect(r.value).toBe(bigBody('o'));
    expect(MDX_MAX_EDIT_LENGTH).toBe(1000);
  });
  it('reports hundreds of clashes in a large body just under the cost cap', () => {
    // 100k blocks (about 790 KB) with 490 clashing blocks per side: each side's diff stays under the cap.
    const blocks = Array.from({ length: 100_000 }, (_, i) => `p${i}`);
    const side = (tag: string) => blocks.map((b, i) => (i % 200 === 7 && i < 98_000 ? `${tag}${i}` : b)).join('\n\n');
    const r = mdx(blocks.join('\n\n'), side('o'), side('t'));
    expect(r.kind === 'conflict' && r.conflicts.length).toBe(490);
    expect(r.kind === 'conflict' && r.conflicts[0]).toEqual({
      anchor: `body#${h('p7')}`,
      base: 'p7',
      ours: 'o7',
      theirs: 't7',
    });
  });
  it('returns an untouched side byte for byte', () => {
    const base = 'A\n\n\nB\n';
    const edited = 'A\n\n\nB2\n';
    expect(mdx(base, edited, base)).toEqual({ kind: 'merged', value: edited });
    expect(mdx(base, base, edited)).toEqual({ kind: 'merged', value: edited });
  });
  it('rejects non-string sides', () => {
    expect(() => mergeContent({ kind: 'mdx', base: 'A', ours: {}, theirs: 'A' })).toThrow(TypeError);
  });
});
