import {
  ContentAPIClient,
  type ContentManifest,
  getContentAPIClient,
  type LocalizedEntry,
  setContentAPIClient,
  type UpdateResult,
} from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import { openEditorChrome, requestEditorChrome } from '../../editor-chrome.js';
import '../../main.css';
import {
  type HeldHostWrappers,
  type HostWrappersAnswer,
  holdHostWrappers,
  typeAcrossTheWrapperArrival,
} from '../../../.storybook/held-wrappers.js';
import { expectToolbarReachable, largeText, type SmallViewport, smallViewport } from '../../../.storybook/reachable.js';
import { createFakeDocChannel, type FakeDocChannel } from '../../../test/fake-doc-channel.js';
import { articleFields } from '../../../test/fixtures/typia/host-schemas.js';
import type { DraftToolsHost } from '../../draft-tools.js';
import { revealEditedField } from '../../frame/editor-frame.js';
import { isFramePath } from '../../frame/protocol.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { setMdxComponents } from '../../mdx-components.js';
import { definePageSchema } from '../../page-schema-define.js';
import { setPageSchemas } from '../../page-schemas.js';
import { setSelectedBlock } from '../../selected-block.js';
import { THEME_STORAGE_KEY } from '../../theme.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { CMSLayout } from '../CMSLayout.js';
import { CMSMDXEditor } from './CMSMDXEditor.js';
import { MdxPageEditor } from './MdxPageEditor.js';
import { MDX_PREVIEW_NO_ADDRESS } from './preview-availability.js';
import { PageBodyVersions } from './use-page-body.js';
import { contrast } from './wcag-contrast.js';

/** The MDX page editor as its route mounts it, saving through the content API: its header and formatting toolbar. */

const PAGE: LocalizedEntry = {
  id: 'writing-guidelines',
  type: 'mdx',
  kind: 'page',
  site: 'default',
  collection: 'pages',
  localized: {
    locale: 'en',
    etag: 'v1',
    created: '2026-11-01T00:00:00.000Z',
    modified: '2026-11-01T00:00:00.000Z',
    pathname: '/guides/writing-guidelines',
    meta: { title: 'Writing guidelines' },
    content: { mdx: '# Writing guidelines\n\nKeep sentences short.' },
  },
};

/** The page's versions, as the Pages list hands them to the page's route before its body is read. */
const PAGE_VERSIONS: ContentManifest = {
  id: PAGE.id,
  type: PAGE.type,
  kind: PAGE.kind,
  site: PAGE.site,
  collection: PAGE.collection,
  locales: { en: PAGE.localized },
};

/** The page the API serves; a story swaps in one with a component block. */
let served = PAGE;
/** Holds the page read while a story looks at the loading screen. */
let pageRead: { promise: Promise<void>; resolve: () => void } | null = null;

/** The body saves the API took. */
let saves: string[] = [];

class PageContentAPI extends ContentAPIClient {
  override async updateLocalized(input: Parameters<ContentAPIClient['updateLocalized']>[0]): Promise<UpdateResult> {
    const mdx: string = input.data.content?.mdx ?? '';
    saves.push(mdx);
    const etag = `v${saves.length + 1}`;
    served = { ...served, localized: { ...served.localized, etag, content: { mdx } } };
    return { success: true, etag };
  }

  override async getLocalized(id: string, locale: string) {
    await pageRead?.promise;
    return id === served.id && locale === 'en' ? served : null;
  }

  override async getContent(id: string) {
    return id === served.id
      ? {
          id,
          type: served.type,
          kind: served.kind,
          site: served.site,
          collection: served.collection,
          locales: { en: served.localized },
        }
      : null;
  }

  override async getSitesConfig() {
    // Two locales: the header then carries every control it can show, the locale picker included.
    return { sites: { default: { locales: ['en', 'de'], defaultLocale: 'en' } }, globalLocales: ['en', 'de'] };
  }
}

function MdxPageRoute({
  framed = false,
  locale,
  readHint,
}: {
  framed?: boolean;
  locale?: string;
  readHint?: ContentManifest;
}) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const [router] = useState(() => {
    const routes = [
      {
        path: '/pages/:id',
        element: (
          <PageBodyVersions.Provider value={{ readHint }}>
            <MdxPageEditor initialLocale={locale} existingLocales={['en', 'de']} />
          </PageBodyVersions.Provider>
        ),
      },
      { path: '/pages', element: <div /> },
    ];
    return createMemoryRouter(framed ? [{ element: <CMSLayout />, children: routes }] : routes, {
      initialEntries: [`/pages/${PAGE.id}`],
    });
  });
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <div style={{ height: '100vh' }}>
          <RouterProvider router={router} />
        </div>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

/** The embedding application's draft tools: the header then carries the page draft menu too. */
const draftTools = {
  listConflicts: async () => [],
  resolveConflict: async () => ({ ok: true }),
  discardPage: async () => ({ ok: true }),
  listVersions: async () => [],
  restoreVersion: async () => ({ ok: true, kept: [] }),
  listPageNotes: async () => [],
} satisfies DraftToolsHost;

let live: FakeDocChannel | null = null;

/**
 * Installs the page's API, and with `bound` a doc channel that co-edits the page live, with `embedded` an embedding
 * shell's toolbar that carries the page's header, and the admin theme on `<html>` before `ThemeProvider` reads it.
 */
function installPage(theme: 'light' | 'dark', bound = false, embedded = false) {
  return () => {
    const previousApi = getContentAPIClient();
    const previousUi = getUIConfig();
    const previousTheme = localStorage.getItem(THEME_STORAGE_KEY);
    setContentAPIClient(new PageContentAPI());
    saves = [];
    live = bound ? createFakeDocChannel({ mdx: '# Writing guidelines\n\nKeep sentences short.' }) : null;
    configureUI({
      ...previousUi,
      ...(live ? { docChannel: live.channel, draftTools, siteId: PAGE.site } : {}),
      ...(embedded ? { embeddedChrome: true } : {}),
    });
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    document.documentElement.classList.toggle('dark', theme === 'dark');
    return () => {
      localStorage.removeItem('conloca.mdxeditor.previewOpen');
      setContentAPIClient(previousApi);
      served = PAGE;
      configureUI(previousUi);
      if (previousTheme === null) localStorage.removeItem(THEME_STORAGE_KEY);
      else localStorage.setItem(THEME_STORAGE_KEY, previousTheme);
      document.documentElement.classList.remove('dark');
    };
  };
}

