import { Maximize03Icon, MinimizeIcon } from '@conloca/ui';
import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  ButtonWithTooltip,
  ChangeCodeMirrorLanguage,
  ConditionalContents,
  CreateLink,
  codeBlockPlugin,
  codeMirrorPlugin,
  DiffSourceToggleWrapper,
  diffSourcePlugin,
  GenericJsxEditor,
  HighlightToggle,
  headingsPlugin,
  InsertCodeBlock,
  InsertImage,
  InsertTable,
  InsertThematicBreak,
  imagePlugin,
  type JsxComponentDescriptor,
  jsxPlugin,
  ListsToggle,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  MDXEditor as MDXEditorLib,
  type MDXEditorMethods,
  quotePlugin,
  type RealmPlugin,
  Separator,
  StrikeThroughSupSubToggles,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin,
} from '@mdxeditor/editor';
import React, { useCallback, useEffect, useImperativeHandle, useRef, useSyncExternalStore } from 'react';
import { AlignmentSelect, alignmentPlugin } from './alignment.js';
import { ClearFormatting } from './clear-formatting.js';
import { conlocaCodeBlockDescriptor } from './code-block-frame.js';
import { iconComponentFor } from './editor-icons.js';
import { joinEsm, type PreservedEsm, splitEsm } from './esm-passthrough.js';
import { markdownFidelityPlugin } from './markdown-fidelity/plugin.js';
import { TO_MARKDOWN_OPTIONS } from './markdown-options.js';
import { typingShortcutPlugin } from './typing-shortcuts.js';
import { UndoRedo, undoHistoryPlugin } from './undo-history.js';

const FOCUS_MODE_STORAGE_KEY = 'conloca.mdxeditor.focusMode';
const FOCUS_MODE_BODY_CLASS = 'mdxeditor-focus-mode';

/**
 * Toggle focus-mode by writing the class on `document.body`. Direct DOM
 * mutation (vs. piping a boolean through React state into the editor's
 * `className` prop) avoids re-rendering Lexical on every toggle — the
 * editor's prop is the only entry point and changing it forces a parse
 * round-trip. Persisted in localStorage so the preference survives reloads.
 */
function readFocusMode(): boolean {
  if (typeof document === 'undefined') return false;
  return document.body.classList.contains(FOCUS_MODE_BODY_CLASS);
}

function subscribeFocusMode(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback();
  window.addEventListener('conloca:focusModeChange', handler);
  return () => window.removeEventListener('conloca:focusModeChange', handler);
}

function setFocusMode(next: boolean): void {
  if (typeof document === 'undefined') return;
  document.body.classList.toggle(FOCUS_MODE_BODY_CLASS, next);
  try {
    if (next) {
      window.localStorage.setItem(FOCUS_MODE_STORAGE_KEY, '1');
    } else {
      window.localStorage.removeItem(FOCUS_MODE_STORAGE_KEY);
    }
  } catch {
    // localStorage may be unavailable (private mode, SSR) — ignore.
  }
  window.dispatchEvent(new Event('conloca:focusModeChange'));
}

function FocusModeToggle() {
  const focusMode = useSyncExternalStore(subscribeFocusMode, readFocusMode, () => false);
  const onClick = useCallback(() => setFocusMode(!focusMode), [focusMode]);
  const Icon = focusMode ? MinimizeIcon : Maximize03Icon;
  return (
    <ButtonWithTooltip
      title={focusMode ? 'Exit focus mode (wider column)' : 'Enter focus mode (narrow column)'}
      onClick={onClick}
    >
      <Icon size={16} aria-hidden />
    </ButtonWithTooltip>
  );
}

