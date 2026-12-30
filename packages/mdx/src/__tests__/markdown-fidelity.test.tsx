import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { $isListNode, ListItemNode } from '@lexical/list';
import { $createQuoteNode } from '@lexical/rich-text';
import { type MDXEditorMethods, type RealmPlugin, realmPlugin, rootEditor$ } from '@mdxeditor/editor';
import { cleanup, render, waitFor } from '@testing-library/react';
import {
  $copyNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isTextNode,
  $nodesOfType,
  getNearestEditorFromDOMNode,
  KEY_TAB_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  type TextFormatType,
} from 'lexical';
import { createRef } from 'react';
import { MDXEditor } from '../index.js';
import { LinkDefinitionNode } from '../markdown-fidelity/LinkDefinitionNode.js';
import { editorRoundTrip } from './editor-round-trip.js';

afterEach(() => {
  cleanup();
});

/** Opens `markdown`, applies `edit` as one Lexical update, and returns the saved markdown. `onChange` sees each change. */
async function markdownAfterEdit(
  markdown: string,
  edit: () => void,
  onChange: (value: string, initialMarkdownNormalize?: boolean) => void = () => {},
): Promise<string | undefined> {
  const editors: (LexicalEditor | null)[] = [];
  const captureEditor: RealmPlugin = realmPlugin({
    postInit(realm) {
      editors.push(realm.getValue(rootEditor$));
    },
  })();
  const ref = createRef<MDXEditorMethods>();
  render(<MDXEditor ref={ref} value={markdown} onChange={onChange} extraPlugins={[captureEditor]} />);
  await waitFor(() => expect(editors).toHaveLength(1));
  editors[0]?.update(edit, { discrete: true });
  return ref.current?.getMarkdown();
}