/** At 320px the header lies inside the viewport, every control inside it. */
async function headerFitsAt320(canvasElement: HTMLElement) {
  const heading = await within(canvasElement).findByRole('heading', {
    name: 'Edit: /guides/writing-guidelines',
    level: 1,
  });
  const header = heading.closest('header');
  if (!header) throw new Error('The title is not in the header.');
  await waitFor(() => expect(document.documentElement.clientWidth).toBe(320));
  await expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
  const right = header.getBoundingClientRect().right;
  await expect(right).toBeLessThanOrEqual(320);
  // A clipping ancestor would hide a control past the edge from the width checks above.
  const sticking = [...header.querySelectorAll('button, a, h1, [role="combobox"], [role="list"]')]
    .filter((el) => el.getBoundingClientRect().right > right)
    .map((el) => el.textContent || el.getAttribute('aria-label'));
  await expect(sticking).toEqual([]);
}

const meta = {
  title: 'Editor/MdxPageEditor',
  component: MdxPageRoute,
  parameters: { layout: 'fullscreen' },
  beforeEach: installPage('light'),
} satisfies Meta<typeof MdxPageRoute>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * In the dark theme the formatting toolbar takes the app's panel and text roles, not the editor library's own grey: it
 * sits on the page's surface, and its icons stay readable on it.
 */
export const ToolbarFollowsDarkTheme: Story = {
  beforeEach: installPage('dark'),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // MDXEditor draws each format toggle as a one-item toggle group, whose item is a radio.
    const bold = await canvas.findByRole('radio', { name: 'Bold' }, { timeout: 10_000 });
    const toolbar = bold.closest<HTMLElement>('.mdxeditor-toolbar-wrap');
    const page = canvasElement.querySelector<HTMLElement>('.bg-page');
    if (!toolbar || !page) throw new Error('The editor has no toolbar or page surface.');
    const panel = document.createElement('div');
    panel.className = 'bg-panel text-foreground';
    page.append(panel);
    const roles = getComputedStyle(panel);
    const toolbarStyle = getComputedStyle(toolbar);
    await expect(toolbarStyle.backgroundColor).toBe(roles.backgroundColor);
    await expect(toolbarStyle.color).toBe(roles.color);
    panel.remove();
    await expect(contrast(toolbarStyle.backgroundColor, getComputedStyle(page).backgroundColor)).toBeLessThan(1.5);
    const icon = bold.querySelector('svg') ?? bold;
    await expect(contrast(getComputedStyle(icon).color, toolbarStyle.backgroundColor)).toBeGreaterThanOrEqual(3);
  },
};

/** Whether the browser asks before the page is reloaded or closed. */
const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

/**
 * Ctrl+S saves what is typed in a field while the caret stays in it: the file name above a code block, a component's
 * field in the side panel, then a link's address not confirmed yet. Until then the page is unsaved; Saved goes with the next key typed in the field.
 */
export const ShortcutSavesTheFieldWithTheCaret: Story = {
  beforeEach: () => {
    const mdx = '```ts\nconst a = 1;\n```\n\n<Callout title="Note" />\n\nText';
    const restoreCallout = withCallout();
    served = { ...PAGE, localized: { ...PAGE.localized, content: { mdx } } };
    const restore = installPage('light')();
    return () => {
      restore();
      restoreCallout();
    };
  },
  play: async ({ canvasElement }) => {
    // The browser runner that sends real keys is not in the static catalog build.
    const { userEvent: real } = await import('vitest/browser');
    const canvas = within(canvasElement);
    const filename = await canvas.findByRole('textbox', { name: 'Code block filename' }, { timeout: 10_000 });
    const status = canvas.getByRole('status', { name: 'Save status' });
    await userEvent.click(filename);
    await expect(asks()).toBe(false);
    await real.keyboard('app.ts');
    await waitFor(() => expect(asks()).toBe(true));
    await real.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(saves).toHaveLength(1));
    await expect(saves[0]).toContain('```ts title="app.ts"\nconst a = 1;\n```');
    await waitFor(() => expect(status).toHaveTextContent('Saved'));
    await expect(asks()).toBe(false);
    await expect(filename).toHaveFocus();
    await real.keyboard('x');
    await waitFor(() => expect(status.textContent).toBe(''));
    await expect(filename).toHaveValue('app.tsx');
    await real.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('title="app.tsx"'));

    const code = canvasElement.querySelector('.cm-line');
    if (!code) throw new Error('the code block has no text');
    await userEvent.click(code);
    await real.keyboard('{End} // typed{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('const a = 1; // typed\n'));

    await userEvent.click(canvas.getByText('Callout'));
    const title = await canvas.findByRole<HTMLInputElement>('textbox', { name: 'title' });
    await userEvent.click(title);
    title.setSelectionRange(title.value.length, title.value.length);
    await real.keyboard('s{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('<Callout title="Notes" />'));
    await waitFor(() => expect(status).toHaveTextContent('Saved'));
    await expect(title).toHaveFocus();
    await real.keyboard('!');
    await expect(title).toHaveValue('Notes!');
    await waitFor(() => expect(asks()).toBe(true));

    await userEvent.click(canvas.getByText('Text'));
    await real.keyboard('{End}{Control>}k{/Control}');
    const address = await waitFor(() => {
      const field = canvasElement.ownerDocument.querySelector<HTMLInputElement>('form input[name="url"]');
      if (!field) throw new Error('the link dialog is not open');
      return field;
    });
    await waitFor(() => expect(address).toHaveFocus());
    await real.keyboard('https://example.com/');
    await waitFor(() => expect(asks()).toBe(true));
    await real.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('Text[https://example.com/](https://example.com/)'));
    await expect(asks()).toBe(false);
  },
};

/**
 * Ctrl+S with the caret in a component's field, typed in place in the site's own rendering and then in the side panel:
 * the caret stays there for the next key, though it was in the page's text before.
 */
