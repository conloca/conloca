import { describe, expect, test } from 'bun:test';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { evaluateMDXToComponent } from '../mdx/evaluate.js';
import { defineFragmentComponents } from '../mdx/vocabulary.js';
import { fragmentHeadingIds, outlineIdFor } from '../render.js';

/**
 * A fragment's outline is the list of its headings, produced while the MDX is
 * already being parsed. It exists so every surface reads the same list from the
 * same code: the published page and every editing surface render through
 * `evaluate.ts`. A second extraction pass —
 * scanning rendered HTML in a browser, say — is what these tests exist to keep
 * out, because two passes drift and only one of them is ever looked at.
 */

async function outlineOf(mdx: string) {
  const { outline, error } = await evaluateMDXToComponent(mdx);
  if (error) throw error;
  return outline;
}

async function markupOf(mdx: string): Promise<string> {
  const { Component, error } = await evaluateMDXToComponent(mdx);
  if (error || !Component) return '';
  return renderToStaticMarkup(createElement(Component));
}

describe('fragment outline', () => {
  test('collects headings in document order with their depth', async () => {
    const outline = await outlineOf('## First\n\ntext\n\n### Nested\n\n## Second');

    expect(outline).toEqual([
      { depth: 2, id: 'first', text: 'First' },
      { depth: 3, id: 'nested', text: 'Nested' },
      { depth: 2, id: 'second', text: 'Second' },
    ]);
  });

  test('a fragment with no headings has an empty outline', async () => {
    expect(await outlineOf('Just a paragraph.')).toEqual([]);
  });

  /**
   * The invariant the whole design rests on: the id in the outline is the id on
   * the heading. If these can disagree, a contents link points at nothing.
   */
  test('every outline id is the id rendered on its heading', async () => {
    const mdx = "## Here's how it works in practice:\n\n## Second one\n\n## Über uns";
    const outline = await outlineOf(mdx);
    const markup = await markupOf(mdx);

    expect(outline.length).toBe(3);
    for (const heading of outline) {
      expect(markup).toContain(`id="${heading.id}"`);
    }
  });

  test('a heading in any script gets a readable id that does not depend on its position', async () => {
    const outline = await outlineOf('## Über uns\n\n## Café résumé\n\n## Привет мир\n\n## 你好');

    expect(outline.map((h) => h.id)).toEqual(['über-uns', 'café-résumé', 'привет-мир', '你好']);
    expect((await outlineOf('## Контакты'))[0]?.id).toBe('контакты');
    expect((await outlineOf('## Новости\n\n## Контакты'))[1]?.id).toBe('контакты');
  });

  test('de-duplicates repeated heading text', async () => {
    const outline = await outlineOf('## Same\n\n## Same\n\n## Same');

    expect(outline.map((h) => h.id)).toEqual(['same', 'same-1', 'same-2']);
  });

  test('a heading with no sluggable characters still gets a usable id', async () => {
    const outline = await outlineOf('## !!!\n\n## ???');

    expect(outline.map((h) => h.id)).toEqual(['section', 'section-1']);
    for (const heading of outline) {
      expect(heading.id).not.toBe('');
    }
  });

  test('flattens inline markup when reading a heading, and ids come from the text', async () => {
    const outline = await outlineOf('## A **bold** word and `code`');

    expect(outline[0]?.text).toBe('A bold word and code');
    expect(outline[0]?.id).toBe('a-bold-word-and-code');
  });

  /**
   * A heading authored as literal JSX survives `remarkRehype`'s passThrough as
   * an mdxJsxElement rather than a plain element. The browser script this
   * module replaces saw it (it queried rendered HTML), so dropping it here
   * would be a regression rather than a limitation.
   */
  test('collects a heading written as literal JSX', async () => {
    const outline = await outlineOf('## Markdown one\n\n<h2>Written as JSX</h2>');

    expect(outline.map((h) => h.text)).toEqual(['Markdown one', 'Written as JSX']);
    expect(outline[1]?.depth).toBe(2);
  });

  test('respects an id the author already put on a heading', async () => {
    const outline = await outlineOf('<h2 id="chosen-by-hand">Titled</h2>');

    expect(outline[0]?.id).toBe('chosen-by-hand');
  });

  test('a generated id never takes an id the author wrote', async () => {
    const outline = await outlineOf('<h2 id="same">Hand</h2>\n\n## Same');

    expect(outline.map((h) => h.id)).toEqual(['same', 'same-1']);
  });
});

