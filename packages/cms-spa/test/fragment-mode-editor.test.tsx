/// <reference lib="dom" />
import { afterAll, afterEach, beforeEach, describe, expect, type Mock, mock, spyOn, test } from 'bun:test';
import { defineFragmentComponents, EMPTY_FRAGMENT_VOCABULARY, evaluateMDXToComponent } from '@conloca/mdx/render';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  activeEditor$,
  insertJsx$,
  type MDXEditorMethods,
  type Realm,
  type RealmPlugin,
  realmPlugin,
} from '@mdxeditor/editor';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  $createNodeSelection,
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  $setSelection,
  type BaseSelection,
  BLUR_COMMAND,
  COMMAND_PRIORITY_CRITICAL,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  type LexicalNode,
  PASTE_COMMAND,
  type ParagraphNode,
  SELECTION_CHANGE_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  type TextNode,
  UNDO_COMMAND,
} from 'lexical';
import { createRef, type ReactNode, useEffect, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as Y from 'yjs';
import { CMSMDXEditor } from '../src/components/editor/CMSMDXEditor.js';
import { checkDocumentSave, checkFragmentSave } from '../src/components/editor/fragment-save-check.js';
import { insertTargetOf, placeForInsert } from '../src/components/editor/insert-menu/insert-placement.js';
import { JsxPropsPanel } from '../src/components/editor/JsxPropsPanel.js';
import { offeredMdxComponents } from '../src/components/editor/offered-mdx-components.js';
import { markdownLivePlugin } from '../src/live/markdown-live-plugin.js';
import { type MdxComponents, setMdxComponents } from '../src/mdx-components.js';
import { getSelectedBlock, setSelectedBlock } from '../src/selected-block.js';
import { setSiteRender } from '../src/site-render.js';
import { wordClause, wordDocument } from './word-agreement.js';

/** The typed `/query` before the caret, split off as Lexical's menu does when an entry is picked. Call inside an update. */
function $splitQuery(): TextNode | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.anchor.type !== 'text') return null;
  const { offset } = selection.anchor;
  const node = selection.anchor.getNode();
  const start = node.getTextContent().lastIndexOf('/', offset);
  if (start < 0) return null;
  const parts = node.splitText(start, offset);
  return (start === 0 ? parts[0] : parts[1]) ?? null;
}

interface TypeaheadProps {
  options: { key: string }[];
  onQueryChange: (query: string | null) => void;
  onSelectOption: (option: { key: string }, query: TextNode | null, close: () => void, match: string) => void;
}

/**
 * The slash menu, open with nothing typed after `/` yet: its entries, each a button that picks it as Lexical's menu does,
 * in an update of the editor.
 */
function TypeaheadDouble({ options, onQueryChange, onSelectOption }: TypeaheadProps) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => onQueryChange(''), [onQueryChange]);
  return (
    <ul data-testid="slash-options">
      {options.map((option) => (
        <li key={option.key}>
          <button
            type="button"
            onClick={() => editor.update(() => onSelectOption(option, $splitQuery(), () => {}, ''))}
          >
            {option.key}
          </button>
        </li>
      ))}
    </ul>
  );
}

// The suite preload stubs the typeahead plugin; this one lists the options the slash menu would show.
await mock.module('@lexical/react/LexicalTypeaheadMenuPlugin', () => ({
  LexicalTypeaheadMenuPlugin: TypeaheadDouble,
  MenuOption: class MenuOption {
    key: string;
    constructor(key: string) {
      this.key = key;
    }
    setRefElement() {}
  },
  useBasicTypeaheadTriggerMatch: () => () => null,
}));

// mock.module is process-wide: put back the preload's stub so later files see the slash plugin they expect.
afterAll(async () => {
  await mock.module('@lexical/react/LexicalTypeaheadMenuPlugin', () => ({
    LexicalTypeaheadMenuPlugin: () => null,
    MenuOption: class MenuOption {
      key: string;
      constructor(key: string) {
        this.key = key;
      }
    },
    useBasicTypeaheadTriggerMatch: () => () => null,
  }));
});

const Boom = (): ReactNode => {
  throw new Error('kaboom');
};

const Callout = ({ tone, children }: { tone?: string; children?: ReactNode }) => (
  <aside data-tone={tone} className="site-callout">
    {children}
  </aside>
);
const Badge = ({ children }: { children?: ReactNode }) => <span className="site-badge">{children}</span>;
const LinkOut = (p: { href?: string; target?: string; children?: ReactNode }) => <a {...p}>{p.children}</a>;
const Img = (p: { src?: string }) => <img className="site-img" alt="" {...p} />;

const vocabulary = defineFragmentComponents({ components: { Callout, Badge, LinkOut, Img } });

const descriptors: MdxComponents = [
  {
    name: 'Callout',
    kind: 'flow',
    hasChildren: true,
    props: [{ name: 'tone', type: 'string' }],
    import: { from: './Callout.astro' },
  },
  { name: 'LinkOut', kind: 'flow', hasChildren: true },
  { name: 'Steps', kind: 'flow', hasChildren: true, import: { from: './Steps.astro' } },
];

const SiteSection = ({ children }: { children?: ReactNode }) => <section className="site-section">{children}</section>;
const Eyebrow = ({ children }: { children?: ReactNode }) => <span className="site-eyebrow">{children}</span>;
const Group = ({ children }: { children?: ReactNode }) => <div className="site-group">{children}</div>;
const QuietTitle = ({ children }: { children?: ReactNode }) => <h2 className="site-quiet">{children}</h2>;
const TextTable = ({ items }: { items?: unknown }) => <dl data-rows={JSON.stringify(items)} />;
const Kicker = ({ children }: { children?: ReactNode }) => <span className="site-kicker">{children}</span>;
const siteVocabulary = defineFragmentComponents({
  components: { Section: SiteSection, Eyebrow, Group, QuietTitle, TextTable, Callout, Kicker },
  outline: { Section: { id: 'id', text: 'label' } },
});
// The site's fragment descriptors: defaults that hold component tags, lists and list-of-object props.
const siteDescriptors: MdxComponents = [
  { name: 'Eyebrow', kind: 'flow', hasChildren: true },
  { name: 'QuietTitle', kind: 'flow', hasChildren: true, defaults: { children: 'Title' } },
  {
    name: 'Group',
    kind: 'flow',
    hasChildren: true,
    defaults: { children: "<QuietTitle>Here's how it works:</QuietTitle>\n\n1. First step\n2. Second step\n" },
  },
  {
    name: 'Section',
    kind: 'flow',
    hasChildren: true,
    props: [
      { name: 'id', type: 'string', label: 'Anchor', hidden: true },
      { name: 'label', type: 'string', label: 'Contents label' },
    ],
    defaults: { children: '<Eyebrow>01 — Section label</Eyebrow>\n\n## Section title\n\nSection text.\n' },
  },
  {
    name: 'TextTable',
    kind: 'flow',
    hasChildren: false,
    props: [
      {
        name: 'items',
        type: 'list',
        required: true,
        of: { type: 'object', fields: { title: { type: 'string', required: true }, text: { type: 'string' } } },
      },
    ],
    defaults: { attributes: { items: [{ title: 'Term.', text: 'What it means.' }] } },
  },
  // A text style: a line of text, written `<Kicker>text</Kicker>`.
  { name: 'Kicker', kind: 'flow', hasChildren: true, blockType: true },
];
// The same, with a snippet: markdown pasted in as it is.
const withNote: MdxComponents = [
  ...siteDescriptors,
  { name: 'Note', kind: 'snippet', insert: { label: 'Note' }, content: 'A note' },
];

let fetchSpy: Mock<typeof fetch>;
const renderRequests = () =>
  fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes('/api/render'));

beforeEach(() => {
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async () => new Response('', { status: 404 }), { preconnect: fetch.preconnect }),
  );
  setSiteRender({ vocabulary });
  setMdxComponents(descriptors);
});

afterEach(() => {
  cleanup();
  fetchSpy.mockRestore();
  setMdxComponents([]);
  setSiteRender({});
  setSelectedBlock(null);
});

function renderEditor(markdown: string, ref = createRef<MDXEditorMethods>(), extraPlugins?: RealmPlugin[]) {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <CMSMDXEditor ref={ref} value={markdown} onChange={() => {}} fragment extraPlugins={extraPlugins} />
      <JsxPropsPanel />
    </QueryClientProvider>,
  );
  return { ...view, ref };
}

function lexicalOf(element: Element | null | undefined): LexicalEditor {
  const editor = getNearestEditorFromDOMNode(element ?? null);
  if (!editor) throw new Error('no Lexical editor on element');
  return editor;
}

/** Moves the caret in one editor and makes it the active one, as the browser's selectionchange does. */
function place(editor: LexicalEditor, select: () => void): void {
  act(() => {
    editor.update(select, { discrete: true });
    editor.dispatchCommand(SELECTION_CHANGE_COMMAND, undefined);
  });
}

/** The editor's own Lexical caret, null when it holds none. */
function caretOf(editor: LexicalEditor): BaseSelection | null {
  return editor.getEditorState().read(() => $getSelection());
}

/** One Word web list item: a list of its own, its depth only in `data-aria-level`. */
const wordList = (tag: 'ul' | 'ol', level: number, text: string, start = 1) =>
  `<${tag} role="list"${tag === 'ol' ? ` start="${start}"` : ''}>` +
  `<li data-aria-level="${level}" role="listitem">${wordParagraph(text)}</li></${tag}>`;
const wordWrapper = (...content: string[]) => `<div class="ListContainerWrapper">${content.join('\n')}</div>`;
/** The same as Word web copies it: each list in a wrapper. */
const wordItem = (...item: Parameters<typeof wordList>) => wordWrapper(wordList(...item));

/** One Word web paragraph: always aligned, its text two spans deep, and a last span for the paragraph mark. */
const wordParagraph = (text: string, { align = 'left', attributes = '' } = {}) =>
  `<p class="Paragraph" paraid="1" ${attributes} style="text-align:${align}"><span><span>${text}</span></span>` +
  '<span class="EOP" data-ccp-props="{}">&nbsp;</span></p>';
const wordHeading = (level: number, text: string, align?: string) =>
  wordParagraph(text, { align, attributes: `role="heading" aria-level="${level}"` });
const wordTitle = '<p paraid="1"><span><span data-ccp-parastyle="Title">Title</span></span></p>';

const runs = (instance: LexicalEditor) =>
  instance.getEditorState().read(() =>
    $getRoot()
      .getAllTextNodes()
      .map((text) => [text.getTextContent(), text.hasFormat('bold'), text.hasFormat('italic')]),
  );

/** Tells every listener the page's caret moved, as the browser does after a click or a key. */
function caretMoved(): void {
  document.dispatchEvent(new Event('selectionchange'));
}

/** Keeps an event from every listener. */
const holdBack = (event: Event) => event.stopImmediatePropagation();

/** Moves the caret to the end of one editor, then reports the move as the browser does. */
function moveCaret(editor: LexicalEditor): void {
  act(() => {
    editor.update(() => $getRoot().selectEnd(), { discrete: true });
    caretMoved();
  });
}

/** Stands in for a caret Lexical failed to clear: it skips that when it takes a move for one of its own. */
function leaveCaret(...editors: LexicalEditor[]): void {
  act(() => {
    for (const editor of editors) {
      editor.update(() => $getRoot().selectStart(), { discrete: true, tag: SKIP_DOM_SELECTION_TAG });
    }
  });
}