export const ShortcutKeepsTheCaretInAComponentField: Story = {
  beforeEach: () => {
    served = {
      ...PAGE,
      localized: { ...PAGE.localized, content: { mdx: '<Callout title="Note" />\n\nText' } },
    };
    setMdxComponents([
      { name: 'Callout', kind: 'flow', import: { from: 'site' }, props: [{ name: 'title', type: 'string' }] },
    ]);
    const realFetch = window.fetch;
    const render = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof input !== 'string' || !input.endsWith('/api/render') || typeof init?.body !== 'string')
        return realFetch(input, init);
      return new Response(`<p>${JSON.parse(init.body).tree.props.title ?? ''}</p>`);
    };
    // Bun's `typeof fetch` carries `preconnect`; the render never calls it.
    window.fetch = Object.assign(render, { preconnect: realFetch.preconnect });
    const restore = installPage('light')();
    return () => {
      restore();
      window.fetch = realFetch;
      setSelectedBlock(null);
      setMdxComponents([]);
    };
  },
  play: async ({ canvasElement }) => {
    // The browser runner that sends real keys is not in the static catalog build.
    const { userEvent: real } = await import('vitest/browser');
    const canvas = within(canvasElement);
    await real.click(await canvas.findByText('Text', {}, { timeout: 10_000 }));
    await real.keyboard('{End}.');
    const inPlace = await waitFor(() => {
      const field = canvasElement.querySelector<HTMLElement>('[data-conloca-prop="title"]');
      if (!field) throw new Error('the title is not there to type in');
      return field;
    });
    await real.click(inPlace);
    await real.keyboard('{End}s {Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('<Callout title="Notes" />'));
    await expect(inPlace).toHaveFocus();
    await real.keyboard('in short{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('<Callout title="Notes in short" />'));

    await real.click(canvas.getByText('Text.'));
    await real.keyboard('{End}.');
    await real.click(await canvas.findByText('Notes in short'));
    const panel = await canvas.findByRole<HTMLInputElement>('textbox', { name: 'title' });
    await real.click(panel);
    panel.setSelectionRange('Notes'.length, 'Notes'.length);
    await real.keyboard('!{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('<Callout title="Notes! in short" />'));
    await expect(panel).toHaveFocus();
    await real.keyboard('?{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('<Callout title="Notes!? in short" />'));

    // Straight from the text into the panel, which still shows the component.
    await real.click(canvas.getByText('Text..'));
    await real.keyboard('{End}.');
    await real.click(panel);
    await real.keyboard('{End}y{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('in shorty" />'));
    await expect(panel).toHaveFocus();
    await real.keyboard('z{Control>}s{/Control}');
    await waitFor(() => expect(saves.at(-1)).toContain('in shortyz" />'));
    await expect(saves.at(-1)?.trim().endsWith('Text...')).toBe(true);
  },
};

const pageSettingsWithTags = () => {
  setPageSchemas({ '/': definePageSchema({ schema: articleFields }) });
  const restore = installPage('light', true)();
  return () => {
    restore();
    setPageSchemas({});
  };
};

/** A tag half typed in Page settings stays in its field while a teammate types on the page behind, and becomes one tag. */
export const LiveTagStaysHalfTypedWhileATeammateTypes: Story = {
  beforeEach: pageSettingsWithTags,
  play: async ({ canvasElement }) => {
    // The browser runner that sends real keys is not in the static catalog build.
    const { userEvent: real } = await import('vitest/browser');
    const body = await pageBody(canvasElement);
    await real.click(within(body).getByText('Keep sentences short.'));
    await real.click(within(canvasElement).getByRole('button', { name: 'Page settings' }));
    const tags = await screen.findByLabelText<HTMLInputElement>(/^Tags/);
    // The dialog takes the focus as it opens.
    await waitFor(() => expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true));
    await real.click(tags);
    const shown = () => ({
      field: tags.value,
      tags: screen.queryAllByRole('button', { name: /^Remove / }).map((button) => button.ariaLabel),
      hasFocus: document.activeElement === tags,
    });
    const docKey = [3, 2, 1].map((n) => `mdx:web:${PAGE.id}:en#${n}`).find((key) => live?.channel.live(key)) ?? '';
    let typed = '';
    const typeBetweenTheirKeys = async (key: string) => {
      typed += key;
      await real.keyboard(key);
      live?.parentEdit(docKey, (doc) => doc.getText('body').insert(2, 'x'));
      await waitFor(() => expect(body).toHaveTextContent(`${'x'.repeat(typed.length)}Writing guidelines`));
      await expect(shown()).toEqual({ field: typed, tags: [], hasFocus: true });
    };
    await typeBetweenTheirKeys('n');
    await typeBetweenTheirKeys('e');
    await typeBetweenTheirKeys('w');
    await typeBetweenTheirKeys('s');
    await real.keyboard('{Enter}');
    await expect(shown()).toEqual({ field: '', tags: ['Remove news'], hasFocus: true });
  },
};

/** A teammate's change keeps the caret in its list item, and brings focus back from a toolbar button to the text. */
export const LiveCaretStaysWhileATeammateTypes: Story = {
  beforeEach: installPage('light', true),
  play: async ({ canvasElement }) => {
    const { userEvent: real } = await import('vitest/browser');
    const body = await pageBody(canvasElement);
    const docKey = [3, 2, 1].map((n) => `mdx:web:${PAGE.id}:en#${n}`).find((key) => live?.channel.live(key)) ?? '';
    const markdown = () => live?.parent(docKey).getText('body').toJSON();
    const teammate = (before: string, words: string) =>
      live?.parentEdit(docKey, (doc) => {
        const text = doc.getText('body');
        text.insert(text.toJSON().indexOf(before), words);
      });
    teammate('Keep', '- Intro\n- ');
    await waitFor(() => expect(body.querySelectorAll('li')).toHaveLength(2));
    await real.click(within(body).getByText('Keep sentences short.'));
    await real.keyboard('{Home}{ArrowRight>4/}');
    teammate('Intro', 'New ');
    await waitFor(() => expect(body).toHaveTextContent('New Intro'));
    await real.keyboard('X');
    await waitFor(() => expect(markdown()).toContain('- New Intro\n- KeepX sentences short.'));
    within(canvasElement).getByRole('button', { name: 'Page settings' }).focus();
    await expect(body).not.toHaveFocus();
    teammate(' short', ' very');
    await waitFor(() => expect(body).toHaveTextContent('very short'));
    await waitFor(() => expect(body).toHaveFocus());
    await real.keyboard('Y');
    await waitFor(() => expect(markdown()).toContain('- New Intro\n- KeepXY sentences very short.'));
  },
};

/** Mount the page's editor without autofocus: selecting the first heading replaces the placeholder. */
const blockTypeReadable = (theme: 'light' | 'dark'): Story => ({
  beforeEach: installPage(theme),
  render: function Render() {
    const [client] = useState(() => new QueryClient());
    return (
      <QueryClientProvider client={client}>
        <CMSMDXEditor
          value="# Writing guidelines"
          onChange={() => {}}
          className={theme === 'dark' ? 'dark-theme' : undefined}
        />
      </QueryClientProvider>
    );
  },
  play: async ({ canvasElement }) => {
    const label = await within(canvasElement).findByText('Block type', {
      selector: '.mdxeditor-toolbar-wrap [data-placeholder] > span',
    });
    const toolbar = label.closest<HTMLElement>('.mdxeditor-toolbar-wrap');
    if (!toolbar) throw new Error('The placeholder is not in the toolbar.');
    await expect(label).toBeVisible();
    const ratio = contrast(getComputedStyle(label).color, getComputedStyle(toolbar).backgroundColor);
    await expect(ratio).toBeGreaterThanOrEqual(4.5);
  },
});

/** In the light theme the block-type placeholder is readable text, not the library's border grey. */
export const BlockTypePlaceholderReadable = blockTypeReadable('light');

/** The same in the dark theme. */
export const BlockTypePlaceholderReadableDark = blockTypeReadable('dark');

async function compactEditorChrome(canvasElement: HTMLElement, maxHeight: number, expectedRows = 2) {
  const canvas = within(canvasElement);
  const editorViewport = (await pageBody(canvasElement)).closest<HTMLElement>('.mdxeditor-diff-source-wrapper');
  const header = canvas.getByRole('heading', { name: 'Edit: /guides/writing-guidelines', level: 1 }).closest('header');
  const toolbar = canvas.getByRole('toolbar', { hidden: true });
  if (!header || !editorViewport) throw new Error('The editor has no chrome boundary.');
  await document.fonts.ready;
  const editorTop = editorViewport.getBoundingClientRect().top;
  const chromeRows = [...canvasElement.querySelectorAll<HTMLElement>('header')].filter((row) => {
    const box = row.getBoundingClientRect();
    return row.checkVisibility() && box.height > 0 && box.bottom <= editorTop + 0.5;
  });
  await expect(chromeRows).toHaveLength(expectedRows);
  await expect(editorTop).toBeLessThanOrEqual(maxHeight);
  await expect(toolbar).not.toBeVisible();
  // One press on the row shows the toolbar.
  const formattingToggle = canvas.getByRole('button', { name: 'Show formatting tools' });
  await userEvent.click(formattingToggle);
  await expect(canvas.getByRole('toolbar')).toBe(toolbar);
  const controls = [...toolbar.querySelectorAll<HTMLElement>('button, [role="radio"], [role="combobox"]')].filter(
    (control) => control.checkVisibility() && !control.matches(':disabled, [aria-disabled="true"]'),
  );
  await expect(controls.length).toBeGreaterThan(10);
  await waitFor(() => expect(controls[0]).toHaveFocus());
  for (const control of controls) {
    control.focus();
    // oxlint-disable-next-line no-await-in-loop -- focus scrolling is stateful; each control must settle before the next.
    await waitFor(async () => {
      const focused = control.getBoundingClientRect();
      const visible = toolbar.getBoundingClientRect();
      await expect(focused.left).toBeGreaterThanOrEqual(Math.max(0, visible.left));
      await expect(focused.right).toBeLessThanOrEqual(Math.min(window.innerWidth, visible.right));
    });
  }
  const body = editorViewport.querySelector<HTMLElement>('[contenteditable="true"]');
  if (!body) throw new Error('The editor has no text.');
  await expectToolbarReachable(toolbar, body);
  // Escape from inside the toolbar closes it and gives focus back to its toggle.
  await userEvent.keyboard('{Escape}');
  await expect(toolbar).not.toBeVisible();
  await waitFor(() => expect(formattingToggle).toHaveFocus());
  await userEvent.click(formattingToggle);
  await expect(toolbar).toBeVisible();
  const hideFormatting = canvas.getByRole('button', { name: 'Hide formatting tools' });
  const hideFormattingBox = hideFormatting.getBoundingClientRect();
  const hit = document.elementFromPoint(
    hideFormattingBox.left + hideFormattingBox.width / 2,
    hideFormattingBox.top + hideFormattingBox.height / 2,
  );
  await expect(hit === hideFormatting || hideFormatting.contains(hit)).toBe(true);
  await userEvent.click(hideFormatting);
  await expect(toolbar).not.toBeVisible();
  await waitFor(() => expect(formattingToggle).toHaveFocus());
  await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
}

function compactChrome(view: SmallViewport, text: 100 | 200): Story {
  return {
    ...smallViewport(view),
    beforeEach: () => (text === 200 ? largeText() : undefined),
    render: () => <MdxPageRoute framed />,
    play: async ({ canvasElement }) => {
      await compactEditorChrome(canvasElement, text === 200 ? 208 : 104);
      if (view === 'zoom320') {
        const canvas = within(canvasElement);
        const menu = canvas.getByRole('button', { name: 'Open navigation' });
        const menuBox = menu.getBoundingClientRect();
        await expect(menuBox.width).toBeGreaterThanOrEqual(24);
        await expect(menuBox.height).toBeGreaterThanOrEqual(24);
        await expect(canvas.getByRole('img', { name: 'Conloca' })).toBeInTheDocument();
      }
    },
  };
}

/** At 320px the host row and one editor row leave the document immediately below them. */
export const CompactChromeAt320 = compactChrome('phone320', 100);
export const CompactChromeAt320DoubleText = compactChrome('phone320', 200);
/** The audit's 390px state has the same two-row total chrome at either text size. */
export const CompactChromeAt390 = compactChrome('phone390', 100);
export const CompactChromeAt390DoubleText = compactChrome('phone390', 200);
/** A 200% browser zoom keeps formatting in the header-triggered overlay. */
export const CompactChromeAt320Zoomed = compactChrome('zoom320', 100);
export const CompactChromeAt390Zoomed = compactChrome('zoom390', 100);

/** A desktop shell can still leave a narrow editor beside its real 15rem sidebar. */
export const CompactChromeInConstrainedShell: Story = {
  parameters: {
    viewport: {
      options: {
        shell800: { name: '800px shell', styles: { width: '800px', height: '700px' } },
      },
    },
  },
  globals: { viewport: { value: 'shell800', isRotated: false } },
  render: () => <MdxPageRoute framed />,
  play: async ({ canvasElement }) => {
    await compactEditorChrome(canvasElement, 56, 1);
  },
};

/** At phone width (320px) the header wraps its controls instead of widening the page. */
export const HeaderFitsAt320: Story = {
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  play: async ({ canvasElement }) => {
    await headerFitsAt320(canvasElement);
  },
};

/** Co-edited live, with two other people on the page, the header still fits at 320px. */
export const LiveHeaderFitsAt320: Story = {
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  beforeEach: installPage('light', true),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: 'Edit: /guides/writing-guidelines', level: 1 });
    const docKey = [3, 2, 1].map((n) => `mdx:web:${PAGE.id}:en#${n}`).find((key) => live?.channel.live(key));
    if (!live || !docKey) throw new Error('The page has no live doc open.');
    live.channel.receive('presence.peers', {
      docKey,
      peers: [
        { clientId: 2, user: { id: 'u1', name: 'Ann Lee' }, selection: { blockId: null } },
        { clientId: 3, user: { id: 'u2', name: 'Ben Ode' }, selection: { blockId: null } },
      ],
    });
    // A phone's header folds the people behind More actions.
    await userEvent.click(canvas.getByRole('button', { name: 'More actions' }));
    await canvas.findByRole('list', { name: 'People on this page' });
    await headerFitsAt320(canvasElement);
  },
};