function Section({ id, children }: { id?: unknown; children?: ReactNode }) {
  return createElement('section', { id: typeof id === 'string' ? id : undefined }, children);
}

function Note({ children }: { children?: ReactNode }) {
  return createElement('aside', null, children);
}

const outlined = defineFragmentComponents({
  components: { Note, Section },
  outline: { Section: { id: 'id', text: 'label' } },
});

async function evaluated(mdx: string) {
  const result = await evaluateMDXToComponent(mdx, outlined);
  if (result.error) throw result.error;
  return result;
}

describe('component outline', () => {
  test('lists the declared components in document order, nested ones included', async () => {
    const { componentOutline } = await evaluated(
      '<Section id="one" label="First’s part">\n\n## Heading\n\n</Section>\n\n<Note>\n\n<Section id="two" label="Second">\n\nx\n\n</Section>\n\n</Note>',
    );

    expect(componentOutline).toEqual([
      { component: 'Section', id: 'one', text: 'First’s part' },
      { component: 'Section', id: 'two', text: 'Second' },
    ]);
  });

  test('keeps components out of the heading outline', async () => {
    const { outline } = await evaluated('<Section id="one" label="First">\n\n## Heading\n\n</Section>');

    expect(outline).toEqual([{ depth: 2, id: 'heading', text: 'Heading' }]);
  });

  test('every entry id is the id the component renders, even with the attribute written twice', async () => {
    const results = await Promise.all(
      ['<Section id="here" label="Here">x</Section>', '<Section id="old" id="here" label="Here">x</Section>'].map(
        evaluated,
      ),
    );
    for (const { Component, componentOutline } of results) {
      if (!Component) throw new Error('no component');

      expect(componentOutline[0]?.id).toBe('here');
      expect(renderToStaticMarkup(createElement(Component))).toContain('id="here"');
    }
  });

  test('skips an entry unless both props are non-empty strings after the attribute gate', async () => {
    const { componentOutline } = await evaluated(
      [
        '<Section label="No id">x</Section>',
        '<Section id="no-label">x</Section>',
        '<Section id="" label="Empty id">x</Section>',
        '<Section id="a" label="">x</Section>',
        '<Section id={1} label="Number id">x</Section>',
        '<Section id="b" label={["list"]}>x</Section>',
        '<Section id="c" label={null}>x</Section>',
        '<Section id="d" label="javascript:alert(1)">x</Section>',
        '<Section {...{ id: "e", label: "Spread" }}>x</Section>',
        '<Section id="kept" label="Kept">x</Section>',
      ].join('\n\n'),
    );

    expect(componentOutline).toEqual([{ component: 'Section', id: 'kept', text: 'Kept' }]);
  });

  test('ignores components the vocabulary does not declare as outline entries', async () => {
    const { componentOutline } = await evaluated('<Note id="n" label="Note">x</Note>');

    expect(componentOutline).toEqual([]);
  });

  test('without a declaration there are no component entries', async () => {
    const result = await evaluateMDXToComponent(
      '<Section id="one" label="First">x</Section>',
      defineFragmentComponents({ components: { Section } }),
    );

    expect(result.componentOutline).toEqual([]);
  });

  test('a generated heading id never takes an outlined component’s id', async () => {
    const { outline } = await evaluated('<Section id="same" label="Same">\n\n## Same\n\n</Section>');

    expect(outline.map((h) => h.id)).toEqual(['same-1']);
  });

  const bare = '<Section id="example-1">x</Section>';
  const tag = '<div id="example-1">x</div>';
  const inlineTag = 'Some <span id="example-1">text</span>.';
  const headings = '## Example\n\n## Example\n\n## Beta';
  test.each([
    { anchor: 'a section without a label, before', mdx: `${bare}\n\n${headings}` },
    { anchor: 'a section without a label, after', mdx: `${headings}\n\n${bare}` },
    { anchor: 'a section with an empty label', mdx: `<Section id="example-1" label="">x</Section>\n\n${headings}` },
    { anchor: 'an HTML tag, before', mdx: `${tag}\n\n${headings}` },
    { anchor: 'an HTML tag, after', mdx: `${headings}\n\n${tag}` },
    { anchor: 'an HTML tag inside a line', mdx: `${headings}\n\n${inlineTag}` },
  ])('a repeated heading leaves its id to $anchor', async ({ mdx }) => {
    const { Component, outline } = await evaluated(mdx);
    if (!Component) throw new Error('no component');

    expect(outline.map((h) => h.id)).toEqual(['example', 'example-2', 'beta']);
    const ids = Array.from(renderToStaticMarkup(createElement(Component)).matchAll(/ id="([^"]*)"/g), ([, id]) => id);
    expect(ids.toSorted()).toEqual(['beta', 'example', 'example-1', 'example-2']);
  });

  test('a heading inside a section without a label that has its id gets its own', async () => {
    const { outline } = await evaluated('<Section id="alpha">\n\n## Alpha\n\n</Section>');

    expect(outline.map((h) => h.id)).toEqual(['alpha-1']);
  });

  test('an id nothing is known to render leaves the heading id alone', async () => {
    const { outline } = await evaluated('<Note id="alpha">x</Note>\n\n<Section label="alpha">x</Section>\n\n## Alpha');

    expect(outline.map((h) => h.id)).toEqual(['alpha']);
  });
});

