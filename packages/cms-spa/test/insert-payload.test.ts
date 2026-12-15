import { describe, expect, spyOn, test } from 'bun:test';
import { createEditor } from 'lexical';
import {
  buildInsertPayload,
  dispatchInsert,
  type InsertJsxPayload,
} from '../src/components/editor/insert-menu/insert-payload.js';
import { canInsert, type InsertTarget, insertKindOf } from '../src/components/editor/insert-menu/insert-placement.js';
import type { MdxJsxComponentDescriptor, MdxSnippetDescriptor } from '../src/mdx-components.js';

describe('buildInsertPayload', () => {
  test('produces an empty payload for a propless flow descriptor', () => {
    const d: MdxJsxComponentDescriptor = { name: 'FileTree', kind: 'flow', hasChildren: true };
    const out = buildInsertPayload(d);
    expect(out).toEqual({ kind: 'flow', name: 'FileTree', props: {}, children: undefined });
  });

  test('merges defaults.attributes with caller overrides', () => {
    const d: MdxJsxComponentDescriptor = {
      name: 'Card',
      kind: 'flow',
      hasChildren: true,
      props: [{ name: 'title', type: 'string', required: true }],
      defaults: { attributes: { title: 'Default title' } },
    };
    const out = buildInsertPayload(d, { title: 'Overridden' });
    expect(out.props).toEqual({ title: 'Overridden' });
  });

  test('wraps number/boolean values as expression attributes', () => {
    const d: MdxJsxComponentDescriptor = {
      name: 'CardGrid',
      kind: 'flow',
      hasChildren: true,
      props: [{ name: 'stagger', type: 'boolean' }],
      defaults: { attributes: { stagger: true } },
    };
    const out = buildInsertPayload(d);
    expect(out.props.stagger).toEqual({ type: 'expression', value: 'true' });
  });

  test('parses defaults.children as markdown when hasChildren is true', () => {
    const d: MdxJsxComponentDescriptor = {
      name: 'Steps',
      kind: 'flow',
      hasChildren: true,
      defaults: { children: '1. one\n2. two' },
    };
    const out = buildInsertPayload(d);
    const children = out.children as Array<{ type: string }>;
    expect(Array.isArray(children)).toBe(true);
    expect(children[0]?.type).toBe('list');
  });

  test('parses component tags in defaults.children as JSX, the way a loaded fragment parses them', () => {
    const d: MdxJsxComponentDescriptor = {
      name: 'Section',
      kind: 'flow',
      hasChildren: true,
      defaults: { children: '<Eyebrow>01 — Section label</Eyebrow>\n\n<Badge />\n\n## Section title\n' },
    };
    expect(buildInsertPayload(d).children).toMatchObject([
      { type: 'paragraph', children: [{ type: 'mdxJsxTextElement', name: 'Eyebrow' }] },
      { type: 'mdxJsxFlowElement', name: 'Badge' },
      { type: 'heading' },
    ]);
  });

  test.each(['a <b', '{bad'])(
    'a default body %p that cannot parse inserts the component with an empty body',
    (body) => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const d: MdxJsxComponentDescriptor = {
          name: 'Section',
          kind: 'flow',
          hasChildren: true,
          defaults: { children: body },
        };
        expect(buildInsertPayload(d)).toEqual({ kind: 'flow', name: 'Section', props: {}, children: [] });
        expect(String(warn.mock.calls[0]?.[0])).toContain('Section');
      } finally {
        warn.mockRestore();
      }
    },
  );

  test('leaves children undefined when hasChildren is false', () => {
    const d: MdxJsxComponentDescriptor = {
      name: 'LinkCard',
      kind: 'flow',
      hasChildren: false,
      defaults: { attributes: { title: 'x', href: '/y' }, children: 'ignored' },
    };
    const out = buildInsertPayload(d);
    expect(out.children).toBeUndefined();
  });

  test('null defaults are not written', () => {
    const d: MdxJsxComponentDescriptor = { name: 'Card', kind: 'flow', defaults: { attributes: { title: null } } };
    expect(buildInsertPayload(d).props).toEqual({});
  });

  test('list and object defaults insert as JSON expressions', () => {
    const d: MdxJsxComponentDescriptor = {
      name: 'Card',
      kind: 'flow',
      props: [
        { name: 'items', type: 'list', of: { type: 'object', fields: { label: { type: 'string' } } } },
        { name: 'cta', type: 'object', fields: { href: { type: 'string' } } },
      ],
      defaults: { attributes: { items: [{ label: 'A' }], cta: { href: '/x' } } },
    };
    const out = buildInsertPayload(d);
    expect(out.props.items).toEqual({ type: 'expression', value: '[{"label":"A"}]' });
    expect(out.props.cta).toEqual({ type: 'expression', value: '{"href":"/x"}' });
  });
});