/** With the draft actions a phone's header has one ⋯: More actions holds Discard changes and Recent versions. */
export const OneMoreMenuWithDraftActions: Story = {
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  beforeEach: installPage('light', true),
  play: async ({ canvasElement }) => {
    const heading = await within(canvasElement).findByRole('heading', {
      name: 'Edit: /guides/writing-guidelines',
      level: 1,
    });
    const header = heading.closest('header');
    if (!header) throw new Error('The title is not in the header.');
    const canvas = within(header);
    const dots = () =>
      canvas.queryAllByRole('button', { name: /^(More actions|Page draft)$/ }).filter((b) => b.checkVisibility());
    await expect(dots()).toHaveLength(1);
    await userEvent.click(canvas.getByRole('button', { name: 'More actions' }));
    await expect(dots()).toHaveLength(1);
    await expect(canvas.getByRole('button', { name: 'Discard changes' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Recent versions' })).toBeVisible();
    await headerFitsAt320(canvasElement);
  },
};

/** A phone and a desktop, as Storybook viewports both runners honour. */
const VIEWPORTS = {
  viewport: {
    options: {
      phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      phone320Keyboard: { name: 'Phone 320, keyboard open', styles: { width: '320px', height: '341px' } },
      phone390Keyboard: { name: 'Phone 390, keyboard open', styles: { width: '390px', height: '506px' } },
      desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' } },
    },
  },
};
const viewport = (value: keyof typeof VIEWPORTS.viewport.options) => ({
  parameters: VIEWPORTS,
  globals: { viewport: { value, isRotated: false } },
});

/** The page's body text, once the editor shows it: the contenteditable the author types in. */
async function pageBody(canvasElement: HTMLElement) {
  const text = await within(canvasElement).findByText('Keep sentences short.', {}, { timeout: 10_000 });
  const body = text.closest<HTMLElement>('[contenteditable="true"]');
  if (!body) throw new Error('The body text is not in the editor.');
  return body;
}

/** Serves the page with a Callout under its text, a component whose props the side panel edits. */
function withCallout() {
  served = {
    ...PAGE,
    localized: {
      ...PAGE.localized,
      content: {
        mdx: '# Writing guidelines\n\nKeep sentences short.\n\n<Callout title="Note">\n\nCallout body\n\n</Callout>\n',
      },
    },
  };
  setMdxComponents([{ name: 'Callout', kind: 'flow', hasChildren: true, props: [{ name: 'title', type: 'string' }] }]);
  return () => {
    served = PAGE;
    setSelectedBlock(null);
    setMdxComponents([]);
  };
}

/** At 390px the body is at least 300px wide and the empty props hint is not shown. */
async function bodyKeepsItsWidth(canvasElement: HTMLElement) {
  await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
  const body = await pageBody(canvasElement);
  await expect(body.getBoundingClientRect().width).toBeGreaterThanOrEqual(300);
  await expect(within(canvasElement).getByText('Select a component to edit its props.')).not.toBeVisible();
}

/** On a phone the body takes the screen's width, and the empty props hint, which would take most of it, is not shown. */
export const BodyKeepsItsWidthOnAPhone: Story = {
  ...viewport('phone390'),
  play: async ({ canvasElement }) => {
    await bodyKeepsItsWidth(canvasElement);
  },
};

/** The same while the page is co-edited live, the editor row a live page mounts. */
export const LiveBodyKeepsItsWidthOnAPhone: Story = {
  ...viewport('phone390'),
  beforeEach: installPage('light', true),
  play: async ({ canvasElement }) => {
    await bodyKeepsItsWidth(canvasElement);
  },
};

/** A block another editor left selected (the selection is shared across editors) is not this page's: the hint shows. */
const staleSelectionIsCleared = (withLive: boolean): Story => ({
  beforeEach: () => {
    const cleanup = installPage('light', withLive)();
    setSelectedBlock({
      key: 'another-editor',
      name: 'Callout',
      descriptor: { name: 'Callout', kind: 'flow', hasChildren: true, props: [] },
      attrs: {},
      onPropChange: () => {},
      onRemove: () => {},
    });
    return cleanup;
  },
  play: async ({ canvasElement }) => {
    await pageBody(canvasElement);
    await expect(await within(canvasElement).findByText('Select a component to edit its props.')).toBeVisible();
  },
});
export const StaleSelectionIsCleared: Story = staleSelectionIsCleared(false);
export const LiveStaleSelectionIsCleared: Story = staleSelectionIsCleared(true);

/** On a phone a selected component's props sit under the body, which keeps its width, not beside it. */
export const SelectedBlockPropsSitBelowOnAPhone: Story = {
  ...viewport('phone390'),
  beforeEach: withCallout,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
    const body = await pageBody(canvasElement);
    const label = await waitFor(() => {
      const found = [...canvasElement.querySelectorAll<HTMLElement>('.conloca-generic-block__fallback-label')].find(
        (element) => element.textContent === 'Callout',
      );
      if (!found) throw new Error('The Callout has no label.');
      return found;
    });
    await userEvent.click(label);
    const title = await within(canvasElement).findByRole('heading', { name: 'Callout', level: 3 });
    const panel = title.closest('aside');
    const editor = body.closest('.conloca-mdx-editor-surround');
    if (!panel || !editor) throw new Error('The props panel or the editor is missing.');
    await expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(editor.getBoundingClientRect().bottom);
    await expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(844);
    await expect(body.getBoundingClientRect().width).toBeGreaterThanOrEqual(300);
  },
};

/**
 * With the keyboard open the header steps aside: the editable area takes at least half the room left (35 % with text at
 * 200 %), and the block holding the caret stays in it.
 */
function keyboardHidesTheHeader(width: 320 | 390, text: 100 | 200): Story {
  return {
    ...viewport(width === 320 ? 'phone320Keyboard' : 'phone390Keyboard'),
    beforeEach: () => {
      const cleanup = installPage('light')();
      // Enough body that the last paragraph, where the caret goes, starts below the room the keyboard leaves.
      const filler = Array.from({ length: 30 }, (_, i) => `Filler paragraph ${i + 1}.`).join('\n\n');
      served = {
        ...PAGE,
        localized: { ...PAGE.localized, content: { mdx: `${PAGE.localized.content.mdx}\n\n${filler}\n\nLast line.` } },
      };
      const resetText = text === 200 ? largeText() : undefined;
      document.documentElement.dataset.keyboard = 'open';
      return () => {
        delete document.documentElement.dataset.keyboard;
        resetText?.();
        served = PAGE;
        cleanup?.();
      };
    },
    play: async ({ canvasElement }) => {
      await waitFor(() => expect(document.documentElement.clientWidth).toBe(width));
      const body = await pageBody(canvasElement);
      const paragraph = within(body).getByText('Keep sentences short.');
      await userEvent.click(paragraph);
      const header = canvasElement.querySelector<HTMLElement>('header.conloca-editor-header');
      await expect(header, 'the header is mounted').not.toBeNull();
      await expect(header?.checkVisibility(), 'the header steps aside').toBe(false);
      const room = window.innerHeight;
      const region = body.closest<HTMLElement>('.mdxeditor-diff-source-wrapper');
      if (!region) throw new Error('The editor scroll region is missing.');
      const regionBox = region.getBoundingClientRect();
      const visible = Math.max(0, Math.min(room, regionBox.bottom) - Math.max(0, regionBox.top));
      await expect(visible, 'the actual editable scroll region').toBeGreaterThanOrEqual(
        room * (text === 200 ? 0.35 : 0.5),
      );
      // The caret in the last paragraph, below the fold, as a tap there would leave it before the keyboard rose.
      const last = within(body).getByText('Last line.');
      const lastText = last.firstChild;
      if (!lastText) throw new Error('The last paragraph has no text.');
      body.focus();
      document.getSelection()?.collapse(lastText, 0);
      await expect(last.getBoundingClientRect().top, 'the caret block starts below the fold').toBeGreaterThan(room);
      // What the page runs on `viewport.keyboard`.
      revealEditedField(document);
      await expect(body).toHaveFocus();
      const block = last.getBoundingClientRect();
      const visibleTop = Math.max(0, region.getBoundingClientRect().top);
      const visibleBottom = Math.min(room, region.getBoundingClientRect().bottom);
      await expect(block.top, 'the caret block is inside the editor').toBeGreaterThanOrEqual(visibleTop - 0.5);
      await expect(block.bottom, 'the caret block is above the keyboard').toBeLessThanOrEqual(visibleBottom + 0.5);
      const hit = document.elementFromPoint(block.left + Math.min(8, block.width / 2), block.top + block.height / 2);
      await expect(
        hit === last || (hit instanceof Element && last.contains(hit)),
        'the caret block is hit-visible',
      ).toBe(true);
    },
  };
}
export const KeyboardHidesTheHeader = keyboardHidesTheHeader(320, 100);
export const KeyboardHidesTheHeaderLargeText = keyboardHidesTheHeader(390, 200);

/** On a desktop the props panel stays a 320px column at the right of the body. */
export const DesktopKeepsTheSidePanel: Story = {
  ...viewport('desktop1280'),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(1280));
    const body = await pageBody(canvasElement);
    const hint = within(canvasElement).getByText('Select a component to edit its props.');
    await expect(hint).toBeVisible();
    const panel = hint.closest('aside');
    if (!panel) throw new Error('The hint is not in the props panel.');
    const box = panel.getBoundingClientRect();
    await expect(box.width).toBe(320);
    await expect(box.right).toBe(1280);
    await expect(box.left).toBeGreaterThanOrEqual(body.getBoundingClientRect().right);
  },
};

