import { afterEach, describe, expect, test } from 'bun:test';
import { $isTableNode, type MDXEditorMethods } from '@mdxeditor/editor';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  $getRoot,
  $getSelection,
  $isTextNode,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  PASTE_COMMAND,
  type TextFormatType,
  UNDO_COMMAND,
} from 'lexical';
import type { Nodes } from 'mdast';
import { createRef } from 'react';
import { MDXEditor } from '../index.js';
import { parseFragmentMdx } from '../mdx/evaluate.js';
import { editorRoundTrip } from './editor-round-trip.js';

afterEach(() => cleanup());

async function openEditor(markdown: string) {
  const ref = createRef<MDXEditorMethods>();
  const { container } = render(<MDXEditor ref={ref} value={markdown} onChange={() => {}} />);
  const editor = await waitFor(() => {
    const found = getNearestEditorFromDOMNode(container.querySelector('[contenteditable="true"]'));
    if (!found) throw new Error('no editor');
    return found;
  });
  return { container, editor, saved: () => ref.current?.getMarkdown() ?? '' };
}

/** The markdown saved after `text` is typed over the placeholder `X` in `markdown`. */
async function savedAfterTyping(text: string, markdown = 'X'): Promise<string> {
  const { editor, saved } = await openEditor(markdown);
  editor.update(
    () => {
      const placeholder = $getRoot()
        .getAllTextNodes()
        .find((node) => node.getTextContent().includes('X'));
      const at = placeholder?.getTextContent().indexOf('X') ?? 0;
      placeholder?.select(at, at + 1).insertText(text);
    },
    { discrete: true },
  );
  return saved();
}

/** Types `text` key by key in place of the placeholder `X`, as the shortcuts only watch single keys. */
async function type(editor: LexicalEditor, text: string) {
  await act(async () =>
    editor.update(
      () => {
        const placeholder = $getRoot()
          .getAllTextNodes()
          .find((node) => node.getTextContent().includes('X'));
        const at = placeholder?.getTextContent().indexOf('X') ?? 0;
        placeholder?.select(at, at + 1).removeText();
      },
      { discrete: true },
    ),
  );
  for (const key of text) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one key after the other.
    await act(async () => editor.update(() => $getSelection()?.insertText(key), { discrete: true }));
  }
}

/** The texts in `editor` with the formats of each. */
const formatted = (editor: LexicalEditor) =>
  editor.read(() =>
    $getRoot()
      .getAllTextNodes()
      .map((node) =>
        [node.getTextContent()].concat((['bold', 'italic', 'code'] as const).filter((f) => node.hasFormat(f))),
      ),
  );

function toText(node: Nodes): string {
  if ('children' in node) return node.children.map(toText).join('');
  return 'value' in node ? node.value : '';
}

/** The text of each block in the editor but the rules between them. */
function blockTexts(editor: LexicalEditor) {
  return editor.read(() =>
    $getRoot()
      .getChildren()
      .filter((node) => node.getType() !== 'horizontalrule')
      .map((node) => ($isTableNode(node) ? toText(node.getMdastNode()) : node.getTextContent())),
  );
}

/** What the published page shows for `markdown`, by the site's own parse: its text, and where each link goes. */
function published(markdown: string) {
  const links: string[] = [];
  const formats: string[] = [];
  const read = (node: Nodes): string => {
    if (node.type === 'link') links.push(node.url);
    if (node.type === 'strong' || node.type === 'emphasis' || node.type === 'delete') formats.push(node.type);
    if ('children' in node) return node.children.map(read).join('');
    return 'value' in node ? node.value : '';
  };
  return { text: read(parseFragmentMdx(markdown)), links, formats };
}

/** The text the editor shows for `markdown`. */
async function shown(markdown: string): Promise<string> {
  const { container } = await openEditor(markdown);
  const text = container.querySelector('[contenteditable="true"]')?.textContent ?? '';
  cleanup();
  return text;
}

/** An address as it is saved: a link, since it holds characters that text escapes. */
const CMS = '[http://localhost:4321/\\_\\_cms](http://localhost:4321/__cms)';
const PIPE = '[http://a.com/\\_b\\|c](http://a.com/_b\\|c)';