describe('ordered fragment outline', () => {
  test('lists a heading saved in source mode once even when inline JSX shares its start or end', async () => {
    for (const [mdx, depth] of [
      ['<span>Alpha</span>\n===\n', 1],
      ['<span>Alpha</span>\n---\n', 2],
      ['## <span>Alpha</span>\n', 2],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one case at a time keeps a failure attributable.
      const { Component, orderedOutline, outline } = await evaluated(mdx);
      if (!Component) throw new Error('no component');

      const heading = { depth, id: 'alpha', text: 'Alpha' };
      expect(renderToStaticMarkup(createElement(Component))).toContain(`<h${depth} id="alpha"><span>Alpha</span>`);
      expect(outline).toEqual([heading]);
      expect(orderedOutline).toEqual([{ kind: 'heading', ...heading, at: 0, ancestors: [] }]);
    }
  });

  test('keeps both targets when a Setext heading starts with an outlined JSX child', async () => {
    const heading = { kind: 'heading', depth: 2, id: 'alpha', text: 'Alpha' } as const;
    for (const [child, target] of [
      ['<h2 id="inner">Alpha</h2>', { ...heading, id: 'inner' }],
      [
        '<Section\n id="part" label="Part"><span>Alpha</span></Section>',
        { kind: 'component', component: 'Section', id: 'part', text: 'Part' },
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one case at a time keeps a failure attributable.
      const { orderedOutline } = await evaluated(`${child}\n---\n`);

      expect(orderedOutline).toEqual([
        { ...heading, at: 0, ancestors: [] },
        { ...target, at: 0, ancestors: [{ name: 'h2', at: 0 }] },
      ]);
    }
  });

  test('distinguishes a heading before, inside and after a section with identical legacy lists', async () => {
    const heading = { depth: 2, id: 'alpha', text: 'Alpha' };
    const section = { component: 'Section', id: 'old', text: 'Short' };
    const root = { kind: 'heading', ...heading, at: 0, ancestors: [] } as const;
    const entry = { kind: 'component', ...section, at: 0, ancestors: [] } as const;
    const open = '<Section id="old" label="Short">';
    const close = '</Section>';
    for (const [blocks, expected] of [
      [
        ['## Alpha', open, 'Body', close],
        [root, { ...entry, at: 10 }],
      ],
      [
        [open, '## Alpha', close],
        [entry, { ...root, at: 34, ancestors: [{ name: 'Section', at: 0 }] }],
      ],
      [
        [open, 'Body', close, '## Alpha'],
        [entry, { ...root, at: 52 }],
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one case at a time keeps a failure attributable.
      const { outline, componentOutline, orderedOutline } = await evaluated(blocks.join('\n\n'));

      expect(outline).toEqual([heading]);
      expect(componentOutline).toEqual([section]);
      expect(orderedOutline).toEqual(expected);
    }
  });

  test('identifies each enclosing section even when siblings have no contents link', async () => {
    const mdx = [
      '<Section id="outer" label="Outer">',
      '<Section id="first" label="First">',
      '## Alpha',
      '</Section>',
      '<Section id="bare">',
      '## Alpha',
      '</Section>',
      '<Section id="other">',
      '## Alpha',
      '</Section>',
      '</Section>',
    ].join('\n\n');
    const { orderedOutline } = await evaluated(mdx);
    const outer = { name: 'Section', at: 0 };
    const first = mdx.indexOf('<Section id="first"');

    expect(orderedOutline.map((entry) => entry.id)).toEqual(['outer', 'first', 'alpha', 'alpha-1', 'alpha-2']);
    expect(orderedOutline[1]?.at).toBe(first);
    expect(orderedOutline.slice(2).map((entry) => entry.ancestors)).toEqual([
      [outer, { name: 'Section', at: first }],
      [outer, { name: 'Section', at: mdx.indexOf('<Section id="bare"') }],
      [outer, { name: 'Section', at: mdx.indexOf('<Section id="other"') }],
    ]);
  });

  test('keeps authored footnote containment and order but uses the ids assigned in render order', async () => {
    const mdx = [
      'See[^n].',
      '<Section id="old" label="Short">',
      '[^n]: Note.\n\n    ## Alpha',
      '</Section>',
      '## Alpha',
      '[^unused]: Note.\n\n    ## Hidden',
    ].join('\n\n');
    const { Component, orderedOutline, outline } = await evaluated(mdx);
    if (!Component) throw new Error('no component');

    expect(outline.map((entry) => entry.id)).toEqual(['alpha', 'footnote-label', 'alpha-1']);
    expect(orderedOutline.map((entry) => entry.id)).toEqual(['old', 'alpha-1', 'alpha']);
    expect(orderedOutline[1]?.at).toBe(61);
    expect(orderedOutline[1]?.ancestors).toEqual([{ name: 'Section', at: 10 }]);
    expect(orderedOutline[2]?.ancestors).toEqual([]);
    expect(renderToStaticMarkup(createElement(Component))).toContain('<h2 id="alpha-1">Alpha</h2>');
  });

  test('keeps the authored path whether or not an enclosing definition renders', async () => {
    const source = 'See[^inner].\n\n[^outer]: > [^inner]: ## Alpha\n\n## Beta';
    for (const mdx of [source, `${source}\n\nAlso[^outer].`]) {
      // oxlint-disable-next-line no-await-in-loop -- one case at a time keeps a failure attributable.
      const { orderedOutline, outline } = await evaluated(mdx);

      expect(orderedOutline.map(({ id, at, ancestors }) => [id, at, ancestors])).toEqual([
        ['alpha', 36, [{ name: 'blockquote', at: 24 }]],
        ['beta', 46, []],
      ]);
      expect(outline.map(({ id }) => id)).toEqual(['beta', 'footnote-label', 'alpha']);
    }
  });

  test('keeps a component inside its authored list and quote even when neither renders', async () => {
    const mdx = 'See[^inner].\n\n[^outer]: 1. > [^inner]: <Section id="one" label="First" />';
    const { orderedOutline } = await evaluated(mdx);

    expect(orderedOutline.map(({ id, ancestors }) => [id, ancestors])).toEqual([
      [
        'one',
        [
          { name: 'ol', at: 24 },
          { name: 'li', at: 24 },
          { name: 'blockquote', at: 27 },
        ],
      ],
    ]);
  });

  test('reads the last rendered JSX id without changing existing links or the legacy reader', async () => {
    const { Component, orderedOutline, outline } = await evaluated(
      '<h2 id="old" id="current">Alpha</h2>\n\n[Jump](#current)',
    );
    if (!Component) throw new Error('no component');

    expect(outline[0]?.id).toBe('old');
    expect(orderedOutline[0]?.id).toBe('current');
    const html = renderToStaticMarkup(createElement(Component));
    expect(html).toContain('<h2 id="current">Alpha</h2>');
    expect(html).toContain('href="#current"');
  });

  test('keeps the path through nested components, quotes, lists and table cells', async () => {
    const { orderedOutline } = await evaluated(
      [
        '<Note>',
        '<Section id="one" label="First">',
        '> - ## Nested',
        '</Section>',
        '</Note>',
        '| Column |\n| --- |\n| <h3>Cell</h3> |',
      ].join('\n\n'),
    );

    expect(orderedOutline.map((entry) => [entry.id, entry.at, entry.ancestors.map(({ name }) => name)])).toEqual([
      ['one', 8, ['Note']],
      ['nested', 46, ['Note', 'Section', 'blockquote', 'ul', 'li']],
      ['cell', 99, ['table', 'tbody', 'tr', 'td']],
    ]);
  });

  test('distinguishes the table header and body even when rows share a start with their wrapper', async () => {
    const mdx = '| <h2>Title</h2> |\n| --- |\n| First |\n| <h3>Last</h3> |';
    const { orderedOutline } = await evaluated(mdx);

    expect(orderedOutline.map(({ ancestors }) => ancestors.map(({ name, at }) => [name, at]))).toEqual([
      [
        ['table', 0],
        ['thead', 0],
        ['tr', 0],
        ['th', 0],
      ],
      [
        ['table', 0],
        ['tbody', mdx.indexOf('| First')],
        ['tr', mdx.indexOf('| <h3>')],
        ['td', mdx.indexOf('| <h3>')],
      ],
    ]);
  });

  test('keeps old links and reserves later component and JSX ids before slugging duplicate headings', async () => {
    const mdx = [
      '## Intro',
      '<Section id="intro" label="First">',
      '## Intro',
      '</Section>',
      '<h2 id="intro-1">Renamed</h2>',
      '[Jump](#intro-1)',
    ].join('\n\n');
    const { Component, orderedOutline } = await evaluated(mdx);
    if (!Component) throw new Error('no component');

    expect(orderedOutline.map((entry) => entry.id)).toEqual(['intro-2', 'intro', 'intro-3', 'intro-1']);
    expect(fragmentHeadingIds(mdx, outlined)).toEqual(['intro-2', 'intro-3', 'intro-1']);
    const html = renderToStaticMarkup(createElement(Component));
    expect(html).toContain('<h2 id="intro-2">Intro</h2>');
    expect(html).toContain('<section id="intro">');
    expect(html).toContain('<h2 id="intro-3">Intro</h2>');
    expect(html).toContain('<h2 id="intro-1">Renamed</h2>');
    expect(html).toContain('href="#intro-1"');
  });

  test('does not expose a partial outline for a rejected fragment', async () => {
    const result = await evaluateMDXToComponent('## Intro\n\n<Unknown />', outlined);

    expect(result.error).toBeDefined();
    expect(result.orderedOutline).toEqual([]);
  });
});

describe('outlineIdFor', () => {
  test('slugs the text the way headings are slugged', () => {
    expect(outlineIdFor('Git’s safety net', [])).toBe('gits-safety-net');
  });

  test('never returns a taken id, and text with no slug still gets one', () => {
    expect(outlineIdFor('Overview', ['overview', 'overview-1'])).toBe('overview-2');
    expect(outlineIdFor('!!!', [])).toBe('section');
  });
});

describe('fragmentHeadingIds', () => {
  test('lists the ids the outline gives the headings, without rendering', async () => {
    const vocabulary = defineFragmentComponents({
      components: { Section: ({ children }: { children?: ReactNode }) => children },
      outline: { Section: { id: 'id', text: 'label' } },
    });
    const mdx = '<Section id="intro" label="Intro">\n\n## Intro\n\n## Same\n\n## Same\n\n</Section>';

    const { outline } = await evaluateMDXToComponent(mdx, vocabulary);
    expect(fragmentHeadingIds(mdx, vocabulary)).toEqual(outline.map((heading) => heading.id));
    expect(fragmentHeadingIds(mdx, vocabulary)).toEqual(['intro-1', 'same', 'same-1']);
  });

  test('is empty for a fragment the pipeline rejects', () => {
    expect(fragmentHeadingIds('## Title\n\n<Unclosed>')).toEqual([]);
  });
});