/** How the row holding `pane` lays it out beside its siblings. */
function rowDirection(pane: Element) {
  if (!pane.parentElement) throw new Error('The pane is not in a row.');
  return getComputedStyle(pane.parentElement).flexDirection;
}

function expectWithinTwo(actual: number, expected: number) {
  return expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
}

async function expectEditorBodyGeometry(
  canvasElement: HTMLElement,
  skeletonEditor: DOMRect,
  skeletonProperties: DOMRect,
  skeletonDirection: string,
) {
  const editor = canvasElement.querySelector<HTMLElement>('.conloca-mdx-editor-surround');
  const properties = canvasElement.querySelector<HTMLElement>('.conloca-jsx-props-panel');
  if (!editor || !properties) throw new Error('The loaded MDX editor has no editor or properties pane.');
  const editorRect = editor.getBoundingClientRect();
  const propertiesRect = properties.getBoundingClientRect();
  await expectWithinTwo(editorRect.left, skeletonEditor.left);
  await expectWithinTwo(editorRect.right, skeletonEditor.right);
  await expectWithinTwo(editorRect.top, skeletonEditor.top);
  await expectWithinTwo(editorRect.bottom, skeletonEditor.bottom);
  if (skeletonProperties.width === 0) {
    await expectWithinTwo(propertiesRect.width, 0);
  } else {
    await expectWithinTwo(propertiesRect.left, skeletonProperties.left);
    await expectWithinTwo(propertiesRect.right, skeletonProperties.right);
    await expectWithinTwo(propertiesRect.top, skeletonProperties.top);
    await expectWithinTwo(propertiesRect.bottom, skeletonProperties.bottom);
  }
  await expect(rowDirection(editor)).toBe(skeletonDirection);
}