/** The editor's first paragraph with text: in a component body, inserts split the body around it. */
function $firstTextParagraph(): ParagraphNode {
  const paragraph = $getRoot()
    .getChildren()
    .find((n) => $isParagraphNode(n) && n.getTextContentSize() > 0);
  if (!$isParagraphNode(paragraph)) throw new Error('the body lost its text');
  return paragraph;
}

async function openInsertMenu(): Promise<string[]> {
  const trigger = await screen.findByRole('button', { name: 'Insert' });
  fireEvent.click(trigger);
  const items = await screen.findAllByRole('menuitem');
  return items.map((item) => item.textContent ?? '');
}

describe('document page editor', () => {
  test('inserts registered site components and snippets built from them, without imports or documentation-only snippets', async () => {
    setMdxComponents([
      ...descriptors,
      { name: 'DocsSteps', kind: 'snippet', insert: { label: 'Docs steps' }, content: '<Steps />' },
      {
        name: 'ImportedNote',
        kind: 'snippet',
        insert: { label: 'Imported note' },
        content: "import Note from './Note.astro'\n\n<Note />",
      },
      { name: 'SiteNote', kind: 'snippet', insert: { label: 'Site note' }, content: '<Callout>Remember</Callout>' },
    ]);
    const ref = createRef<MDXEditorMethods>();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor nativeDocument ref={ref} value="Hello" onChange={() => {}} />
      </QueryClientProvider>,
    );
    const items = await openInsertMenu();
    expect(items).toContain('Badge');
    expect(items).not.toContain('Steps');
    expect(items).not.toContain('Docs steps');
    expect(items).not.toContain('Imported note');
    expect(items).toContain('Site note');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Callout' }));
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('<Callout'));
    expect(ref.current?.getMarkdown()).not.toMatch(/^\s*import\s/m);
    expect(checkDocumentSave(ref.current?.getMarkdown() ?? '')).toBeUndefined();
    expect(checkDocumentSave('<Steps />')?.message).toContain('Steps');
    expect(checkDocumentSave("import Steps from './Steps.astro'")).toBeDefined();
  });
});

