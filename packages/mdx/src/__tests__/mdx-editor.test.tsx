import { afterEach, describe, expect, test } from 'bun:test';
import { GenericJsxEditor, type JsxComponentDescriptor } from '@mdxeditor/editor';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  $getRoot,
  $isElementNode,
  COPY_COMMAND,
  getNearestEditorFromDOMNode,
  type LexicalEditor,
  PASTE_COMMAND,
} from 'lexical';
import { BaseMDXEditor, MDXEditor } from '../index.js';

/** The toolbar's own insert buttons, by their labels. */
const TOOLBAR_INSERT_LABELS = ['Insert image', 'Insert Table', 'Insert thematic break', 'Insert Code Block'];

/** Lexical's clipboard type for its own nodes; it pastes them only into an editor of the same name. */
const LEXICAL_CLIPBOARD = 'application/x-lexical-editor';

function editorOf(element: Element): LexicalEditor {
  const editor = getNearestEditorFromDOMNode(element);
  if (!editor) throw new Error('no Lexical editor on element');
  return editor;
}

describe('MDXEditor', () => {
  afterEach(() => {
    cleanup();
  });

  describe('MDXEditor component', () => {
    test('renders with initial value', () => {
      const initialValue = '# Hello MDX\n\nThis is a test.';
      render(<MDXEditor value={initialValue} onChange={() => {}} />);

      // The MDX editor should render with the initial content
      return screen.findByText('Hello MDX').then((element) => {
        expect(element).toBeDefined();
      });
    });

    test('calls onChange when content changes', async () => {
      let capturedValue = '';
      const onChange = (value: string) => {
        capturedValue = value;
      };

      const { container } = render(<MDXEditor value="# Initial" onChange={onChange} />);

      const editor = await waitFor(() => {
        const contentEditable = container.querySelector('[contenteditable="true"]');
        expect(contentEditable).toBeDefined();
        return contentEditable as HTMLElement;
      });

      // Focus the editor first
      fireEvent.focus(editor);

      // Clear existing content
      fireEvent.keyDown(editor, { key: 'a', ctrlKey: true });

      // Type new content
      fireEvent.input(editor, {
        target: { innerHTML: '<p># Updated Content</p>' },
        data: '# Updated Content',
      });

      await waitFor(() => {
        expect(capturedValue).toContain('Updated Content');
      });
    });

    test('renders in read-only mode', async () => {
      const { container } = render(<MDXEditor value="# Read Only Content" onChange={() => {}} readOnly={true} />);

      const editor = await waitFor(() => {
        const contentEditable = container.querySelector('[contenteditable]');
        expect(contentEditable).toBeDefined();
        return contentEditable;
      });

      expect(editor?.getAttribute('contenteditable')).toBe('false');
    });

    test('shares its clipboard name with component bodies, so rich content pastes between them', async () => {
      // The body is empty, so a pasted heading takes its line instead of joining the text on it.
      const { container } = render(<MDXEditor value={'# Title\n\n<Aside>\n\n</Aside>'} onChange={() => {}} />);
      const [main, body] = await waitFor(() => {
        const editables = Array.from(container.querySelectorAll('[contenteditable="true"]'));
        expect(editables).toHaveLength(2);
        return editables.map(editorOf);
      });
      if (!main || !body) throw new Error('no main editor and component body');
      main.update(
        () => {
          const title = $getRoot().getFirstChild();
          if (!$isElementNode(title)) throw new Error('the first block is not an element');
          title.select(0, title.getChildrenSize());
        },
        { discrete: true },
      );
      const copied = new DataTransfer();
      main.dispatchCommand(COPY_COMMAND, new ClipboardEvent('copy', { clipboardData: copied }));
      await waitFor(() => expect(copied.getData(LEXICAL_CLIPBOARD)).not.toBe(''));
      // Lexical's own copy and the plain text, without the HTML: under another name only the text lands, as a paragraph.
      const pasted = new DataTransfer();
      pasted.setData(LEXICAL_CLIPBOARD, copied.getData(LEXICAL_CLIPBOARD));
      pasted.setData('text/plain', copied.getData('text/plain'));
      body.update(() => $getRoot().selectEnd(), { discrete: true });
      body.dispatchCommand(PASTE_COMMAND, new ClipboardEvent('paste', { clipboardData: pasted }));
      await waitFor(() => expect(body.getRootElement()?.querySelector('h1')?.textContent).toBe('Title'));
    });

    test('calls onSave when provided', async () => {
      let savedValue = '';
      const onSave = (value: string) => {
        savedValue = value;
      };

      render(<MDXEditor value="# Content to Save" onChange={() => {}} onSave={onSave} />);

      await screen.findByText('Content to Save');

      // Simulate Ctrl+S
      fireEvent.keyDown(document, {
        key: 's',
        code: 'KeyS',
        ctrlKey: true,
        preventDefault: () => {},
      });

      await waitFor(() => {
        expect(savedValue).toBe('# Content to Save');
      });
    });
  });

  describe('MDX editor plugins', () => {
    const buttonDescriptor: JsxComponentDescriptor = {
      name: 'Button',
      kind: 'text',
      hasChildren: true,
      props: [{ name: 'variant', type: 'string' }],
      Editor: GenericJsxEditor,
    };

    test('includes essential markdown plugins', async () => {
      const { container } = render(<MDXEditor value="# Test" onChange={() => {}} />);
      await waitFor(() => expect(container.querySelector('[role="toolbar"]')).not.toBeNull());
      for (const label of ['Bold', 'Italic', 'Create link', ...TOOLBAR_INSERT_LABELS])
        expect(container.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
    });

    test('insertButtons={false} leaves the four insert buttons out', async () => {
      const { container } = render(<BaseMDXEditor value="# Test" onChange={() => {}} insertButtons={false} />);
      await waitFor(() => expect(container.querySelector('[aria-label="Bold"]')).not.toBeNull());
      for (const label of TOOLBAR_INSERT_LABELS) expect(container.querySelector(`[aria-label="${label}"]`)).toBeNull();
    });

    test('supports MDX JSX components', async () => {
      const mdxContent = `# Hello

<Button variant="primary">Click me</Button>

Some regular markdown.`;

      render(<MDXEditor value={mdxContent} onChange={() => {}} jsxComponentDescriptors={[buttonDescriptor]} />);

      // The editor should render JSX components without errors
      expect(await screen.findByText('Hello')).toBeDefined();
      expect(await screen.findByText('Click me')).toBeDefined();
    });

    test('wildcard fallback accepts unknown JSX without descriptors', async () => {
      const mdxContent = `# Doc

<Aside type="note">Heads up</Aside>

Trailing paragraph.`;

      const { container } = render(<MDXEditor value={mdxContent} onChange={() => {}} />);

      // No descriptors passed → wildcard fallback should accept the unknown
      // <Aside> tag instead of crashing the importer with the
      // "Parsing of the following markdown structure failed" error.
      expect(await screen.findByText('Doc')).toBeDefined();
      expect(await screen.findByText('Trailing paragraph.')).toBeDefined();
      expect(container.textContent || '').not.toContain('Parsing of the following markdown structure failed');
    });
  });
});