export interface BaseMDXEditorProps {
  value: string;
  /**
   * The text Diff mode compares the editor against: the last saved document. Defaults to the document the editor was
   * seeded with; pass the saved text so a save re-baselines the diff.
   */
  diffMarkdown?: string;
  /**
   * Called whenever the editor content changes. The second argument is `true`
   * the first time the library normalizes the parsed markdown back to its
   * canonical form (bullet style, trailing newline, etc.) — consumers tracking
   * dirty state should treat that call as a re-baseline rather than a user
   * edit, otherwise the editor looks dirty the moment the page loads.
   */
  onChange: (value: string, initialMarkdownNormalize?: boolean) => void;
  onSave?: (value: string) => void;
  readOnly?: boolean;
  /** Shows the narrow-screen formatting toolbar overlay. Wide editors always show the toolbar. */
  toolbarOpen?: boolean;
  imageDialog?: React.FC | null;
  disableImageSettingsButton?: boolean;
  /**
   * Shows the toolbar's Insert image, Insert table, Insert thematic break and Insert code block buttons (default
   * `true`). Pass `false` when the host offers those inserts its own way.
   */
  insertButtons?: boolean;
  /**
   * Leaves out what would be written as an HTML tag, for a text that may hold none (a document page): the toolbar's
   * Underline, Superscript, Subscript and Text alignment, and dragging a picture to another size.
   */
  markdownOnly?: boolean;
  /**
   * Upload handler for images pasted or dropped directly into the editor. When
   * provided, the underlying imagePlugin will route those events through this
   * function and insert the returned URL as the image src. Independent of the
   * library/picker `imageDialog` flow — both can be active simultaneously.
   */
  imageUploadHandler?: (file: File) => Promise<string>;
  /** Maps an image's `src` to the URL the editor canvas shows; the document keeps the original `src`. */
  imagePreviewHandler?: (src: string) => Promise<string>;
  jsxComponentDescriptors?: JsxComponentDescriptor[];
  /**
   * Additional @mdxeditor/editor RealmPlugins appended to the built-in
   * plugin list. Used by the SPA shell to register the MDX components
   * registry-driven slash menu without coupling @conloca/mdx to
   * @conloca/cms-spa.
   */
  extraPlugins?: RealmPlugin[];
  /**
   * Extra toolbar buttons, placed after the insert buttons (after Create link without them) and before the separator
   * ahead of focus mode. Omit to keep the stock toolbar.
   */
  extraToolbarItems?: React.ReactNode;
  /** Replaces the toolbar's Block type dropdown. Omit it for the stock one. */
  blockTypeSelect?: React.ReactNode;
  /**
   * Class applied to the MDXEditor root element (library forwards it to the
   * toolbar and portaled popups too). Pass `"dark-theme"` to activate the
   * library's built-in Radix dark palette.
   * See https://mdxeditor.dev/editor/docs/theming
   */
  className?: string;
  /** Placeholder shown when the editor is empty. Forwarded to MDXEditorLib. */
  placeholder?: React.ReactNode;
  /** Auto-focus the editor on mount. Forwarded to MDXEditorLib. */
  autoFocus?: boolean | { defaultSelection?: 'rootStart' | 'rootEnd'; preventScroll?: boolean };
}

// The empty-string entry is the documented escape hatch for code blocks
// authored without a language hint. Without it, fences like ```\nfoo\n``` (which
// the parser tags as language `null` / meta `'N/A'`) trip a hard error in
// older versions and emit a noisy warning even on v3.55+. See mdx-editor/editor
// issues #370, #423, #463, #885, #886, #901.
const codeBlockLanguages: Record<string, string> = {
  '': 'Plain text',
  text: 'Plain Text',
  js: 'JavaScript',
  jsx: 'JavaScript (React)',
  ts: 'TypeScript',
  tsx: 'TypeScript (React)',
  css: 'CSS',
  html: 'HTML',
  json: 'JSON',
  md: 'Markdown',
  mdx: 'MDX',
  bash: 'Bash',
  python: 'Python',
};

/**
 * Wildcard fallback so any unknown JSX tag round-trips through GenericJsxEditor
 * instead of crashing the importer with "Parsing of the following markdown
 * structure failed". Two entries because the upstream visitor dispatches by
 * `kind` (block vs inline JSX) — without the inline one, an inline `<Badge>`
 * mid-paragraph would be matched by the flow wildcard and lifted out of its
 * paragraph in Lexical. Consumers passing typed descriptors win via the
 * exact-name match in the visitor; the wildcard only handles the leftovers.
 */
const wildcardJsxDescriptors: JsxComponentDescriptor[] = [
  { name: '*', kind: 'flow', props: [], hasChildren: true, Editor: GenericJsxEditor },
  { name: '*', kind: 'text', props: [], hasChildren: true, Editor: GenericJsxEditor },
];

/**
 * Restore the persisted focus-mode preference on first import. Runs once at
 * module load so the class is in place before any editor mounts — avoids a
 * flash of wide column when the user previously selected focus mode.
 */
if (typeof window !== 'undefined') {
  try {
    if (window.localStorage.getItem(FOCUS_MODE_STORAGE_KEY) === '1') {
      document.body.classList.add(FOCUS_MODE_BODY_CLASS);
    }
  } catch {
    // ignore
  }
}