describe('fragment mode', () => {
  test('pastes Word web headings with inline formatting without promoting ordinary paragraphs or list items', async () => {
    const { container, ref } = renderEditor('');
    const editor = await waitFor(() => lexicalOf(container.querySelector('[contenteditable="true"]')));
    place(editor, () => $getRoot().selectEnd());
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      'text/html',
      '<p role="heading" aria-level="2"><span>Part <strong>two</strong></span></p>' +
        '<p>Body</p><p aria-level="3">No role</p><p role="heading" aria-level="7">Invalid level</p>' +
        '<ul><li>Item</li></ul>',
    );
    act(() => {
      editor.dispatchCommand(PASTE_COMMAND, new ClipboardEvent('paste', { clipboardData }));
    });
    await waitFor(() =>
      expect(ref.current?.getMarkdown().trimEnd()).toBe(
        '## Part **two**\n\nBody\n\nNo role\n\nInvalid level\n\n- Item',
      ),
    );
  });

  test.each([
    [
      'mixed weight reset',
      '<p><span style="font-weight:bold"><span><em style="font-weight:normal">word</em></span></span></p>',
      '_word_',
    ],
    [
      'mixed style reset',
      '<p><span style="font-style:italic"><span><strong style="font-style:normal">word</strong></span></span></p>',
      '**word**',
    ],
    [
      'mixed numeric reset',
      '<p><span style="font-weight:700"><span><em style="font-weight:400">word</em></span></span></p>',
      '_word_',
    ],
    [
      'explicit numeric weights under bold without changing italic or siblings',
      '<p><span style="font-weight:bold">left<span style="font-weight:300"> word </span>right</span></p>' +
        '<p><span style="font-weight:700"><span><em style="font-weight:550">word</em></span></span></p>' +
        '<p><strong style="font-weight:900">word</strong></p>',
      '**left** word **right**\n\n_word_\n\n**word**',
    ],
    ...['strong', 'b'].flatMap((tag) =>
      ['600', '800', '900'].map((weight) => [
        `${tag} at ${weight}`,
        `<p><${tag} style="font-weight:${weight}">word</${tag}></p>`,
        '**word**',
      ]),
    ),
    ...['strong', 'b'].map((tag) => [
      `${tag} at 500 as plain text`,
      `<p><${tag} style="font-weight:500">word</${tag}></p>`,
      'word',
    ]),
    [
      'both marks on every line of preformatted text',
      '<p style="white-space:pre-wrap"><strong><em>one\ntwo\nthree</em></strong></p>',
      '_**one**_\\\n_**two**_\\\n_**three**_',
    ],
    [
      'heavy text inside a strong reset',
      '<p><strong style="font-weight:400">plain <span style="font-weight:600">heavy</span></strong></p>',
      'plain **heavy**',
    ],
    ['a lone span at 600', '<p>before <span style="font-weight:600">word</span> after</p>', 'before **word** after'],
    ['a bolder span', '<p>before <span style="font-weight:bolder">word</span> after</p>', 'before **word** after'],
    ['a heading with a 600 span', '<h2><span style="font-weight:600">Title</span></h2>', '## **Title**'],
    [
      'direct weight reset',
      '<p><span style="font-weight:bold"><em style="font-weight:normal">word</em></span></p>',
      '_word_',
    ],
    [
      'direct style reset',
      '<p><span style="font-style:italic"><strong style="font-style:normal">word</strong></span></p>',
      '**word**',
    ],
    [
      'inherit weight without reset',
      '<p><span style="font-weight:bold"><span><em>word</em></span></span></p>',
      '_**word**_',
    ],
    [
      'inherit style without reset',
      '<p><span style="font-style:italic"><span><strong>word</strong></span></span></p>',
      '_**word**_',
    ],
    [
      'direct weights and semantic bold',
      '<p>before <span style="font-weight:bold">one</span> <span style="font-weight:700">two</span> ' +
        '<strong>three</strong> after</p>',
      'before **one** **two** **three** after',
    ],
    [
      'explicit resets and their siblings',
      '<p><span style="font-weight:bold">left<span style="font-weight:normal"> plain </span>right</span></p>' +
        '<p><span style="font-weight:700"><span style="font-weight:400"><span>regular</span></span></span></p>' +
        '<p><span style="font-style:italic"><span style="font-style:normal">upright</span></span></p>',
      '**left** plain **right**\n\nregular\n\nupright',
    ],
    [
      'direct styles in headings, links and lists',
      '<h2><span style="font-weight:bold">Title</span></h2><h3><strong>Subtitle</strong></h3>' +
        '<ul><li><a href="/guide"><span style="font-weight:700">Guide</span></a></li></ul>',
      '## **Title**\n\n### **Subtitle**\n\n- [**Guide**](/guide)',
    ],
    [
      'inherited bold between plain neighbors',
      '<p>before <span style="font-weight:bold"><span>word bold</span></span> after</p>',
      'before **word bold** after',
    ],
    [
      'italic inside bold',
      '<p><span style="font-weight:bold"><span style="font-style:italic">both</span></span></p>',
      '_**both**_',
    ],
    [
      'bold inside italic',
      '<p><span style="font-style:italic"><span style="font-weight:700">both</span></span></p>',
      '_**both**_',
    ],
    [
      'the nearest weight and style independently',
      '<p><span style="font-weight:bold;font-style:italic"><span style="font-weight:400">slant</span></span></p>' +
        '<p><span style="font-weight:bold;font-style:italic"><span style="font-style:normal">bold</span></span></p>' +
        '<p><span style="font-weight:normal"><span style="font-weight:700"><span>heavy</span></span></span></p>' +
        '<p><span style="font-weight:700;font-style:italic"><span>both</span></span></p>',
      '_slant_\n\n**bold**\n\n**heavy**\n\n_**both**_',
    ],
    [
      'nested styles in headings, links and lists',
      '<h2><span style="font-weight:bold"><span>Title</span></span></h2>' +
        '<h3><span style="font-weight:700"><span>Subtitle</span></span></h3>' +
        '<ul><li><span style="font-weight:bold"><a href="/guide"><span>Guide</span></a></span></li></ul>',
      '## **Title**\n\n### **Subtitle**\n\n- [**Guide**](/guide)',
    ],
    [
      'an underline, a strikethrough and a raised or lowered position on the outer of two spans',
      '<p>a <span style="text-decoration:underline"><span>line</span></span>, ' +
        '<span style="text-decoration:line-through"><span>struck</span></span>, ' +
        'x<span style="vertical-align:super"><span>2</span></span> and H<span style="vertical-align:sub"><span>2</span></span></p>',
      'a <u>line</u>, ~~struck~~, x<sup>2</sup> and H<sub>2</sub>',
    ],
    [
      'a link without its own underline',
      '<p><a href="/guide"><span style="text-decoration:underline"><span>Guide</span></span></a></p>',
      '[Guide](/guide)',
    ],
    [
      'Word bullets nested as deep as in Word',
      wordItem('ul', 1, 'a') +
        wordItem('ul', 2, 'b') +
        wordItem('ul', 3, 'c') +
        wordItem('ul', 2, 'd') +
        wordItem('ul', 1, 'e'),
      '- a\n  - b\n    - c\n  - d\n- e',
    ],
    [
      'Word numbers around a nested item',
      wordItem('ol', 1, 'one') + wordItem('ol', 1, 'two', 2) + wordItem('ol', 2, 'a') + wordItem('ol', 1, 'three', 3),
      '1. one\n2. two\n   1. a\n3. three',
    ],
    [
      'a Word numbered list inside bullets, and one right after them',
      wordItem('ul', 1, 'a') +
        wordItem('ol', 2, 'one') +
        wordItem('ol', 2, 'two', 2) +
        wordItem('ul', 1, 'b') +
        wordItem('ol', 1, 'first'),
      '- a\n  1. one\n  2. two\n- b\n\n1. first',
    ],
    [
      'a Word list that starts at 5 and goes on after a paragraph',
      wordItem('ol', 1, 'five', 5) +
        wordItem('ol', 1, 'six', 6) +
        wordParagraph('Text') +
        wordItem('ol', 1, 'seven', 7),
      '5. five\n6. six\n\nText\n\n7. seven',
    ],
    [
      'a nested Word list that starts at 3',
      wordItem('ol', 1, 'one') + wordItem('ol', 2, 'c', 3) + wordItem('ol', 1, 'two', 2),
      '1. one\n\n   3. c\n2. two',
    ],
    [
      'a few Word items copied from inside a list, from the depth of the first',
      wordItem('ul', 2, 'b') + wordItem('ul', 3, 'c') + wordItem('ul', 1, 'd'),
      '- b\n  - c\n- d',
    ],
    [
      'every list of a Word wrapper',
      wordItem('ul', 1, 'a') +
        wordWrapper(wordList('ul', 1, 'b'), wordList('ul', 2, 'c')) +
        wordWrapper(wordList('ul', 1, 'd'), wordList('ol', 1, 'first')) +
        wordItem('ol', 1, 'second', 2),
      '- a\n- b\n  - c\n- d\n\n1. first\n2. second',
    ],
    [
      'a paragraph between two lists of a Word wrapper',
      wordItem('ul', 1, 'a') +
        wordWrapper(wordList('ul', 1, 'b'), wordParagraph('Text'), wordList('ul', 1, 'c')) +
        wordItem('ul', 2, 'd'),
      '- a\n- b\n\nText\n\n- c\n  - d',
    ],
    [
      'a Word wrapper with an empty list',
      wordItem('ul', 1, 'a') +
        wordWrapper(wordList('ul', 1, 'b'), '<ul role="list"></ul>', wordList('ul', 1, 'c')) +
        wordItem('ul', 2, 'd'),
      '- a\n- b\n- c\n  - d',
    ],
    [
      'the alignment of a Word paragraph or heading unless it is the default',
      wordParagraph('left') + wordParagraph('middle', { align: 'center' }) + wordHeading(2, 'Right', 'right'),
      'left\n\n<div align="center">\n  middle\n</div>\n\n<div align="right">\n  ## Right\n</div>',
    ],
    [
      'an explicit left alignment from anywhere else',
      '<p style="text-align:left">left</p>',
      '<div align="left">\n  left\n</div>',
    ],
    [
      'Word headings one level below a pasted Title',
      wordTitle + wordHeading(1, 'One') + wordHeading(2, 'Two') + wordHeading(3, 'Three') + wordHeading(6, 'Six'),
      'Title\n\n## One\n\n### Two\n\n#### Three\n\n###### Six',
    ],
    [
      'the levels of Word headings pasted without a Title',
      wordHeading(1, 'One') + wordHeading(2, 'Two') + wordParagraph('Text'),
      '# One\n\n## Two\n\nText',
    ],
  ])('preserves %s through HTML paste, save and reopen', async (_, html, expected) => {
    const { container, ref, unmount } = renderEditor('');
    const editor = await editorIn(container);
    place(editor, () => $getRoot().selectEnd());
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/html', html);
    await act(async () => {
      editor.dispatchCommand(PASTE_COMMAND, new ClipboardEvent('paste', { clipboardData }));
    });
    const saved = ref.current?.getMarkdown() ?? '';
    expect(saved.trimEnd()).toBe(expected);
    expect(checkFragmentSave(saved, vocabulary, descriptors)).toBeUndefined();

    const pasted = runs(editor);
    unmount();
    const reopened = renderEditor(saved);
    expect(runs(await editorIn(reopened.container))).toEqual(pasted);
    expect(reopened.ref.current?.getMarkdown()).toBe(saved);
  });

  test('offers only vocabulary components in fragment mode, with a synthesized one for a component without a descriptor', async () => {
    expect(offeredMdxComponents(descriptors, vocabulary).map((d) => d.name)).toEqual([
      'Callout',
      'LinkOut',
      'Badge',
      'Img',
    ]);
    expect(offeredMdxComponents(descriptors, undefined)).toBe(descriptors);

    renderEditor('Hello');
    const items = await openInsertMenu();
    expect(items).toContain('Callout');
    expect(items).toContain('Badge');
    expect(items).not.toContain('Steps');
    const slash = (await screen.findByTestId('slash-options')).textContent ?? '';
    expect(slash).toContain('Callout');
    expect(slash).toContain('Badge');
    expect(slash).not.toContain('Steps');
  });

  test('renders a vocabulary component as the site component while typing', async () => {
    const { container } = renderEditor('<Callout tone="info">\n\nHello **there**\n\n</Callout>');
    const aside = await waitFor(() => {
      const el = container.querySelector('aside.site-callout[data-tone="info"]');
      if (!el) throw new Error('no callout');
      return el;
    });
    const nested = aside.querySelector('[contenteditable="true"]');
    expect(nested).not.toBeNull();
    expect(nested?.textContent).toBe('Hello there');
  });

  test('renders a vocabulary component that has no descriptor as the site component', async () => {
    const { container } = renderEditor('Say <Badge>New</Badge> now');
    const badge = await waitFor(() => {
      const el = container.querySelector('span.site-badge');
      if (!el) throw new Error('no badge');
      return el;
    });
    expect(badge.querySelector('[contenteditable="true"]')?.textContent).toBe('New');
  });

  test('a void-element component without a descriptor renders with no children and no error card', async () => {
    const { container } = renderEditor('<Img src="/a.png" />');
    await waitFor(() => expect(container.querySelector('img.site-img[src="/a.png"]')).not.toBeNull());
    expect(container.textContent).not.toContain('failed to render');
  });

  test('never fetches /api/render in fragment mode', async () => {
    const { container } = renderEditor('<Callout tone="info">\n\nHello\n\n</Callout>');
    const aside = await waitFor(() => {
      const el = container.querySelector('aside.site-callout');
      if (!el) throw new Error('no callout');
      return el;
    });
    fireEvent.focus(aside);
    act(() => getSelectedBlock()?.onPropChange('tone', 'warning'));
    await waitFor(() => expect(container.querySelector('aside[data-tone="warning"]')).not.toBeNull());
    expect(renderRequests()).toEqual([]);
  });

  test('a fragment with a descriptor that has an import saves without import lines', async () => {
    const { ref } = renderEditor('Hello');
    await openInsertMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Callout' }));
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('<Callout'));
    expect(ref.current?.getMarkdown()).not.toMatch(/^\s*import\s/m);
  });

  test('editing a child inline keeps the component and its props', async () => {
    const { container, ref } = renderEditor('<Callout tone="info">\n\nHello\n\n</Callout>');
    const nestedRoot = await waitFor(() => {
      const el = container.querySelector('aside.site-callout [contenteditable="true"]');
      if (!el) throw new Error('no nested editor');
      return el;
    });
    const nested = lexicalOf(nestedRoot);
    act(() => {
      nested.update(
        () => {
          const paragraph = $getRoot().getFirstChild();
          if ($isElementNode(paragraph)) paragraph.append($createTextNode(' world'));
        },
        { discrete: true },
      );
      nested.dispatchCommand(BLUR_COMMAND, new FocusEvent('blur'));
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('Hello world'));
    expect(ref.current?.getMarkdown()).toMatch(/<Callout tone="info">[\s\S]*Hello world[\s\S]*<\/Callout>/);
  });

  test('the caret moving into a nested editor clears the one left in each editor around it, and typing brings none back', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors);
    let realm: Realm | undefined;
    const { container, ref } = renderEditor(
      'Lead\n\n<Section id="s" label="S">\n\nText\n\n<Group>\n\nx\n\n</Group>\n\n</Section>\n\n| a | b |\n| - | - |\n| c | d |',
      undefined,
      [
        realmPlugin({
          init: (r) => {
            realm = r;
          },
        })(),
      ],
    );
    const main = await editorIn(container);
    const section = await editorIn(container, 'section.site-section');
    const group = await editorIn(container, 'section.site-section .site-group');
    const cell = await editorIn(container, 'td');
    // Lexical saw the caret in the body last, so from here on it clears neither editor around it.
    moveCaret(group);
    leaveCaret(main, section);
    // With focus elsewhere (the Insert menu, say), the page's caret in a body leaves the carets an insert may have placed.
    const elsewhere = document.body.appendChild(document.createElement('button'));
    act(() => {
      elsewhere.focus();
      caretMoved();
    });
    elsewhere.remove();
    expect(caretOf(main)).not.toBeNull();
    expect(caretOf(section)).not.toBeNull();
    act(() => group.getRootElement()?.focus());
    moveCaret(group);
    expect(caretOf(main)).toBeNull();
    expect(caretOf(section)).toBeNull();
    expect(caretOf(group)).not.toBeNull();
    act(() => {
      group.update(
        () => {
          const paragraph = $getRoot().getFirstChild();
          if ($isElementNode(paragraph)) paragraph.append($createTextNode('yz'));
        },
        { discrete: true },
      );
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('xyz'));
    expect(caretOf(main)).toBeNull();
    expect(caretOf(section)).toBeNull();
    // The page's caret, and so the next key, stays in the body.
    expect(group.getRootElement()?.contains(document.getSelection()?.anchorNode ?? null)).toBe(true);
    // A table cell is a nested editor too. Lexical saw the body active last, so the body's caret is the only one it clears.
    leaveCaret(main);
    // Stands in for a click into a cell in a browser, which reaches no selection-change command.
    const unheard = cell.registerCommand(SELECTION_CHANGE_COMMAND, () => true, COMMAND_PRIORITY_CRITICAL);
    act(() => cell.getRootElement()?.focus());
    moveCaret(cell);
    unheard();
    expect(caretOf(main)).toBeNull();
    // The toolbar and the Insert menu act on the cell all the same.
    expect(realm?.getValue(activeEditor$)).toBe(cell);
  });

  test('a key typed in a nested editor before the browser tells of the caret there brings none back around it', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors);
    const { container, ref } = renderEditor(
      'Lead\n\n<Section id="s" label="S">\n\nText\n\n</Section>\n\n| a | b |\n| - | - |\n| c | d |',
    );
    const main = await editorIn(container);
    for (const nested of [await editorIn(container, 'section.site-section'), await editorIn(container, 'td')]) {
      act(() => main.getRootElement()?.focus());
      moveCaret(main);
      expect(caretOf(main)).not.toBeNull();
      // A browser tells of the caret with the next frame; here it would be at once.
      window.addEventListener('selectionchange', holdBack, true);
      act(() => {
        nested.getRootElement()?.focus();
        nested.update(() => $getRoot().selectEnd().insertText('+'), { discrete: true });
      });
      window.removeEventListener('selectionchange', holdBack, true);
      expect(caretOf(main)).toBeNull();
      expect(nested.getRootElement()?.contains(document.activeElement)).toBe(true);
    }
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('Text+'));
    expect(ref.current?.getMarkdown()).toContain('| c+ |');
    expect(ref.current?.getMarkdown()).toStartWith('Lead\n');
  });

  test('a rendered link does not navigate, including target=_top', async () => {
    const { container } = renderEditor('<LinkOut href="https://x.example" target="_top">go</LinkOut>');
    const anchor = await waitFor(() => {
      const el = container.querySelector('a[href="https://x.example"]');
      if (!el) throw new Error('no anchor');
      return el;
    });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    anchor.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });

  test('a component that throws shows a labelled card and keeps the children editable', async () => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Boom } }) });
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container } = renderEditor('<Boom>\n\nStill here\n\n</Boom>');
      await waitFor(() => expect(container.textContent).toContain('Boom failed to render: kaboom'));
      const editable = Array.from(container.querySelectorAll('[contenteditable="true"]')).find(
        (el) => el.textContent === 'Still here',
      );
      expect(editable).toBeDefined();
    } finally {
      consoleError.mockRestore();
    }
  });

  test('selecting the component publishes a SelectedBlock whose onPropChange rewrites the attribute', async () => {
    const { container, ref } = renderEditor('<Callout tone="info">\n\nHello\n\n</Callout>');
    const aside = await waitFor(() => {
      const el = container.querySelector('aside.site-callout');
      if (!el) throw new Error('no callout');
      return el;
    });
    fireEvent.click(aside);
    expect(getSelectedBlock()?.name).toBe('Callout');
    act(() => getSelectedBlock()?.onPropChange('tone', 'warning'));
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('tone="warning"'));
  });

  test('prop edits after typing in the body keep the typed text and each other, and refresh the panel attrs', async () => {
    const { container, ref } = renderEditor('<Callout tone="info">\n\nHello\n\n</Callout>');
    const nestedRoot = await waitFor(() => {
      const el = container.querySelector('aside.site-callout [contenteditable="true"]');
      if (!el) throw new Error('no nested editor');
      return el;
    });
    fireEvent.click(nestedRoot);
    const nested = lexicalOf(nestedRoot);
    act(() => {
      nested.update(
        () => {
          const paragraph = $getRoot().getFirstChild();
          if ($isElementNode(paragraph)) paragraph.append($createTextNode(' world'));
        },
        { discrete: true },
      );
      nested.dispatchCommand(BLUR_COMMAND, new FocusEvent('blur'));
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('Hello world'));
    act(() => {
      getSelectedBlock()?.onPropChange('tone', 'warning');
      getSelectedBlock()?.onPropChange('title', 'Heads up');
    });
    await waitFor(() => expect(getSelectedBlock()?.attrs).toEqual({ tone: 'warning', title: 'Heads up' }));
    const markdown = ref.current?.getMarkdown() ?? '';
    expect(markdown).toContain('Hello world');
    expect(markdown).toContain('tone="warning"');
    expect(markdown).toContain('title="Heads up"');
  });

  test('a list prop edited in the panel saves as JSON and publish renders the same value', async () => {
    type Link = { label: string; href: string };
    const List = ({ items }: { items: Link[] }) => (
      <ul className="site-list">
        {items.map((item) => (
          <li key={item.href}>
            <a href={item.href}>{item.label}</a>
          </li>
        ))}
      </ul>
    );
    const listVocabulary = defineFragmentComponents({ components: { List } });
    setSiteRender({ vocabulary: listVocabulary });
    const linkFields = { label: { type: 'string' }, href: { type: 'string' } } as const;
    setMdxComponents([
      {
        name: 'List',
        kind: 'flow',
        props: [{ name: 'items', type: 'list', of: { type: 'object', fields: linkFields } }],
      },
    ]);
    const ref = createRef<MDXEditorMethods>();
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor ref={ref} value={'<List items={[]} />'} onChange={() => {}} fragment />
        <JsxPropsPanel />
        <button type="button">outside</button>
      </QueryClientProvider>,
    );
    const list = await waitFor(() => {
      const el = container.querySelector('ul.site-list');
      if (!el) throw new Error('no list');
      return el;
    });
    fireEvent.click(list);
    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const labelInput = await screen.findByLabelText('Label');
    labelInput.focus();
    fireEvent.change(labelInput, { target: { value: 'A' } });
    const hrefInput = screen.getByLabelText('Href');
    hrefInput.focus();
    fireEvent.change(hrefInput, { target: { value: '/a' } });
    expect(ref.current?.getMarkdown()).not.toContain('"/a"');
    fireEvent.focusOut(screen.getByLabelText('Href'), {
      relatedTarget: screen.getByRole('button', { name: 'outside' }),
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('items={[{"label":"A","href":"/a"}]}'));
    const { Component, error } = await evaluateMDXToComponent(ref.current?.getMarkdown() ?? '', listVocabulary);
    expect(error).toBeUndefined();
    expect(Component && renderToStaticMarkup(<Component />)).toContain('<li><a href="/a">A</a></li>');
  });

  test('fragment mode with the empty vocabulary offers only snippets and keeps an existing <Callout> editable as a generic card, with no /api/render fetch', async () => {
    setSiteRender({ vocabulary: EMPTY_FRAGMENT_VOCABULARY });
    setMdxComponents([...descriptors, { name: 'Note', kind: 'snippet', insert: { label: 'Note' }, content: 'A note' }]);
    expect(offeredMdxComponents(descriptors, EMPTY_FRAGMENT_VOCABULARY)).toEqual([]);
    const { container } = renderEditor('<Callout>\n\nStill editable\n\n</Callout>');
    await waitFor(() =>
      expect(
        Array.from(container.querySelectorAll('[contenteditable="true"]')).some(
          (el) => el.textContent === 'Still editable',
        ),
      ).toBe(true),
    );
    expect(container.querySelector('aside.site-callout')).toBeNull();
    expect(await openInsertMenu()).toEqual(['Picture', 'Table', 'Divider line', 'Code block', 'Note']);
    expect(renderRequests()).toEqual([]);
  });

  test('the slash menu also mounts in a component body, offering the same components', async () => {
    const { container } = renderEditor('<Callout tone="info">\n\nHello\n\n</Callout>');
    const nested = await waitFor(() => {
      const el = container.querySelector('aside.site-callout [data-testid="slash-options"]');
      if (!el) throw new Error('no slash menu in the component body');
      return el;
    });
    const root = Array.from(container.querySelectorAll('[data-testid="slash-options"]')).find(
      (el) => !el.closest('aside.site-callout'),
    );
    expect(root).toBeDefined();
    expect(root).not.toBe(nested);
    expect(nested.textContent).toBe(root?.textContent ?? '');
    expect(nested.textContent).toContain('Badge');
  });

  test('with a component selected in a body, the toolbar inserts right after it in that body', async () => {
    const { container, ref } = renderEditor(
      '<Callout tone="info">\n\nHello\n\n<Img src="/a.png" />\n\nAfter\n\n</Callout>',
    );
    const body = await waitFor(() => {
      const el = container.querySelector('aside.site-callout [contenteditable="true"]');
      if (!el?.querySelector('img.site-img')) throw new Error('no body with the image');
      return el;
    });
    // What an arrow key onto the image does: the image itself is selected, with no caret.
    act(() => {
      lexicalOf(body).update(
        () => {
          const image = $getRoot().getChildAtIndex(1);
          if (!image) throw new Error('no image node');
          const selection = $createNodeSelection();
          selection.add(image.getKey());
          $setSelection(selection);
        },
        { discrete: true },
      );
    });
    await openInsertMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Badge' }));
    await waitFor(() => expect(ref.current?.getMarkdown()).toMatch(/<Img[^>]*\/>\s*<Badge \/>\s*After/));
    expect(ref.current?.getMarkdown()).toMatch(/^<Callout tone="info">[\s\S]*<\/Callout>\s*$/);
  });

  test('every toolbar insert lands in the body the caret is in, while earlier inserts reshape that body', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors);
    const { container } = renderEditor(
      'Root text\n\n<Eyebrow>\n  Outer\n\n  <Eyebrow>\n    Inner\n  </Eyebrow>\n</Eyebrow>\n',
    );
    const outer = await waitFor(() => {
      const el = container.querySelector('[data-mdx-block="Eyebrow"]');
      if (!el?.querySelector('[data-mdx-block="Eyebrow"] [contenteditable="true"]')) throw new Error('no nested body');
      return el;
    });
    const root = lexicalOf(container.querySelector('[contenteditable="true"]'));
    const outerBody = () => lexicalOf(outer.querySelector('[contenteditable="true"]'));
    const counts = () => ({
      inside: outer.querySelectorAll('[data-mdx-block="Eyebrow"]').length,
      total: container.querySelectorAll('[data-mdx-block="Eyebrow"]').length,
    });
    const placements = {
      'text end': () => place(outerBody(), () => $firstTextParagraph().selectEnd()),
      'text start': () => place(outerBody(), () => $firstTextParagraph().selectStart()),
      // What an arrow key onto a component does: the component the end insert left after the text is selected.
      'component selected': () =>
        place(outerBody(), () => {
          const component = $firstTextParagraph().getNextSibling();
          if (!component) throw new Error('no component after the text');
          const selection = $createNodeSelection();
          selection.add(component.getKey());
          $setSelection(selection);
        }),
      'after typing': () =>
        place(outerBody(), () => {
          $firstTextParagraph().append($createTextNode(' x'));
          $firstTextParagraph().selectEnd();
        }),
      'after visiting the root': () => {
        place(root, () => $getRoot().selectStart());
        place(outerBody(), () => $firstTextParagraph().selectEnd());
      },
      'after visiting the nested body': () => {
        place(lexicalOf(outer.querySelector('[data-mdx-block="Eyebrow"] [contenteditable="true"]')), () =>
          $getRoot().selectEnd(),
        );
        place(outerBody(), () => $firstTextParagraph().selectEnd());
      },
    };
    const trigger = screen.getByRole('button', { name: 'Insert' });
    /* oxlint-disable no-await-in-loop -- each insert must land before the next caret placement starts. */
    for (const [placement, run] of Object.entries(placements)) {
      const before = counts();
      run();
      fireEvent.click(trigger);
      // Only the needed item: a role query scans the whole editor's DOM on every poll.
      const item = await waitFor(() => {
        const el = [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === 'Eyebrow');
        if (!el) throw new Error('no Eyebrow item');
        return el;
      });
      fireEvent.click(item);
      await waitFor(() =>
        expect({ placement, ...counts() }).toEqual({
          placement,
          inside: before.inside + 1,
          total: before.total + 1,
        }),
      );
    }
    /* oxlint-enable no-await-in-loop */
  });

  test.each(siteDescriptors.map((d) => d.name))(
    'the %s default inserts as written and passes the save check',
    async (name) => {
      setSiteRender({ vocabulary: siteVocabulary });
      setMdxComponents(siteDescriptors);
      const { ref, container } = renderEditor('Hello');
      await openInsertMenu();
      fireEvent.click(screen.getByRole('menuitem', { name }));
      await waitFor(() => expect(ref.current?.getMarkdown()).toContain(`<${name}`));
      expect(container.textContent).not.toContain('failed to render');
      expect(checkFragmentSave(ref.current?.getMarkdown() ?? '', siteVocabulary, siteDescriptors)).toBeUndefined();
    },
  );

  test('the save check refuses a component placed directly inside one whose descriptor disallows it', () => {
    const keepsEyebrowOut = siteDescriptors.map((d) => (d.name === 'Section' ? { ...d, disallow: ['Eyebrow'] } : d));
    const mdx = '<Section id="s" label="S">\n\n<Eyebrow>A</Eyebrow>\n\n</Section>\n';
    expect(checkFragmentSave(mdx, siteVocabulary, keepsEyebrowOut)).toEqual({
      message: "Eyebrow can't go directly inside Section (line 3).",
      line: 3,
    });
    expect(checkFragmentSave(mdx, siteVocabulary, siteDescriptors)).toBeUndefined();
  });

  test('a component body that cannot be loaded is contained to its block and the editor keeps working', async () => {
    let insertBroken: (() => void) | undefined;
    const brokenInsert = realmPlugin({
      init(realm) {
        // The payload a CommonMark-parsed default produced: an `html` node no editor can load.
        insertBroken = () =>
          realm.pub(insertJsx$, {
            kind: 'flow',
            name: 'Callout',
            props: {},
            children: [{ type: 'html', value: '<Eyebrow>label</Eyebrow>' }],
          });
      },
    });
    const consoleError = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container, ref } = renderEditor('Hello', undefined, [brokenInsert()]);
      await waitFor(() => expect(container.querySelector('[contenteditable="true"]')).not.toBeNull());
      act(() => insertBroken?.());
      const card = await waitFor(() => {
        const el = container.querySelector('[data-mdx-block="Callout"][role="alert"]');
        if (!el) throw new Error('no failure card');
        return el;
      });
      expect(card.textContent).toContain('Callout failed to render');
      // The rest of the editor still edits and saves.
      const root = lexicalOf(container.querySelector('[contenteditable="true"]'));
      act(() => {
        root.update(
          () => {
            const paragraph = $getRoot().getFirstChild();
            if ($isElementNode(paragraph)) paragraph.append($createTextNode(' again'));
          },
          { discrete: true },
        );
      });
      await waitFor(() => expect(ref.current?.getMarkdown()).toContain('Hello again'));
      // The broken block is removable from the panel.
      fireEvent.click(card);
      fireEvent.click(await screen.findByRole('button', { name: 'Remove Callout' }));
      await waitFor(() => expect(ref.current?.getMarkdown()).not.toContain('<Callout'));
      expect(ref.current?.getMarkdown()).toContain('Hello again');
    } finally {
      consoleError.mockRestore();
    }
  });
});

