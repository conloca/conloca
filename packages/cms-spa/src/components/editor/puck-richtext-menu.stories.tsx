import type { LocalizedEntry } from '@conloca/content-api-client';
import { type PuckApi, useGetPuck } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useEffect } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import '../../main.css';
import type { PageEditor } from './PageEditor.js';
import { PageEditorHarness } from './PageEditorCanvas.stories.js';
import { ConlocaRichTextMenu } from './puck-richtext-menu.js';

/** A rich-text field's menus as Puck shows them in the page editor, drawn by `ConlocaRichTextMenu`. */
const meta = {
  title: 'Editor/ConlocaRichTextMenu',
  component: ConlocaRichTextMenu,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ConlocaRichTextMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Puck's API, handed over by the root field so the play function can select blocks. */
let storyGetPuck: (() => PuckApi) | undefined;

function GetPuckField() {
  const getPuck = useGetPuck();
  useEffect(() => {
    storyGetPuck = getPuck;
  }, [getPuck]);
  return <></>;
}

const CONFIG: ComponentProps<typeof PageEditor>['config'] = {
  root: { fields: { api: { type: 'custom', render: GetPuckField } } },
  components: {
    Text: { fields: { body: { type: 'richtext' } }, render: ({ body }) => <div>{body}</div> },
    // A site that turns alignment and lists off.
    Plain: {
      fields: { body: { type: 'richtext', options: { textAlign: false, listItem: false } } },
      render: ({ body }) => <div>{body}</div>,
    },
    Inline: { fields: { body: { type: 'richtext', contentEditable: true } }, render: ({ body }) => <div>{body}</div> },
  },
};

/** Block indexes in ENTRY's content. */
const TEXT = 0;
const PLAIN = 1;
const JUSTIFIED = 2;
const INLINE = 3;

const ENTRY: LocalizedEntry = {
  id: 'page-with-rich-text',
  type: 'puck',
  kind: 'page',
  site: 'default',
  collection: 'pages',
  localized: {
    locale: 'en',
    pathname: '/page-with-rich-text',
    etag: 'meta.content',
    created: '2026-09-23T00:00:00.000Z',
    modified: '2026-09-23T00:00:00.000Z',
    meta: { title: 'Page with rich text' },
    content: {
      puckData: {
        root: { props: {} },
        content: [
          { type: 'Text', props: { id: 'Text-1', body: '<p>Hello</p>' } },
          { type: 'Plain', props: { id: 'Plain-1', body: '<p>Plain</p>' } },
          { type: 'Text', props: { id: 'Text-2', body: '<p style="text-align: justify">Wide</p>' } },
          { type: 'Inline', props: { id: 'Inline-1', body: '<p>Inline</p>' } },
        ],
      },
    },
  },
};

/** Puck also renders a hidden copy of the side panel's field; only the visible one is used. */
const visible = (element: HTMLElement) => element.checkVisibility() && !element.closest('[inert]');

const EDITOR = '.rich-text .ProseMirror[contenteditable="true"]';

/** tiptap hangs its editor on the ProseMirror element. */
function tiptapEditorOf(element: HTMLElement): object {
  if (!('editor' in element) || typeof element.editor !== 'object' || element.editor === null) {
    throw new Error('the element carries no tiptap editor');
  }
  return element.editor;
}

function editorHasSelection(element: HTMLElement): boolean {
  const editor = tiptapEditorOf(element);
  if (!('state' in editor) || typeof editor.state !== 'object' || !editor.state || !('selection' in editor.state)) {
    return false;
  }
  const { selection } = editor.state;
  return typeof selection === 'object' && selection !== null && 'empty' in selection && selection.empty === false;
}

/** Runs tiptap's own `selectAll` command on the editor hung on `element`. */
function selectAllThroughTiptap(element: HTMLElement): void {
  const editor = tiptapEditorOf(element);
  if (!('commands' in editor) || typeof editor.commands !== 'object' || !editor.commands) {
    throw new Error('the tiptap editor has no commands');
  }
  const { commands } = editor;
  if (!('selectAll' in commands) || typeof commands.selectAll !== 'function') {
    throw new Error('tiptap has no selectAll command');
  }
  commands.selectAll();
}

/**
 * Selects all text in the rich-text editor `current()` returns, through tiptap's own command: a DOM range only reaches
 * tiptap on a later selectionchange while its view has focus, which a loaded machine does not deliver in time. Puck can
 * remount the editor while it settles, so this re-queries it and selects again until the selection holds.
 */
async function selectAllText(current: () => HTMLElement): Promise<void> {
  await waitFor(
    () => {
      if (!editorHasSelection(current())) selectAllThroughTiptap(current());
      return expect(editorHasSelection(current())).toBe(true);
    },
    { timeout: 10_000 },
  );
}

/** Selects block `index` and focuses its rich-text field in the side panel; Puck remounts the field, so query afresh. */
async function focusField(canvasElement: HTMLElement, index: number) {
  const getPuck = await waitFor(
    () => {
      if (!storyGetPuck) throw new Error('Puck has not loaded');
      return storyGetPuck;
    },
    { timeout: 10_000 },
  );
  getPuck().dispatch({ type: 'setUi', ui: { itemSelector: { zone: 'root:default-zone', index } } });
  const shown = (selector: string) => {
    const found = [...canvasElement.querySelectorAll<HTMLElement>(selector)].find(visible);
    if (!found) throw new Error(`${selector} is not shown`);
    return found;
  };
  const menu = () => within(shown('[data-puck-rte-menu]'));
  const control = (name: string) => menu().getByRole<HTMLButtonElement>('button', { name });
  const editor = await waitFor(() => shown(EDITOR), { timeout: 10_000 });
  editor.focus();
  await waitFor(() => expect(getPuck().appState.ui.field.focus).toBe('body'));
  await waitFor(() => expect(control('Bold')).toBeEnabled());
  return { getPuck, shown, menu, control };
}

/** A rich-text field's menu draws `@conloca/ui` icons and its controls still format the text. */
export const RichTextMenuUsesConlocaIconsAndStillFormats: Story = {
  name: "a rich-text field's menu draws the kit's icons and still formats",
  args: { children: null, editor: null, editorState: null, readOnly: false },
  beforeEach: () => {
    storyGetPuck = undefined;
  },
  render: () => <PageEditorHarness entry={ENTRY} config={CONFIG} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    const { getPuck, shown, control } = await focusField(canvasElement, TEXT);
    await selectAllText(() => shown(EDITOR));

    const body = () => String(getPuck().appState.data.content[TEXT]?.props.body);
    const lucideOrBare = ['Bold', 'Italic', 'Align right', 'Bullet list', 'Ordered list'].filter(
      (name) => !control(name).querySelector('svg') || control(name).querySelector('.lucide'),
    );
    await expect(lucideOrBare).toEqual([]);
    await expect(control('Bold').className).not.toMatch(/active/);
    control('Bold').click();
    await waitFor(() => expect(body()).toContain('<strong>'));
    await waitFor(() => expect(control('Bold').className).toMatch(/active/));
    control('Bold').click();
    await waitFor(() => expect(body()).not.toContain('<strong>'));
    await waitFor(() => expect(control('Bold').className).not.toMatch(/active/));

    await expect(control('Italic').className).not.toMatch(/active/);
    control('Italic').click();
    await waitFor(() => expect(body()).toContain('<em>'));
    await waitFor(() => expect(control('Italic').className).toMatch(/active/));

    control('Align right').click();
    await waitFor(() => expect(body()).toContain('text-align: right'));
    await waitFor(() => expect(control('Align right').className).toMatch(/active/));

    control('Bullet list').click();
    await waitFor(() => expect(body()).toContain('<ul>'));
    await waitFor(() => expect(control('Bullet list').className).toMatch(/active/));

    control('Ordered list').click();
    await waitFor(() => expect(body()).toContain('<ol>'));
    await waitFor(() => expect(control('Ordered list').className).toMatch(/active/));
  },
};

