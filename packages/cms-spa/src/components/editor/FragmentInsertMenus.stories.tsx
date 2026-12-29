import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { $getRoot, getNearestEditorFromDOMNode } from 'lexical';
import { createRef, type ReactNode } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { type MdxComponents, setMdxComponents } from '../../mdx-components.js';
import { setSiteRender } from '../../site-render.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';
import { JsxPropsPanel } from './JsxPropsPanel.js';

/**
 * A site with more insertable entries than the menus show at once, as a real site has: both menus scroll by wheel and
 * keyboard with a scrollbar in sight and stay inside the viewport, and the `/` menu ranks an exact name first.
 */

const Eyebrow = ({ children }: { children?: ReactNode }) => <div className="site-eyebrow">{children}</div>;
const QuietTitle = ({ children }: { children?: ReactNode }) => <h2 className="site-quiet-title">{children}</h2>;
const Group = ({ children }: { children?: ReactNode }) => <div className="site-group">{children}</div>;
const Section = ({ children }: { children?: ReactNode }) => <section className="site-section">{children}</section>;
const TextTable = () => <dl className="site-text-table" />;

const vocabulary = defineFragmentComponents({ components: { Eyebrow, QuietTitle, Group, Section, TextTable } });
const snippets: MdxComponents = [
  'Section Heading',
  'Callout Quote',
  'Proof Points',
  'Comparison Table',
  'Before / After Table',
  'Next Steps List',
  'Code Callout',
].map((label) => ({
  name: `snippet-${label}`,
  kind: 'snippet',
  insert: { label, category: 'Patterns' },
  content: `${label}\n`,
}));
const descriptors: MdxComponents = [
  ...snippets,
  { name: 'Eyebrow', kind: 'flow', hasChildren: true, insert: { label: 'Eyebrow', category: 'Patterns' } },
  {
    name: 'Group',
    kind: 'flow',
    hasChildren: true,
    insert: { label: 'Group', description: 'Keeps the blocks inside it close together', category: 'Patterns' },
  },
  {
    name: 'QuietTitle',
    kind: 'flow',
    hasChildren: true,
    insert: {
      label: 'Quiet title',
      description: 'Semibold title that stays out of the contents',
      category: 'Patterns',
    },
    defaults: { children: 'Title' },
  },
  {
    name: 'Section',
    kind: 'flow',
    hasChildren: true,
    insert: { label: 'Section', description: 'Divider line, eyebrow, title and text', category: 'Patterns' },
    defaults: { children: '<Eyebrow>01 — Section label</Eyebrow>\n\n## Section title\n\nSection text.\n' },
  },
  {
    name: 'TextTable',
    kind: 'flow',
    hasChildren: false,
    insert: { label: 'Text table', description: 'Rows of a term and its description', category: 'Patterns' },
  },
];

const queryClient = new QueryClient();
/** The editor's undo chord on this platform, the way Lexical reads it. */
const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
const editorRef = createRef<MDXEditorMethods>();
const markdown = () => editorRef.current?.getMarkdown() ?? '';

const meta = {
  title: 'Editor/FragmentInsertMenus',
  render: (args: { value: string; readOnly?: boolean }) => (
    <QueryClientProvider client={queryClient}>
      <div style={{ display: 'flex' }}>
        <div style={{ flex: 1 }}>
          <CMSMDXEditor ref={editorRef} value={args.value} onChange={() => {}} fragment readOnly={args.readOnly} />
        </div>
        <JsxPropsPanel />
      </div>
    </QueryClientProvider>
  ),
  beforeEach: () => {
    setSiteRender({ vocabulary });
    setMdxComponents(descriptors);
    return () => {
      setSiteRender({});
      setMdxComponents([]);
    };
  },
} satisfies Meta<{ value: string; readOnly?: boolean }>;

export default meta;
type Story = StoryObj<typeof meta>;

function find(selector: string, root: ParentNode = document): Promise<HTMLElement> {
  return waitFor(() => {
    const el = root.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`no ${selector}`);
    return el;
  });
}