/**
 * While the page is read, the editor shows its own layout with no loading copy, then the page replaces it; the
 * skeleton's header row is as tall as the loaded header, so the body does not move when the page lands.
 */
const loadingShowsTheEditorSkeleton = (size: keyof typeof VIEWPORTS.viewport.options): Story => ({
  ...viewport(size),
  beforeEach: () => {
    pageRead = Promise.withResolvers<void>();
    return () => {
      pageRead?.resolve();
      pageRead = null;
    };
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(size === 'phone390' ? 390 : 1280));
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Loading page')).toHaveAttribute('role', 'status');
    await expect(canvasElement.querySelector('[aria-busy="true"] [data-slot="skeleton"]')).toBeVisible();
    await expect(canvas.queryByText('Loading page…')).not.toBeInTheDocument();
    const skeletonHeader = canvas.getByTestId('editor-skeleton-header').getBoundingClientRect().height;
    const skeletonEditorElement = canvas.getByTestId('editor-skeleton-editor');
    const skeletonPropertiesElement = canvas.getByTestId('editor-skeleton-properties');
    const skeletonEditor = skeletonEditorElement.getBoundingClientRect();
    const skeletonProperties = skeletonPropertiesElement.getBoundingClientRect();
    const skeletonDirection = rowDirection(skeletonEditorElement);
    pageRead?.resolve();
    await expect(await pageBody(canvasElement)).toBeVisible();
    await expect(canvasElement.querySelector('[aria-busy="true"]')).toBeNull();
    await expectWithinTwo(canvasElement.querySelector('header')?.getBoundingClientRect().height ?? 0, skeletonHeader);
    await expectEditorBodyGeometry(canvasElement, skeletonEditor, skeletonProperties, skeletonDirection);
  },
});
export const MatchesTheLoadedHeader: Story = loadingShowsTheEditorSkeleton('phone390');
export const MatchesTheLoadedHeaderOnADesktop: Story = loadingShowsTheEditorSkeleton('desktop1280');