describe('an address typed as text stays a working address', () => {
  test('is saved as a link to what was typed', async () => {
    const saved = await savedAfterTyping('Open http://localhost:4321/__cms, or www.example.com/a_b.');
    expect(saved).toBe(`Open ${CMS}, or [www.example.com/a\\_b](http://www.example.com/a_b).`);
  });

  test('stays as it is without a character that text escapes', async () => {
    const sentence = 'Open http://localhost:4321/cms, or www.example.com/a-b#c.';
    expect(await savedAfterTyping(sentence)).toBe(sentence);
  });

  test.each([
    'http://localhost:4321/__cms',
    'http://localhost:4321/__cms__',
    'http://my_app.localhost:4321/__cms',
    'https://example.com/a_b',
    'https://example.com/__init__/a',
    'https://example.com/*a*b',
    'https://example.com/a*',
    'https://example.com/~~me~~/a',
    'https://example.com/?a=1&b=2&copy=3',
    'https://example.com/a_(b)',
    'https://example.com/a_b/(c(d))',
    'https://example.com/?a[]=1&b[c_d]=2',
    'https://example.com/{id}/a',
    'https://example.com/{id}',
    'https://example.com/a\\_b',
    'www.example.com/__cms',
    'www._example.com/a',
  ])('%s', async (address) => {
    const link = address.startsWith('www') ? `http://${address}` : address;
    const sentence = `Open ${address} now (or ${address}), see "${address}". Not ${address}!`;
    const saved = await savedAfterTyping(sentence);
    expect(published(saved)).toEqual({ text: sentence, links: [link, link, link, link], formats: [] });
    expect(await shown(saved)).toBe(sentence);
    expect(await editorRoundTrip(saved)).toBe(saved);
  });

  test('pasted as plain text', async () => {
    const { editor, saved } = await openEditor('X');
    editor.update(() => $getRoot().selectEnd(), { discrete: true });
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ' http://localhost:4321/__cms');
    editor.dispatchCommand(PASTE_COMMAND, new ClipboardEvent('paste', { clipboardData }));
    await waitFor(() => expect(saved()).toBe(`X ${CMS}`));
  });

  test('followed by an angle bracket', async () => {
    const sentence = 'Open http://localhost:4321/__cms<b.';
    const saved = await savedAfterTyping(sentence);
    expect(published(saved)).toEqual({ text: sentence, links: ['http://localhost:4321/__cms'], formats: [] });
  });

  test('typed on after reopening, the link goes to the whole address', async () => {
    const { editor, saved } = await openEditor(`Open ${CMS}`);
    editor.update(() => $getRoot().selectEnd().insertText('/a_b now'), { discrete: true });
    expect(published(saved())).toEqual({
      text: 'Open http://localhost:4321/__cms/a_b now',
      links: ['http://localhost:4321/__cms/a_b'],
      formats: [],
    });
  });
});