async function caretInEditor(canvasElement: HTMLElement): Promise<void> {
  const root = await find('[contenteditable="true"]', canvasElement);
  await userEvent.click(root);
  getNearestEditorFromDOMNode(root)?.update(() => $getRoot().selectEnd(), { discrete: true });
}

/** The menu scrolls inside itself, shows its scrollbar, and stays inside the viewport. */
async function expectScrollableInView(menu: HTMLElement): Promise<void> {
  await expect(menu.scrollHeight).toBeGreaterThan(menu.clientHeight);
  // Playwright's headless Chromium runs with --hide-scrollbars, so no scrollbar takes room here and its width cannot
  // be measured; the menu's own scrollbar style is checked instead, and the stories prove the menu really scrolls.
  await expect(getComputedStyle(menu, '::-webkit-scrollbar').width).toBe('10px');
  const box = menu.getBoundingClientRect();
  await expect(box.top).toBeGreaterThanOrEqual(0);
  await expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
}

/** `item` lies wholly inside the scrolled `menu`. */
async function expectShown(menu: HTMLElement, item: HTMLElement): Promise<void> {
  const outer = menu.getBoundingClientRect();
  const inner = item.getBoundingClientRect();
  await expect(inner.top).toBeGreaterThanOrEqual(outer.top - 1);
  await expect(inner.bottom).toBeLessThanOrEqual(outer.bottom + 1);
}

export const SlashMenuScrolls: Story = {
  args: { value: '' },
  play: async ({ canvasElement }) => {
    // Real wheel and key events come from the browser runner, which the static catalog build does not bundle.
    const { userEvent: real } = await import('vitest/browser');
    await caretInEditor(canvasElement);
    await userEvent.keyboard('/');
    const menu = await find('[data-slash-menu]');
    await waitFor(() => expect(menu.style.visibility).not.toBe('hidden'));
    await expectScrollableInView(menu);
    const options = within(menu).getAllByRole('option');
    const last = within(menu).getByRole('option', { name: /Text table/ });

    await real.keyboard('{ArrowDown}'.repeat(options.length - 1));
    await waitFor(() => expect(last).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expectShown(menu, last));

    menu.scrollTop = 0;
    await real.wheel(menu, { delta: { y: 1000 } });
    await waitFor(() => expectShown(menu, last));
    await real.keyboard('{Escape}');
  },
};

/**
 * A pointer resting over the menu does not take the highlight back while the arrow keys scroll rows under it: only a
 * pointer that moves highlights a row.
 */
export const SlashMenuKeysWinOverARestingPointer: Story = {
  args: { value: '' },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    await caretInEditor(canvasElement);
    await userEvent.keyboard('/');
    const menu = await find('[data-slash-menu]');
    await waitFor(() => expect(menu.style.visibility).not.toBe('hidden'));
    const options = within(menu).getAllByRole('option');
    await real.hover(options[1]);
    await waitFor(() => expect(options[1]).toHaveAttribute('aria-selected', 'true'));
    const last = within(menu).getByRole('option', { name: /Text table/ });
    // Two frames after each key let a scroll under the resting pointer fire its mouse events before the next key.
    const arrowDown = async () => {
      await real.keyboard('{ArrowDown}');
      const frames = Promise.withResolvers<void>();
      requestAnimationFrame(() => requestAnimationFrame(() => frames.resolve()));
      await frames.promise;
    };
    for (let step = 1; step < options.length - 1; step++) {
      // oxlint-disable-next-line no-await-in-loop -- one key at a time, each after the scroll the one before caused.
      await arrowDown();
    }
    await waitFor(() => expect(last).toHaveAttribute('aria-selected', 'true'));
    await real.keyboard('{Escape}');
  },
};

export const ToolbarMenuScrolls: Story = {
  args: { value: '' },
  play: async ({ canvasElement }) => {
    // Real wheel and key events come from the browser runner, which the static catalog build does not bundle.
    const { userEvent: real } = await import('vitest/browser');
    await caretInEditor(canvasElement);
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Insert' }));
    const menu = await within(document.body).findByRole('menu');
    await expectScrollableInView(menu);
    const last = within(menu).getByRole('menuitem', { name: /Text table/ });

    await real.wheel(menu, { delta: { y: 1000 } });
    await waitFor(() => expectShown(menu, last));

    menu.scrollTop = 0;
    await real.keyboard('{End}');
    await waitFor(() => expectShown(menu, last));
    await real.keyboard('{Escape}');
  },
};