/** A field whose options turn alignment and lists off shows no controls for them, as Puck's own menu does. */
export const FieldOptionsHideTheirControls: Story = {
  name: "a rich-text field's options hide the controls they turn off",
  args: { children: null, editor: null, editorState: null, readOnly: false },
  beforeEach: () => {
    storyGetPuck = undefined;
  },
  render: () => <PageEditorHarness entry={ENTRY} config={CONFIG} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    const { menu } = await focusField(canvasElement, PLAIN);
    const offered = ['Align left', 'Align center', 'Align right', 'Justify', 'Bullet list', 'Ordered list'].filter(
      (name) => menu().queryByRole('button', { name }),
    );
    await expect(offered).toEqual([]);
    await expect(menu().getByRole('button', { name: 'Italic' })).toBeEnabled();
  },
};

/** Justify stays on offer where alignment is allowed, and shows active on justified text. */
export const JustifiedTextShowsJustifyActive: Story = {
  name: 'justified text shows the Justify control active',
  args: { children: null, editor: null, editorState: null, readOnly: false },
  beforeEach: () => {
    storyGetPuck = undefined;
  },
  render: () => <PageEditorHarness entry={ENTRY} config={CONFIG} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    const { control } = await focusField(canvasElement, JUSTIFIED);
    await waitFor(() => expect(control('Justify').className).toMatch(/active/));
    await expect(control('Align left').className).not.toMatch(/active/);
  },
};