describe('an address keeps working where it stands', () => {
  test.each([
    ['a list item', '- one\n- X', `- one\n- ${CMS}`],
    ['a heading', '## Open X now', `## Open ${CMS} now`],
    ['bold text', 'Open **X** now', `Open **${CMS}** now`],
    ['italic text', 'Open _X_ now', `Open _${CMS}_ now`],
    ['a sentence after a link', '[a](/b) X', `[a](/b) ${CMS}`],
    ['the line above a hard break', 'X  \nnext', `${CMS}  \nnext`],
    ['right after bold text', '**a**X', `**a**${CMS}`],
    ['right after underlined text', '<u>a</u>X', `<u>a</u>${CMS}`],
    ['right after an exclamation mark', '!X', `\\!${CMS}`],
  ])('%s', async (_name, before, after) => {
    const saved = await savedAfterTyping('http://localhost:4321/__cms', before);
    expect(saved).toBe(after);
    expect(published(saved).links).toContain('http://localhost:4321/__cms');
    expect(await editorRoundTrip(saved)).toBe(saved);
  });

  // Table cells and a component's body are read and written with the page around them.
  test.each([
    ['a table cell', `| Address${' '.repeat(CMS.length - 7)} |\n| ${'-'.repeat(CMS.length)} |\n| ${CMS} |`],
    [
      'a table cell, its pipe escaped',
      `| Address${' '.repeat(PIPE.length - 7)} |\n| ${'-'.repeat(PIPE.length)} |\n| ${PIPE} |`,
    ],
    ['a component', `<Callout>\n  ${CMS}\n</Callout>`],
  ])('%s', async (_name, input) => {
    expect(await editorRoundTrip(input)).toBe(input);
  });

  test.each([
    ['its own text', 'Open [the \\_\\_editor](http://localhost:4321/__cms) now.'],
    ['the address as its text', `Open ${CMS} now.`],
    ['the address as its text, a letter right after it', `Open ${CMS}now, ${CMS},${CMS}.`],
    ['a title', 'Open [http://localhost:4321/\\_\\_cms](http://localhost:4321/__cms "Editor") now.'],
    ['another address as its text', 'Open [http://localhost:4321/\\_\\_cms](http://localhost:4321/__other) now.'],
  ])('a link with %s stays as it is', async (_name, input) => {
    expect(await editorRoundTrip(input)).toBe(input);
  });

  test.each<[string, TextFormatType]>([
    ['bold', 'bold'],
    ['code', 'code'],
    ['highlighted', 'highlight'],
  ])('text right after it made %s', async (_name, format) => {
    const { editor, saved } = await openEditor('http://localhost:4321/__cms/page');
    editor.update(
      () => {
        const text = $getRoot().getFirstDescendant();
        if ($isTextNode(text)) text.splitText('http://localhost:4321/__cms/'.length)[1].toggleFormat(format);
      },
      { discrete: true },
    );
    expect(published(saved()).links).toEqual(['http://localhost:4321/__cms/']);
    expect(await shown(saved())).toBe('http://localhost:4321/__cms/page');
  });

  test('a line break typed right after it', async () => {
    const { editor, saved } = await openEditor(CMS);
    editor.update(() => $getRoot().selectEnd().insertLineBreak(), { discrete: true });
    editor.update(() => $getRoot().selectEnd().insertText('next'), { discrete: true });
    expect(saved()).toBe(`${CMS}\\\nnext`);
  });

  // `**[` and `~~[` open, and `)**` and `)~~` close, nothing beside a letter; the parser reads an emoji as letters.
  test.each([
    ['struck through between letters', 'a~~X~~b'],
    ['highlighted between letters', 'a==X==b'],
    ['bold between emojis', '😀**X**😀'],
    ['bold italic between emojis', '😀_**X**_😀'],
  ])('%s, the formatting stays on it alone', async (_name, before) => {
    const saved = await savedAfterTyping('http://localhost:4321/__cms', before);
    expect(published(saved).links).toEqual(['http://localhost:4321/__cms']);
    const reopened = await openEditor(saved);
    const [expected, texts] = [await openEditor(before), reopened].map(({ editor }) =>
      editor.read(() =>
        $getRoot()
          .getAllTextNodes()
          .map((node) => [node.getTextContent(), node.getFormat()]),
      ),
    );
    expect(texts).toEqual(
      expected.map(([text, format]) => [text === 'X' ? 'http://localhost:4321/__cms' : text, format]),
    );
    expect(reopened.saved()).toBe(saved);
  });

  test('bold italic that takes in the spaces around it', async () => {
    const { editor, saved } = await openEditor('see X now');
    editor.update(
      () => {
        const text = $getRoot().getFirstDescendant();
        if (!$isTextNode(text)) return;
        text.setTextContent('see http://localhost:4321/__cms now');
        const [, address] = text.splitText(3, 3 + ' http://localhost:4321/__cms '.length);
        address.toggleFormat('bold').toggleFormat('italic');
      },
      { discrete: true },
    );
    expect(saved()).toBe(`see _**${CMS}**_ now`);
  });
});