/** A window too short for the menu's full height: the menu shrinks to fit under its button and still scrolls. */
export const ToolbarMenuFitsShortWindow: Story = {
  args: { value: '' },
  play: async ({ canvasElement }) => {
    const { page, userEvent: real } = await import('vitest/browser');
    const [width, height] = [window.innerWidth, window.innerHeight];
    await page.viewport(width, 280);
    try {
      await caretInEditor(canvasElement);
      await userEvent.click(within(canvasElement).getByRole('button', { name: 'Insert' }));
      const menu = await within(document.body).findByRole('menu');
      await waitFor(() => expectScrollableInView(menu));
      const last = within(menu).getByRole('menuitem', { name: /Text table/ });
      await real.wheel(menu, { delta: { y: 1000 } });
      await waitFor(() => expectShown(menu, last));
      await userEvent.keyboard('{Escape}');
    } finally {
      await page.viewport(width, height);
    }
  },
};

export const SlashRanksExactNameFirst: Story = {
  args: { value: '' },
  play: async ({ canvasElement }) => {
    await caretInEditor(canvasElement);
    await userEvent.keyboard('/Section');
    const menu = await find('[data-slash-menu]');
    await waitFor(() => expect(within(menu).getAllByRole('option')[0]).toHaveTextContent(/^Section\s*Divider/));
    await waitFor(() => expect(within(menu).getAllByRole('option')[1]).toHaveTextContent('Section Heading'));
  },
};

export const PanelNamesTheComponentByLabel: Story = {
  args: { value: '<QuietTitle>\n  Title\n</QuietTitle>\n' },
  play: async ({ canvasElement }) => {
    await userEvent.click(await find('.site-quiet-title [contenteditable="true"]', canvasElement));
    const panel = await find('.conloca-jsx-props-panel:not(.conloca-jsx-props-panel--empty)', canvasElement);
    await expect(within(panel).getByRole('heading')).toHaveTextContent('Quiet title');
    await expect(within(panel).getByRole('button', { name: 'Remove Quiet title' })).toBeVisible();
  },
};

export const DefaultBodyWithAComponent: Story = {
  args: { value: '' },
  play: async ({ canvasElement }) => {
    await caretInEditor(canvasElement);
    await userEvent.keyboard('/Section');
    const menu = await find('[data-slash-menu]');
    await userEvent.click(within(menu).getByRole('option', { name: /^Section Divider/ }));
    await waitFor(() =>
      expect(markdown()).toMatch(
        /^<Section>\s*<Eyebrow>\s*01 — Section label\s*<\/Eyebrow>\s*## Section title\s*Section text\.\s*<\/Section>/,
      ),
    );
    await find('section.site-section .site-eyebrow', canvasElement);
  },
};

/** The menu `Insert` opened, with the caret at the end of the editor. */
async function openInsert(canvasElement: HTMLElement): Promise<HTMLElement> {
  await caretInEditor(canvasElement);
  await userEvent.click(within(canvasElement).getByRole('button', { name: 'Insert' }));
  return within(document.body).findByRole('menu');
}

/** The editor's own inserts sit on top, and the first of the site's rows is still in sight without scrolling. */
export const InsertShowsBuiltInsFirst: Story = {
  args: { value: '' },
  play: async ({ canvasElement }) => {
    const menu = await openInsert(canvasElement);
    const rows = within(menu).getAllByRole('menuitem');
    await expect(rows.slice(0, 4).map((row) => row.textContent)).toEqual([
      'Picture',
      'Table',
      'Divider line',
      'Code block',
    ]);
    const firstSiteRow = rows[4];
    if (!firstSiteRow) throw new Error('no site rows after the built-ins');
    await expectShown(menu, firstSiteRow);
    await userEvent.keyboard('{Escape}');
  },
};