/**
 * The document as it leaves the editor. The library trims the markdown it exports, so the seeded body's trailing
 * whitespace (a closing blank line, the last line end) goes back on, unless the document was emptied; then the author's
 * import/export block is put back in front.
 */
function exportMarkdown(preserved: PreservedEsm | null, markdown: string): string {
  if (preserved === null) return markdown;
  const end = markdown === '' ? '' : preserved.body.slice(preserved.body.trimEnd().length);
  return joinEsm(preserved, markdown + end);
}

export const BaseMDXEditor = React.forwardRef<MDXEditorMethods, BaseMDXEditorProps>(
  (
    {
      value,
      diffMarkdown,
      onChange,
      onSave,
      readOnly = false,
      toolbarOpen = false,
      imageDialog,
      disableImageSettingsButton = false,
      insertButtons = true,
      markdownOnly = false,
      imageUploadHandler,
      imagePreviewHandler,
      jsxComponentDescriptors,
      extraPlugins,
      extraToolbarItems,
      blockTypeSelect,
      className,
      placeholder,
      autoFocus,
    },
    ref,
  ) => {
    // The library reads `markdown` once, as `initialMarkdown`, and consumers
    // swap documents by remounting (see the `key=` on MdxPageEditor's and
    // FragmentEditor's editors). So the ESM lifted off the document belongs to
    // whatever the editor was *seeded* with — re-deriving it from `value` would
    // parse the whole document on every keystroke and would be wrong if the
    // prop ever changed without a remount.
    const seededRef = useRef<PreservedEsm | null>(null);
    seededRef.current ??= splitEsm(value);
    // Known consequence: the editor is seeded with the stripped body, so the
    // Source and Diff views (diffSourcePlugin, below) show a document without
    // the import block even though the committed file has it. Data is safe —
    // retyping an import there is reconciled by `joinEsm` against the preserved
    // bindings rather than declared twice — but the raw view is not a faithful
    // picture of the file on disk. Fixing that needs the library to render ESM
    // it cannot represent in rich-text mode.

    const innerRef = useRef<MDXEditorMethods>(null);

    // Everything leaving the editor goes through `exportMarkdown`. `onChange`
    // is the save path; the imperative handle is intercepted too so
    // `getMarkdown()` never reports a document that differs from the file on
    // disk where nobody edited it.
    const handleChange = useCallback(
      (markdown: string, initialMarkdownNormalize?: boolean) => {
        onChange(exportMarkdown(seededRef.current, markdown), initialMarkdownNormalize);
      },
      [onChange],
    );

    useImperativeHandle(
      ref,
      () => ({
        getMarkdown: () => exportMarkdown(seededRef.current, innerRef.current?.getMarkdown() ?? ''),
        // Replaces the whole document, so its ESM becomes the preserved block.
        setMarkdown: (markdown: string) => {
          const split = splitEsm(markdown);
          seededRef.current = split;
          innerRef.current?.setMarkdown(split.body);
        },
        // Inserts at the cursor rather than reseeding, so the preserved block is
        // unaffected. ESM in inserted markdown is dropped by the library, as
        // before — the editor has never been able to author new imports.
        insertMarkdown: (markdown: string) => innerRef.current?.insertMarkdown(markdown),
        focus: (
          callbackFn?: () => void,
          opts?: { defaultSelection?: 'rootStart' | 'rootEnd'; preventScroll?: boolean },
        ) => innerRef.current?.focus(callbackFn, opts),
        getContentEditableHTML: () => innerRef.current?.getContentEditableHTML() ?? '',
        getSelectionMarkdown: () => innerRef.current?.getSelectionMarkdown() ?? '',
      }),
      [],
    );

    useEffect(() => {
      const handleKeyDown = (event: KeyboardEvent) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 's') {
          event.preventDefault();
          onSave?.(value);
        }
      };

      // Captured: a code block keeps the keys typed in it from the document.
      document.addEventListener('keydown', handleKeyDown, true);
      return () => document.removeEventListener('keydown', handleKeyDown, true);
    }, [onSave, value]);

    // A narrow editor's toolbar scrolls sideways, and the browser leaves a focused control the row cuts in half where
    // it is; bring it fully into view.
    useEffect(() => {
      const reveal = (event: FocusEvent) => {
        if (event.target instanceof Element && event.target.closest('.mdxeditor-toolbar-wrap')) {
          event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      };
      document.addEventListener('focusin', reveal);
      return () => document.removeEventListener('focusin', reveal);
    }, []);

    return (
      <MDXEditorLib
        ref={innerRef}
        // The library hard-codes this name for component bodies, and Lexical pastes rich nodes only between equal names.
        lexicalEditorNamespace="NestedEditor"
        markdown={seededRef.current.body}
        toMarkdownOptions={TO_MARKDOWN_OPTIONS}
        onChange={handleChange}
        onError={({ error, source }) => {
          // Library invokes this synchronously inside a gurx signal, so don't
          // setState here — that triggers a render-phase warning (#872).
          // Logging only is enough; the React error boundary still catches
          // anything that escapes from rendering.
          console.error('[MDXEditor] parse error:', error, '\nsource:', source);
        }}
        readOnly={readOnly}
        className={toolbarOpen ? `${className ?? ''} mdxeditor-toolbar-open`.trim() : className}
        placeholder={placeholder}
        iconComponentFor={iconComponentFor}
        autoFocus={autoFocus}
        contentEditableClassName="conloca-prose conloca-prose--editor"
        plugins={[
          headingsPlugin(),
          listsPlugin(),
          quotePlugin(),
          // Auto-link is a text-node transform that also runs on load, so opening a document rewrote bare URLs (even in
          // inline code) into links. Lexical offers no hook to limit it to typed text; links come from the link button.
          linkPlugin({ disableAutoLink: true }),
          linkDialogPlugin(),
          tablePlugin(),
          thematicBreakPlugin(),
          markdownFidelityPlugin(),
          alignmentPlugin(),
          undoHistoryPlugin(),
          // frontmatterPlugin intentionally omitted: metadata (title,
          // description, id, created, modified) is server-owned and stripped
          // from `content.mdx` on load. Re-introducing the plugin would let
          // the editor round-trip a YAML block as body text, corrupting the
          // file when content is inserted above it.
          codeBlockPlugin({
            defaultCodeBlockLanguage: 'ts',
            codeBlockEditorDescriptors: [conlocaCodeBlockDescriptor],
          }),
          codeMirrorPlugin({ codeBlockLanguages }),
          // The library exports trimmed markdown without the ESM block, so the baseline is compared in that shape.
          diffSourcePlugin({
            viewMode: 'rich-text',
            diffMarkdown: (diffMarkdown === undefined
              ? (seededRef.current?.body ?? '')
              : splitEsm(diffMarkdown).body
            ).trim(),
          }),
          typingShortcutPlugin(),
          jsxPlugin({
            jsxComponentDescriptors: [...(jsxComponentDescriptors ?? []), ...wildcardJsxDescriptors],
          }),
          imagePlugin({
            disableImageResize: markdownOnly,
            ...(imageDialog ? { ImageDialog: imageDialog, disableImageSettingsButton } : {}),
            ...(imageUploadHandler ? { imageUploadHandler } : {}),
            ...(imagePreviewHandler ? { imagePreviewHandler } : {}),
          }),
          ...(extraPlugins ?? []),
          toolbarPlugin({
            toolbarClassName: 'mdxeditor-toolbar-wrap',
            toolbarContents: () => (
              <DiffSourceToggleWrapper>
                <ConditionalContents
                  options={[
                    {
                      // When the user clicks into a code block, swap most of
                      // the rich-text toolbar for the language picker — those
                      // controls are no-ops inside CodeMirror anyway.
                      when: (editor) => editor?.editorType === 'codeblock',
                      contents: () => <ChangeCodeMirrorLanguage />,
                    },
                    {
                      fallback: () => (
                        <>
                          <UndoRedo />
                          <Separator />
                          <BoldItalicUnderlineToggles options={markdownOnly ? ['Bold', 'Italic'] : undefined} />
                          <StrikeThroughSupSubToggles options={markdownOnly ? ['Strikethrough'] : undefined} />
                          <HighlightToggle />
                          <ClearFormatting />
                          <Separator />
                          <ListsToggle />
                          <Separator />
                          {blockTypeSelect ?? <BlockTypeSelect />}
                          {!markdownOnly && <AlignmentSelect />}
                          <Separator />
                          <CreateLink />
                          {insertButtons && (
                            <>
                              <InsertImage />
                              <InsertTable />
                              <InsertThematicBreak />
                              <Separator />
                              <InsertCodeBlock />
                            </>
                          )}
                          {extraToolbarItems}
                          <Separator />
                          <FocusModeToggle />
                        </>
                      ),
                    },
                  ]}
                />
              </DiffSourceToggleWrapper>
            ),
          }),
        ]}
      />
    );
  },
);

BaseMDXEditor.displayName = 'BaseMDXEditor';