describe('an address keeps every character whatever stands before it', () => {
  const places = [
    ['underlined', '<u>X</u>'],
    ['in superscript', 'a<sup>X</sup>'],
    ['in subscript', 'a<sub>X</sub>'],
    ['italic', '_X_'],
    ['italic, right after a letter', 'a*X*'],
    ['after a non-breaking space', 'a\u00a0X b'],
    ['after a space that opens the line', '&#x20;X'],
    ['right after underlined text', '<u>a</u>X'],
    ['right after italic text', '*a*X'],
    ['right after bold text that ends in a colon', '**a:**&#x58;'],
    ['right after code', '`a`X'],
    ['right after a link', '[a](/b)X'],
  ];
  const addresses = [
    ['www.example.com/__init__/a', 'http://www.example.com/__init__/a'],
    ['www.example.com/{id}/a', 'http://www.example.com/{id}/a'],
    ['http://example.com/__init__/a', 'http://example.com/__init__/a'],
    ['john._doc@example.com', 'mailto:john._doc@example.com'],
  ];
  test.each(places.flatMap(([name, before]) => addresses.map(([address, link]) => [name, address, before, link])))(
    '%s: %s',
    async (_name, address, before, link) => {
      const place = published(before);
      const text = place.text.replace('X', address);
      const saved = await savedAfterTyping(address, before);
      expect(published(saved)).toEqual({ text, links: [...place.links, link], formats: place.formats });
      expect(await shown(saved)).toBe(text);
      expect(await editorRoundTrip(saved)).toBe(saved);
    },
  );
});

describe('an email address is escaped like any other text', () => {
  const names = ['first_last', 'john._doc', '_doc', 'info_', '__init__'];
  const places = [
    'X now',
    '- one\n- X',
    '**write to X**',
    '_X_',
    '_write to X_',
    '***write to X***',
    '<u>write to X</u>',
  ];
  test.each(names.flatMap((name) => places.map((place) => [`${name}@example.com`, place])))(
    '%s in %s',
    async (address, before) => {
      const place = published(before);
      const text = place.text.replace('X', address);
      const saved = await savedAfterTyping(address, before);
      expect(saved).toContain(address.replace(/_/g, '\\_'));
      expect(published(saved)).toEqual({ text, links: [`mailto:${address}`], formats: place.formats });
      expect(await shown(saved)).toBe(text);
      expect(await editorRoundTrip(saved)).toBe(saved);
    },
  );

  test.each([
    '_write to john.\\_doc@example.com_',
    '- _write to info\\_@example.com_',
    '_a.b@example.com now_',
    '| Address                |\n| ---------------------- |\n| _to \\_doc@example.com_ |',
  ])('stays as it is in a file, also when another part is edited: %s', async (input) => {
    expect(await editorRoundTrip(input)).toBe(input);
    expect(await savedAfterTyping('edited', `${input}\n\nX`)).toBe(`${input}\n\nedited`);
  });
});