/** On a 768×1024 tablet the empty props hint is not shown, so the body keeps most of the width. */
export const TabletHasNoEmptyAside: Story = {
  parameters: {
    viewport: { options: { tablet768: { name: 'Tablet 768', styles: { width: '768px', height: '1024px' } } } },
  },
  globals: { viewport: { value: 'tablet768', isRotated: false } },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(768));
    const body = await pageBody(canvasElement);
    await expect(within(canvasElement).getByText('Select a component to edit its props.')).not.toBeVisible();
    await expect(body.getBoundingClientRect().width).toBeGreaterThanOrEqual(600);
  },
};

const TABLET_VIEWPORTS = {
  viewport: {
    options: {
      tablet768: { name: 'Tablet 768', styles: { width: '768px', height: '1024px' } },
      tablet1024: { name: 'Tablet 1024', styles: { width: '1024px', height: '768px' } },
    },
  },
};

/** On a 768 tablet a selected component's props sit beside the body in a 16rem column. */
export const TabletSelectedBlockAsideIs16rem: Story = {
  parameters: TABLET_VIEWPORTS,
  globals: { viewport: { value: 'tablet768', isRotated: false } },
  beforeEach: withCallout,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(768));
    await pageBody(canvasElement);
    const label = await waitFor(() => {
      const found = [...canvasElement.querySelectorAll<HTMLElement>('.conloca-generic-block__fallback-label')].find(
        (element) => element.textContent === 'Callout',
      );
      if (!found) throw new Error('The Callout has no label.');
      return found;
    });
    await userEvent.click(label);
    const title = await within(canvasElement).findByRole('heading', { name: 'Callout', level: 3 });
    const panel = title.closest('aside');
    if (!panel) throw new Error('The props panel is missing.');
    await expect(panel.getBoundingClientRect().width).toBe(256);
    await expect(panel.getBoundingClientRect().right).toBe(768);
  },
};

/** At 1024 (the tablet range's upper bound) the empty hint is back in the 20rem column. */
export const At1024TheDesktopAsideIsBack: Story = {
  parameters: TABLET_VIEWPORTS,
  globals: { viewport: { value: 'tablet1024', isRotated: false } },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(1024));
    await pageBody(canvasElement);
    const hint = within(canvasElement).getByText('Select a component to edit its props.');
    await expect(hint).toBeVisible();
    await expect(hint.closest('aside')?.getBoundingClientRect().width).toBe(320);
  },
};

/** The dev server names the site's `main` as the element around the page's content. */
const MAIN_ROOT: HostWrappersAnswer = { content: { tagName: 'main', className: 'site-main' }, codeBlock: null };
let held: HeldHostWrappers = { release() {}, restore() {} };

/** A word typed while the editor learns the element around the page's content lands whole, and the caret stays put. */
function typingAcrossTheContentRootArrival(bound: boolean): Story {
  return {
    beforeEach: () => {
      const uninstall = installPage('light', bound)();
      held = holdHostWrappers(MAIN_ROOT);
      return () => {
        held.restore();
        uninstall();
      };
    },
    play: async ({ canvasElement }) => {
      const paragraph = await waitFor(
        () => {
          const found = canvasElement.querySelector<HTMLElement>('[contenteditable="true"] p');
          if (!found) throw new Error('no paragraph');
          return found;
        },
        { timeout: 10_000 },
      );
      await typeAcrossTheWrapperArrival(held, MAIN_ROOT, paragraph, [' Al', 'wa', 'ys.']);
      await waitFor(() =>
        expect(canvasElement.querySelector('[contenteditable="true"] p')?.textContent).toBe(
          'Keep sentences short. Always.',
        ),
      );
    },
  };
}

export const TypingAcrossTheContentRootArrival: Story = typingAcrossTheContentRootArrival(false);
export const LiveTypingAcrossTheContentRootArrival: Story = typingAcrossTheContentRootArrival(true);

/** The page's published path on the site: the embedding shell's Preview opens it there itself. */
const PUBLISHED = '/guides/writing-guidelines';

/**
 * In an embedding shell the toolbar carries the page's header: the editor reports its name, address, language, people
 * and preview, and draws no "Edit: …" row of its own. The formatting row is always shown, on a phone too.
 */