describe('dispatchInsert', () => {
  // Tiny stub publishers — the real publishers are bound by usePublisher in
  // the editor. The dispatcher should call exactly one of them depending on
  // the descriptor's kind.
  function makePublishers() {
    const jsxCalls: InsertJsxPayload[] = [];
    const markdownCalls: string[] = [];
    return {
      jsxCalls,
      markdownCalls,
      publishers: {
        jsx: (p: InsertJsxPayload) => jsxCalls.push(p),
        markdown: (v: string) => markdownCalls.push(v),
      },
    };
  }

  test('routes JSX descriptors through the jsx publisher', () => {
    const { jsxCalls, markdownCalls, publishers } = makePublishers();
    const d: MdxJsxComponentDescriptor = { name: 'FileTree', kind: 'flow', hasChildren: true };
    dispatchInsert(d, publishers);
    expect(jsxCalls).toHaveLength(1);
    expect(markdownCalls).toHaveLength(0);
    expect(jsxCalls[0]?.name).toBe('FileTree');
  });

  test('routes snippet descriptors through the markdown publisher', () => {
    const { jsxCalls, markdownCalls, publishers } = makePublishers();
    const d: MdxSnippetDescriptor = {
      name: 'snippet-callout-quote',
      kind: 'snippet',
      insert: { label: 'Callout Quote' },
      content: '> A short, sharp takeaway.\n',
    };
    dispatchInsert(d, publishers);
    expect(markdownCalls).toEqual(['> A short, sharp takeaway.\n']);
    expect(jsxCalls).toHaveLength(0);
  });
});

/** Where the author is: an editor taking blocks, or only a line of text. */
const target = (blocks: boolean): InsertTarget => ({
  editor: createEditor(),
  line: null,
  after: null,
  blocks,
  outline: null,
  inside: { block: null, inline: null },
});

describe('canInsert', () => {
  test('a block cannot go where only a line of text fits; inline content can', () => {
    expect(canInsert('block', target(false), false)).toBe(false);
    expect(canInsert('inline', target(false), false)).toBe(true);
    expect(canInsert('block', target(true), false)).toBe(true);
  });

  test('nothing inserts into a read-only editor', () => {
    for (const kind of ['block', 'inline'] as const) {
      for (const t of [target(true), target(false), null]) expect(canInsert(kind, t, true)).toBe(false);
    }
  });
});

describe('insertKindOf', () => {
  test('text components insert inline; flow components and snippets insert as blocks', () => {
    const jsx: MdxJsxComponentDescriptor[] = [
      { name: 'Icon', kind: 'text' },
      { name: 'Callout', kind: 'flow', hasChildren: true },
    ];
    const snippet: MdxSnippetDescriptor = {
      name: 'Note',
      kind: 'snippet',
      insert: { label: 'Note' },
      content: 'A note',
    };
    expect([...jsx, snippet].map(insertKindOf)).toEqual(['inline', 'block', 'block']);
    // The payload built from a descriptor inserts the same way: the menus place by one rule.
    expect(jsx.map((d) => insertKindOf(buildInsertPayload(d)))).toEqual(['inline', 'block']);
  });
});