/** The editor's `index`th text node, in document order. Call inside an update. */
function $text(index: number): TextNode {
  const text = $getRoot().getAllTextNodes()[index];
  if (!text) throw new Error(`no text node ${index}`);
  return text;
}

/** A caret in the `index`th text node: at its start, one character in, or at its end. */
const caretIn = (index: number, at: 'start' | 'middle' | 'end') => () => {
  const text = $text(index);
  const offset = at === 'start' ? 0 : at === 'middle' ? 1 : text.getTextContentSize();
  text.select(offset, offset);
};

/** A text selection from one character into the `from`th text node to one character into the `to`th. */
const textFrom = (from: number, to: number) => () => {
  const selection = $createRangeSelection();
  selection.anchor.set($text(from).getKey(), 1, 'text');
  selection.focus.set($text(to).getKey(), 1, 'text');
  $setSelection(selection);
};

/**
 * Clicks the way a browser does: the click is `window.event` while its handlers and their microtasks run, so Lexical
 * keeps its own selection instead of reading it back from the page; timers run after the click, without it.
 * happy-dom has no `window.event`, and read back, a caret between two list items moves into the next item.
 */
async function clickAsBrowser(element: Element): Promise<void> {
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  Object.defineProperty(window, 'event', { configurable: true, get: () => click });
  // Queued before any timer the click queues, and run after every microtask.
  setTimeout(() => Reflect.deleteProperty(window, 'event'), 0);
  fireEvent(element, click);
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** The `/` menu's entry `key` in the body inside `selector`, as the test double lists it. */
function slashEntry(container: HTMLElement, selector: string, key: string): HTMLButtonElement {
  const entries = container.querySelectorAll(`${selector} [data-testid="slash-options"] button`);
  const entry = Array.from(entries).find((button) => button.textContent === key);
  if (!(entry instanceof HTMLButtonElement)) throw new Error(`no ${key} in the \`/\` menu of ${selector}`);
  return entry;
}

/** Picks `name` from the toolbar's insert menu. */
async function insertFromMenu(name = 'Callout'): Promise<void> {
  await openInsertMenu();
  await clickAsBrowser(screen.getByRole('menuitem', { name }));
}

/** `renderEditor`, with `placeOnly` doing what the insert menus do before they publish, and publishing nothing. */
function renderPlacingOnly(markdown: string) {
  let realm: Realm | undefined;
  const view = renderEditor(markdown, undefined, [
    realmPlugin({
      init: (r) => {
        realm = r;
      },
    })(),
  ]);
  const site = { fragment: true, blockTypes: new Set<string>(), outline: new Set<string>() };
  const placeOnly = (editor: LexicalEditor) =>
    act(() => {
      if (!realm) throw new Error('no realm');
      placeForInsert(realm, insertTargetOf(editor, site), 'block');
    });
  return { ...view, placeOnly };
}

/** A node's type, with its children's for an element. */
type Shape = string | [string, Shape[]];

function $shape(node: LexicalNode): Shape {
  return $isElementNode(node) ? [node.getType(), node.getChildren().map($shape)] : node.getType();
}

/** The editor's whole structure: each node's type, nested as the nodes are. */
function shapeOf(editor: LexicalEditor): Shape {
  return editor.getEditorState().read(() => $shape($getRoot()));
}

/** How many blocks an editor holds at its top level. */
function blockCount(editor: LexicalEditor): number {
  return editor.getEditorState().read(() => $getRoot().getChildrenSize());
}

/** The editor of the first `[contenteditable]` inside `selector`, or the main editor's. */
async function editorIn(container: HTMLElement, selector = ''): Promise<LexicalEditor> {
  return lexicalOf(
    await waitFor(() => {
      const el = container.querySelector(`${selector} [contenteditable="true"]`.trim());
      if (!el) throw new Error(`no editor in ${selector || 'the page'}`);
      return el;
    }),
  );
}

describe('where an insert lands', () => {
  beforeEach(() => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors);
  });

  test('insertTargetOf reads what the editor the author is in can take', async () => {
    const { container } = renderEditor(
      'Say <Eyebrow>inline</Eyebrow> here\n\n<Kicker>t</Kicker>\n\n<Section id="s" label="S">\n\n<Callout>\n\nx\n\n</Callout>\n\n</Section>\n\n| a | b |\n| - | - |\n| c | d |',
    );
    const site = { fragment: true, blockTypes: new Set(['Kicker']), outline: new Set(['Section']) };
    const main = await editorIn(container);
    const callout = await editorIn(container, 'aside.site-callout');
    // Plain fields only: a failure message that printed an editor would walk its whole page.
    const read = (editor: LexicalEditor | null, at = site) => {
      const target = insertTargetOf(editor, at);
      if (!target) return null;
      const { line, blocks, outline } = target;
      return { line: line?.name, besideMain: line?.parent === main, blocks, inOutline: !!outline };
    };
    expect(read(null)).toBeNull();
    expect(read(main)).toEqual({ line: undefined, besideMain: false, blocks: true, inOutline: false });
    expect(read(await editorIn(container, '[data-mdx-block="Kicker"]'))).toEqual({
      line: 'Kicker',
      besideMain: true,
      blocks: true,
      inOutline: false,
    });
    // A component inside a line of text holds only that line.
    expect(read(await editorIn(container, '[data-mdx-block="Eyebrow"]'))).toEqual({
      line: undefined,
      besideMain: false,
      blocks: false,
      inOutline: false,
    });
    // A table cell holds a line of text.
    expect(read(await editorIn(container, 'td'))).toEqual({
      line: undefined,
      besideMain: false,
      blocks: false,
      inOutline: false,
    });
    // A Section is a contents entry: everything inside it, at any depth, is in the outline.
    expect(read(callout)).toEqual({ line: undefined, besideMain: false, blocks: true, inOutline: true });
    // On a page every component body is one line.
    expect(read(callout, { ...site, fragment: false })).toEqual({
      line: undefined,
      besideMain: false,
      blocks: false,
      inOutline: true,
    });
  });

  test.each([
    ['at the start of its body', 'section.site-section', () => $getRoot().selectStart()],
    ['in a Group inside it', 'section.site-section .site-group', () => $getRoot().selectEnd()],
  ] as const)(
    'Section from inside a Section, %s, adds the next section right after it and takes the caret; one undo takes it back',
    async (_case, selector, select) => {
      const markdown = 'Lead\n\n<Section id="s" label="S">\n\n<Group>\n\nx\n\n</Group>\n\n</Section>\n\nEnd';
      const { container, ref } = renderEditor(markdown);
      const root = await editorIn(container);
      place(await editorIn(container, selector), select);
      await insertFromMenu('Section');
      await waitFor(() =>
        expect(ref.current?.getMarkdown()).toBe(
          'Lead\n\n<Section id="s" label="S">\n\n<Group>\n\nx\n\n</Group>\n\n</Section>\n\n<Section>\n  <Eyebrow>01 — Section label</Eyebrow>\n\n  ## Section title\n\n  Section text.\n</Section>\n\nEnd',
        ),
      );
      const added = lexicalOf(
        container.querySelectorAll('section.site-section')[1]?.querySelector('[contenteditable="true"]'),
      );
      await waitFor(() => expect(added.getEditorState().read(() => $isRangeSelection($getSelection()))).toBe(true));
      act(() => {
        root.dispatchCommand(UNDO_COMMAND, undefined);
      });
      await waitFor(() => expect(ref.current?.getMarkdown()).toBe(markdown));
    },
  );

  test('insertTargetOf names the component an insert lands directly inside', async () => {
    const { container } = renderEditor(
      'Lead\n\n<Section id="s" label="S">\n\n<Kicker>t</Kicker>\n\nx\n\n| a | b |\n| - | - |\n| c | d |\n\n</Section>',
    );
    const site = { fragment: true, blockTypes: new Set(['Kicker']), outline: new Set(['Section']) };
    const inside = async (selector?: string) => insertTargetOf(await editorIn(container, selector), site)?.inside;
    expect(await inside()).toEqual({ block: null, inline: null });
    expect(await inside('section.site-section')).toEqual({ block: 'Section', inline: 'Section' });
    // A block goes beside a text style's line, in the Section around it; a text component goes inside the line.
    expect(await inside('[data-mdx-block="Kicker"]')).toEqual({ block: 'Section', inline: 'Kicker' });
    // A table cell is no component's body: what goes in it is in the Section around the table.
    expect(await inside('section.site-section td')).toEqual({ block: 'Section', inline: 'Section' });
  });

  test.each([
    ['a text selection across two lines', 'one\n\ntwo', textFrom(0, 1), '<Callout />\n\none\n\ntwo'],
    [
      'a text selection starting in a list item',
      '- one\n- two\n- three',
      textFrom(1, 2),
      '<Callout />\n\n- one\n- two\n- three',
    ],
    ['the caret at the start of a line', 'one\n\ntwo', caretIn(1, 'start'), 'one\n\n<Callout />\n\ntwo'],
    ['the caret at the end of a line', 'one\n\ntwo', caretIn(0, 'end'), 'one\n\n<Callout />\n\ntwo'],
    ['the caret in the middle of a line', 'one\n\ntwo', caretIn(0, 'middle'), 'one\n\n<Callout />\n\ntwo'],
    ['the caret at the end of a heading', '## Title\n\ntwo', caretIn(0, 'end'), '## Title\n\n<Callout />\n\ntwo'],
    [
      'the caret at the end of a middle list item',
      '- one\n- two\n- three',
      caretIn(1, 'end'),
      '- one\n- two\n\n<Callout />\n\n- three',
    ],
    [
      'the caret at the start of a middle list item',
      '- one\n- two\n- three',
      caretIn(1, 'start'),
      '- one\n\n<Callout />\n\n- two\n- three',
    ],
    // The part after the insert counts from 1 again, not on from 2.
    [
      'the caret at the end of a middle numbered item',
      '1. one\n2. two\n3. three',
      caretIn(1, 'end'),
      '1. one\n2. two\n\n<Callout />\n\n1. three',
    ],
    [
      'the caret at the end of a middle item in a list that starts at 5',
      '5. five\n6. six\n7. seven',
      caretIn(1, 'end'),
      '5. five\n6. six\n\n<Callout />\n\n1. seven',
    ],
    ['the caret at the end of the last list item', '- one\n- two', caretIn(1, 'end'), '- one\n- two\n\n<Callout />'],
    [
      'the caret at the start of the first list item',
      '- one\n- two',
      caretIn(0, 'start'),
      '<Callout />\n\n- one\n- two',
    ],
    ['the caret at the end of a quote', '> one\n>\n> two', caretIn(1, 'end'), '> one\n>\n> two\n\n<Callout />'],
    [
      'the caret on an empty line',
      'one\n\ntwo',
      () => {
        const line = $getRoot().getFirstChildOrThrow().insertAfter($createParagraphNode());
        if ($isElementNode(line)) line.select();
      },
      'one\n\n<Callout />\n\ntwo',
    ],
    [
      'the caret on an empty first line of a quote',
      '> two',
      () => {
        const line = $createParagraphNode();
        $text(0).getParentOrThrow().insertBefore(line);
        line.select();
      },
      '<Callout />\n\n> two',
    ],
    ['no caret, the editor never focused', 'one', null, 'one\n\n<Callout />'],
  ] as const)('%s: the insert lands between lines', async (_case, markdown, select, expected) => {
    const { container, ref } = renderEditor(markdown);
    const editor = await editorIn(container);
    if (select) place(editor, select);
    await insertFromMenu();
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(expected));
  });

  test('a snippet over selected text keeps the text and lands before the line the selection starts in', async () => {
    setMdxComponents(withNote);
    const { container, ref } = renderEditor('one\n\ntwo');
    place(await editorIn(container), textFrom(0, 1));
    await insertFromMenu('Note');
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe('A note\n\none\n\ntwo'));
  });

  test.each([
    ['end', '<Kicker>t</Kicker>\n\n<Callout />'],
    ['start', '<Callout />\n\n<Kicker>t</Kicker>'],
  ] as const)('the caret at the %s of a one-line text style puts the insert beside its line', async (at, expected) => {
    const { container, ref } = renderEditor('<Kicker>t</Kicker>');
    const body = await editorIn(container, '[data-mdx-block="Kicker"]');
    place(body, () => (at === 'end' ? $getRoot().selectEnd() : $getRoot().selectStart()));
    await insertFromMenu();
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(expected));
  });

  test('in a component body, the insert lands after the line with a line to type on after it, and one undo takes it back', async () => {
    const { container, ref } = renderEditor('<Section id="s" label="S">\n\nx\n\n</Section>');
    const root = await editorIn(container);
    const body = await editorIn(container, 'section.site-section');
    const before = ref.current?.getMarkdown();
    place(body, () => $getRoot().selectEnd());
    await insertFromMenu();
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section id="s" label="S">\n\nx\n\n<Callout />\n\n\n\n</Section>'),
    );
    const last = body.getEditorState().read(() => {
      const node = $getRoot().getLastChild();
      return $isParagraphNode(node) && node.isEmpty();
    });
    expect(last).toBe(true);
    act(() => {
      root.dispatchCommand(UNDO_COMMAND, undefined);
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(before));
    // The body itself, not only its copy in the document.
    expect(body.getEditorState().read(() => $getRoot().getTextContent())).toBe('x');
  });

  test.each([
    ['in the main text', 'one\n\ntwo', '', caretIn(0, 'end'), 'Callout', 'one\n\n<Callout />\n\ntwo'],
    // mdxeditor adds a line after a block that ends the document, as an update of its own.
    ['at the end of the document', 'one', '', caretIn(0, 'end'), 'Callout', 'one\n\n<Callout />'],
    // The caret leaves the text style's editor for the one around it, which mdxeditor records as a step.
    [
      'beside a one-line text style',
      'one\n\n<Kicker>t</Kicker>',
      '[data-mdx-block="Kicker"]',
      () => $getRoot().selectEnd(),
      'Callout',
      'one\n\n<Kicker>t</Kicker>\n\n<Callout />',
    ],
    // The list is split for the insert, as an edit of its own.
    [
      'of a list split',
      '- one\n- two\n- three',
      '',
      caretIn(1, 'end'),
      'Callout',
      '- one\n- two\n\n<Callout />\n\n- three',
    ],
    [
      'of a snippet in a component body',
      '<Section id="s" label="S">\n\nx\n\n</Section>',
      'section.site-section',
      () => $getRoot().selectEnd(),
      'Note',
      '<Section id="s" label="S">\n\nx\n\nA note\n\n</Section>',
    ],
  ] as const)('one undo takes back an insert %s', async (_case, markdown, where, select, name, expected) => {
    setMdxComponents(withNote);
    const { container, ref } = renderEditor(markdown);
    const root = await editorIn(container);
    place(await editorIn(container, where), select);
    const before = ref.current?.getMarkdown();
    await insertFromMenu(name);
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(expected));
    act(() => {
      root.dispatchCommand(UNDO_COMMAND, undefined);
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(before));
  });

  test('a `/` insert beside a one-line text style: one undo leaves the line as the author sees it', async () => {
    const { container, ref } = renderEditor('one\n\n<Kicker>t</Kicker>');
    const root = await editorIn(container);
    const body = await editorIn(container, '[data-mdx-block="Kicker"]');
    const before = ref.current?.getMarkdown();
    place(body, () => {
      $getRoot().selectEnd();
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText('/Cal');
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe('one\n\n<Kicker>t/Cal</Kicker>'));
    await clickAsBrowser(slashEntry(container, '[data-mdx-block="Kicker"]', 'Callout'));
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe('one\n\n<Kicker>t</Kicker>\n\n<Callout />'));
    // The tidy after the insert, queued once the insert started.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    act(() => {
      root.dispatchCommand(UNDO_COMMAND, undefined);
    });
    // The saved document and the line on screen agree: the typed query is gone from both.
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(before));
    expect(body.getEditorState().read(() => $getRoot().getTextContent())).toBe('t');
  });

  test('a `/` insert in a component body: one undo takes it back, and the query stays gone', async () => {
    const { container, ref } = renderEditor('<Section id="s" label="S">\n\nx\n\n</Section>');
    const root = await editorIn(container);
    const body = await editorIn(container, 'section.site-section');
    const before = ref.current?.getMarkdown();
    place(body, () => {
      $getRoot().selectEnd();
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText('/Cal');
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('x/Cal'));
    await clickAsBrowser(slashEntry(container, 'section.site-section', 'Callout'));
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section id="s" label="S">\n\nx\n\n<Callout />\n\n\n\n</Section>'),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    act(() => {
      root.dispatchCommand(UNDO_COMMAND, undefined);
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(before));
    expect(body.getEditorState().read(() => $getRoot().getTextContent())).toBe('x');
  });

  test('an insert that lands nothing keeps the empty line it was to take and adds no line after a body', async () => {
    const { container, ref, placeOnly } = renderPlacingOnly(
      'one\n\ntwo\n\n<Section id="s" label="S">\n\nx\n\n<Callout />\n\n</Section>',
    );
    const main = await editorIn(container);
    const body = await editorIn(container, 'section.site-section');
    place(main, () => {
      const line = $getRoot().getFirstChildOrThrow().insertAfter($createParagraphNode());
      if ($isElementNode(line)) line.select();
    });
    const before = ref.current?.getMarkdown();
    placeOnly(main);
    // The Callout ending the body, selected: a block would go last, with a line after it.
    place(body, () => {
      const selection = $createNodeSelection();
      selection.add($getRoot().getLastChildOrThrow().getKey());
      $setSelection(selection);
    });
    placeOnly(body);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    // The main text: one, the empty line, two, the Section and the line mdxeditor keeps after a last component.
    expect([blockCount(main), blockCount(body)]).toEqual([5, 2]);
    expect(ref.current?.getMarkdown()).toBe(before);
  });

  test.each([
    ['a list', '- one\n- two\n- three', caretIn(1, 'end')],
    // The nested list, the item holding it and the outer list are all split.
    ['a list inside a list item', '- one\n  - a\n  - b\n  - c\n- two', caretIn(2, 'end')],
    [
      'a quote, around the empty line the insert was to take',
      '> one\n>\n> two',
      () => {
        const line = $createParagraphNode();
        $text(0).getParentOrThrow().insertAfter(line);
        line.select();
      },
    ],
  ] as const)('%s split for an insert that lands nothing is put back together', async (_case, markdown, select) => {
    const { container, ref, placeOnly } = renderPlacingOnly(markdown);
    const main = await editorIn(container);
    place(main, select);
    const before = [shapeOf(main), ref.current?.getMarkdown()];
    placeOnly(main);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect([shapeOf(main), ref.current?.getMarkdown()]).toEqual(before);
  });

  test('putting a split back keeps an edit that came in meanwhile', async () => {
    const { container, ref, placeOnly } = renderPlacingOnly('- one\n- two\n- three');
    const main = await editorIn(container);
    place(main, caretIn(1, 'end'));
    placeOnly(main);
    // A teammate's edit, arriving before the put-back.
    act(() => main.update(() => $text(2).setTextContent('THREE'), { discrete: true }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(ref.current?.getMarkdown()).toBe('- one\n- two\n- THREE');
  });

  test('a snippet at the end of a middle list item splits the list there', async () => {
    setMdxComponents(withNote);
    const { container, ref } = renderEditor('- one\n- two\n- three');
    place(await editorIn(container), caretIn(1, 'end'));
    await insertFromMenu('Note');
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe('- one\n- two\n\nA note\n\n- three'));
  });

  test('a snippet in a nested list leaves the items after it where they are saved', async () => {
    setMdxComponents(withNote);
    const { container, ref } = renderEditor('- one\n  - a\n  - b\n- two');
    const main = await editorIn(container);
    place(main, caretIn(1, 'end'));
    await insertFromMenu('Note');
    const saved = '- one\n  - a\n\nA note\n\n- b\n- two';
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(saved));
    const shown = shapeOf(main);
    cleanup();
    expect(shapeOf(await editorIn(renderEditor(saved).container))).toEqual(shown);
  });

  test('a one-line text style in a component body keeps its line; the insert lands after it in that body', async () => {
    const { container, ref } = renderEditor('<Section id="s" label="S">\n\n<Kicker>t</Kicker>\n\n</Section>');
    const body = await editorIn(container, 'section.site-section [data-mdx-block="Kicker"]');
    place(body, () => $getRoot().selectEnd());
    await insertFromMenu();
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe(
        '<Section id="s" label="S">\n\n<Kicker>t</Kicker>\n\n<Callout />\n\n\n\n</Section>',
      ),
    );
  });
});