/** A site whose fragments offer no components still gets Insert, with the editor's own four rows. */
export const InsertWithoutSiteComponents: Story = {
  args: { value: '' },
  beforeEach: () => {
    setSiteRender({ vocabulary: defineFragmentComponents({ components: {} }) });
    setMdxComponents([]);
  },
  play: async ({ canvasElement }) => {
    const menu = await openInsert(canvasElement);
    await expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((row) => row.textContent),
    ).toEqual(['Picture', 'Table', 'Divider line', 'Code block']);
    await userEvent.keyboard('{Escape}');
  },
};

/** Insert → Section from the menu, and the new Section's body once the caret is in it. */
async function insertSection(canvasElement: HTMLElement): Promise<HTMLElement> {
  const menu = await openInsert(canvasElement);
  // The row labelled Section, not the snippet whose label starts with it.
  const row = within(menu)
    .getAllByRole('menuitem')
    .find((item) => item.firstElementChild?.textContent === 'Section');
  if (!row) throw new Error('no Section row');
  await userEvent.click(row);
  const body = await find('section.site-section [contenteditable="true"]', canvasElement);
  await waitFor(() => expect(body.contains(document.activeElement)).toBe(true));
  return body;
}

/** Insert → Section leaves the caret in the new Section's body, ready to type; one undo right after takes it back. */
export const InsertSectionPutsTheCaretInItsBody: Story = {
  args: { value: 'Lead\n' },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    await insertSection(canvasElement);
    await real.keyboard(`{${MOD}>}z{/${MOD}}`);
    await waitFor(() => expect(markdown()).toBe('Lead\n'));
    await insertSection(canvasElement);
    await real.keyboard('!');
    await waitFor(() => expect(markdown()).toContain('Section text.!'));
  },
};

/**
 * A block inserted with the caret in the middle of a numbered list splits the list around it: the block sits between
 * two numbered lists, and the part after it starts from the list's own start number again.
 */
export const InsertSplitsANumberedList: Story = {
  args: { value: '1. a\n2. b\n3. c\n' },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const item = await waitFor(() => {
      const li = [...canvasElement.querySelectorAll<HTMLElement>('[contenteditable="true"] li')].find(
        (el) => el.textContent === 'b',
      );
      if (!li) throw new Error('no list item "b"');
      return li;
    });
    await real.click(item);
    await real.keyboard('{End}');
    await real.click(within(canvasElement).getByRole('button', { name: 'Insert' }));
    await real.click(await within(document.body).findByRole('menuitem', { name: 'Divider line' }));
    await waitFor(() => expect(markdown()).toBe('1. a\n2. b\n\n---\n\n1. c\n'));
    const root = await find('[contenteditable="true"]', canvasElement);
    const blocks = [...root.children].map((el) => el.tagName).filter((tag) => tag === 'OL' || tag === 'HR');
    await expect(blocks).toEqual(['OL', 'HR', 'OL']);
  },
};

/** The Insert row `name`, once the keys have moved the highlight to it. */
async function highlighted(name: string): Promise<HTMLElement> {
  const row = await within(document.body).findByRole('menuitem', { name });
  await waitFor(() => expect(row).toHaveAttribute('data-highlighted'));
  return row;
}

/** Presses the down arrow once for each of `rows`, and only when the open menu is ready for it; returns the last row. */
async function arrowDownThrough(...rows: string[]): Promise<HTMLElement> {
  const { userEvent: real } = await import('vitest/browser');
  let row = await within(document.body).findByRole('menu');
  // The menu takes focus a frame after it opens; a key pressed before that goes to the Insert button.
  await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
  for (const name of rows) {
    // oxlint-disable-next-line no-await-in-loop -- one key at a time, each after the last one moved the highlight.
    await real.keyboard('{ArrowDown}');
    // oxlint-disable-next-line no-await-in-loop -- as above.
    row = await highlighted(name);
  }
  return row;
}

/**
 * Only the keyboard: in a table cell the arrow keys reach the Table row, which is disabled, and Enter on it inserts
 * nothing; Escape then puts focus back in the cell, where typing goes on. In a line of text the same keys reach Divider
 * line, and Enter inserts it and leaves focus in the text.
 */