/** The menu Puck shows in the action bar while a rich-text block is edited on the canvas draws the kit's icons too. */
export const InlineMenuUsesConlocaIconsAndStillFormats: Story = {
  name: "the inline rich-text menu on the canvas draws the kit's icons and still formats",
  args: { children: null, editor: null, editorState: null, readOnly: false },
  beforeEach: () => {
    storyGetPuck = undefined;
  },
  render: () => <PageEditorHarness entry={ENTRY} config={CONFIG} onOpenMetadata={() => {}} />,
  play: async ({ canvasElement }) => {
    const getPuck = await waitFor(
      () => {
        if (!storyGetPuck) throw new Error('Puck has not loaded');
        return storyGetPuck;
      },
      { timeout: 10_000 },
    );
    getPuck().dispatch({ type: 'setUi', ui: { itemSelector: { zone: 'root:default-zone', index: INLINE } } });
    // Puck hands over its API before the canvas iframe is inserted, and the frame starts on a blank document that its
    // srcdoc document later replaces, so read the frame's current document on every lookup.
    const doc = () => {
      const current = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
      if (!current) throw new Error('the canvas has not loaded');
      return current;
    };
    const inlineEditor = () => {
      const found = doc().querySelector<HTMLElement>(
        '[data-puck-component="Inline-1"] .ProseMirror[contenteditable="true"]',
      );
      if (!found) throw new Error('the inline editor is not shown');
      return found;
    };
    await waitFor(inlineEditor, { timeout: 10_000 });
    inlineEditor().focus();
    await waitFor(() => expect(getPuck().appState.ui.field.focus).toBe('body::inline'));
    await selectAllText(inlineEditor);

    const bold = () => within(doc().body).getByRole('button', { name: 'Bold' });
    await waitFor(() => expect(bold()).toBeEnabled());
    await expect(bold().querySelector('svg')).not.toBeNull();
    await expect(within(doc().body).getByRole('button', { name: 'Italic' }).querySelector('.lucide')).toBeNull();
    await expect(bold().querySelector('.lucide')).toBeNull();
    bold().click();
    await waitFor(() => expect(String(getPuck().appState.data.content[INLINE]?.props.body)).toContain('<strong>'));
    await waitFor(() => expect(bold().className).toMatch(/active/));
  },
};