/** Each Insert row's label, and whether it can be chosen. Call with the menu open. */
function insertRows(): Record<string, boolean> {
  return Object.fromEntries(
    screen.getAllByRole('menuitem').map((row) => [row.textContent, row.getAttribute('aria-disabled') !== 'true']),
  );
}

/** Focuses the Insert row `name` and presses Enter on it, as the keyboard alone would. */
function pressEnterOn(name: string): void {
  const row = screen.getByRole('menuitem', { name });
  act(() => row.focus());
  fireEvent.keyDown(row, { key: 'Enter' });
  fireEvent.keyUp(row, { key: 'Enter' });
}

/** The `/` menu of the editor inside `selector`, or of the page's own editor, as the test double lists it. */
const slashMenu = (selector?: string) =>
  selector
    ? document.querySelector(`${selector} [data-testid="slash-options"]`)
    : // The page's own menu sits outside its text; the bodies' menus, inside it.
      (screen.getAllByTestId('slash-options').find((menu) => !menu.closest('[contenteditable]')) ?? null);

/** The `/` menu's entries, as the test double lists them. */
const slashOptions = (selector?: string) => slashMenu(selector)?.textContent ?? '';

/** The `/` menu of the Section's own body, not of a Group inside it. */
const sectionSlash = () =>
  [...document.querySelectorAll('section.site-section [data-testid="slash-options"]')].find(
    (menu) => !menu.closest('.site-group'),
  )?.textContent ?? '';