export const InsertKeyboardSkipsDisabledRows: Story = {
  args: { value: '| a | b |\n| --- | --- |\n| c | d |\n\nAfter\n' },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const insert = within(canvasElement).getByRole('button', { name: 'Insert' });
    const cell = await waitFor(() => {
      const td = [...canvasElement.querySelectorAll<HTMLElement>('td')].find((el) => el.textContent === 'c');
      if (!td) throw new Error('no cell "c"');
      return td;
    });
    await real.click(cell);
    await waitFor(() => expect(document.activeElement?.closest('td')).not.toBeNull());
    const before = markdown();
    await real.click(insert);
    await expect(await arrowDownThrough('Picture', 'Table')).toHaveAttribute('aria-disabled', 'true');
    await real.keyboard('{Enter}');
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(markdown()).toBe(before);
    await real.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement?.closest('td [contenteditable="true"]')).toBeTruthy());
    await real.keyboard('x');
    // A cell writes to the text when it is left; it shows the key at once.
    await waitFor(() => expect(cell.textContent).toBe('cx'));

    const after = await waitFor(() => {
      const p = [...canvasElement.querySelectorAll<HTMLElement>('[contenteditable="true"] > p')].find(
        (el) => el.textContent === 'After',
      );
      if (!p) throw new Error('no line "After"');
      return p;
    });
    await real.click(after);
    await real.keyboard('{End}');
    await real.click(insert);
    await arrowDownThrough('Picture', 'Table', 'Divider line');
    await real.keyboard('{Enter}');
    await waitFor(() => expect(markdown()).toMatch(/\nAfter\n\n---\n$/));
    // Focus is decided as the menu goes, so look once it has.
    await waitFor(() => expect(document.querySelector('[data-editor-dropdown]')).toBeNull());
    const editable = document.activeElement?.closest('[contenteditable="true"]') ?? null;
    await expect(canvasElement.contains(editable)).toBe(true);
  },
};

/**
 * Read-only, the text cannot take focus: Escape gives it back to Insert, not to the first link in the text. The toolbar
 * takes no pointer then; the keys still reach Insert.
 */
export const InsertEscapeWhenReadOnly: Story = {
  args: { value: 'Read [the guide](https://example.com/guide) first.\n', readOnly: true },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const insert = within(canvasElement).getByRole('button', { name: 'Insert' });
    insert.focus();
    await real.keyboard('{Enter}');
    await within(document.body).findByRole('menu');
    await real.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[data-editor-dropdown]')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(insert));
  },
};

/** The picture picker opened from Insert gives focus back to the text as it closes: cancelled, or after a picture. */
export const PicturePickerGivesFocusBackToTheText: Story = {
  args: { value: 'Lead\n' },
  beforeEach: () => {
    const was = getContentAPIClient();
    const photo = { filename: 'photo.png', originalName: 'photo.png', mimeType: 'image/png', size: 1, uploadedAt: '' };
    const onePicture = async () => Response.json({ assets: [photo], folders: [] });
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(onePicture, { preconnect: fetch.preconnect }) }));
    return () => setContentAPIClient(was);
  },
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const insert = within(canvasElement).getByRole('button', { name: 'Insert' });
    await caretInEditor(canvasElement);
    /** Opens the picker from Insert, closes it with `close`, and types `key` where focus lands. */
    const pickerThenType = async (close: (picker: HTMLElement) => Promise<void>, key: string) => {
      await real.click(insert);
      await real.click(await within(document.body).findByRole('menuitem', { name: 'Picture' }));
      await close(await within(document.body).findByRole('dialog', { name: 'Select Image' }));
      await waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull());
      await waitFor(() =>
        expect(canvasElement.contains(document.activeElement?.closest('[contenteditable="true"]') ?? null)).toBe(true),
      );
      await real.keyboard(key);
    };
    // Typing goes on at the caret: where it was, or after the picture.
    await pickerThenType(() => real.keyboard('{Escape}'), 'y');
    await pickerThenType(
      async (picker) => real.click(await within(picker).findByRole('button', { name: 'photo.png' })),
      'x',
    );
    await waitFor(() => expect(markdown()).toMatch(/^Leady!\[[^\]]*\]\([^)]*photo\.png\)x\n$/));
  },
};