describe('an address keeps every character in each place, whatever is beside it', () => {
  const kinds = {
    http: ['_a', '__init__/a', '*a*b', '~~me~~/a', '{id}/a', 'a__'].map((path) => `http://example.com/${path}`),
    www: ['_a', '__init__/a', '*a*b', '~~me~~/a', '{id}/a', 'a__'].map((path) => `www.example.com/${path}`),
    email: ['john._doc', '__init__', 'a*b', '~a~', '{id}', 'info_'].map((name) => `${name}@example.com`),
  };
  // First, in the middle, last and alone, with nothing, a letter, a full stop or a space right beside the address.
  const around = [
    ['', ' now'],
    ['see ', ' now'],
    ['see ', ''],
    ['', ''],
  ].flatMap(([before, after]) => ['', 'x', '.', ' '].map((beside) => [before + beside, beside + after]));
  const inline = ['X', '*X*', '**X**', '***X***', '<u>X</u>', '[X](/b)', '~~X~~'];
  const places = [
    ...inline,
    ...inline.slice(1).map((place) => `a${place}b`),
    'a~~see X now~~b',
    ...inline.slice(1).map((place) => `${place}.`),
    '- X',
    '| h |\n| - |\n| X |',
  ];
  const RULE = '\n\n***\n\n';

  test.each(
    places
      .flatMap((place) => Object.entries(kinds).map(([kind, addresses]) => [place, kind, addresses] as const))
      .filter(([place, kind]) => place !== 'a~~X~~b' || kind !== 'email'),
  )('%s: %s', async (place, kind, addresses) => {
    const table = place.startsWith('|');
    const cases = addresses
      .flatMap((address) =>
        around.map(([before, after]) => ({ address, before, after, typed: before + address + after })),
      )
      // Strikethrough with a space at its edge is none, nor with a full stop there beside a letter, whatever it holds.
      .filter(({ before, after }) => {
        const edges = [before[0], after[after.length - 1]];
        // Bold italic that takes in a space before other punctuation than a link's is written wrong, whatever it holds.
        if (kind === 'email' && place.includes('***') && edges[0] === ' ') return false;
        return !place.includes('~~') || !(edges.includes(' ') || (place === 'a~~X~~b' && edges.includes('.')));
      });
    const { editor, saved } = await openEditor(cases.map(() => place).join(RULE));
    editor.update(
      () => {
        const cells = $getRoot().getChildren().filter($isTableNode);
        for (const [at, cell] of cells.entries()) {
          cell.getWritable().getMdastNode().children[1].children[0].children = [
            { type: 'text', value: cases[at].typed },
          ];
        }
        const texts = $getRoot()
          .getAllTextNodes()
          .filter((node) => node.getTextContent().includes('X'));
        for (const [at, text] of texts.entries()) {
          text.setTextContent(text.getTextContent().replace('X', cases[at].typed));
        }
      },
      { discrete: true },
    );
    const markdown = saved();
    cleanup();
    const reopened = await openEditor(markdown);
    const shownTexts = blockTexts(reopened.editor);
    // Saved again, the text on the page is still the same.
    const again = reopened.saved().split(RULE);
    const { formats, text: whole } = published(place);
    // A table cell and the page drop the spaces at the edges.
    const edges = (text: string) => (table ? text.replace(/^h\s*/, 'h').trimEnd() : text);
    const results = markdown.split(RULE).map((block, at) => {
      const page = published(block.trim());
      const { address, before, after, typed } = cases[at];
      const beside = before.slice(-1) + after.slice(0, 1);
      // A letter beside an address is part of it; the page links no name with other marks than these.
      const linked =
        place.includes('](/b)') ||
        beside.includes('x') ||
        /\{|\*|~/.test(address) ||
        page.links.some((url) => url.endsWith(address));
      return {
        typed,
        page: edges(page.text),
        formats: page.formats,
        linked,
        shown: edges(shownTexts[at]),
        again: edges(published(again[at].trim()).text),
      };
    });
    expect(results).toEqual(
      cases.map(({ typed }) => {
        const text = edges(whole.replace('X', () => typed));
        return { typed, page: text, formats, linked: true, shown: text, again: text };
      }),
    );
  });
});

describe('a mark typed in an address stays in it', () => {
  const marks = ['_a_', '__a__', '___a___', '*a*', '**a**', '***a***', '~~a~~', '`a`'];
  const addresses = marks.flatMap((mark) => [
    ...['http://', 'https://', 'www.'].flatMap((opening) => [
      `${opening}${mark}.example.com/b`,
      `${opening}example.com/${mark}/b`,
      `${opening}example.com/b${mark}c`,
      `${opening}example.com/${mark}`,
    ]),
    `john@${mark}.example.com`,
    `john@example.com${mark}`,
  ]);
  test.each(addresses)('%s', async (address) => {
    const { editor } = await openEditor('X');
    await type(editor, `see ${address} now`);
    expect(formatted(editor)).toEqual([[`see ${address} now`]]);
  });

  // Before the `@` is typed a name is ordinary text, so these are typed into an address that is already there.
  test.each(
    marks.flatMap((mark) => [
      ['X@example.com', mark],
      ['joXhn@example.com', mark],
      ['johnX@example.com', mark],
      ['write to joXhn@example.com', mark],
      ['X_@example.com', mark],
      ['https://example.com/X/b', mark],
      ['www.example.com/bXc', mark],
    ]),
  )('%s: %s typed into it', async (before, mark) => {
    const { editor } = await openEditor(before);
    await type(editor, mark);
    expect(formatted(editor)).toEqual([[before.replace('X', mark)]]);
  });

  test.each([
    'http://localhost:4321/__cms and http://localhost:4321/__cms',
    'http://localhost:4321/_cms has my_ or your_',
    'www.example.com/*a and john@example.com/b*',
    '(www.example.com/_a_), "john@_a_.example.com".',
  ])('nor pairs with a mark elsewhere: %s', async (text) => {
    const { editor } = await openEditor('X');
    await type(editor, text);
    expect(formatted(editor)).toEqual([[text]]);
  });

  test('nor with one in an address before formatted text', async () => {
    const { editor } = await openEditor('X');
    await type(editor, 'www.example.com/__a **b** www.example.com/__a');
    expect(formatted(editor)).toEqual([['www.example.com/__a '], ['b', 'bold'], [' www.example.com/__a']]);
  });

  test('is saved, and reopened, as it was typed', async () => {
    const address = 'www.example.com/__init__/a';
    const { editor, saved } = await openEditor('X');
    await type(editor, `Open ${address} now`);
    const markdown = saved();
    expect(markdown).toBe('Open [www.example.com/\\_\\_init\\_\\_/a](http://www.example.com/__init__/a) now');
    expect(published(markdown)).toEqual({ text: `Open ${address} now`, links: [`http://${address}`], formats: [] });
    cleanup();
    const reopened = await openEditor(`${markdown} X`);
    await type(reopened.editor, `and ${address}`);
    expect(formatted(reopened.editor)).toEqual([[`Open ${address} now and ${address}`]]);
  });
});

describe('a shortcut works everywhere else', () => {
  const formats = [
    ['_', 'italic'],
    ['*', 'italic'],
    ['__', 'bold'],
    ['**', 'bold'],
    ['***', 'bold', 'italic'],
    ['`', 'code'],
  ];
  const addresses = ['http://example.com/a', 'https://example.com/a', 'www.example.com/a', 'john@example.com'];

  test.each(formats)('%s in ordinary text', async (mark, ...format) => {
    const { editor } = await openEditor('X');
    await type(editor, `see ${mark}a b${mark}, now`);
    expect(formatted(editor)).toEqual([['see '], ['a b', ...format], [', now']]);
  });

  test.each(formats.flatMap((format) => addresses.map((address) => [address].concat(format))))(
    'beside %s: %s',
    async (address, mark, ...format) => {
      const after = await openEditor('X');
      await type(after.editor, `${address} ${mark}a${mark} b`);
      expect(formatted(after.editor)).toEqual([[`${address} `], ['a', ...format], [' b']]);

      const around = await openEditor('X');
      await type(around.editor, `see ${mark}${address}${mark}, b`);
      expect(formatted(around.editor)).toEqual([['see '], [address, ...format], [', b']]);

      const before = await openEditor(`X ${address}`);
      await type(before.editor, `${mark}a${mark}`);
      expect(formatted(before.editor)).toEqual([['a', ...format], [` ${address}`]]);

      // Underscores never open or close right beside a letter.
      if (mark.startsWith('_')) return;
      const touching = await openEditor(`X${address}`);
      await type(touching.editor, `${mark}a${mark}`);
      expect(formatted(touching.editor)).toEqual([['a', ...format], [address]]);
    },
  );

  // Underscores never close right before a letter.
  const labels = [
    'a b',
    'Sales: the (EU) team',
    '1 < 2',
    'ask @sales team',
    'see www.example.com/b',
    'or amy@example.com',
  ];
  test.each(
    formats
      .filter(([mark]) => !mark.startsWith('_'))
      .flatMap((format) =>
        [...addresses, '_doc@example.com'].flatMap((address) => labels.map((label) => [label, address].concat(format))),
      ),
  )('"%s" right before %s: %s', async (label, address, mark, ...format) => {
    const { editor } = await openEditor(`X${address}`);
    await type(editor, `${mark}${label}${mark}`);
    expect(formatted(editor)).toEqual([[label, ...format], [address]]);
  });

  test('right before an address, with formatted text inside', async () => {
    const { editor } = await openEditor('Xjohn@example.com');
    await type(editor, '**a *b* c**');
    expect(formatted(editor)).toEqual([['a ', 'bold'], ['b', 'bold', 'italic'], [' c', 'bold'], ['john@example.com']]);
  });

  test('right before an address it is saved, reopened and undone', async () => {
    const { editor, saved } = await openEditor('Xjohn@example.com');
    await type(editor, '**Sales team** ');
    const markdown = saved();
    expect(markdown).toBe('**Sales team** john@example.com');
    expect(published(markdown)).toEqual({
      text: 'Sales team john@example.com',
      links: ['mailto:john@example.com'],
      formats: ['strong'],
    });
    const touching = await openEditor('Xjohn@example.com');
    await type(touching.editor, '**Sales team**');
    await act(async () => touching.editor.dispatchCommand(UNDO_COMMAND, undefined));
    expect(formatted(touching.editor)).toEqual([['**Sales team**john@example.com']]);
    cleanup();
    const reopened = await openEditor(markdown);
    expect(formatted(reopened.editor)).toEqual([['Sales team', 'bold'], [' john@example.com']]);
  });

  test('undo right after one brings its marks back', async () => {
    const { editor } = await openEditor('X');
    await type(editor, 'www.example.com/__a__ **b**');
    expect(formatted(editor)).toEqual([['www.example.com/__a__ '], ['b', 'bold']]);
    await act(async () => editor.dispatchCommand(UNDO_COMMAND, undefined));
    expect(formatted(editor)).toEqual([['www.example.com/__a__ **b**']]);
  });

  test('a list item and a heading start as before', async () => {
    const { editor, saved } = await openEditor('X');
    await type(editor, '- www.example.com/a**b**');
    expect(formatted(editor)).toEqual([['www.example.com/a**b**']]);
    expect(saved()).toStartWith('- ');
    const heading = await openEditor('X');
    await type(heading.editor, '## **b**');
    expect(heading.saved()).toBe('## **b**');
  });
});

describe('typed in an editor of its own', () => {
  test.each([
    ['a table cell', '| a |\n| - |\n| X |', 'td'],
    ['a component', '<Callout>\n  X\n</Callout>', '[contenteditable] [contenteditable="true"]'],
  ])('%s', async (_name, markdown, place) => {
    const { container } = await openEditor(markdown);
    const nested = await waitFor(() => {
      const found = Array.from(container.querySelectorAll(place)).find((node) => node.textContent?.includes('X'));
      const editor = getNearestEditorFromDOMNode(
        found?.querySelector('[data-lexical-editor]') ?? found?.closest('[data-lexical-editor]') ?? null,
      );
      if (!found || !editor) throw new Error('no nested editor');
      fireEvent.click(found);
      return editor;
    });
    await type(nested, 'www.example.com/__a__ **b**');
    expect(formatted(nested)).toEqual([['www.example.com/__a__ '], ['b', 'bold']]);
  });
});

describe('text that is no address is escaped as before', () => {
  test.each([
    ['a_b_c', 'a\\_b\\_c'],
    ['__cms', '\\_\\_cms'],
    ['__cms__ and *this* and ~that~', '\\_\\_cms\\_\\_ and \\*this\\* and \\~that\\~'],
    ['@my_name and me_too@home', '@my\\_name and me\\_too@home'],
    ['http://*.example.com', 'http://\\*.example.com'],
    ['__a http://localhost:4321/__cms b__', `\\_\\_a ${CMS} b\\_\\_`],
  ])('%s', async (text, markdown) => {
    const saved = await savedAfterTyping(text);
    expect(saved).toBe(markdown);
    expect(published(saved)).toMatchObject({ text, formats: [] });
    expect(await shown(saved)).toBe(text);
  });

  test.each([
    '**See [the docs](/docs)**:_optional_',
    '_See [the docs](/docs)_.**Note:**',
    '**Run `npm i`**:_optional_',
    '**a _b_**:_c_',
    '**a <u>b</u>**:_c_',
  ])('formatted text keeps what is in it, also when another part is edited: %s', async (input) => {
    expect(await editorRoundTrip(input)).toBe(input);
    expect(await savedAfterTyping('http://localhost:4321/__cms', `${input}\n\nX`)).toBe(`${input}\n\n${CMS}`);
  });
});
