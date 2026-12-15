import { afterEach, expect, test } from 'bun:test';
import { type JsxComponentDescriptor, type MDXEditorMethods, NestedLexicalEditor } from '@mdxeditor/editor';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  $createRangeSelection,
  $getRoot,
  $setSelection,
  BLUR_COMMAND,
  getNearestEditorFromDOMNode,
  SELECTION_CHANGE_COMMAND,
} from 'lexical';
import type { RootContentMap } from 'mdast';
import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MDXEditor } from '../index.js';
import { evaluateMDXToComponent } from '../mdx/evaluate.js';
import { mdxCarriesNoCode } from '../mdx/fragment-check.js';

afterEach(cleanup);

async function openEditor(value: string, jsxComponentDescriptors: JsxComponentDescriptor[] = []) {
  const ref = createRef<MDXEditorMethods>();
  await act(async () => {
    render(<MDXEditor ref={ref} value={value} onChange={() => {}} jsxComponentDescriptors={jsxComponentDescriptors} />);
  });
  const root = document.querySelector('[contenteditable=true]');
  const editor = getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('Missing editor');
  return { ref, root, editor };
}

async function choose(name: string, trigger = 'Text alignment') {
  fireEvent.keyDown(screen.getByRole('combobox', { name: trigger }), { key: 'Enter' });
  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name }));
  });
}

test.each(['left', 'center', 'right', 'justify'])(
  '%s reopens as editable blocks and publishes with no site component',
  async (align) => {
    const value = `<div align="${align}">\n\n## Heading\n\n</div>\n\n<div align="${align}">\n\nA **bold** word.\n\n</div>`;
    const { root, ref } = await openEditor(value);
    expect(root?.querySelector<HTMLElement>(':scope > h2')?.style.textAlign).toBe(align);
    expect(root?.querySelector<HTMLElement>(':scope > p')?.style.textAlign).toBe(align);
    const saved = ref.current?.getMarkdown() ?? '';
    expect(mdxCarriesNoCode(saved)).toBe(true);
    const { Component, outline } = await evaluateMDXToComponent(saved);
    if (!Component) throw new Error('Aligned MDX did not publish');
    expect(outline.map((entry) => entry.id)).toEqual(['heading']);
    const html = renderToStaticMarkup(<Component />);
    expect(html).toContain(`<div align="${align}"><h2 id="heading">Heading</h2></div>`);
    expect(html).toContain(`<div align="${align}"><p>A <strong>bold</strong> word.</p></div>`);
  },
);

test('a backward range aligns its paragraphs and headings, skips the list, and excludes the untouched end block', async () => {
  const plain = 'Before\n\n## Heading\n\n- item\n\nA **bold** word.\n\nAfter';
  const value = plain.replace('## Heading', '<div align="center">\n\n## Heading\n\n</div>');
  const { ref, editor } = await openEditor(value);
  await act(async () => {
    editor.update(
      () => {
        const texts = $getRoot().getAllTextNodes();
        const after = texts[texts.length - 1];
        const heading = texts[1];
        if (!after || !heading) throw new Error('Missing selection endpoints');
        const selection = $createRangeSelection();
        selection.anchor.set(after.getKey(), 0, 'text');
        selection.focus.set(heading.getKey(), 2, 'text');
        $setSelection(selection);
      },
      { discrete: true },
    );
  });
  await choose('Right', 'Mixed alignment');

  const saved = ref.current?.getMarkdown() ?? '';
  const { Component } = await evaluateMDXToComponent(saved);
  if (!Component) throw new Error('Aligned MDX did not publish');
  const html = renderToStaticMarkup(<Component />);
  expect(html).toContain('<div align="right"><h2 id="heading">Heading</h2></div>');
  expect(html).toContain('<div align="right"><p>A <strong>bold</strong> word.</p></div>');
  expect(html).toContain('<li>item</li>');
  expect(html.match(/align=/g)).toHaveLength(2);

  await choose('Default');
  expect(ref.current?.getMarkdown()).toBe(plain);
});

test('a caret can choose explicit left and then restore inherited alignment', async () => {
  const { editor, ref } = await openEditor('First paragraph.');
  await act(async () => {
    editor.update(
      () => {
        $getRoot().getAllTextNodes()[0]?.select(2, 2);
      },
      { discrete: true },
    );
  });
  await choose('Left');
  expect(ref.current?.getMarkdown()).toContain('<div align="left">');
  await choose('Default');
  expect(ref.current?.getMarkdown()).toBe('First paragraph.');
});

async function selectNested(text: string) {
  const nested = getNearestEditorFromDOMNode(screen.getByText(text, { exact: true }));
  if (!nested) throw new Error('Missing nested editor');
  await act(async () => {
    nested.update(() => $getRoot().select(0, $getRoot().getChildrenSize()), { discrete: true });
    nested.dispatchCommand(SELECTION_CHANGE_COMMAND, undefined);
  });
  return nested;
}

test('aligns the selected blocks inside a component without changing the page outside it', async () => {
  const { ref } = await openEditor('Before\n\n<Callout>\n\n## Title\n\nBody\n\n</Callout>\n\nAfter');
  const nested = await selectNested('Title');
  await choose('Right');
  await act(async () => {
    nested.dispatchCommand(BLUR_COMMAND, new FocusEvent('blur'));
  });
  expect(ref.current?.getMarkdown()).toBe(
    'Before\n\n<Callout>\n  <div align="right">\n    ## Title\n  </div>\n\n  <div align="right">\n    Body\n  </div>\n</Callout>\n\nAfter',
  );
});

test.each([
  ['Before <Badge>Label</Badge> after.', 'Label'],
  ['| Header |\n| --- |\n| Cell |', 'Cell'],
  ['<Custom>\n\nBody\n\n</Custom>', 'Body'],
])('keeps alignment disabled for synthetic paragraphs: %s', async (markdown, text) => {
  await openEditor(markdown, [
    {
      name: 'Custom',
      kind: 'flow',
      props: [],
      hasChildren: true,
      Editor: () => (
        <NestedLexicalEditor<RootContentMap['mdxJsxFlowElement']>
          getContent={(node) => node.children}
          getUpdatedMdastNode={(node, children) => ({
            ...node,
            children: children.filter((child) => child.type === 'paragraph'),
          })}
        />
      ),
    },
  ]);
  await selectNested(text);
  expect(screen.getByRole('combobox', { name: 'Text alignment' }).hasAttribute('disabled')).toBe(true);
});

test.each([
  ['<div align="center" id="kept">\n\nFirst\n\n</div>', '<div align="center" id="kept"><p>First</p></div>'],
  ['<div align="right">\n\nFirst\n\nSecond\n\n</div>', '<div align="right"><p>First</p><p>Second</p></div>'],
])('preserves authored wrappers that carry more than single-block alignment', async (value, expected) => {
  const { ref } = await openEditor(value);
  const { Component } = await evaluateMDXToComponent(ref.current?.getMarkdown() ?? '');
  if (!Component) throw new Error('MDX did not publish');
  expect(renderToStaticMarkup(<Component />)).toBe(expected);
});