/** The `/` menu's entries one by one, as the test double lists them. */
const slashKeys = (selector?: string) => [...(slashMenu(selector)?.children ?? [])].map((li) => li.textContent);

describe('the Insert menu', () => {
  test('Insert lists the built-ins first, then site blocks', async () => {
    renderEditor('text');
    expect(await openInsertMenu()).toEqual([
      'Picture',
      'Table',
      'Divider line',
      'Code block',
      'Callout',
      'LinkOut',
      'Badge',
      'Img',
    ]);
  });

  test('Insert is shown even when the site has no block components', async () => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: {} }) });
    renderEditor('text');
    expect(await openInsertMenu()).toEqual(['Picture', 'Table', 'Divider line', 'Code block']);
  });

  test('a page leaves out the blocks only fragments render, which have no import; a fragment offers them', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents([...descriptors, ...siteDescriptors]);
    const page = render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor value="text" onChange={() => {}} />
      </QueryClientProvider>,
    );
    expect(await openInsertMenu()).toEqual([
      'Picture',
      'Table',
      'Divider line',
      'Code block',
      'Callout',
      'LinkOut',
      'Steps',
    ]);
    expect(slashOptions()).not.toContain('Section');
    page.unmount();
    renderEditor('text');
    expect(await openInsertMenu()).toContain('Section');
  });

  test('on a page, a text style only fragments render is still a line where it already is: a block goes beside it', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents([...descriptors, ...siteDescriptors]);
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor value={'Lead\n\n<Kicker>Line</Kicker>'} onChange={() => {}} />
      </QueryClientProvider>,
    );
    place(await editorIn(container, '[data-mdx-block="Kicker"]'), () => $getRoot().selectEnd());
    await openInsertMenu();
    expect(insertRows().Table).toBe(true);
  });

  test('on a page, a Word desktop list pasted in a component body is a list there', async () => {
    const ref = createRef<MDXEditorMethods>();
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor ref={ref} value={'<LinkOut>\n  Hi\n</LinkOut>'} onChange={() => {}} />
      </QueryClientProvider>,
    );
    const body = await editorIn(container, '[data-mdx-block="LinkOut"]');
    place(body, () => $getRoot().selectEnd());
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      'text/html',
      wordDocument(
        wordClause(1, '1.', 'One'),
        wordClause(2, 'a)', 'Part'),
        wordClause(3, 'o', 'Offer'),
        wordClause(1, '2.', 'Two'),
      ),
    );
    act(() => {
      body.dispatchCommand(PASTE_COMMAND, new ClipboardEvent('paste', { clipboardData }));
    });
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toContain(
        '<LinkOut>\n  Hi\n\n  1. One\n\n  a) Part\n\n  o Offer\n\n  2. Two\n',
      ),
    );
  });

  test('in a table cell only Picture and text components are enabled', async () => {
    setMdxComponents([...descriptors, { name: 'Badge', kind: 'text', hasChildren: true }]);
    const { container } = renderEditor('| a | b |\n| - | - |\n| c | d |');
    place(await editorIn(container, 'td'), () => $getRoot().selectEnd());
    await openInsertMenu();
    expect(insertRows()).toEqual({
      Picture: true,
      Table: false,
      'Divider line': false,
      'Code block': false,
      Callout: false,
      LinkOut: false,
      Badge: true,
      Img: false,
    });
  });

  test('typing in a table cell reaches the document at once, and is one undo step of it once the cell is left', async () => {
    const table = '| a | b |\n| - | - |\n| c | d |\n';
    const { container, ref } = renderEditor(table);
    place(await editorIn(container), () => $getRoot().selectEnd());
    const cell = await editorIn(container, 'td');
    act(() => cell.getRootElement()?.focus());
    for (const typed of ['cd', 'cde']) {
      act(() => cell.update(() => void $getRoot().getAllTextNodes()[0]?.setTextContent(typed), { discrete: true }));
      expect(ref.current?.getMarkdown()).toContain(`| ${typed}`);
      expect(cell.getRootElement()?.contains(document.activeElement)).toBe(true);
    }
    act(() => cell.getRootElement()?.blur());
    act(
      () =>
        void lexicalOf(container.querySelector('[contenteditable="true"]')).dispatchCommand(UNDO_COMMAND, undefined),
    );
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(table));
  });

  test('read-only disables every row', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor value="Hello" onChange={() => {}} fragment readOnly />
      </QueryClientProvider>,
    );
    await openInsertMenu();
    expect(Object.values(insertRows())).toEqual(Array(8).fill(false));
  });

  test('disabled rows cannot be chosen with the keyboard', async () => {
    const { container, ref } = renderEditor('| a | b |\n| - | - |\n| c | d |');
    place(await editorIn(container, 'td'), () => $getRoot().selectEnd());
    const before = ref.current?.getMarkdown();
    await openInsertMenu();
    pressEnterOn('Table');
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(ref.current?.getMarkdown()).toBe(before);
    // The same key on an enabled row does choose it: Picture opens the picker.
    pressEnterOn('Picture');
    expect(await screen.findByRole('dialog', { name: 'Select Image' })).toBeDefined();
  });

  test('inside a Section body, at any depth, Section is offered: the next section goes after this one', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors);
    const { container } = renderEditor(
      'Lead\n\n<Section id="s" label="S">\n\n<Group>\n\nx\n\n</Group>\n\n| a | b |\n| - | - |\n| c | d |\n\n</Section>',
    );
    place(await editorIn(container, 'section.site-section .site-group'), () => $getRoot().selectEnd());
    await openInsertMenu();
    expect(insertRows()).toMatchObject({ Group: true, Section: true });
    // The `/` menu of the body the caret is in.
    expect(slashOptions('.site-group')).toContain('Section');
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Picture' }), { key: 'Escape' });
    // A table cell takes no block, but the next section does not go in it.
    place(await editorIn(container, 'section.site-section td'), () => $getRoot().selectEnd());
    await openInsertMenu();
    expect(insertRows()).toMatchObject({ Group: false, Section: true });
  });

  test('a component the Section disallows is not offered directly inside it, but is inside a Group in it', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors.map((d) => (d.name === 'Section' ? { ...d, disallow: ['Eyebrow'] } : d)));
    const { container } = renderEditor(
      'Lead\n\n<Section id="s" label="S">\n\nx\n\n<Group>\n\ny\n\n</Group>\n\n</Section>',
    );
    place(await editorIn(container), () => $getRoot().selectStart());
    expect(await openInsertMenu()).toContain('Eyebrow');
    expect(slashOptions()).toContain('Eyebrow');
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Picture' }), { key: 'Escape' });
    place(await editorIn(container, 'section.site-section'), () => $getRoot().selectStart());
    const inSection = await openInsertMenu();
    expect(inSection).toContain('Group');
    expect(inSection).not.toContain('Eyebrow');
    expect(sectionSlash()).toContain('Group');
    expect(sectionSlash()).not.toContain('Eyebrow');
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Picture' }), { key: 'Escape' });
    place(await editorIn(container, 'section.site-section .site-group'), () => $getRoot().selectEnd());
    expect(await openInsertMenu()).toContain('Eyebrow');
    expect(slashOptions('.site-group')).toContain('Eyebrow');
  });

  test('Divider lands inside the Section body, and one undo takes it back', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors);
    const { container, ref } = renderEditor('<Section id="s" label="S">\n\nx\n\n</Section>');
    const root = await editorIn(container);
    place(await editorIn(container, 'section.site-section'), () => $getRoot().selectEnd());
    const before = ref.current?.getMarkdown();
    await insertFromMenu('Divider line');
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section id="s" label="S">\n\nx\n\n---\n\n\n\n</Section>'),
    );
    act(() => {
      root.dispatchCommand(UNDO_COMMAND, undefined);
    });
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(before));
  });

  test('Table inserts 3×3', async () => {
    const { container, ref } = renderEditor('Hello');
    place(await editorIn(container), caretIn(0, 'end'));
    await insertFromMenu('Table');
    await waitFor(() => expect(ref.current?.getMarkdown()).toContain('|'));
    const [lead, ...rows] = (ref.current?.getMarkdown() ?? '').split('\n').filter(Boolean);
    expect(lead).toBe('Hello');
    // Header, delimiter and two body rows, each of three cells.
    expect(rows.map((row) => row.split('|').length - 2)).toEqual([3, 3, 3, 3]);
  });

  test('Code block inserts a fenced block after the line', async () => {
    const { container, ref } = renderEditor('Hello');
    place(await editorIn(container), caretIn(0, 'end'));
    await insertFromMenu('Code block');
    await waitFor(() => expect(ref.current?.getMarkdown()).toMatch(/^Hello\n\n```ts\n+```$/));
  });

  test('in a one-line body, / offers no block: no table, divider or code block, and no block component', async () => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(withNote);
    const { container } = renderEditor('Say <Eyebrow>inline</Eyebrow> here');
    expect(slashKeys()).toContain('builtin:table');
    place(await editorIn(container, '.site-eyebrow'), () => $getRoot().selectEnd());
    await waitFor(() => expect(slashKeys('.site-eyebrow')).toEqual(['builtin:picture']));
  });

  test('the CMS toolbar has no picture, table, divider or code buttons', async () => {
    const { container } = renderEditor('text');
    expect(await screen.findByRole('button', { name: 'Insert' })).toBeDefined();
    expect(container.querySelector('[aria-label="Bold"]')).not.toBeNull();
    for (const label of ['Insert image', 'Insert Table', 'Insert thematic break', 'Insert Code Block'])
      expect(container.querySelector(`[aria-label="${label}"]`)).toBeNull();
  });

  describe('a component whose body shows a moment after it', () => {
    beforeEach(() => {
      setSiteRender({ vocabulary: defineFragmentComponents({ components: { Late } }) });
      setMdxComponents([{ name: 'Late', kind: 'flow', hasChildren: true }]);
    });

    test('gets the caret in its body once the body shows', async () => {
      const { container } = renderEditor('Hello');
      place(await editorIn(container), caretIn(0, 'end'));
      await insertFromMenu('Late');
      const body = await editorIn(container, 'section.site-late');
      await waitFor(() => expect(body.getEditorState().read(() => $isRangeSelection($getSelection()))).toBe(true));
    });

    test('an edit made before the body shows keeps the caret and its own undo step', async () => {
      const { container, ref } = renderEditor('Hello');
      const root = await editorIn(container);
      place(root, caretIn(0, 'end'));
      await insertFromMenu('Late');
      await waitFor(() => expect(ref.current?.getMarkdown()).toContain('<Late'));
      act(() => {
        root.update(
          () => {
            const line = $getRoot().getFirstChild();
            if (!$isParagraphNode(line)) throw new Error('the first line is not a paragraph');
            line.append($createTextNode('!'));
          },
          { discrete: true },
        );
      });
      const body = await editorIn(container, 'section.site-late');
      // Past the time the caret would have moved into the body.
      await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
      expect(body.getEditorState().read(() => $getSelection())).toBeNull();
      act(() => {
        root.dispatchCommand(UNDO_COMMAND, undefined);
      });
      await waitFor(() => expect(ref.current?.getMarkdown()).toMatch(/^Hello\n\n<Late/));
    });
  });
});