export const EmbeddedMdxReportsItsHeader: Story = {
  ...viewport('phone390'),
  beforeEach: installPage('light', true, true),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
    await pageBody(canvasElement);
    await waitFor(() =>
      expect(openEditorChrome()).toEqual({
        page: {
          title: 'Writing guidelines',
          path: '/guides/writing-guidelines',
          back: 'Back to pages',
          settings: true,
        },
        save: null,
        preview: { pending: false, path: PUBLISHED },
        locale: { current: 'en', available: ['en', 'de'] },
        peers: [],
        drafts: true,
      }),
    );
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('heading', { name: 'Edit: /guides/writing-guidelines' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'More actions' })).toBeNull();
    await expect(canvasElement.querySelector('.mdxeditor-toolbar-wrap')).toBeVisible();
    // The toolbar's Page settings opens the page's settings, as the header's button did.
    requestEditorChrome({ action: 'pageSettings' });
    await expect(await screen.findByRole('dialog', { name: 'Page Metadata' })).toBeVisible();
  },
};

/** A page with no published address yet: the toolbar's Preview says why it is off. */
export const EmbeddedMdxWithoutAddressSaysWhy: Story = {
  beforeEach: () => {
    const cleanup = installPage('light', false, true)();
    served = { ...PAGE, localized: { ...PAGE.localized, pathname: undefined } };
    return () => {
      served = PAGE;
      cleanup?.();
    };
  },
  play: async ({ canvasElement }) => {
    await pageBody(canvasElement);
    await waitFor(() =>
      expect(openEditorChrome().preview).toEqual({ pending: false, path: '', disabledReason: MDX_PREVIEW_NO_ADDRESS }),
    );
  },
};

/**
 * A live page's body comes from the shared doc, which can open before the page's stored data is read once its versions
 * are known: until then the toolbar keeps its places, rather than name the page by its id or say it has no address.
 */
export const EmbeddedLiveMdxWaitsForThePageRead: Story = {
  render: () => <MdxPageRoute readHint={PAGE_VERSIONS} />,
  beforeEach: () => {
    const cleanup = installPage('light', true, true)();
    pageRead = Promise.withResolvers<void>();
    return () => {
      pageRead?.resolve();
      pageRead = null;
      cleanup?.();
    };
  },
  play: async ({ canvasElement }) => {
    await pageBody(canvasElement);
    await expect(openEditorChrome().page).toBeNull();
    await expect(openEditorChrome().noPage).toBeUndefined();
    pageRead?.resolve();
    await waitFor(() =>
      expect(openEditorChrome().page).toEqual({
        title: 'Writing guidelines',
        path: '/guides/writing-guidelines',
        back: 'Back to pages',
        settings: true,
      }),
    );
    await expect(openEditorChrome().preview).toEqual({ pending: false, path: PUBLISHED });
  },
};

/**
 * A translation edited live before any version of it is stored has no name or address of its own: the toolbar names the
 * page as its other locales do, never by its id (nor gives the id as its address), and its Preview says there is no
 * address yet.
 */
export const EmbeddedLiveMdxNamesAnUnstoredTranslation: Story = {
  beforeEach: installPage('light', true, true),
  render: () => <MdxPageRoute locale="de" />,
  play: async ({ canvasElement }) => {
    await pageBody(canvasElement);
    await waitFor(() => expect(openEditorChrome().locale?.current).toBe('de'));
    await expect(openEditorChrome().page?.title).toBe('Writing guidelines');
    await expect(openEditorChrome().page?.path).toBe('');
    await expect(openEditorChrome().preview).toEqual({
      pending: false,
      path: '',
      disabledReason: MDX_PREVIEW_NO_ADDRESS,
    });
    // Recent versions names it as the toolbar does.
    requestEditorChrome({ action: 'versions' });
    await expect(await screen.findByRole('dialog', { name: 'Recent versions of Writing guidelines' })).toBeVisible();
  },
};

/** The site paths the page asked its embedding shell to open. */
let opened: { path: string }[] = [];

/**
 * A published path with characters a site path carries encoded (`ü`, `+`) reaches the shell percent-encoded, as a
 * browser would send it, so the shell takes it as an address; the name's tooltip keeps it readable. The shell opens it
 * itself, in the toolbar's click: the page's own Preview opens nothing.
 */
export const EmbeddedMdxReportsAnEncodedPath: Story = {
  beforeEach: () => {
    const cleanup = installPage('light', false, true)();
    served = { ...PAGE, localized: { ...PAGE.localized, pathname: '/über/c++' } };
    opened = [];
    configureUI({
      ...getUIConfig(),
      openSiteUrl: async (input) => {
        opened.push(input);
      },
    });
    return () => {
      served = PAGE;
      cleanup?.();
    };
  },
  play: async ({ canvasElement }) => {
    await pageBody(canvasElement);
    await waitFor(() => expect(openEditorChrome().preview).toEqual({ pending: false, path: '/%C3%BCber/c%2B%2B' }));
    await expect(isFramePath('/%C3%BCber/c%2B%2B')).toBe(true);
    await expect(openEditorChrome().page?.path).toBe('/über/c++');
    requestEditorChrome({ action: 'preview' });
    await expect(opened).toEqual([]);
  },
};

/** Types into the saved page's body, so it has unsaved changes. */
async function editTheBody(canvasElement: HTMLElement) {
  await userEvent.click(within(await pageBody(canvasElement)).getByText('Keep sentences short.'));
  await userEvent.keyboard('Really');
  await waitFor(() => expect(openEditorChrome().save).toEqual({ state: 'idle', dirty: true }));
}

/** The toolbar's language switch on a page with unsaved changes asks first, as the header's did; Cancel keeps it. */
export const EmbeddedSavedMdxLocaleAsksFirst: Story = {
  beforeEach: installPage('light', false, true),
  play: async ({ canvasElement }) => {
    await editTheBody(canvasElement);
    requestEditorChrome({ action: 'locale', locale: 'de' });
    await expect(await screen.findByRole('heading', { name: 'Save changes to Writing guidelines?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Save changes/ })).toBeNull());
    await expect(openEditorChrome().locale?.current).toBe('en');
    await expect(saves).toEqual([]);
  },
};

/** The toolbar's Save saves the page; the frame has no Save or Cancel of its own. */
export const EmbeddedSavedMdxSaveRequestSaves: Story = {
  beforeEach: installPage('light', false, true),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await editTheBody(canvasElement);
    await expect(canvas.queryByRole('button', { name: 'Save' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Cancel' })).toBeNull();
    requestEditorChrome({ action: 'save' });
    await waitFor(() => expect(saves).toHaveLength(1));
    await expect(saves[0]).toContain('Really');
    await waitFor(() => expect(openEditorChrome().save?.dirty).toBe(false));
  },
};