describe('hard line breaks (D22 loss 3)', () => {
  test('keeps a two-space hard break', async () => {
    const input = 'Line one  \nline two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a two-space hard break right after bold text', async () => {
    const input = '**Line one**  \nline two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a backslash hard break', async () => {
    const input = 'Line one\\\nline two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a hard break inside a list item', async () => {
    const input = '- item line one\\\n  item line two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('leaves a soft line ending soft', async () => {
    const input = 'Line one\nline two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a backslash hard break before a CRLF line ending', async () => {
    const input = 'Line one\\\r\nline two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a two-space hard break before a CRLF line ending', async () => {
    const input = 'Line one  \r\nline two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
});

describe('formatting around a link (D22 loss 2)', () => {
  test('keeps bold around a link', async () => {
    const input = 'Install **[Bun](https://bun.sh/)** first.';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps bold inside a link', async () => {
    const input = 'Install [**Bun**](https://bun.sh/) first.';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps bold that spans text and a link', async () => {
    const input = '**Install [Bun](https://bun.sh/) first.**';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps italic around a link', async () => {
    const input = 'See _[the guide](https://example.com/guide)_.';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps bold around a link whose text has a hard break', async () => {
    const input = '**[a\\\nb](https://example.com/)**';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps bold around italic around a link', async () => {
    const input = 'See **_[the guide](https://example.com/guide)_**.';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps italic around bold around a link', async () => {
    const input = 'See _**[the guide](https://example.com/guide)**_.';
    expect(await editorRoundTrip(input)).toBe(input);
  });
});

test('keeps the number a list starts at, in the page and in an item', async () => {
  const input = '5. five\n6. six\n\n   3. three\n   4. four\n\nText\n\n0. zero';
  expect(await editorRoundTrip(input)).toBe(input);
});

test('the second part of a split list starts at 1, the first keeps its number', async () => {
  const output = await markdownAfterEdit('5. five\n6. six\n7. seven', () => {
    const six = $nodesOfType(ListItemNode).find((item) => item.getTextContent() === 'six');
    six?.replace($createParagraphNode().append($createTextNode('Text')));
  });
  expect(output).toBe('5. five\n\nText\n\n1. seven');
  expect(await editorRoundTrip(output ?? '')).toBe(output ?? '');
});

describe('adjacent lists with different markers (D22 loss 1)', () => {
  test('keeps star, plus and dash lists apart', async () => {
    const input = '* star one\n* star two\n\n+ plus one\n+ plus two\n\n- dash one\n- dash two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a dot list and a paren list apart', async () => {
    const input = '1. dot one\n2. dot two\n\n1) paren one\n2) paren two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps the marker of a nested list', async () => {
    const input = '* star one\n  + nested plus\n* star two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps them apart when a list item is typed between them', async () => {
    const ref = createRef<MDXEditorMethods>();
    const { findByText } = render(<MDXEditor ref={ref} value={'* star\n\nText\n\n+ plus'} onChange={() => {}} />);
    const editor = getNearestEditorFromDOMNode(await findByText('Text'));
    if (!editor) throw new Error('no Lexical editor');
    const type = (text: string) => editor.update(() => $getSelection()?.insertText(text), { discrete: true });
    editor.update(() => $getRoot().getAllTextNodes()[1]?.select(0, 0), { discrete: true });
    type('-');
    type(' ');
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe('* star\n\n+ Text\n+ plus'));
  });
  test('still writes dash for a list with no source marker', async () => {
    // control: lists the editor creates keep today's behaviour (TO_MARKDOWN_OPTIONS.bullet)
    const input = '- dash one\n- dash two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps sibling nested lists in one item in their order', async () => {
    const input = '* a\n  - b\n  + c';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps three sibling nested lists in their order', async () => {
    const input = '- a\n  * b\n  + c\n  - d';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a nested task list before a nested plain list', async () => {
    const input = '- a\n  * [ ] b\n  + plain';
    expect(await editorRoundTrip(input)).toBe(input);
  });
});

describe('plain items next to task items (D22 loss 4)', () => {
  test('adds no checkbox to plain items before a task list', async () => {
    const input = '- plain item one\n- plain item two\n- [ ] task open\n- [x] task done';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('adds no checkbox to plain items after task items', async () => {
    const input = '- [ ] task open\n- plain item\n- [x] task done';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('adds no checkbox to a loose list before a task list and keeps its blank lines', async () => {
    const input = '- loose item one\n\n- loose item two\n\n- [ ] task open\n- [x] task done';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a loose plain list loose', async () => {
    const input = '- loose item one\n\n- loose item two';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a loose item with two paragraphs', async () => {
    const input = '- first paragraph\n\n  second paragraph\n- next item';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('adds no blank line before a nested list in a loose item', async () => {
    const input = '- a\n\n  b\n  - nested\n- c';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('adds no blank line before a code block in a loose item', async () => {
    const input = '- a\n\n  b\n  ```js\n  code\n  ```\n- c';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('adds no blank line before a quote in a loose item', async () => {
    const input = '- a\n\n  b\n  > q\n- c';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps the blank line before a nested list in an item', async () => {
    const input = '- a\n\n  - nested\n- c';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a paragraph after a nested list after it, and a paragraph after the list', async () => {
    const input = '- a\n  - nested\n\n  b\n- c\n\nafter';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps two paragraphs after a nested list, then another nested list, in order', async () => {
    const input = '- a\n  - one\n\n  b\n\n  c\n  * two\n- d';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps the marker of a nested list after a paragraph that follows another nested list', async () => {
    const input = '- a\n  - b\n\n  para\n  - c';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a thematic break after a paragraph in an item from turning the paragraph into a heading', async () => {
    const input = '- a\n  ***\n- b';
    expect(await editorRoundTrip(input)).toBe(input);
  });
});

describe('thematic breaks', () => {
  test('keeps a top-level `___` rule', async () => {
    const input = 'Intro\n\n___\n\nRest';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a `* * *` rule', async () => {
    const input = 'Intro\n\n* * *\n\nRest';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('still writes a `---` rule that opens the body as `***`, so the body never reads as front matter', async () => {
    expect(await editorRoundTrip('---\n\nIntro')).toBe('***\n\nIntro');
  });
  test('keeps a `___` rule that opens the body', async () => {
    const input = '___\n\nIntro';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps a `* * *` rule that opens the body', async () => {
    const input = '* * *\n\nIntro';
    expect(await editorRoundTrip(input)).toBe(input);
  });
});

describe('reference-style links (D22 loss 5)', () => {
  test('keeps full, collapsed and shortcut references and their definitions', async () => {
    const input =
      'Use [Bun][bun], read [the docs][] or ask [Discord].\n\n' +
      '[bun]: https://bun.sh/\n[the docs]: https://example.com/docs\n[discord]: https://example.com/chat "Chat"';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('keeps bold around a reference link', async () => {
    const input = 'Install **[Bun][bun]** first.\n\n[bun]: https://bun.sh/';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('opens a file with a reference link without a parse error', async () => {
    // BaseMDXEditor has no onError prop; editor-core.tsx logs parse errors to console.error
    const errors = spyOn(console, 'error');
    const { container } = render(<MDXEditor value={'Use [Bun][bun].\n\n[bun]: https://bun.sh/'} onChange={() => {}} />);
    await waitFor(() => expect(container.querySelector('a[href="https://bun.sh/"]')).toBeTruthy());
    expect(errors.mock.calls.some(([first]) => String(first).includes('[MDXEditor] parse error'))).toBe(false);
    errors.mockRestore();
  });
  test('writes a reference link inline once its definition is deleted', async () => {
    const output = await markdownAfterEdit('Use [Bun][bun].\n\n[bun]: https://bun.sh/', () => {
      for (const definition of $nodesOfType(LinkDefinitionNode)) definition.remove();
    });
    expect(output).toBe('Use [Bun](https://bun.sh/).');
  });
});

describe('editing after a paragraph that follows a nested list', () => {
  test('a new item added after it saves as its own item', async () => {
    const output = await markdownAfterEdit('- a\n  - nested\n\n  b', () => {
      const continuation = $nodesOfType(ListItemNode).find((item) => item.getTextContent() === 'b');
      if (!continuation) throw new Error('no item holds the paragraph after the nested list');
      // What Enter at the end of an item does (ListItemNode.insertNewAfter): a copy, NodeState included.
      continuation.insertAfter($copyNode(continuation).append($createTextNode('new')));
    });
    expect(output).toStartWith('- a\n  - nested\n\n  b\n');
    expect(output).toEndWith('\n- new');
  });
  test('a code block after a nested list stays after it', async () => {
    const input = '- a\n  - n\n\n  ```js\n  x\n  ```\n- b';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('a quote after a nested list stays after it', async () => {
    const input = '- a\n  - n\n\n  > q\n- b';
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('the item holding the paragraph renders no bullet, number or checkbox', async () => {
    const { container } = render(<MDXEditor value={'1. a\n   - n\n\n   b\n2. c'} onChange={() => {}} />);
    await waitFor(() => {
      const item = [...container.querySelectorAll('li')].find((li) => li.textContent === 'b');
      expect(item?.classList.contains('conloca-md-continuation')).toBe(true);
    });
    const css = await Bun.file(new URL('../editor-styles.css', import.meta.url)).text();
    expect(css).toContain('li.conloca-md-continuation {\n  list-style: none;');
    expect(css).toContain('li.conloca-md-continuation::before,\nli.conloca-md-continuation::after {\n  display: none;');
  });
});

describe('the end of the body', () => {
  test.each([
    ['a trailing blank line', 'First.\n\nSecond.\n\n'],
    ['a final newline', 'First.\n\nSecond.\n'],
    ['no final newline', 'First.\n\nSecond.'],
    ['an import above it and a trailing blank line', "import { X } from './x.js'\n\nFirst.\n\n"],
  ])('opening and exporting a body with %s keeps its bytes', async (_name, input) => {
    expect(await editorRoundTrip(input)).toBe(input);
  });
  test('a save after typing elsewhere keeps the trailing blank line', async () => {
    const saves: string[] = [];
    const output = await markdownAfterEdit(
      'First.\n\nSecond.\n\n',
      () => {
        const first = $getRoot().getFirstDescendant();
        if (!$isTextNode(first)) throw new Error('the body does not open with text');
        first.setTextContent(`x${first.getTextContent()}`);
      },
      (value, initialMarkdownNormalize) => {
        if (!initialMarkdownNormalize) saves.push(value);
      },
    );
    expect(saves).toEqual(['xFirst.\n\nSecond.\n\n']);
    expect(output).toBe('xFirst.\n\nSecond.\n\n');
  });
  test('a body emptied in the editor exports nothing', async () => {
    const output = await markdownAfterEdit('First.\n\n', () => {
      $getRoot().clear();
    });
    expect(output).toBe('');
  });
});

type Piece = [text: string, ...formats: TextFormatType[]];
const FORMATS = ['bold', 'italic', 'strikethrough', 'highlight'] as const;
/** Each word with its formats: which piece a space belongs to does not show. */
const formattedWords = (line: string[][]) =>
  line.flatMap(([piece, ...formats]) => (piece.match(/\S+/g) ?? []).map((word) => `${word}: ${formats.join(' ')}`));

describe('formatting with a space at its end', () => {
  /** The markdown saved for a line of `pieces`, and the text and formats that reopening it shows. */
  async function savedLine(pieces: Piece[]) {
    const saved = await markdownAfterEdit('X', () => {
      const line = $getRoot().getFirstChild();
      if (!$isElementNode(line)) throw new Error('no line');
      const texts = pieces.map(([text, ...formats]) =>
        formats.reduce((node, format) => node.toggleFormat(format), $createTextNode(text)),
      );
      line.clear().append(...texts);
    });
    cleanup();
    let shown: string[][] = [];
    await markdownAfterEdit(saved ?? '', () => {
      shown = $getRoot()
        .getAllTextNodes()
        .map((node) => [node.getTextContent()].concat(FORMATS.filter((format) => node.hasFormat(format))));
    });
    return { saved, shown };
  }

  test.each<[string, Piece[], string, string]>([
    [
      'bold past the end of the italic',
      [
        ['a b', 'bold', 'italic'],
        [' ', 'bold'],
      ],
      '_**a b**_&#x20;',
      'a b ',
    ],
    [
      'bold before the italic',
      [
        [' ', 'bold'],
        ['a b', 'bold', 'italic'],
      ],
      '&#x20;**_a b_**',
      ' a b',
    ],
    ['bold past the italic, then plain text', [['a', 'bold', 'italic'], [' ', 'bold'], ['b']], '_**a**_ b', 'a b'],
    ['a bold italic space', [['a'], [' ', 'bold', 'italic'], ['b']], 'a b', 'a b'],
    [
      'a bold space at the start of italic text',
      [
        [' ', 'bold', 'italic'],
        ['b', 'italic'],
      ],
      '&#x20;_b_',
      ' b',
    ],
    ['italic past the end of the bold', [['a', 'bold', 'italic'], [' ', 'italic'], ['b']], '_**a**_ b', 'a b'],
    ['struck text', [['a b ', 'strikethrough']], '~~a b~~&#x20;', 'a b '],
    ['struck text before plain text', [['a '], ['b ', 'strikethrough'], ['c']], 'a ~~b~~ c', 'a b c'],
    ['struck text after plain text', [['a'], [' b', 'strikethrough'], [' c']], 'a ~~b~~ c', 'a b c'],
    ['a struck space', [['a'], [' ', 'strikethrough'], ['b']], 'a b', 'a b'],
    ['bold struck text', [['a ', 'bold', 'strikethrough'], ['b']], '**~~a~~** b', 'a b'],
    ['highlighted text', [['a ', 'highlight'], ['b']], '==a== b', 'a b'],
    [
      'no space at the end',
      [['a b', 'bold', 'italic'], [' c '], ['d', 'strikethrough']],
      '_**a b**_ c ~~d~~',
      'a b c d',
    ],
  ])('%s', async (_name, pieces, markdown, text) => {
    const { saved, shown } = await savedLine(pieces);
    expect(saved).toBe(markdown);
    expect(shown.map(([piece]) => piece).join('')).toBe(text);
    expect(formattedWords(shown)).toEqual(formattedWords(pieces));
  });
  test.each(['_**a b**_&#x20;', '&#x20;_b_', '~~a b~~&#x20;', 'a ~~b~~ c', '**~~a~~** b', '==a== b'])(
    'stays as it is in a file: %s',
    async (input) => {
      expect(await editorRoundTrip(input)).toBe(input);
    },
  );
});

const $quoteFirstLine = () => {
  const line = $getRoot().getFirstChild();
  if ($isElementNode(line)) line.replace($createQuoteNode().append(...line.getChildren()));
};

describe('a quote made in the editor', () => {
  test.each([
    ['plain text', 'See here.', '> See here.'],
    ['bold text and a link', 'See **bold** and [a link](/a) here.', '> See **bold** and [a link](/a) here.'],
    ['a line break', 'One\\\ntwo', '> One\\\n> two'],
    ['text that reads as a list', '\\- one', '> \\- one'],
  ])('keeps %s in one paragraph', async (_name, input, output) => {
    expect(await markdownAfterEdit(input, $quoteFirstLine)).toBe(output);
    expect(await editorRoundTrip(output)).toBe(output);
  });
});

/** The list items with text or a caret of their own, not those that only hold a nested list. */
const $items = () => $nodesOfType(ListItemNode).filter((node) => !$isListNode(node.getFirstChild()));
const $item = (text: string) => {
  const item = $items().find((node) => node.getTextContent() === text);
  if (!item) throw new Error(`no list item reads ${text}`);
  return item;
};

describe('list items deleted or emptied in the editor', () => {
  test.each([
    ['the last item', '* a\n* b\n  * c', 'b', '* a\n\nb\n\n* c'],
    ['the first item', '* a\n  * b\n* c', 'a', 'a\n\n* b\n* c'],
    ['an item with a numbered list', '* a\n  1. b\n  2. c', 'a', 'a\n\n1. b\n2. c'],
    ['an item with two levels below it', '* a\n  * b\n    * c', 'a', 'a\n\n* b\n  * c'],
    ['an item without nested items', '* a\n* b\n* c', 'b', '* a\n\nb\n\n* c'],
  ])('shows what is nested under %s where it is saved', async (_name, input, item, output) => {
    let shown: string[] = [];
    const $levels = () => {
      shown = $items().map((node) => `${node.getIndent()} ${node.getTextContent()}`);
    };
    // What Backspace does with the caret at the start of the item.
    const $unlist = () => $item(item).collapseAtStart($item(item).selectStart());
    expect(await markdownAfterEdit(input, $unlist)).toBe(output);
    getNearestEditorFromDOMNode(document.querySelector('[contenteditable="true"]'))?.read($levels);
    const edited = shown;
    cleanup();
    expect(await markdownAfterEdit(output, $levels)).toBe(output);
    expect(shown).toEqual(edited);
  });
  test.each([
    ['* a\n* b\n  * c', '* a\n* b\n\n  *'],
    ['- a\n- b\n  - c', '- a\n- b\n\n  -'],
    ['1. a\n   1. c', '1. a\n\n   1.'],
    ['* a\n  * c\n  * d', '* a\n\n  *\n  * d'],
  ])('keeps an emptied nested item an item: %j', async (input, output) => {
    expect(await markdownAfterEdit(input, () => $item('c').clear())).toBe(output);
    expect(await editorRoundTrip(output)).toBe(output);
  });
});

/** How many blocks in `node`, itself included, are indented. */
const $indented = (node: LexicalNode): number =>
  $isElementNode(node)
    ? Number(node.getIndent() > 0) + node.getChildren().reduce((sum, child) => sum + $indented(child), 0)
    : 0;
const $startOfBlock = (index: number) => () => $getRoot().getChildAtIndex(index)?.selectStart();
const $startOfItem = (text: string) => () => {
  const item = $nodesOfType(ListItemNode).find((node) => node.getTextContent() === text);
  if (!item) throw new Error(`no list item reads ${text}`);
  item.selectStart();
};

/**
 * Opens `markdown`, puts the caret where `$place` does in its editor `which` (0 the page, then each component body's)
 * and presses Tab. Returns how many more of that editor's blocks are indented than before, and the saved markdown.
 */
async function tab(markdown: string, $place: () => void, which = 0) {
  const ref = createRef<MDXEditorMethods>();
  const { container } = render(<MDXEditor ref={ref} value={markdown} onChange={() => {}} />);
  const editor = await waitFor(() => {
    const found = getNearestEditorFromDOMNode(container.querySelectorAll('[contenteditable="true"]')[which] ?? null);
    if (!found) throw new Error(`no editor ${which}`);
    return found;
  });
  const $count = () => editor.getEditorState().read(() => $indented($getRoot()));
  editor.update($place, { discrete: true });
  const before = $count();
  editor.dispatchCommand(KEY_TAB_COMMAND, new KeyboardEvent('keydown', { key: 'Tab' }));
  await Bun.sleep(0);
  return { indented: $count() - before, markdown: ref.current?.getMarkdown() };
}

describe('Tab beside a divider', () => {
  test.each(['***\n\nAfter', '***', '***\n\n___'])('is left to the page and changes nothing: %j', async (input) => {
    expect(await tab(input, () => $getRoot().select(0, 0))).toEqual({ indented: 0, markdown: input });
    cleanup();
    expect(await tab(input, () => $getRoot().select(0, 1))).toEqual({ indented: 0, markdown: input });
  });
});

describe('Tab at the start of a block', () => {
  // Markdown has no indented paragraph: the editor would show one that is never saved, so undo has no step for it.
  test.each([
    ['a paragraph', 'First.\n\nSecond.'],
    ['a heading', 'First.\n\n## Second'],
    ['a quote', 'First.\n\n> Second'],
  ])('leaves %s unindented', async (_name, input) => {
    expect(await tab(input, $startOfBlock(1))).toEqual({ indented: 0, markdown: input });
  });
  test('leaves a paragraph in a component body unindented', async () => {
    const input = '<Callout>\n  First.\n\n  Second.\n</Callout>';
    expect(await tab(input, $startOfBlock(1), 1)).toEqual({ indented: 0, markdown: input });
  });
  test('still nests a list item under the one above it', async () => {
    expect((await tab('- one\n- two', $startOfItem('two'))).markdown).toBe('- one\n  - two');
  });
  test('starts the nested list at 1 when the list around it starts at 5', async () => {
    const { markdown = '' } = await tab('5. five\n6. six\n7. seven', $startOfItem('six'));
    expect(document.querySelector('ol ol')?.getAttribute('start') ?? '1').toBe('1');
    expect(markdown).toBe('5. five\n   1. six\n6. seven');
    expect(await editorRoundTrip(markdown)).toBe(markdown);
  });
  test('starts the nested list at 1 in a component body too', async () => {
    await tab('<Callout>\n  5. five\n  6. six\n</Callout>', $startOfItem('six'), 1);
    expect(document.querySelector('ol')?.getAttribute('start')).toBe('5');
    expect(document.querySelector('ol ol')?.getAttribute('start') ?? '1').toBe('1');
  });
  // Markdown nests an item under the one above it: the first item of a list has none to nest under.
  test.each([
    ['a list', '- one\n- two', 'one'],
    ['a nested list', '- one\n  - two\n  - three', 'two'],
  ])('leaves the first item of %s where it is', async (_name, input, item) => {
    expect(await tab(input, $startOfItem(item))).toEqual({ indented: 0, markdown: input });
  });
});