/** Selects the section and focuses its Contents label field in the side panel. */
async function focusContentsLabel(container: HTMLElement): Promise<HTMLInputElement> {
  const block = await waitFor(() => {
    const found = container.querySelector('section.site-section');
    if (!found) throw new Error('no section');
    return found;
  });
  fireEvent.click(block);
  const field = await screen.findByRole('textbox', { name: 'Contents label' });
  if (!(field instanceof HTMLInputElement)) throw new Error('Contents label is not an input');
  act(() => field.focus());
  return field;
}

/** Types `label` key by key after `typed`, as the browser reports each key. */
function typeKeys(field: HTMLInputElement, label: string, typed = '') {
  for (let end = typed.length + 1; end <= label.length; end++) {
    fireEvent.change(field, { target: { value: label.slice(0, end) } });
  }
}

/** Moves focus on from the field, as Tab or a click elsewhere does: a real leave, not the window losing focus. */
function leaveField() {
  act(() => screen.getByRole('button', { name: 'Remove Section' }).focus());
}

/** Undo, as the page's editor takes it (Cmd+Z). */
function undo(container: HTMLElement) {
  act(
    () => void lexicalOf(container.querySelector('[contenteditable="true"]')).dispatchCommand(UNDO_COMMAND, undefined),
  );
}

/** A teammate's replica of `text`, taking every update this editor's doc sends out. */
function teammateOf(text: Y.Text): Y.Text {
  const doc = text.doc;
  if (!doc) throw new Error('the shared text has no doc');
  const teammate = new Y.Doc();
  Y.applyUpdate(teammate, Y.encodeStateAsUpdate(doc));
  doc.on('update', (update: Uint8Array) => Y.applyUpdate(teammate, update));
  return teammate.getText('body');
}

describe("a section's anchor", () => {
  const section = '<Section>\n\nx\n\n</Section>\n';
  const labelled = '<Section label="Why it matters" id="why-it-matters">\n\nx\n\n</Section>\n';

  beforeEach(() => {
    setSiteRender({ vocabulary: siteVocabulary });
    setMdxComponents(siteDescriptors);
  });

  /** The editor on `section`, co-edited on a shared text when `text` is given. */
  function openSection(text?: Y.Text) {
    return renderEditor(
      section,
      undefined,
      text ? [markdownLivePlugin({ text, undoScope: [text], onSelectionBlock() {} })] : undefined,
    );
  }

  function sharedSection(): Y.Text {
    const text = new Y.Doc().getText('body');
    text.insert(0, section);
    return text;
  }

  test('live: typing the label makes no anchor until Enter, then one from the whole label', async () => {
    const text = sharedSection();
    const { container } = openSection(text);
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it matters');
    await waitFor(() => expect(text.toJSON()).toBe('<Section label="Why it matters">\n\nx\n\n</Section>\n'));
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(text.toJSON()).toBe(labelled);
  });

  test('live: one undo removes the label and the anchor together', async () => {
    const text = sharedSection();
    const { container } = openSection(text);
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it matters');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(text.toJSON()).toBe(labelled);
    undo(container);
    await waitFor(() => expect(text.toJSON()).toBe(section));
    // Left by moving on rather than Enter: the visit closes as focus leaves, and the anchor is in it all the same.
    const again = await focusContentsLabel(container);
    typeKeys(again, 'Why it matters');
    leaveField();
    expect(text.toJSON()).toBe(labelled);
    undo(container);
    await waitFor(() => expect(text.toJSON()).toBe(section));
  });

  test('saved: leaving the field writes label and anchor as one undo step', async () => {
    const { container, ref } = openSection();
    // A caret in the page first, so undo has a step to go back to.
    place(await editorIn(container), () => $getRoot().selectEnd());
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it matters');
    expect(ref.current?.getMarkdown()).toBe(section);
    leaveField();
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(labelled));
    undo(container);
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(section));
  });

  test('switching windows mid-label writes an anchor for now, made again from the whole label on leaving', async () => {
    const { container, ref } = openSection();
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it');
    // The window loses focus (as a click on Save in the page around the editor's frame does): the field keeps it, and
    // what is typed so far is written with an anchor, so what is saved or published then has one.
    fireEvent.blur(field);
    expect(document.activeElement).toBe(field);
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section label="Why it" id="why-it">\n\nx\n\n</Section>\n'),
    );
    fireEvent.focus(field);
    typeKeys(field, 'Why it matters', 'Why it');
    leaveField();
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(labelled));
  });

  test('coming back from another window and leaving without typing keeps the anchor written as the window lost focus', async () => {
    const { container, ref } = openSection();
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it matters');
    // The window loses focus with the whole label typed, then gets it back: the field gets focus again.
    fireEvent.blur(field);
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(labelled));
    fireEvent.focus(field);
    leaveField();
    await waitFor(() => expect(ref.current?.getMarkdown()).toBe(labelled));
  });

  test('live: switching windows mid-label sends the anchor with the label, made again from the whole label on leaving', async () => {
    const text = sharedSection();
    const teammate = teammateOf(text);
    const { container } = openSection(text);
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it');
    fireEvent.blur(field);
    expect(teammate.toJSON()).toBe('<Section label="Why it" id="why-it">\n\nx\n\n</Section>\n');
    fireEvent.focus(field);
    typeKeys(field, 'Why it matters', 'Why it');
    leaveField();
    expect(teammate.toJSON()).toBe(labelled);
  });

  test('an anchor the Section had before the visit stays as the label is edited, through a window blur and on leaving', async () => {
    const { container, ref } = renderEditor('<Section id="keep">\n\nx\n\n</Section>\n');
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it');
    fireEvent.blur(field);
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section id="keep" label="Why it">\n\nx\n\n</Section>\n'),
    );
    fireEvent.focus(field);
    typeKeys(field, 'Why it matters', 'Why it');
    leaveField();
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section id="keep" label="Why it matters">\n\nx\n\n</Section>\n'),
    );
  });

  test('an anchor written as the window lost focus stays once that visit is over, when the label is renamed later', async () => {
    const { container, ref } = openSection();
    const first = await focusContentsLabel(container);
    typeKeys(first, 'Why it');
    fireEvent.blur(first);
    fireEvent.focus(first);
    leaveField();
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section label="Why it" id="why-it">\n\nx\n\n</Section>\n'),
    );
    const again = await focusContentsLabel(container);
    typeKeys(again, 'Why it matters', 'Why it');
    leaveField();
    await waitFor(() =>
      expect(ref.current?.getMarkdown()).toBe('<Section id="why-it" label="Why it matters">\n\nx\n\n</Section>\n'),
    );
  });

  test("live: coming back from another window and leaving without typing makes the anchor in the label's undo step", async () => {
    const text = sharedSection();
    const { container } = openSection(text);
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it matters');
    fireEvent.blur(field);
    fireEvent.focus(field);
    leaveField();
    expect(text.toJSON()).toBe(labelled);
    undo(container);
    await waitFor(() => expect(text.toJSON()).toBe(section));
  });

  test('live: closing the page with the label field focused makes the anchor, in what this editor sends', async () => {
    const text = sharedSection();
    const teammate = teammateOf(text);
    const { container } = openSection(text);
    const field = await focusContentsLabel(container);
    typeKeys(field, 'Why it matters');
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(teammate.toJSON()).toBe(labelled);
  });

  test('live: a Section made in the editor gets no anchor from a half-typed label either', async () => {
    const text = new Y.Doc().getText('body');
    text.insert(0, 'Lead\n');
    const { container } = renderEditor('Lead\n', undefined, [
      markdownLivePlugin({ text, undoScope: [text], onSelectionBlock() {} }),
    ]);
    place(await editorIn(container), caretIn(0, 'end'));
    await insertFromMenu('Section');
    const field = await focusContentsLabel(container);
    // Co-edited, each key reaches the Section as it is typed.
    typeKeys(field, 'Why it');
    await waitFor(() => expect(text.toJSON()).toContain('<Section label="Why it">'));
    typeKeys(field, 'Why it matters', 'Why it');
    leaveField();
    await waitFor(() => expect(text.toJSON()).toContain('<Section label="Why it matters" id="why-it-matters">'));
  });
});

/** Presses Cmd+Shift+I in `editor`'s editable text. */
function pressPictureShortcut(editor: LexicalEditor): void {
  const root = editor.getRootElement();
  if (!root) throw new Error('the editor has no editable text');
  fireEvent.keyDown(root, { key: 'I', metaKey: true, shiftKey: true });
}

describe('the picture shortcut', () => {
  test('Cmd+Shift+I opens the picture picker from a component body', async () => {
    const { container } = renderEditor('<Callout>\n\nHello\n\n</Callout>');
    const body = await editorIn(container, 'aside.site-callout');
    place(body, () => $getRoot().selectEnd());
    pressPictureShortcut(body);
    expect(await screen.findByRole('dialog', { name: 'Select Image' })).toBeDefined();
  });

  test('Cmd+Shift+I opens the picture picker from a table cell', async () => {
    const { container } = renderEditor('| a | b |\n| - | - |\n| c | d |');
    const cell = await editorIn(container, 'td');
    place(cell, () => $getRoot().selectEnd());
    pressPictureShortcut(cell);
    expect(await screen.findByRole('dialog', { name: 'Select Image' })).toBeDefined();
  });

  test('Cmd+Shift+I opens the picture picker in page mode', async () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor value="Hello" onChange={() => {}} />
      </QueryClientProvider>,
    );
    const main = await editorIn(container);
    place(main, () => $getRoot().selectEnd());
    pressPictureShortcut(main);
    expect(await screen.findByRole('dialog', { name: 'Select Image' })).toBeDefined();
  });

  test('with a component selected, the caret goes after it before the picker opens, as Insert → Picture does', async () => {
    const { container } = renderEditor('<Callout tone="info">\n\nHello\n\n<Img src="/a.png" />\n\nAfter\n\n</Callout>');
    const body = await editorIn(container, 'aside.site-callout');
    // What an arrow key onto the image does: the image itself is selected, with no caret. A picture inserted there
    // would take the image's place.
    place(body, () => {
      const image = $getRoot().getChildAtIndex(1);
      if (!image) throw new Error('no image node');
      const selection = $createNodeSelection();
      selection.add(image.getKey());
      $setSelection(selection);
    });
    pressPictureShortcut(body);
    expect(await screen.findByRole('dialog', { name: 'Select Image' })).toBeDefined();
    const caret = body.getEditorState().read(() => {
      const selection = $getSelection();
      return $isRangeSelection(selection) && selection.isCollapsed() && selection.anchor.getNode().is($getRoot())
        ? selection.anchor.offset
        : null;
    });
    expect(caret).toBe(2);
  });

  test('the shortcut does nothing when read-only', async () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <CMSMDXEditor value={'<Callout>\n\nHello\n\n</Callout>'} onChange={() => {}} fragment readOnly />
      </QueryClientProvider>,
    );
    const root = await waitFor(() => lexicalOf(container.querySelector('[contenteditable]')));
    pressPictureShortcut(root);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole('dialog', { name: 'Select Image' })).toBeNull();
  });
});

/** A site component that shows its body only after a moment, as one that waits on something might. */
function Late({ children }: { children?: ReactNode }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 100);
    return () => clearTimeout(timer);
  }, []);
  return <section className="site-late">{shown ? children : null}</section>;
}
