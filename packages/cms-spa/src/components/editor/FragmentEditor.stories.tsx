import {
  ContentAPIClient,
  getContentAPIClient,
  type LocalizedEntry,
  setContentAPIClient,
} from '@conloca/content-api-client';
import { BaseMDXEditor } from '@conloca/mdx';
import { defineFragmentComponents } from '@conloca/mdx/render';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { $getRoot, $getSelection, $isRangeSelection, getNearestEditorFromDOMNode, type LexicalNode } from 'lexical';
import { type ReactNode, useEffect, useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, screen, spyOn, userEvent, waitFor, within } from 'storybook/test';
import { clickWhenInteractive } from '../../../.storybook/popup.js';
import { expectToolbarReachable, largeText, type SmallViewport, smallViewport } from '../../../.storybook/reachable.js';
import { openEditorChrome, requestEditorChrome } from '../../editor-chrome.js';
import '../../main.css';
import { createFakeDocChannel, type FakeDocChannel } from '../../../test/fake-doc-channel.js';
import { CmsSpaApp } from '../../CmsSpaApp.js';
import type { DraftToolsHost } from '../../draft-tools.js';
import { EDITOR_DIRTY_CHANGED_EVENT, flushOpenEditor, isOpenEditorDirty } from '../../editor-flush.js';
import { revealEditedField } from '../../frame/editor-frame.js';
import { ThemeProvider } from '../../hooks/useTheme.js';
import { setMdxComponents } from '../../mdx-components.js';
import { setSiteRender } from '../../site-render.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { CMSLayout } from '../CMSLayout.js';
import type { CMSMDXEditorProps } from './CMSMDXEditor.js';
import { FragmentEditor } from './FragmentEditor.js';

/**
 * The fragment editor as its route mounts it: loading and saving a fragment through the content API, with a plain
 * textarea standing in for the MDX surface (the stories are about the header and exit actions, not about typing).
 *
 * Save persists changes without navigating; Back requests navigation through the real unsaved-changes dialog.
 */

type UpdateInput = Parameters<ContentAPIClient['updateLocalized']>[0];

const FRAGMENT: LocalizedEntry = {
  id: 'shared-footer',
  type: 'mdx',
  kind: 'fragment',
  site: 'default',
  collection: 'fragments',
  localized: {
    name: 'shared-footer',
    locale: 'en',
    etag: 'v1',
    created: '2026-10-28T00:00:00.000Z',
    modified: '2026-10-28T00:00:00.000Z',
    meta: { title: 'Shared footer' },
    content: { mdx: '# Shared footer' },
  },
};

/** The MDX a save carries; the stories only ever save MDX. */
function savedMdx({ data }: UpdateInput): string {
  const { content } = data;
  if (content && typeof content === 'object' && 'mdx' in content && typeof content.mdx === 'string') {
    return content.mdx;
  }
  throw new Error('The save carried no MDX.');
}

/** The stored fragment; every save that reaches it is recorded. */
class FragmentContentAPI extends ContentAPIClient {
  entries = new Map<string, LocalizedEntry>([[`${FRAGMENT.id}/en`, FRAGMENT]]);
  saves: string[] = [];
  requests: UpdateInput[] = [];

  override async getContent(id: string) {
    const entries = [...this.entries.values()].filter((entry) => entry.id === id);
    const first = entries[0];
    if (!first) return null;
    return {
      id: first.id,
      type: first.type,
      kind: first.kind,
      site: first.site,
      collection: first.collection,
      locales: Object.fromEntries(entries.map((entry) => [entry.localized.locale, entry.localized])),
    };
  }

  override async getLocalized(id: string, locale: string) {
    return this.entries.get(`${id}/${locale}`) ?? null;
  }

  recordSave(input: UpdateInput) {
    this.requests.push(structuredClone(input));
    this.saves.push(savedMdx(input));
  }

  override async getFragments() {
    return { items: [], total: 0 };
  }

  override async getSitesConfig() {
    return { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  }

  override async updateLocalized(input: UpdateInput): ReturnType<ContentAPIClient['updateLocalized']> {
    this.recordSave(input);
    return this.completeSave(input);
  }

  protected async completeSave(input: UpdateInput): ReturnType<ContentAPIClient['updateLocalized']> {
    const entry = await this.getLocalized(input.id, input.locale);
    if (!entry) return { success: false, reason: 'not_found' };
    const { localized } = entry;
    if (input.etag !== localized.etag) {
      return { success: false, reason: 'stale_write', currentEtag: localized.etag };
    }
    const etag = `${localized.etag}-saved`;
    this.entries.set(`${input.id}/${input.locale}`, {
      ...entry,
      localized: { ...localized, etag, content: { mdx: savedMdx(input) } },
    });
    return { success: true, etag };
  }
}

/** The site offers a locale for which this fragment has no version yet. */
class MissingLocaleContentAPI extends FragmentContentAPI {
  override async getSitesConfig() {
    return { sites: { default: { locales: ['en', 'de'], defaultLocale: 'en' } }, globalLocales: ['en', 'de'] };
  }
}

/** The backend refuses the write outright. */
class FailingContentAPI extends FragmentContentAPI {
  override async updateLocalized(input: UpdateInput): Promise<never> {
    this.recordSave(input);
    throw new Error('The content service did not answer.');
  }
}

/** Both locales exist, and the backend refuses writes in either one. */
class TranslatedFailingContentAPI extends FailingContentAPI {
  override async getSitesConfig() {
    return { sites: { default: { locales: ['en', 'nl'], defaultLocale: 'en' } }, globalLocales: ['en', 'nl'] };
  }

  override async getContent(id: string) {
    const entry = await super.getContent(id);
    return entry
      ? {
          ...entry,
          locales: { ...entry.locales, nl: { ...FRAGMENT.localized, locale: 'nl', content: { mdx: '# Voettekst' } } },
        }
      : null;
  }

  override async getLocalized(id: string, locale: string) {
    return locale === 'nl' && id === FRAGMENT.id
      ? { ...FRAGMENT, localized: { ...FRAGMENT.localized, locale, content: { mdx: '# Voettekst' } } }
      : super.getLocalized(id, locale);
  }
}

/** A write that stays in flight until the story releases it. */
class DelayedContentAPI extends FragmentContentAPI {
  private releases: (() => void)[] = [];

  get release(): (() => void) | undefined {
    return this.releases[0];
  }

  override async getSitesConfig() {
    return { sites: { default: { locales: ['en', 'nl'], defaultLocale: 'en' } }, globalLocales: ['en', 'nl'] };
  }

  constructor() {
    super();
    this.entries.set('shared-header/en', {
      ...FRAGMENT,
      id: 'shared-header',
      localized: { ...FRAGMENT.localized, etag: 'header-v1', content: { mdx: '# Shared header' } },
    });
    this.entries.set(`${FRAGMENT.id}/nl`, {
      ...FRAGMENT,
      localized: { ...FRAGMENT.localized, locale: 'nl', etag: 'nl-v1', content: { mdx: '# Voettekst' } },
    });
  }

  override async updateLocalized(input: UpdateInput) {
    this.recordSave(input);
    await new Promise<void>((resolve) => {
      this.releases.push(resolve);
    });
    return this.completeSave(input);
  }

  finish() {
    const release = this.releases.shift();
    if (!release) throw new Error('The story has no pending save.');
    release();
  }
}

/** Someone else saved the fragment after it was opened. */
class StaleContentAPI extends FragmentContentAPI {
  override async updateLocalized(input: UpdateInput) {
    this.recordSave(input);
    return {
      success: false,
      reason: 'stale_write' as const,
      currentEtag: 'theirs',
      conflictDetails: { metaChanged: false, contentChanged: true },
    };
  }
}

/** The content API of the story on screen, installed by its `beforeEach`. */
let api = new FragmentContentAPI();

function installStoryApi(next: FragmentContentAPI, ui: { hosted: boolean }) {
  const previousApi = getContentAPIClient();
  const previousUi = getUIConfig();
  api = next;
  setContentAPIClient(api);
  configureUI({ ...previousUi, hosted: ui.hosted, hideEditorSave: false });
  return () => {
    setContentAPIClient(previousApi);
    configureUI(previousUi);
  };
}

function TextareaFragmentSurface({ value, onChange }: CMSMDXEditorProps) {
  return (
    <textarea
      aria-label="Fragment markdown"
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      className="w-full h-64 p-2 bg-panel text-foreground"
    />
  );
}

/** Where the editor's exits lead, so a click on Back shows on screen. */
function FragmentEditorRoute({
  entry,
  keyboard = false,
  production = false,
  withLayout = false,
}: {
  entry: string;
  keyboard?: boolean;
  production?: boolean;
  withLayout?: boolean;
}) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }),
  );
  // The unsaved-changes guard needs a data router.
  const [router] = useState(() => {
    const routes = [
      {
        path: '/fragments/:id',
        element: (
          <FragmentEditor
            {...(production ? {} : { EditorComponent: keyboard ? BaseMDXEditor : TextareaFragmentSurface })}
          />
        ),
      },
      { path: '/pages/:pageId', element: <p data-testid="dest-page">The page editor</p> },
      { path: '/fragments', element: <p data-testid="dest-fragments">The fragments list</p> },
    ];
    return createMemoryRouter(withLayout ? [{ element: <CMSLayout />, children: routes }] : routes, {
      initialEntries: [entry],
    });
  });
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <div style={{ height: withLayout ? '100vh' : '480px' }}>
          <RouterProvider router={router} />
        </div>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

const FROM_PAGE = `/fragments/${FRAGMENT.id}?from=page&pageId=home`;
const FROM_LIST = `/fragments/${FRAGMENT.id}`;

/** A containing host can replace its mounted editor independently of an in-editor navigation request. */
function ReplacingFragmentHost() {
  const [entry, setEntry] = useState(FROM_PAGE);
  return (
    <>
      <button type="button" onClick={() => setEntry('/fragments/shared-header')}>
        Replace host editor
      </button>
      <FragmentEditorRoute key={entry} entry={entry} />
    </>
  );
}

const meta = {
  title: 'Editor/FragmentEditor',
  component: FragmentEditor,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

async function openEditor(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const surface = await canvas.findByRole('textbox', { name: 'Fragment markdown' }, { timeout: 10_000 });
  return { canvas, surface };
}

/**
 * Waits until the locale list has closed. A press opens the list a frame later and a closed list leaves a frame later,
 * so on a slow frame an option query right after the press would find the closing list, which takes no clicks.
 */
async function localeListClosed() {
  await waitFor(() => expect(within(document.body).queryByRole('listbox')).toBeNull());
}

function compactFragmentChrome(view: SmallViewport, text: 100 | 200): Story {
  return {
    ...smallViewport(view),
    beforeEach: () => {
      const resetApi = installStoryApi(new FragmentContentAPI(), { hosted: true });
      const resetText = text === 200 ? largeText() : undefined;
      return () => {
        resetText?.();
        resetApi();
      };
    },
    render: () => <FragmentEditorRoute entry={FROM_LIST} production withLayout />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const editorViewport = (
        await canvas.findByRole('textbox', { name: 'editable markdown' }, { timeout: 10_000 })
      ).closest<HTMLElement>('.mdxeditor-diff-source-wrapper');
      const header = canvas.getByRole('heading', { name: /^Edit:/, level: 1 }).closest('header');
      const toolbar = canvas.getByRole('toolbar', { hidden: true });
      if (!header || !editorViewport) throw new Error('The fragment editor has no chrome boundary.');
      await document.fonts.ready;
      const editorTop = editorViewport.getBoundingClientRect().top;
      const chromeRows = [...canvasElement.querySelectorAll<HTMLElement>('header')].filter((row) => {
        const box = row.getBoundingClientRect();
        return row.checkVisibility() && box.height > 0 && box.bottom <= editorTop + 0.5;
      });
      await expect(chromeRows).toHaveLength(2);
      await expect(editorTop).toBeLessThanOrEqual(text === 200 ? 208 : 104);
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
    },
  };
}

/** The fragment keeps one editor-header row; one press on it shows the formatting tools above the document. */
export const CompactChromeAt320 = compactFragmentChrome('phone320', 100);
export const CompactChromeAt320DoubleText = compactFragmentChrome('phone320', 200);
export const CompactChromeAt390 = compactFragmentChrome('phone390', 100);
export const CompactChromeAt390DoubleText = compactFragmentChrome('phone390', 200);
export const CompactChromeAt320Zoomed = compactFragmentChrome('zoom320', 100);
export const CompactChromeAt390Zoomed = compactFragmentChrome('zoom390', 100);

/** A missing locale has no editor to format, so its header does not advertise formatting controls. */
export const MissingLocaleHidesFormatting: Story = {
  ...smallViewport('phone390'),
  globals: { viewport: { value: 'phone390', isRotated: false } },
  beforeEach: installMissingLocaleLiveFrame(),
  render: () => <FragmentEditorRoute entry={FROM_LIST} production />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const document = within(canvasElement.ownerDocument.body);
    await canvas.findByRole('textbox', { name: 'editable markdown' }, { timeout: 10_000 });
    const moreActions = canvas.getByRole('button', { name: 'More actions' });
    await userEvent.click(moreActions);
    await expect(canvas.getByRole('button', { name: 'Show formatting tools' })).toBeVisible();
    await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
    await userEvent.click(await document.findByRole('option', { name: 'de' }));
    await expect(await canvas.findByText('No de version of this fragment yet.')).toBeVisible();
    if (moreActions.getAttribute('aria-expanded') === 'false') {
      await userEvent.click(moreActions);
    }
    await expect(canvas.queryByRole('button', { name: /show formatting/i })).not.toBeInTheDocument();
  },
};

const FRAGMENT_KEYBOARD_VIEWPORTS = {
  viewport: {
    options: {
      phone320: { name: 'Phone 320, keyboard open', styles: { width: '320px', height: '341px' } },
      phone390: { name: 'Phone 390, keyboard open', styles: { width: '390px', height: '506px' } },
    },
  },
};

/** The fragment's real scroll region keeps the audit's minimum room and its caret block remains hit-visible. */
function fragmentKeepsKeyboardRoom(width: 320 | 390, text: 100 | 200): Story {
  return {
    tags: ['!dev', '!autodocs'],
    parameters: FRAGMENT_KEYBOARD_VIEWPORTS,
    globals: { viewport: { value: width === 320 ? 'phone320' : 'phone390', isRotated: false } },
    beforeEach: () => {
      const next = new FragmentContentAPI();
      const filler = Array.from({ length: 30 }, (_, index) => `Filler paragraph ${index + 1}.`).join('\n\n');
      next.entries.set(`${FRAGMENT.id}/en`, {
        ...FRAGMENT,
        localized: {
          ...FRAGMENT.localized,
          content: { mdx: `${FRAGMENT.localized.content.mdx}\n\n${filler}\n\nLast line.` },
        },
      });
      const cleanup = installStoryApi(next, { hosted: false });
      const resetText = text === 200 ? largeText() : undefined;
      document.documentElement.dataset.keyboard = 'open';
      return () => {
        delete document.documentElement.dataset.keyboard;
        resetText?.();
        cleanup();
      };
    },
    render: () => <FragmentEditorRoute entry={FROM_LIST} keyboard />,
    play: async ({ canvasElement }) => {
      await waitFor(() => expect(document.documentElement.clientWidth).toBe(width));
      const editable = await within(canvasElement).findByRole(
        'textbox',
        { name: 'editable markdown' },
        { timeout: 10_000 },
      );
      const header = canvasElement.querySelector<HTMLElement>('header.conloca-editor-header');
      await expect(header, 'the header is mounted').not.toBeNull();
      await expect(header?.checkVisibility(), 'the header steps aside').toBe(false);
      const region = editable.closest<HTMLElement>('.mdxeditor-diff-source-wrapper');
      if (!region) throw new Error('The fragment scroll region is missing.');
      const room = window.innerHeight;
      const regionBox = region.getBoundingClientRect();
      const visible = Math.max(0, Math.min(room, regionBox.bottom) - Math.max(0, regionBox.top));
      await expect(visible, 'the actual fragment scroll region').toBeGreaterThanOrEqual(
        room * (text === 200 ? 0.35 : 0.5),
      );
      const last = within(editable).getByText('Last line.');
      const lastText = last.firstChild;
      if (!lastText) throw new Error('The last paragraph has no text.');
      editable.focus();
      document.getSelection()?.collapse(lastText, 0);
      revealEditedField(document);
      await expect(editable).toHaveFocus();
      const block = last.getBoundingClientRect();
      const visibleTop = Math.max(0, region.getBoundingClientRect().top);
      const visibleBottom = Math.min(room, region.getBoundingClientRect().bottom);
      await expect(block.top, 'the caret block is inside the fragment editor').toBeGreaterThanOrEqual(visibleTop - 0.5);
      await expect(block.bottom, 'the caret block is above the keyboard').toBeLessThanOrEqual(visibleBottom + 0.5);
      const hit = document.elementFromPoint(block.left + Math.min(8, block.width / 2), block.top + block.height / 2);
      await expect(
        hit === last || (hit instanceof Element && last.contains(hit)),
        'the caret block is hit-visible',
      ).toBe(true);
    },
  };
}

export const KeyboardKeepsFragmentRoom320 = fragmentKeepsKeyboardRoom(320, 100);
export const KeyboardKeepsFragmentRoom390LargeText = fragmentKeepsKeyboardRoom(390, 200);

const status = (canvas: { getByTestId(id: string): HTMLElement }) => canvas.getByTestId('fragment-editor-status');
type Canvas = { getByRole(role: 'button' | 'status', options: { name: string; hidden: boolean }): HTMLElement };
/** The header's Save, which always says Save; `hidden` reads it under an open dialog. */
const saveButton = (canvas: Canvas, hidden = false) => canvas.getByRole('button', { name: 'Save edits', hidden });
/** The header's save badge, which carries the save state. */
const saveBadge = (canvas: Canvas, hidden = false) => canvas.getByRole('status', { name: 'Save status', hidden });

/**
 * With external publication, opened from a page. A fresh fragment has nothing to save; typing arms Save, saving keeps
 * the draft and the status line reports local save success; the badge says Saved and Save cannot re-send the same text.
 */
export const EmbeddedFromPageSaveEdits: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await expect(status(canvas)).toHaveTextContent('No unsaved changes.');
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await expect(canvas.getByTestId('shared-fragment-banner')).toHaveTextContent(
      'This is a shared fragment. Saving updates every page that uses it.',
    );
    // The arrow is the single exit; saving does not navigate.
    await expect(canvas.queryByRole('button', { name: /^(Done|Cancel)$/ })).toBeNull();

    await userEvent.type(surface, ' with a new link');
    await expect(status(canvas)).toHaveTextContent('Unsaved changes.');
    await userEvent.click(saveButton(canvas));

    await waitFor(() => expect(api.saves).toEqual(['# Shared footer with a new link']));
    await expect(api.requests).toEqual([
      { id: FRAGMENT.id, locale: 'en', etag: 'v1', data: { content: { mdx: '# Shared footer with a new link' } } },
    ]);
    await waitFor(() => expect(saveBadge(canvas)).toHaveTextContent('Saved'));
    const saved = saveButton(canvas);
    await expect(saved).toHaveAttribute('aria-disabled', 'true');
    await expect(status(canvas)).toHaveTextContent('All changes saved.');

    // Saved is a dead end for Save: nothing was re-sent...
    await userEvent.click(saved);
    await expect(api.saves).toHaveLength(1);
    // The saved state describes publishing separately from the draft.
    await waitFor(() => expect(saveBadge(canvas)).toBeEmptyDOMElement(), { timeout: 4000 });
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await expect(status(canvas)).toHaveTextContent('All changes saved.');
  },
};

/** Back with nothing unsaved returns to the page at once, and neither saves nor asks anything. */
export const BackWithNothingUnsavedReturnsToThePage: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas } = await openEditor(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Back to/ }));
    await expect(await canvas.findByTestId('dest-page')).toBeVisible();
    await expect(screen.queryByRole('dialog')).toBeNull();
    await expect(api.saves).toHaveLength(0);
  },
};

/** Back with unsaved edits asks first; Continue editing keeps the author and draft in place. */
export const BackWithUnsavedEditsAsksFirst: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await userEvent.type(surface, ' edited');
    await userEvent.click(canvas.getByRole('button', { name: /^Back to/ }));

    await expect(await screen.findByRole('heading', { name: 'Save changes to shared-footer?' })).toBeVisible();
    await expect(canvas.queryByTestId('dest-page')).toBeNull();
    await expect(api.saves).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await expect(canvas.getByRole('textbox', { name: 'Fragment markdown' })).toHaveValue('# Shared footer edited');
  },
};

/** The fragment's body in a frame with a doc channel; each live story sets it. */
let live: FakeDocChannel;

const SiteCallout = ({ children }: { children?: ReactNode }) => <aside className="site-callout">{children}</aside>;

/** A live frame over a fragment whose body is `mdx`, with the site's Callout in its vocabulary. */
function installLiveFrame(mdx: string) {
  return () => {
    const next = new FragmentContentAPI();
    next.entries.set(`${FRAGMENT.id}/en`, { ...FRAGMENT, localized: { ...FRAGMENT.localized, content: { mdx } } });
    const restore = installStoryApi(next, { hosted: true });
    live = createFakeDocChannel({ mdx });
    configureUI({ ...getUIConfig(), docChannel: live.channel });
    setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout: SiteCallout } }) });
    return () => {
      localStorage.removeItem('conloca.mdxeditor.previewOpen');
      setSiteRender({});
      restore();
    };
  };
}

/** A live fragment whose site also offers one locale with no stored version. */
function installMissingLocaleLiveFrame() {
  return () => {
    const restore = installStoryApi(new MissingLocaleContentAPI(), { hosted: true });
    live = createFakeDocChannel({ mdx: FRAGMENT.localized.content.mdx });
    configureUI({ ...getUIConfig(), docChannel: live.channel });
    return restore;
  };
}

/** The body of the one doc the editor has open. */
function liveBody(): string {
  const key = [5, 4, 3, 2, 1].map((n) => `mdx:web:${FRAGMENT.id}:en#${n}`).find((k) => live.channel.live(k));
  if (!key) throw new Error('No fragment doc is open.');
  return live.parent(key).getText('body').toJSON();
}

async function openLiveEditor(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const root = await waitFor(
    () => {
      const element = canvasElement.querySelector<HTMLElement>('.conloca-mdx-editor-surround [contenteditable]');
      if (!element) throw new Error('The live editor is not mounted.');
      return element;
    },
    { timeout: 10_000 },
  );
  const editor = getNearestEditorFromDOMNode(root);
  if (!editor) throw new Error('No Lexical editor on the content root.');
  return { canvas, root, editor };
}

/** Inside a live frame the fragment has no Save: typing reaches the shared body, and a synced editor leaves at once. */
export const LiveEditHasNoSaveAndLeavesWithoutAsking: Story = {
  beforeEach: installLiveFrame('Shared footer'),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, root } = await openLiveEditor(canvasElement);
    await expect(canvas.queryByRole('button', { name: 'Save edits' })).toBeNull();
    await expect(canvas.queryByTestId('fragment-editor-save')).toBeNull();
    await expect(canvas.getByTestId('shared-fragment-banner')).toHaveTextContent(
      'This is a shared fragment. Your changes reach every page that uses it.',
    );
    // Real input: the simulated keyboard cannot place a caret in a rich-text editor.
    const { userEvent: real } = await import('vitest/browser');
    await real.click(root);
    await real.keyboard('{Control>}{End}{/Control} with a link');
    await waitFor(() => expect(liveBody()).toContain('Shared footer with a link'));
    live.channel.receive('live.status', { connection: 'connected', pending: false, persisted: true, readOnly: null });
    await userEvent.click(canvas.getByRole('button', { name: 'Back to page' }));
    await expect(await canvas.findByTestId('dest-page')).toBeVisible();
    await expect(canvas.queryByRole('dialog')).toBeNull();
    await expect(api.saves).toHaveLength(0);
  },
};

/** A live frame whose first open fails: the screen names why and offers Try again, which opens the fragment. */
function installFailingLiveFrame(error: Error) {
  return () => {
    const restore = installLiveFrame('Shared footer')();
    const open = live.channel.open.bind(live.channel);
    let failed = false;
    live.channel.open = (req, signal) => {
      if (failed) return open(req, signal);
      failed = true;
      return Promise.reject(error);
    };
    return restore;
  };
}

/** The servers did not answer the open: the reason the host gives, and Try again first. */
export const LiveOpenFailedOffersTryAgain: Story = {
  beforeEach: installFailingLiveFrame(new Error("Can't reach the servers right now.")),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: "This fragment didn't load" })).toBeVisible();
    await expect(canvas.getByText("Can't reach the servers right now.")).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Back to fragments' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await openLiveEditor(canvasElement);
    await expect(canvas.queryByRole('heading', { name: "This fragment didn't load" })).toBeNull();
  },
};

/** A read that never reached the server reads as plain copy, never the browser's "Failed to fetch". */
export const LiveOpenNetworkFailureReadsPlainly: Story = {
  beforeEach: installFailingLiveFrame(new TypeError('Failed to fetch')),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: "This fragment didn't load" })).toBeVisible();
    await expect(canvasElement).not.toHaveTextContent(/Failed to fetch/);
    await expect(canvas.getByText("The server didn't answer. Check your connection, then try again.")).toBeVisible();
  },
};

function isJsxNode(
  node: LexicalNode,
): node is LexicalNode & { getMdastNode(): { name: string | null }; setMdastNode(n: { name: string | null }): void } {
  return node.getType() === 'jsx' && 'setMdastNode' in node;
}

/** An edit that names a component the site lacks is held unsent with its reason; leaving asks, in a real browser. */
export const LiveHeldEditAsksBeforeLeaving: Story = {
  beforeEach: installLiveFrame('<Callout>\n  Hi\n</Callout>\n\nIntro\n'),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, editor } = await openLiveEditor(canvasElement);
    live.channel.receive('live.status', { connection: 'connected', pending: false, persisted: true, readOnly: null });
    const sent = liveBody();
    // What a paste of `<Unknown>` makes: the component block, renamed.
    editor.update(
      () => {
        for (const node of $getRoot().getChildren()) {
          if (isJsxNode(node)) node.setMdastNode({ ...node.getMdastNode(), name: 'Unknown' });
        }
      },
      { discrete: true },
    );
    await expect(await canvas.findByRole('alert')).toHaveTextContent("Not saved: Fragments can't use <Unknown>");
    await expect(liveBody()).toBe(sent);
    await userEvent.click(canvas.getByRole('button', { name: 'Back to page' }));
    await expect(await screen.findByRole('dialog', { name: 'Changes not synced yet' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Stay' }));
    await expect(canvas.queryByTestId('dest-page')).toBeNull();
  },
};

/** Typing inside a component's body (a nested editor) reaches the shared body as it is typed, before the body is left. */
export const LiveTypingInsideAComponentBody: Story = {
  beforeEach: installLiveFrame('Intro\n\n<Callout>\n  Hi\n</Callout>\n'),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { root } = await openLiveEditor(canvasElement);
    const nested = await waitFor(() => {
      const element = root.querySelector<HTMLElement>('[contenteditable="true"]');
      if (!element) throw new Error('The component body is not mounted.');
      return element;
    });
    const { userEvent: real } = await import('vitest/browser');
    await real.click(nested);
    await real.keyboard('{End} there');
    await waitFor(() => expect(liveBody()).toContain('Hi there'));
  },
};

/** Discard changes leaves for the originating page and writes nothing. */
export const BackThenDiscardLeavesWithoutSaving: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await userEvent.type(surface, ' edited');
    await userEvent.click(canvas.getByRole('button', { name: /^Back to/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await expect(await canvas.findByTestId('dest-page')).toBeVisible();
    await expect(api.saves).toHaveLength(0);
  },
};

/** Save and go back persists the draft before returning to the page, without publishing. */
export const BackThenSaveAndGoBackSavesThenLeaves: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await userEvent.type(surface, ' edited');
    await userEvent.click(canvas.getByRole('button', { name: /^Back to/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Save and go back' }));
    await expect(await canvas.findByTestId('dest-page')).toBeVisible();
    await expect(api.saves).toEqual(['# Shared footer edited']);
  },
};

/** A live fragment in a frame whose embedding shell's toolbar carries its header, with the draft tools. */
function installEmbeddedLiveFragment(mdx = '# Shared footer') {
  return () => {
    const restore = installLiveFrame(mdx)();
    configureUI({ ...getUIConfig(), embeddedChrome: true, draftTools: DRAFT_TOOLS, siteId: FRAGMENT.site });
    return restore;
  };
}

/** A fragment saved explicitly, in a frame whose embedding shell's toolbar carries its header. */
function installEmbeddedSavedFragment(next: FragmentContentAPI) {
  return () => {
    const restore = installStoryApi(next, { hosted: true });
    configureUI({ ...getUIConfig(), embeddedChrome: true });
    return restore;
  };
}

/** The header the shell's toolbar shows for the live fragment, opened from the fragments list. */
const EMBEDDED_LIVE_CHROME = {
  page: { title: 'Shared footer', path: 'fragments/shared-footer', back: 'Back to fragments', settings: false },
  save: null,
  preview: { pending: false, pressed: false },
  locale: { current: 'en', available: ['en'] },
  peers: [],
  drafts: true,
};

/**
 * Embedded, the fragment draws no header of its own: the shell's toolbar shows its name (its title, as the fragments
 * list shows it, never its file name), path, way back, language, preview toggle and draft actions, and the formatting
 * row is always shown. ← leaves for the fragments list.
 */
export const EmbeddedFragmentReportsItsHeader: Story = {
  beforeEach: installEmbeddedLiveFragment(),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { canvas } = await openLiveEditor(canvasElement);
    await waitFor(() => expect(openEditorChrome()).toEqual(EMBEDDED_LIVE_CHROME));
    await expect(canvas.queryByRole('heading', { name: /^Edit:/ })).toBeNull();
    await expect(canvas.queryByRole('button', { name: /live preview/ })).toBeNull();
    await expect(canvas.queryByRole('button', { name: /^(Show|Hide) formatting tools$/ })).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'More actions' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: 'Page draft' })).toBeNull();
    await expect(canvasElement.querySelector('.mdxeditor-toolbar-wrap')).toBeVisible();
    // Recent versions names it as the toolbar does.
    requestEditorChrome({ action: 'versions' });
    await expect(await screen.findByRole('dialog', { name: 'Recent versions of Shared footer' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    requestEditorChrome({ action: 'exit' });
    await expect(await canvas.findByTestId('dest-fragments')).toBeVisible();
    await waitFor(() => expect(openEditorChrome().page).toBeNull());
  },
};

const pageUrl = (html: string) => URL.createObjectURL(new Blob([html], { type: 'text/html' }));
const lookPage = (size: number, tag: string) =>
  `<!doctype html><style>h1 { font-size: ${size}px; }</style><main><${tag} data-conloca-content-root><h1>Title</h1></${tag}></main>`;

/** Both pages are local documents, so the real probe can measure them in the editor's frame. */
function installLiveLooks(install: () => () => void, docsPage = lookPage(23, 'article')) {
  return () => {
    const restore = install();
    const blog = pageUrl(lookPage(31, 'div'));
    const docs = pageUrl(docsPage);
    const key = 'conloca-fragment-look:';
    const previous = localStorage.getItem(key);
    localStorage.removeItem(key);
    configureUI({
      ...getUIConfig(),
      siteBaseUrl: '',
      dataBindings: {
        siteName: 'default',
        locale: 'en',
        routes: {},
        fragmentPreviewRoute: blog,
        fragmentLooks: [
          { name: 'Blog', path: blog },
          { name: 'Docs', path: docs },
        ],
      },
    });
    return () => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
      URL.revokeObjectURL(blog);
      URL.revokeObjectURL(docs);
      restore();
    };
  };
}

function nextFrame(): Promise<number> {
  const frame = Promise.withResolvers<number>();
  requestAnimationFrame(frame.resolve);
  return frame.promise;
}

/** The last place the text shows `words`, before their first or after their last character. */
function edgeOf(root: HTMLElement, words: string, after: boolean): [Node, number] {
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let edge: [Node, number] | undefined;
  while (texts.nextNode()) {
    const at = texts.currentNode.nodeValue?.lastIndexOf(words) ?? -1;
    if (at >= 0) edge = [texts.currentNode, at + (after ? words.length : 0)];
  }
  if (!edge) throw new Error(`The text does not show ${words}.`);
  return edge;
}

/**
 * Waits until the editor whose text is `root` knows the selection the page shows. The browser tells it of a move only a
 * while later, on a slow machine after the next frame.
 */
async function selectionKnown(root: HTMLElement) {
  const editor = getNearestEditorFromDOMNode(root);
  await waitFor(() => {
    const known = editor?.getEditorState().read($getSelection);
    const shown = document.getSelection();
    return expect($isRangeSelection(known) && [known.anchor.offset, known.focus.offset]).toEqual([
      shown?.anchorOffset,
      shown?.focusOffset,
    ]);
  });
}

const teammate = (change: (text: string) => [at: number, words: string]) =>
  live.parentEdit(`mdx:web:${FRAGMENT.id}:en#1`, (doc) => {
    const body = doc.getText('body');
    body.insert(...change(body.toJSON()));
  });

interface LookSwitch {
  /** The first and last selected words. */
  select: [from: string, to: string];
  /** What a teammate writes while the menu is open, and before which words. */
  theirs?: [words: string, before: string];
  /** The selected words stay selected, for typing to replace; otherwise the author gets a plain caret beside them. */
  kept?: string;
}

/** Selects both ways, switches looks by the menu while a teammate writes, tabs back, types a letter and undoes it. */
function switchingLooks(mdx: string, switches: LookSwitch[]): Story {
  return {
    beforeEach: installLiveLooks(installLiveFrame(mdx)),
    render: () => <FragmentEditorRoute entry={FROM_LIST} />,
    play: async ({ canvasElement }) => {
      const { root, canvas } = await openLiveEditor(canvasElement);
      // The native keyboard is only available in the browser runner, not standalone Storybook.
      const { userEvent: real } = await import('vitest/browser');
      const size = () => getComputedStyle(within(root).getByRole('heading')).fontSize;
      await waitFor(() => expect(size()).toBe('31px'));
      const picker = canvas.getByRole('button', { name: 'Preview as: Blog' });
      await real.click(within(root).getByRole('heading'));
      const seen: object[] = [];
      const wanted: object[] = [];
      let look = 'Blog';
      /* oxlint-disable no-await-in-loop -- one author's journeys, each on the text the last one left. */
      for (const { select, theirs, kept } of switches) {
        for (const backward of [false, true]) {
          const [from, to] = [edgeOf(root, select[0], false), edgeOf(root, select[1], true)];
          const selection = document.getSelection();
          selection?.setBaseAndExtent(...(backward ? to : from), ...(backward ? from : to));
          await selectionKnown(root);
          await real.click(picker);
          look = look === 'Blog' ? 'Docs' : 'Blog';
          const choice = await screen.findByRole('menuitemradio', { name: look });
          const before = liveBody();
          if (theirs) {
            teammate((text) => [text.lastIndexOf(theirs[1]), theirs[0]]);
            await waitFor(() => expect(root).toHaveTextContent(theirs[0].trim()));
          }
          const remote = liveBody();
          await real.click(choice);
          await waitFor(() => expect(size()).toBe(look === 'Blog' ? '31px' : '23px'));
          // The menu gives the focus back a frame after it closes.
          await waitFor(() => expect(picker).toHaveFocus());
          for (let i = 0; i < 30 && document.activeElement !== root; i++) await real.keyboard('{Tab}');
          await expect(root).toHaveFocus();
          await nextFrame();
          const shown = selection?.toString() ?? '';
          await real.keyboard('X');
          await waitFor(() => expect(liveBody()).toContain('X'));
          const written = liveBody();
          await real.keyboard('{Control>}z{/Control}');
          await waitFor(() => expect(liveBody()).not.toContain('X'));
          // The text on screen follows the shared one a frame later, and the next words are selected on screen.
          await waitFor(() => expect(root).not.toHaveTextContent('X'));
          const name = `${theirs?.join('|') ?? 'nobody'} ${backward ? 'backward' : 'forward'}`;
          // Without a selection, taking the letter out again must leave every word of both authors.
          const rest = kept === undefined ? written.replace('X', '') : written;
          const line = written.split('\n').find((text) => text.includes('X')) ?? '';
          const beside = kept !== undefined || select.some((words) => line.includes(words));
          seen.push({ name, shown, rest, beside, undone: liveBody() });
          const left = kept === undefined ? remote : remote.replace(kept, 'X');
          wanted.push({ name, shown: kept ?? '', rest: left, beside: true, undone: remote });
          if (theirs) {
            const at = remote.lastIndexOf(theirs[0] + theirs[1]);
            live.parentEdit(`mdx:web:${FRAGMENT.id}:en#1`, (doc) => doc.getText('body').delete(at, theirs[0].length));
            await waitFor(() => expect(root).not.toHaveTextContent(theirs[0].trim()));
            await expect(liveBody()).toBe(before);
          }
        }
      }
      /* oxlint-enable no-await-in-loop */
      await expect(seen).toEqual(wanted);
    },
  };
}

/** A teammate writes at the start, at the end and inside the selected words, and in another paragraph. */
const besideAndInside: LookSwitch[] = [
  { select: ['footer', 'footer'], theirs: ['new ', 'footer'] },
  { select: ['footer', 'footer'], theirs: [' new', ' today'] },
  { select: ['footer', 'today'], theirs: ['new ', 'today'] },
  { select: ['footer', 'footer'], theirs: ['New ', 'Title'] },
];

export const LiveLookInAParagraph = switchingLooks('# Title\n\nShared footer today', [
  { select: ['footer', 'footer'], kept: 'footer' },
  ...besideAndInside,
]);
export const LiveLookAfterAHardBreak = switchingLooks('# Title\n\nIntro  \nShared footer today', besideAndInside);
export const LiveLookInASecondListItem = switchingLooks('# Title\n\n- Intro\n- Shared footer today', besideAndInside);
export const LiveLookInASecondQuoteParagraph = switchingLooks(
  '# Title\n\n> Intro\n>\n> Shared footer today',
  besideAndInside,
);
export const LiveLookAfterAnInlineComponent = switchingLooks(
  '# Title\n\nHello <Callout>footer</Callout> Shared footer today',
  besideAndInside,
);
/** Both selected ends sit in paragraphs nobody changed; what changed is between them. */
export const LiveLookAcrossParagraphs = switchingLooks('# Title\n\nFirst\n\nMiddle\n\nLast', [
  { select: ['First', 'Last'], theirs: ['new ', 'Middle'] },
  { select: ['First', 'Last'], theirs: ['new\n\n', 'Middle'] },
]);

/** With looks to choose, the toolbar still works on the author's words: they stay selected, and Undo goes back to the text. */
export const LiveLooksLeaveTheToolbarAlone: Story = {
  beforeEach: installLiveLooks(installLiveFrame('# Title\n\nShared footer today')),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { root, canvas } = await openLiveEditor(canvasElement);
    const { userEvent: real } = await import('vitest/browser');
    await real.click(within(root).getByText('Shared footer today'));
    document.getSelection()?.setBaseAndExtent(...edgeOf(root, 'footer', false), ...edgeOf(root, 'footer', true));
    await selectionKnown(root);
    const toolbar = within(canvas.getByRole('toolbar'));
    await real.click(toolbar.getByRole('radio', { name: 'Bold' }));
    await waitFor(() => expect(liveBody()).toContain('Shared **footer** today'));
    await expect(document.getSelection()?.toString()).toBe('footer');
    await real.click(toolbar.getByRole('radio', { name: 'Italic' }));
    await waitFor(() => expect(liveBody()).toContain('Shared _**footer**_ today'));
    const undo = toolbar.getByRole('radio', { name: /^Undo/ });
    await real.click(undo);
    // Bold and Italic are one step when they come within half a second, and two on a slower machine.
    if (liveBody().includes('**')) await real.click(undo);
    await waitFor(() => expect(liveBody()).toContain('Shared footer today'));
    await waitFor(() => expect(root).toHaveFocus());
    await real.keyboard('X');
    await waitFor(() => expect(liveBody()).toContain('X'));
  },
};

const footerReads = (line: string) => waitFor(() => expect(liveBody()).toBe(`# Title\n\n${line}`));

/**
 * After Undo and Redo from the toolbar the next key lands in the text, by mouse and by keyboard. Browsers differ in when
 * a disabled button loses focus: before the change shows, or only after. Here it always loses it at once.
 */
function undoThenType(beforeEach: Story['beforeEach']): Story {
  return {
    beforeEach,
    render: () => <FragmentEditorRoute entry={FROM_LIST} />,
    play: async ({ canvasElement }) => {
      const { root, canvas } = await openLiveEditor(canvasElement);
      // The native keyboard is only available in the browser runner, not standalone Storybook.
      const { userEvent: real } = await import('vitest/browser');
      const toolbar = canvas.getByRole('toolbar');
      const disabled = new MutationObserver(() => {
        const at = document.activeElement;
        if (at instanceof HTMLButtonElement && at.disabled) at.blur();
      });
      disabled.observe(toolbar, { subtree: true, attributes: true, attributeFilter: ['disabled'] });
      try {
        await real.click(within(root).getByText('Shared footer today'));
        // A step shows a frame after the shared text has it, with the caret and the focus in the text again: the author
        // selects in the text, or leaves it for a button, only then.
        const stepShown = () =>
          waitFor(() => expect(liveBody()).toBe(`# Title\n\n${root.querySelector('p')?.textContent}`));
        /* oxlint-disable no-await-in-loop -- one author's steps, each on the text the last one left. */
        for (const by of ['mouse', 'keyboard']) {
          const press = async (name: RegExp, line: string) => {
            await stepShown();
            const button = within(toolbar).getByRole('radio', { name });
            await waitFor(() => expect(button).toBeEnabled());
            if (by === 'mouse') await real.click(button);
            else {
              button.focus();
              await real.keyboard('{Enter}');
            }
            await footerReads(line);
            await waitFor(() => expect(root).toHaveFocus());
          };
          await stepShown();
          document.getSelection()?.collapse(...edgeOf(root, 'footer', true));
          await nextFrame();
          await real.keyboard('A');
          await footerReads('Shared footerA today');
          await press(/^Undo/, 'Shared footer today');
          await real.keyboard('B');
          await footerReads('Shared footerB today');
          await press(/^Undo/, 'Shared footer today');
          await press(/^Redo/, 'Shared footerB today');
          await real.keyboard('C');
          await footerReads('Shared footerBC today');
          await press(/^Undo/, 'Shared footerB today');
          await press(/^Undo/, 'Shared footer today');
        }
        /* oxlint-enable no-await-in-loop */
      } finally {
        disabled.disconnect();
      }
    },
  };
}
export const LiveUndoThenTypeWithLooks = undoThenType(
  installLiveLooks(installLiveFrame('# Title\n\nShared footer today')),
);
export const LiveUndoThenTypeWithoutLooks = undoThenType(installLiveFrame('# Title\n\nShared footer today'));

/** Undo from the toolbar shows at once in the component body it was typed in, and the next key lands there. */
export const LiveUndoThenTypeInAComponentBody: Story = {
  beforeEach: installLiveFrame('Intro\n\n<Callout>\n  Hi\n</Callout>\n'),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { root, canvas } = await openLiveEditor(canvasElement);
    // The native keyboard is only available in the browser runner, not standalone Storybook.
    const { userEvent: real } = await import('vitest/browser');
    const undo = within(canvas.getByRole('toolbar')).getByRole('radio', { name: /^Undo/ });
    // Each undo rebuilds the body.
    const body = () => root.querySelector<HTMLElement>('[contenteditable="true"]');
    await waitFor(() => expect(body()).toHaveTextContent('Hi'));
    await real.click(within(root).getByText('Hi'));
    await real.keyboard('{End}A');
    await waitFor(() => expect(liveBody()).toContain('HiA'));
    await real.click(undo);
    await waitFor(() => expect(body()).toHaveTextContent(/^Hi$/));
    await waitFor(() => expect(body()).toHaveFocus());
    await real.keyboard('B');
    await waitFor(() => expect(liveBody()).toContain('HiB'));
    undo.focus();
    await real.keyboard('{Enter}');
    await waitFor(() => expect(body()).toHaveTextContent(/^Hi$/));
    await waitFor(() => expect(body()).toHaveFocus());
    await real.keyboard('C');
    await waitFor(() => expect(liveBody()).toContain('HiC'));
  },
};

/** Undo and Redo from the toolbar leave a link dialog open with the address typed in it, which its Save still writes. */
function undoBesideAnAddress(mdx: string, linked: string): Story {
  return {
    beforeEach: installLiveFrame(mdx),
    render: () => <FragmentEditorRoute entry={FROM_LIST} />,
    play: async ({ canvasElement }) => {
      const { root, canvas } = await openLiveEditor(canvasElement);
      // The native keyboard is only available in the browser runner, not standalone Storybook.
      const { userEvent: real } = await import('vitest/browser');
      const toolbar = canvas.getByRole('toolbar');
      await real.click(await within(root).findByText('Intro'));
      await real.keyboard('{End}!');
      await waitFor(() => expect(liveBody()).toContain('Intro!'));
      const text = within(root).getByText('Hi');
      await real.click(text);
      await real.keyboard('{End}');
      // The link goes where the editor has the caret, which it learns from the browser only a frame after the key.
      await waitFor(() => {
        const caret = getNearestEditorFromDOMNode(text)?.getEditorState().read($getSelection);
        return expect($isRangeSelection(caret) && caret.anchor.offset).toBe(2);
      });
      await real.keyboard('{Control>}k{/Control}');
      const address = await waitFor(() => {
        const field = canvasElement.ownerDocument.querySelector<HTMLInputElement>('form input[name="url"]');
        if (!field) throw new Error('The link dialog is not open.');
        return field;
      });
      await waitFor(() => expect(address).toHaveFocus());
      await real.keyboard('{Control>}a{/Control}https://example.com/');
      /** Presses `name`, has the shared text read `shared` after it, and finds the address as it was typed. */
      const press = async (by: 'mouse' | 'keyboard', name: RegExp, shared: string) => {
        const button = within(toolbar).getByRole('radio', { name });
        await waitFor(() => expect(button).toBeEnabled());
        if (by === 'mouse') await real.click(button);
        else {
          button.focus();
          await real.keyboard('{Enter}');
        }
        await waitFor(() => expect(liveBody()).toContain(shared));
        await nextFrame();
        await nextFrame();
        await expect(address).toBeInTheDocument();
        await expect(address).toHaveValue('https://example.com/');
      };
      await press('mouse', /^Undo/, 'Intro\n');
      await press('mouse', /^Redo/, 'Intro!\n');
      await press('keyboard', /^Undo/, 'Intro\n');
      await press('keyboard', /^Redo/, 'Intro!\n');
      await press('mouse', /^Undo/, 'Intro\n');
      await real.click(screen.getByRole('button', { name: 'Set URL' }));
      await waitFor(() => expect(liveBody()).toContain(linked));
      await expect(liveBody()).toContain('Intro\n');
    },
  };
}
const LINKED = 'Hi[https://example.com/](https://example.com/)';
export const LiveUndoKeepsATypedLinkAddress = undoBesideAnAddress('Intro\n\nHi', LINKED);
export const LiveUndoKeepsATypedLinkAddressInAComponentBody = undoBesideAnAddress(
  'Intro\n\n<Callout>\n  Hi\n</Callout>\n',
  LINKED,
);

const colour = (el: Element | null | undefined) => el && el.ownerDocument.defaultView?.getComputedStyle(el).color;

/**
 * A paragraph with a colour of its own inside a section of another colour. The section is above the elements the editor
 * copies, so its text would take the section's colour. The page itself, at the same width, says what is right.
 */
function colouredSection(rule: string, colours: Record<number, string>): Story {
  const docsPage = `<!doctype html><style>body { color: blue; } section.reader { color: red; } ${rule}</style>
    <main><section class="reader"><article class="docs"><p>First</p><p>Second</p></article></section></main>`;
  return {
    beforeEach: installLiveLooks(installLiveFrame('First text\n\nSecond text'), docsPage),
    render: () => <FragmentEditorRoute entry={FROM_LIST} />,
    play: async ({ canvasElement }) => {
      const { root, canvas } = await openLiveEditor(canvasElement);
      const { userEvent: real, page } = await import('vitest/browser');
      const published = document.createElement('iframe');
      published.style.cssText = 'position:absolute;top:0;left:0;width:100vw;height:900px;border:0;visibility:hidden';
      published.srcdoc = docsPage;
      canvasElement.append(published);
      try {
        await page.viewport(1024, 900);
        await real.click(canvas.getByRole('button', { name: 'Preview as: Blog' }));
        await real.click(await screen.findByRole('menuitemradio', { name: 'Docs' }));
        await real.click(canvas.getByRole('button', { name: 'Show live preview' }));
        for (const width of [1024, 1200, 1440, 1600, 1024]) {
          // oxlint-disable-next-line no-await-in-loop -- one window, resized in turn.
          await page.viewport(width, 900);
          // oxlint-disable-next-line no-await-in-loop -- as above.
          await waitFor(
            () => {
              const pane = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Fragment preview"]');
              return expect({
                width: window.innerWidth,
                page: colour(published.contentDocument?.querySelector('p')),
                editor: colour(root.querySelector('p')),
                preview: colour(pane?.contentDocument?.querySelector('p')),
                notice: canvas.queryByText('Preview may not match the selected page.'),
              }).toEqual({
                width,
                page: colours[width],
                editor: colours[width],
                preview: colours[width],
                notice: null,
              });
            },
            { timeout: 5_000 },
          );
        }
      } finally {
        await page.viewport(1200, 900);
      }
    },
  };
}

const [RED, BLUE] = ['rgb(255, 0, 0)', 'rgb(0, 0, 255)'];
export const NamedLookInAColouredSection = colouredSection('section.reader .docs p { color: blue; }', {
  1024: BLUE,
  1200: BLUE,
  1440: BLUE,
  1600: BLUE,
});
export const NamedLookInAColouredSectionByWidth = colouredSection(
  '@media (min-width: 1200px) { section.reader .docs p { color: blue; } }',
  { 1024: RED, 1200: BLUE, 1440: BLUE, 1600: BLUE },
);

/** With no looks to choose, a teammate's change treats the caret and focus as the page editor does. */
export const LiveCaretWithoutLooks: Story = {
  beforeEach: installLiveFrame('# Title\n\n- Intro\n- Shared footer today'),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { root, canvas } = await openLiveEditor(canvasElement);
    const { userEvent: real } = await import('vitest/browser');
    await expect(canvas.queryByRole('button', { name: /^Preview as/ })).toBeNull();
    await real.click(within(root).getByText('Shared footer today'));
    document.getSelection()?.collapse(...edgeOf(root, 'footer', false));
    await nextFrame();
    teammate((text) => [text.indexOf('Intro'), 'New ']);
    await waitFor(() => expect(root).toHaveTextContent('New Intro'));
    await real.keyboard('X');
    await waitFor(() => expect(liveBody()).toBe('# Title\n\n- New Intro\n- Shared Xfooter today'));
    await real.click(canvas.getByRole('button', { name: 'Show live preview' }));
    teammate((text) => [text.indexOf(' today'), ' new']);
    await waitFor(() => expect(root).toHaveTextContent('footer new today'));
    await waitFor(() => expect(root).toHaveFocus());
    await real.keyboard('Y');
    await waitFor(() => expect(liveBody()).toBe('# Title\n\n- New Intro\n- Shared XYfooter new today'));
  },
};

const untold = (event: Event) => event.stopImmediatePropagation();

/**
 * The next key lands where the author just clicked, though a teammate's change shows before the browser tells the editor
 * of the new caret. Browsers differ in how soon they tell; here it is never before the change shows.
 */
function typingWhereJustClicked(mdx: string): Story {
  return {
    beforeEach: installLiveFrame(mdx),
    render: () => <FragmentEditorRoute entry={FROM_LIST} />,
    play: async ({ canvasElement }) => {
      const { root } = await openLiveEditor(canvasElement);
      // The native keyboard is only available in the browser runner, not standalone Storybook.
      const { userEvent: real } = await import('vitest/browser');
      const line = await within(root).findByText('Shared footer today');
      const typedIn = line.closest<HTMLElement>('[contenteditable="true"]');
      if (!typedIn) throw new Error('The line is not in a text.');
      await real.click(line);
      await real.keyboard('{End}');
      await selectionKnown(typedIn);
      const caret = document.createRange();
      caret.setStart(...edgeOf(root, 'footer', false));
      const [at, box] = [caret.getBoundingClientRect(), line.getBoundingClientRect()];
      window.addEventListener('selectionchange', untold, true);
      try {
        await real.click(line, { position: { x: at.left - box.left, y: at.top + at.height / 2 - box.top } });
        await expect(document.getSelection()?.anchorOffset).toBe('Shared '.length);
        teammate((text) => [text.indexOf('Shared'), 'New ']);
        await waitFor(() => expect(root).toHaveTextContent('New Shared footer today'));
      } finally {
        window.removeEventListener('selectionchange', untold, true);
      }
      await real.keyboard('X');
      await waitFor(() => expect(liveBody()).toBe(mdx.replace('Shared footer', 'New Shared Xfooter')));
    },
  };
}
export const LiveTypingWhereJustClicked = typingWhereJustClicked('Intro\n\nShared footer today');
export const LiveTypingWhereJustClickedInAComponentBody = typingWhereJustClicked(
  'Intro\n\n<Callout>\n  Shared footer today\n</Callout>',
);

export const LiveFragmentLooks: Story = {
  beforeEach: installLiveLooks(installEmbeddedLiveFragment('# Title\n\nShared footer')),
  render: () => (
    <>
      <button type="button" onClick={() => requestEditorChrome({ action: 'look', look: 'Docs' })}>
        Choose Docs
      </button>
      <FragmentEditorRoute entry={FROM_LIST} />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { root, canvas } = await openLiveEditor(canvasElement);
    const size = () => getComputedStyle(within(root).getByRole('heading')).fontSize;
    await waitFor(() => expect(size()).toBe('31px'));
    // Native key events are available only in the browser test runner, not the standalone story.
    const { userEvent: real } = await import('vitest/browser');
    const choose = canvas.getByRole('button', { name: 'Choose Docs' });
    await real.click(within(root).getByText('Shared footer'));
    await real.keyboard('{End}{Shift>}{ArrowLeft>6/}{/Shift}');
    await expect(document.getSelection()?.toString()).toBe('footer');
    const updates = live.updates().length;
    await real.click(choose);
    await waitFor(() => expect(size()).toBe('23px'));
    await expect(choose).toHaveFocus();
    await real.keyboard('{Tab}');
    const toolbar = canvas.getByRole('toolbar');
    await expect(toolbar.contains(document.activeElement)).toBe(true);
    for (let i = 0; i < 30 && toolbar.contains(document.activeElement); i++) {
      // oxlint-disable-next-line no-await-in-loop -- follow the browser's tab order until it leaves the toolbar.
      await real.keyboard('{Tab}');
    }
    await expect(root).toHaveFocus();
    await expect(document.getSelection()?.toString()).toBe('footer');
    await expect(openEditorChrome().looks).toEqual({ current: 'Docs', available: ['Blog', 'Docs'] });
    await expect(localStorage.getItem('conloca-fragment-look:')).toBe('Docs');
    await expect(live.updates()).toHaveLength(updates);
    requestEditorChrome({ action: 'exit' });
    await expect(await canvas.findByTestId('dest-fragments')).toBeVisible();
    await waitFor(() => expect(openEditorChrome().looks).toBeUndefined());
  },
};

/** Opened from a page, the toolbar's ← is Back to page and returns there. */
export const EmbeddedFragmentFromAPageGoesBackThere: Story = {
  beforeEach: installEmbeddedLiveFragment(),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas } = await openLiveEditor(canvasElement);
    await waitFor(() =>
      expect(openEditorChrome().page).toEqual({ ...EMBEDDED_LIVE_CHROME.page, back: 'Back to page' }),
    );
    requestEditorChrome({ action: 'exit' });
    await expect(await canvas.findByTestId('dest-page')).toBeVisible();
  },
};

/**
 * A language with no version yet borrows the title and file name from another version. The picker can return before
 * the title arrives, and the toolbar offers no preview of a fragment not written yet.
 */
export const EmbeddedFragmentNamesAnUnstoredTranslation: Story = {
  beforeEach: () => {
    const restore = installMissingLocaleLiveFrame()();
    api.entries.set(`${FRAGMENT.id}/en`, { ...FRAGMENT, localized: { ...FRAGMENT.localized, name: 'footer' } });
    configureUI({ ...getUIConfig(), embeddedChrome: true });
    return restore;
  },
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    await openLiveEditor(canvasElement);
    await waitFor(() => expect(openEditorChrome().page?.title).toBe('Shared footer'));
    requestEditorChrome({ action: 'locale', locale: 'de' });
    await expect(await within(canvasElement).findByText('No de version of this fragment yet.')).toBeVisible();
    await waitFor(() => expect(openEditorChrome().locale?.current).toBe('de'));
    await waitFor(() =>
      expect(openEditorChrome().page).toEqual({
        title: 'Shared footer',
        path: 'fragments/footer',
        back: 'Back to fragments',
        settings: false,
      }),
    );
    await expect(openEditorChrome().preview).toBeNull();
  },
};

/** The toolbar's Preview toggles the fragment's preview pane, and says it is open. */
export const EmbeddedFragmentPreviewTogglesThePane: Story = {
  beforeEach: installEmbeddedLiveFragment(),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { canvas } = await openLiveEditor(canvasElement);
    await waitFor(() => expect(openEditorChrome().preview).toEqual({ pending: false, pressed: false }));
    await expect(canvas.queryByTitle('Fragment preview')).toBeNull();
    requestEditorChrome({ action: 'preview' });
    await expect(await canvas.findByTitle('Fragment preview')).toBeInTheDocument();
    await waitFor(() => expect(openEditorChrome().preview).toEqual({ pending: false, pressed: true }));
    requestEditorChrome({ action: 'preview' });
    await waitFor(() => expect(canvas.queryByTitle('Fragment preview')).toBeNull());
    await expect(openEditorChrome().preview).toEqual({ pending: false, pressed: false });
  },
};

/** Picking another language in the toolbar with unsaved edits asks first; Cancel keeps the language and the edits. */
export const EmbeddedSavedFragmentLocaleAsksFirst: Story = {
  beforeEach: installEmbeddedSavedFragment(new TranslatedFailingContentAPI()),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await waitFor(() => expect(openEditorChrome().locale).toEqual({ current: 'en', available: ['en', 'nl'] }));
    await expect(canvas.queryByRole('heading', { name: /^Edit:/ })).toBeNull();
    await expect(canvas.queryByTestId('fragment-editor-status')).toBeNull();
    await userEvent.type(surface, ' edited');
    await waitFor(() => expect(openEditorChrome().save).toEqual({ state: 'idle', dirty: true }));
    requestEditorChrome({ action: 'locale', locale: 'nl' });
    await expect(await screen.findByRole('heading', { name: 'Save changes to shared-footer?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Save changes/ })).toBeNull());
    await expect(openEditorChrome().locale?.current).toBe('en');
    await expect(surface).toHaveValue('# Shared footer edited');
    await expect(api.saves).toEqual([]);
  },
};

/** The toolbar's Save saves the fragment; the frame has no Save of its own. */
export const EmbeddedSavedFragmentSaveRequestSaves: Story = {
  beforeEach: installEmbeddedSavedFragment(new FragmentContentAPI()),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await waitFor(() =>
      expect(openEditorChrome().page).toEqual({
        title: 'Shared footer',
        path: 'fragments/shared-footer',
        back: 'Back to fragments',
        settings: false,
      }),
    );
    await expect(canvas.queryByRole('button', { name: 'Save edits' })).toBeNull();
    await userEvent.type(surface, ' edited');
    requestEditorChrome({ action: 'save' });
    await waitFor(() => expect(api.saves).toEqual(['# Shared footer edited']));
    await waitFor(() => expect(openEditorChrome().save?.dirty).toBe(false));
  },
};

/** Opened from the fragments list (not from a page), Back is there too and returns to the list. */
export const EmbeddedFromTheFragmentsList: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    const { canvas } = await openEditor(canvasElement);
    await expect(canvas.queryByTestId('shared-fragment-banner')).toBeNull();
    await expect(canvas.queryByRole('button', { name: /^(Done|Cancel)$/ })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: /^Back to/ }));
    await expect(await canvas.findByTestId('dest-fragments')).toBeVisible();
  },
};

/** Standalone Save persists the fragment without mentioning a separate Publish step. */
export const StandaloneSaveEditsHasNoPublishStep: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: false }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await userEvent.type(surface, ' edited');
    await expect(status(canvas)).toHaveTextContent('Unsaved changes.');
    await userEvent.click(saveButton(canvas));
    await waitFor(() => expect(api.saves).toEqual(['# Shared footer edited']));
    await waitFor(() => expect(saveBadge(canvas)).toHaveTextContent('Saved'));
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await expect(status(canvas)).toHaveTextContent('All changes saved.');
    await expect(canvas.getByTestId('shared-fragment-banner')).toHaveTextContent(
      'This is a shared fragment. Saving updates every page that uses it.',
    );
    await expect(canvasElement).not.toHaveTextContent('Publish');
  },
};

/** A save the backend rejects keeps the edits, says Not saved, and Save sends the same text again. */
export const SaveFailureOffersRetry: Story = {
  beforeEach: () => installStoryApi(new FailingContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await userEvent.type(surface, ' edited');
    await userEvent.click(saveButton(canvas));

    await waitFor(() => expect(status(canvas)).toHaveTextContent('Save failed. Your changes are still here.'));
    await userEvent.click(within(canvasElement.ownerDocument.body).getByRole('button', { name: 'Dismiss' }));
    await expect(saveBadge(canvas)).toHaveTextContent('Not saved');
    const retry = saveButton(canvas);
    await expect(retry).toHaveAttribute('aria-disabled', 'false');
    await expect(canvas.getByRole('textbox', { name: 'Fragment markdown', hidden: true })).toHaveValue(
      '# Shared footer edited',
    );
    await userEvent.click(retry);
    await waitFor(() => expect(api.saves).toHaveLength(2));
  },
};

/** A stale write says Conflict and that the changes are not saved; the conflict dialog takes over. */
export const StaleSaveIsAConflict: Story = {
  beforeEach: () => installStoryApi(new StaleContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await userEvent.type(surface, ' edited');
    await userEvent.click(saveButton(canvas));

    await expect(
      await screen.findByRole('dialog', { name: 'This fragment changed while you were editing' }),
    ).toBeVisible();
    await expect(status(canvas)).toHaveTextContent('Someone else changed this fragment. Your changes are not saved.');
    await expect(saveBadge(canvas, true)).toHaveTextContent('Conflict');
    await expect(saveButton(canvas, true)).toHaveAttribute('aria-disabled', 'false');
  },
};

/** Discarding failed English edits before switching locale clears their feedback. */
export const LocaleSwitchAfterFailedSave: Story = {
  beforeEach: () => installStoryApi(new TranslatedFailingContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    const document = within(canvasElement.ownerDocument.body);
    await userEvent.type(surface, ' edited');
    await userEvent.click(saveButton(canvas));
    await userEvent.click(await document.findByRole('button', { name: 'Dismiss' }));
    await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
    await userEvent.click(await document.findByRole('option', { name: 'nl' }));
    await userEvent.click(await document.findByRole('button', { name: 'Discard changes' }));
    const translatedSurface = await canvas.findByRole('textbox', { name: 'Fragment markdown' });
    await waitFor(() => expect(translatedSurface).toHaveValue('# Voettekst'));
    await expect(status(canvas)).toHaveTextContent('No unsaved changes.');
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await userEvent.type(translatedSurface, ' bijgewerkt');
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'false');
    await expect(status(canvas)).toHaveTextContent('Unsaved changes.');
  },
};

/** New edits after a failed write was completely reverted have not failed to save. */
export const EditAfterRevertingFailedSave: Story = {
  beforeEach: () => installStoryApi(new FailingContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await userEvent.type(surface, ' failed');
    await userEvent.click(saveButton(canvas));
    await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole('button', { name: 'Dismiss' }));
    await userEvent.clear(surface);
    await userEvent.type(surface, '# Shared footer');
    await expect(status(canvas)).toHaveTextContent('No unsaved changes.');
    await userEvent.type(surface, ' new edit');
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'false');
    await expect(status(canvas)).toHaveTextContent('Unsaved changes.');
  },
};

/** The locale cannot change underneath the write whose status is on screen. */
export const LocaleWaitsForPendingSave: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('The story needs its delayed API.');
    await userEvent.type(surface, ' saved');
    await userEvent.click(saveButton(canvas));
    try {
      await expect(status(canvas)).toHaveTextContent('Saving');
      await expect(canvas.getByRole('combobox', { name: 'Locale' })).toBeDisabled();
      await expect(saveBadge(canvas)).toHaveTextContent('Saving…');
      await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    } finally {
      api.finish();
    }
    await waitFor(() => expect(saveBadge(canvas)).toHaveTextContent('Saved'));
    await expect(canvas.getByRole('combobox', { name: 'Locale' })).toBeEnabled();
  },
};

/** A host save can start while the locale's unsaved-changes choice is open. */
export const LocaleDiscardWaitsForHostSave: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('The story needs its delayed API.');
    const delayed = api;
    const document = within(canvasElement.ownerDocument.body);
    await userEvent.type(surface, ' saved');
    await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
    await userEvent.click(await document.findByRole('option', { name: 'nl' }));
    const discard = await document.findByRole('button', { name: 'Discard changes' });
    const flush = flushOpenEditor();
    try {
      await waitFor(() => expect(status(canvas)).toHaveTextContent('Saving'));
      await expect(discard).toBeDisabled();
      await expect(document.getByRole('button', { name: 'Save & Continue' })).toHaveAttribute('aria-disabled', 'true');
    } finally {
      delayed.finish();
      await flush;
    }
    await waitFor(() => expect(document.queryByRole('dialog')).toBeNull());
    // Not hidden: a modal left open would hide it from the accessibility tree.
    await waitFor(() => expect(canvas.getByRole('combobox', { name: 'Locale' })).toHaveTextContent('nl'));
    // Once the switch settled too: no prompt came back with the new locale.
    await expect(document.queryByRole('dialog')).toBeNull();
    await expect(api.saves).toEqual(['# Shared footer saved']);
    await expect(api.requests).toEqual([
      { id: FRAGMENT.id, locale: 'en', etag: 'v1', data: { content: { mdx: '# Shared footer saved' } } },
    ]);
    await expect((await api.getLocalized(FRAGMENT.id, 'en'))?.localized.content).toEqual({
      mdx: '# Shared footer saved',
    });
  },
};

/** Replacing the host editor leaves its outstanding write bound to the old fragment. */
export const LateSaveBelongsToItsFragment: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <ReplacingFragmentHost />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('The story needs its delayed API.');
    const delayed = api;
    await userEvent.type(surface, ' pending');
    const saving = flushOpenEditor();
    try {
      await waitFor(() => expect(status(canvas)).toHaveTextContent('Saving'));
      await userEvent.clear(surface);
      await userEvent.type(surface, '# Shared footer');
      await userEvent.click(canvas.getByRole('button', { name: 'Replace host editor' }));
      await waitFor(() =>
        expect(canvas.getByRole('textbox', { name: 'Fragment markdown' })).toHaveValue('# Shared header'),
      );
    } finally {
      delayed.finish();
      await saving;
    }
    await expect(await saving).toEqual({ ok: false, message: 'Could not save editor changes.' });
    await waitFor(() => expect(status(canvas)).toHaveTextContent('No unsaved changes.'));
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await expect(api.requests).toEqual([
      { id: FRAGMENT.id, locale: 'en', etag: 'v1', data: { content: { mdx: '# Shared footer pending' } } },
    ]);
    await expect((await api.getLocalized('shared-header', 'en'))?.localized.etag).toBe('header-v1');
  },
};

/** Continue editing revokes the navigation intent even while its draft save is in flight. */
export const ContinueEditingDuringNavigationSave: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('The story needs its delayed API.');
    const delayed = api;
    await userEvent.type(surface, ' saved');
    await userEvent.click(canvas.getByRole('button', { name: /^Back to/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Save and go back' }));
    await waitFor(() => expect(status(canvas)).toHaveTextContent('Saving'));
    await userEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    delayed.finish();
    await waitFor(() => expect(status(canvas)).toHaveTextContent('All changes saved.'));
    await expect(canvas.queryByTestId('dest-page')).toBeNull();
    await expect(screen.queryByRole('dialog')).toBeNull();
    await expect(api.saves).toEqual(['# Shared footer saved']);
    await expect(api.requests).toEqual([
      { id: FRAGMENT.id, locale: 'en', etag: 'v1', data: { content: { mdx: '# Shared footer saved' } } },
    ]);
  },
};

/** Cancel also revokes a locale intent during either its own save or an independent host flush. */
async function cancelLocaleSave(canvasElement: HTMLElement, hostSave: boolean) {
  const { canvas, surface } = await openEditor(canvasElement);
  if (!(api instanceof DelayedContentAPI)) throw new Error('The story needs its delayed API.');
  const delayed = api;
  const document = within(canvasElement.ownerDocument.body);
  await userEvent.type(surface, ' saved');
  await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
  await document.findByRole('option', { name: 'nl' });
  await waitFor(() => expect(document.getByRole('option', { name: 'en' })).toHaveFocus());
  await userEvent.keyboard('{ArrowDown}{Enter}');
  await document.findByRole('heading', { name: 'Save changes to shared-footer?' });
  let flush: ReturnType<typeof flushOpenEditor> | undefined;
  if (hostSave) {
    flush = flushOpenEditor();
  } else {
    await userEvent.click(document.getByRole('button', { name: 'Save & Continue' }));
  }
  await waitFor(() => expect(status(canvas)).toHaveTextContent('Saving'));
  await expect(document.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  await userEvent.click(document.getByRole('button', { name: 'Cancel' }));
  delayed.finish();
  await flush;
  await waitFor(() => expect(status(canvas)).toHaveTextContent('All changes saved.'));
  await expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
  await expect(document.queryByRole('dialog')).toBeNull();
  await expect(api.saves).toEqual(['# Shared footer saved']);
  await expect(api.requests).toEqual([
    { id: FRAGMENT.id, locale: 'en', etag: 'v1', data: { content: { mdx: '# Shared footer saved' } } },
  ]);
}

export const CancelDuringLocaleSave: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: ({ canvasElement }) => cancelLocaleSave(canvasElement, false),
};

export const CancelDuringHostSave: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: ({ canvasElement }) => cancelLocaleSave(canvasElement, true),
};

/** A host flush completes an outstanding route intent once the draft is clean, with one write. */
export const NavigationWaitsForHostSave: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('The story needs its delayed API.');
    const delayed = api;
    await userEvent.type(surface, ' saved');
    await userEvent.click(canvas.getByRole('button', { name: /^Back to/ }));
    await screen.findByRole('heading', { name: 'Save changes to shared-footer?' });
    const flush = flushOpenEditor();
    await waitFor(() => expect(status(canvas)).toHaveTextContent('Saving'));
    delayed.finish();
    await flush;
    await expect(await canvas.findByTestId('dest-page')).toBeVisible();
    await expect(api.saves).toEqual(['# Shared footer saved']);
    await expect(api.requests).toEqual([
      { id: FRAGMENT.id, locale: 'en', etag: 'v1', data: { content: { mdx: '# Shared footer saved' } } },
    ]);
  },
};

/** A Dutch draft must use the Dutch destination and etag without changing English. */
export const TranslatedSaveUsesItsIdentity: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas } = await openEditor(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('The story needs its delayed API.');
    const delayed = api;
    await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
    await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'nl' }));
    await waitFor(() => expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('nl'));
    const surface = await canvas.findByRole('textbox', { name: 'Fragment markdown' });
    await waitFor(() => expect(surface).toHaveValue('# Voettekst'));
    await userEvent.type(surface, ' bijgewerkt');
    await userEvent.click(saveButton(canvas));
    await waitFor(() => expect(api.requests).toHaveLength(1));
    delayed.finish();
    await waitFor(() => expect(saveBadge(canvas)).toHaveTextContent('Saved'));
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await expect(api.requests).toEqual([
      { id: FRAGMENT.id, locale: 'nl', etag: 'nl-v1', data: { content: { mdx: '# Voettekst bijgewerkt' } } },
    ]);
    await expect((await api.getLocalized(FRAGMENT.id, 'en'))?.localized.content).toEqual({ mdx: '# Shared footer' });
    await expect((await api.getLocalized(FRAGMENT.id, 'nl'))?.localized.content).toEqual({
      mdx: '# Voettekst bijgewerkt',
    });
  },
};

/** A clean locale read stays pending while the author edits and requests another locale. */
class DelayedLocaleContentAPI extends DelayedContentAPI {
  localeReply = Promise.withResolvers<void>();
  localeRequested = false;
  localeReplyCompleted = false;

  override async getSitesConfig() {
    return {
      sites: { default: { locales: ['en', 'nl', 'de'], defaultLocale: 'en' } },
      globalLocales: ['en', 'nl', 'de'],
    };
  }

  override async getLocalized(id: string, locale: string) {
    if (locale === 'nl') {
      this.localeRequested = true;
      await this.localeReply.promise;
    }
    const entry = await super.getLocalized(id, locale);
    if (locale === 'nl') this.localeReplyCompleted = true;
    return entry;
  }
}

/** A stale Dutch load must leave the English draft and the newer German prompt intact. */
export const DelayedLocaleLoadPreservesNewPrompt: Story = {
  beforeEach: () => installStoryApi(new DelayedLocaleContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedLocaleContentAPI)) throw new Error('The story needs its delayed locale API.');
    const delayed = api;
    const body = within(canvasElement.ownerDocument.body);
    try {
      await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
      await userEvent.click(await body.findByRole('option', { name: 'nl' }));
      await waitFor(() => expect(delayed.localeRequested).toBe(true));
      await userEvent.type(surface, ' edited while Dutch loads');
      await localeListClosed();
      await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
      await clickWhenInteractive(() => body.getByRole('option', { name: 'de' }));
      await expect(await screen.findByRole('heading', { name: 'Save changes to shared-footer?' })).toBeVisible();
      delayed.localeReply.resolve();
      await waitFor(() => expect(delayed.localeReplyCompleted).toBe(true));
      await expect(surface).toHaveValue('# Shared footer edited while Dutch loads');
      await expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
      await expect(screen.getByRole('heading', { name: 'Save changes to shared-footer?' })).toBeVisible();
      await expect(screen.getByRole('button', { name: 'Save & Continue' })).not.toHaveAttribute('aria-disabled');
      await expect(api.requests).toHaveLength(0);
    } finally {
      delayed.localeReply.resolve();
    }
  },
};

/** Host Publish must leave discarded English text off the branch while Dutch is still loading. */
export const LocaleDiscardPreventsHostWrite: Story = {
  beforeEach: () => installStoryApi(new DelayedLocaleContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedLocaleContentAPI)) throw new Error('The story needs its delayed locale API.');
    const delayed = api;
    try {
      await userEvent.type(surface, ' discarded draft');
      await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
      await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'nl' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(delayed.localeRequested).toBe(true));
      const pending = flushOpenEditor();
      if (delayed.release) delayed.finish();
      const result = await pending;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await expect(result).toEqual({ ok: true });
      await expect(api.requests).toHaveLength(0);
      await expect((await api.getLocalized(FRAGMENT.id, 'en'))?.localized.content).toEqual({ mdx: '# Shared footer' });
      delayed.localeReply.resolve();
      await waitFor(() =>
        expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('nl'),
      );
      await expect(canvas.getByRole('textbox', { name: 'Fragment markdown' })).toHaveValue('# Voettekst');
    } finally {
      delayed.localeReply.resolve();
    }
  },
};

/** A host subscriber reads the real registration on every dirty-change event. */
function HostDirtyStatus() {
  const [dirty, setDirty] = useState(isOpenEditorDirty);
  useEffect(() => {
    const sync = () => setDirty(isOpenEditorDirty());
    window.addEventListener(EDITOR_DIRTY_CHANGED_EVENT, sync);
    sync();
    return () => window.removeEventListener(EDITOR_DIRTY_CHANGED_EVENT, sync);
  }, []);
  return <p data-testid="host-dirty">{dirty ? 'Host sees unsaved edits' : 'Host sees no unsaved edits'}</p>;
}

/** Cancelling a replacement locale restores the visible draft before any host flush. */
export const HostDirtyRestoredAfterRevokedLocale: Story = {
  beforeEach: () => installStoryApi(new DelayedLocaleContentAPI(), { hosted: true }),
  render: () => (
    <>
      <HostDirtyStatus />
      <FragmentEditorRoute entry={FROM_PAGE} />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    if (!(api instanceof DelayedLocaleContentAPI)) throw new Error('The story needs its delayed locale API.');
    const delayed = api;
    const body = within(canvasElement.ownerDocument.body);
    try {
      await userEvent.type(surface, ' visible draft');
      await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
      await userEvent.click(await body.findByRole('option', { name: 'nl' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(delayed.localeRequested).toBe(true));
      await expect(canvas.getByTestId('host-dirty')).toHaveTextContent('Host sees no unsaved edits');
      await localeListClosed();
      await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
      await clickWhenInteractive(() => body.getByRole('option', { name: 'de' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
      await expect(canvas.getByTestId('host-dirty')).toHaveTextContent('Host sees unsaved edits');
      delayed.localeReply.resolve();
      await waitFor(() => expect(delayed.localeReplyCompleted).toBe(true));
      await expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
      await expect(surface).toHaveValue('# Shared footer visible draft');
      await expect(api.requests).toHaveLength(0);
      await expect((await api.getLocalized(FRAGMENT.id, 'en'))?.localized.content).toEqual({ mdx: '# Shared footer' });
    } finally {
      delayed.localeReply.resolve();
    }
  },
};

/** The locale read fails without issuing any save. */
class FailedLocaleContentAPI extends FragmentContentAPI {
  override async getSitesConfig() {
    return { sites: { default: { locales: ['en', 'nl'], defaultLocale: 'en' } }, globalLocales: ['en', 'nl'] };
  }
  override async getLocalized(id: string, locale: string) {
    if (locale === 'nl') throw new Error('Locale unavailable');
    return super.getLocalized(id, locale);
  }
}

export const CleanLocaleReadError: Story = {
  beforeEach: () => installStoryApi(new FailedLocaleContentAPI(), { hosted: true }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
  play: async ({ canvasElement }) => {
    const { canvas } = await openEditor(canvasElement);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
    await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'nl' }));
    await expect(await screen.findByRole('heading', { name: 'Locale Switch Failed' })).toBeVisible();
    await expect(screen.getByText('Failed to switch locale. Please try again.')).toBeVisible();
    await expect(screen.queryByRole('heading', { name: 'Save Failed' })).not.toBeInTheDocument();
    await expect(api.requests).toHaveLength(0);
  },
};

export const DirtyLocaleReadError: Story = {
  beforeEach: () => installStoryApi(new FailedLocaleContentAPI(), { hosted: true }),
  render: () => (
    <>
      <HostDirtyStatus />
      <FragmentEditorRoute entry={FROM_PAGE} />
    </>
  ),
  play: async ({ canvasElement }) => {
    const { canvas, surface } = await openEditor(canvasElement);
    await userEvent.type(surface, ' recoverable draft');
    await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
    await userEvent.click(await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'nl' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await expect(await screen.findByRole('heading', { name: 'Locale Switch Failed' })).toBeVisible();
    await expect(screen.getByText('Failed to switch locale. Your changes are still here.')).toBeVisible();
    await expect(canvas.getByTestId('host-dirty')).toHaveTextContent('Host sees unsaved edits');
    await expect(api.requests).toHaveLength(0);
  },
};

/** Independent read/write gates reproduce explicit-save ownership without altering editor state. */
class ExplicitSaveContentAPI extends DelayedLocaleContentAPI {
  writeReply = Promise.withResolvers<void>();
  writeRequested = false;
  constructor(readonly outcome: 'conflict' | 'error' | 'success') {
    super();
  }
  override async updateLocalized(input: UpdateInput) {
    this.writeRequested = true;
    this.recordSave(input);
    await this.writeReply.promise;
    if (this.outcome === 'error') throw new Error('Explicit save unavailable');
    if (this.outcome === 'conflict') {
      return { success: false, reason: 'stale_write' as const, currentEtag: 'theirs' };
    }
    return this.completeSave(input);
  }
}

function explicitSaveRace(outcome: 'conflict' | 'error' | 'success', errorFirst = false, keyboard = false): Story {
  return {
    beforeEach: () =>
      installStoryApi(new ExplicitSaveContentAPI(outcome), keyboard ? { hosted: false } : { hosted: true }),
    render: () => (
      <>
        <HostDirtyStatus />
        <FragmentEditorRoute entry={FROM_PAGE} keyboard={keyboard} />
      </>
    ),
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const body = within(canvasElement.ownerDocument.body);
      const surface = keyboard
        ? await waitFor(() => {
            const editable = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
            if (!editable) throw new Error('Waiting for the production MDX keyboard surface');
            return editable;
          })
        : (await openEditor(canvasElement)).surface;
      if (!(api instanceof ExplicitSaveContentAPI)) throw new Error('Missing ordered read/write fixture');
      const delayed = api;
      try {
        await userEvent.click(surface);
        await userEvent.type(surface, ' explicitly saved draft');
        await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
        await userEvent.click(await body.findByRole('option', { name: 'nl' }));
        await userEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
        await waitFor(() => expect(delayed.localeRequested).toBe(true));
        await expect(canvas.getByTestId('host-dirty')).toHaveTextContent('Host sees no unsaved edits');
        if (keyboard) await userEvent.keyboard('{Control>}s{/Control}');
        else await userEvent.click(saveButton(canvas));
        await waitFor(() => expect(delayed.writeRequested).toBe(true));
        if (errorFirst) {
          delayed.writeReply.resolve();
          await expect(await screen.findByRole('heading', { name: 'Save Failed' })).toBeVisible();
        }
        delayed.localeReply.resolve();
        await waitFor(() => expect(delayed.localeReplyCompleted).toBe(true));
        await expect(await canvas.findByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
        await expect(canvas.getByTestId('host-dirty')).toHaveTextContent('Host sees unsaved edits');
        if (!errorFirst) {
          await expect(status(canvas)).toHaveTextContent('Saving…');
          delayed.writeReply.resolve();
        }
        if (outcome === 'conflict')
          await expect(
            await screen.findByRole('dialog', { name: 'This fragment changed while you were editing' }),
          ).toBeVisible();
        else if (outcome === 'error')
          await expect(await screen.findByRole('heading', { name: 'Save Failed' })).toBeVisible();
        else {
          await waitFor(() => expect(saveBadge(canvas)).toHaveTextContent('Saved'));
          await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
        }
        if (keyboard) await expect(surface).toHaveTextContent('explicitly saved draft');
        else await expect(surface).toHaveValue('# Shared footer explicitly saved draft');
        await expect((await delayed.getLocalized(FRAGMENT.id, 'en'))?.localized.content).toEqual({
          mdx: outcome === 'success' ? '# Shared footer explicitly saved draft' : '# Shared footer',
        });
        await expect((await delayed.getLocalized(FRAGMENT.id, 'nl'))?.localized.content).toEqual({
          mdx: '# Voettekst',
        });
      } finally {
        delayed.localeReply.resolve();
        delayed.writeReply.resolve();
      }
    },
  };
}

export const ExplicitSaveBeforeLocaleConflict: Story = explicitSaveRace('conflict');
export const ExplicitSaveBeforeLocaleError: Story = explicitSaveRace('error');
export const ExplicitSaveBeforeLocaleSuccess: Story = explicitSaveRace('success');
export const ExplicitSaveErrorBeforeLocale: Story = explicitSaveRace('error', true);
/** Uses the production BaseMDXEditor document shortcut, which CMSMDXEditor forwards through unchanged. */
export const StandaloneKeyboardSaveBeforeLocale: Story = explicitSaveRace('error', false, true);

/** Diff compares the editor with the saved text: equal on open, one changed line after an edit, re-baselined by a save. */
export const DiffComparesWithTheSavedText: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: false }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} keyboard />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const editable = () =>
      waitFor(() => {
        const surface = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
        if (!surface) throw new Error('Waiting for the MDX surface');
        return surface;
      });
    const mode = (title: string) => {
      const toggle = canvasElement.querySelector<HTMLElement>(`[aria-label="${title}"]`);
      if (!toggle) throw new Error(`No ${title} toggle`);
      return userEvent.click(toggle);
    };
    const expectDiff = async (saved: string, changedLines: number) => {
      await mode('Diff mode');
      await waitFor(async () => {
        await expect(canvasElement.querySelector('.cm-merge-a .cm-content')?.textContent).toBe(saved);
        await expect(canvasElement.querySelectorAll('.cm-merge-b .cm-changedLine')).toHaveLength(changedLines);
      });
      await mode('Rich text');
    };
    await editable();
    await expectDiff('# Shared footer', 0);
    const heading = (await editable()).querySelector('h1');
    if (!heading) throw new Error('No heading in the fragment');
    await userEvent.type(heading, ' edited');
    await expectDiff('# Shared footer', 1);
    await userEvent.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(api.saves).toEqual(['# Shared footer edited']));
    await waitFor(() => expect(saveBadge(canvas)).toHaveTextContent('Saved'));
    await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
    await expectDiff('# Shared footer edited', 0);
  },
};

/** Switching to Diff and back keeps the edit history: the toolbar Undo stays armed and the shortcut takes the word out. */
export const UndoSurvivesTheDiffView: Story = {
  beforeEach: () => installStoryApi(new FragmentContentAPI(), { hosted: false }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} keyboard />,
  play: async ({ canvasElement }) => {
    const heading = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLElement>('[contenteditable="true"] h1');
      if (!found) throw new Error('Waiting for the fragment heading');
      return found;
    });
    const mode = async (label: string) => {
      const toggle = canvasElement.querySelector<HTMLElement>(`[aria-label="${label}"]`);
      if (!toggle) throw new Error(`No ${label} toggle`);
      await userEvent.click(toggle);
    };
    const undoButton = () => {
      const found = canvasElement.querySelector<HTMLElement>('[aria-label^="Undo"]');
      if (!found) throw new Error('No Undo button');
      return found;
    };
    await userEvent.type(heading, ' edited');
    await expect(heading).toHaveTextContent('Shared footer edited');
    await waitFor(() => expect(undoButton()).toBeEnabled());
    await mode('Diff mode');
    await waitFor(() => expect(canvasElement.querySelector('.cm-merge-b')).not.toBeNull());
    await mode('Rich text');
    await waitFor(() => expect(undoButton()).toBeEnabled());
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
    await userEvent.keyboard(`{${modifier}>}z{/${modifier}}`);
    await waitFor(() => expect(heading).toHaveTextContent(/^Shared footer$/));
  },
};

/** A fragment whose body sits inside a component, so typing happens in a nested editor. */
class NestedBodyContentAPI extends FragmentContentAPI {
  constructor() {
    super();
    this.entries.set(`${FRAGMENT.id}/en`, {
      ...FRAGMENT,
      localized: { ...FRAGMENT.localized, content: { mdx: '<Group>\n  Inside body\n</Group>' } },
    });
  }
}

/** Undo after Diff reaches the component body that was being edited, not only the document's top level. */
export const UndoInAComponentBodySurvivesTheDiffView: Story = {
  beforeEach: () => installStoryApi(new NestedBodyContentAPI(), { hosted: false }),
  render: () => <FragmentEditorRoute entry={FROM_PAGE} keyboard />,
  play: async ({ canvasElement }) => {
    const body = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLElement>('[contenteditable="true"] [contenteditable="true"]');
      if (!found?.textContent?.includes('Inside body')) throw new Error('Waiting for the component body');
      return found;
    });
    const mode = async (label: string) => {
      const toggle = canvasElement.querySelector<HTMLElement>(`[aria-label="${label}"]`);
      if (!toggle) throw new Error(`No ${label} toggle`);
      await userEvent.click(toggle);
    };
    await userEvent.type(body, ' edited');
    await expect(body).toHaveTextContent('Inside body edited');
    await mode('Diff mode');
    await waitFor(() => expect(canvasElement.querySelector('.cm-merge-b')).not.toBeNull());
    await mode('Rich text');
    const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control';
    await userEvent.keyboard(`{${modifier}>}z{/${modifier}}`);
    await waitFor(() => expect(body).toHaveTextContent(/^Inside body$/));
    // The document follows the body: once the word is undone there is nothing left to save.
    await waitFor(() => expect(isOpenEditorDirty()).toBe(false));
  },
};

/** Without a saved text (the page editor), Diff compares with the loaded document as the editor writes it. */
export const DiffOfAnUneditedNonCanonicalDocumentIsEmpty: Story = {
  render: () => (
    <BaseMDXEditor
      value={'Title\n=====\n\n+ one\n+ two\n\n__strong__ and <https://a.b>\n\n***\n'}
      onChange={() => {}}
    />
  ),
  play: async ({ canvasElement }) => {
    const toggle = await waitFor(() => {
      const found = canvasElement.querySelector<HTMLElement>('[aria-label="Diff mode"]');
      if (!found) throw new Error('Waiting for the Diff mode toggle');
      return found;
    });
    await userEvent.click(toggle);
    await waitFor(async () => {
      await expect(canvasElement.querySelector('.cm-merge-a .cm-content')?.textContent).toBe(
        'Title=====+ one+ two__strong__ and <https://a.b>***',
      );
      await expect(canvasElement.querySelectorAll('.cm-merge-b .cm-changedLine')).toHaveLength(0);
    });
  },
};

function ReopeningFragmentHost({ wholeApp = false }: { wholeApp?: boolean }) {
  const [generation, setGeneration] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setGeneration((value) => value + 1)}>
        Reopen fragment
      </button>
      {wholeApp ? <CmsSpaApp key={generation} /> : <FragmentEditorRoute key={generation} entry={FROM_PAGE} keyboard />}
    </>
  );
}

/** A fresh QueryClient and the actual MDX surface must read the write that finishes after the previous editor unmounted. */
export const ReopenAfterPendingSave: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: false }),
  render: () => <ReopeningFragmentHost />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('Missing delayed write fixture.');
    const delayed = api;
    const editable = () => {
      const surface = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
      if (!surface) throw new Error('Waiting for the MDX surface.');
      return surface;
    };
    try {
      const original = await waitFor(editable);
      await userEvent.clear(original);
      await userEvent.type(original, 'Saved before reopening');
      await userEvent.click(saveButton(canvas));
      await waitFor(() => expect(delayed.requests).toHaveLength(1));
      await userEvent.click(canvas.getByRole('button', { name: 'Reopen fragment' }));
      await expect(canvas.getByText('Finishing previous save…')).toBeVisible();
      await expect(canvasElement.querySelector('[contenteditable="true"]')).toBeNull();
      await expect(canvas.getByRole('button', { name: 'Back to page' })).toBeEnabled();
      await expect(await flushOpenEditor()).toEqual({ ok: false, message: 'Fragment changes are still loading.' });
      delayed.finish();
      const reopened = await waitFor(editable);
      await expect(reopened).not.toBe(original);
      await expect(reopened).toHaveTextContent('Saved before reopening');
      const stored = await delayed.getLocalized(FRAGMENT.id, 'en');
      await expect(stored?.localized.content).toEqual({ mdx: delayed.saves[0] });
      await userEvent.type(reopened, ' and edited again');
      await userEvent.click(saveButton(canvas));
      await waitFor(() => expect(delayed.requests).toHaveLength(2));
      await expect(delayed.requests[1]?.etag).toBe(stored?.localized.etag);
      delayed.finish();
      await waitFor(() => expect(saveBadge(canvas)).toHaveTextContent('Saved'));
      await expect(saveButton(canvas)).toHaveAttribute('aria-disabled', 'true');
      await expect(editable()).toHaveTextContent('and edited again');
      await expect((await delayed.getLocalized(FRAGMENT.id, 'en'))?.localized.content).toEqual({
        mdx: delayed.saves[1],
      });
      await expect(canvas.queryByTestId('dest-page')).toBeNull();
    } finally {
      while (delayed.release) delayed.finish();
    }
  },
};

/** The page's setTimeout as the browser types it (the test types also declare Bun's, which returns a Timer). */
interface BrowserTimers {
  setTimeout: (handler: TimerHandler, timeout?: number) => number;
}

/**
 * The previous save never answers within the wait: the screen says so and offers Try again. No editor is coming until
 * then, so an embedding shell's toolbar lets the fragment's places go; Try again holds them again while it waits.
 */
export const SaveWaitFailureLetsTheToolbarPlacesGo: Story = {
  beforeEach: () => installStoryApi(new DelayedContentAPI(), { hosted: false }),
  render: () => <ReopeningFragmentHost />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    if (!(api instanceof DelayedContentAPI)) throw new Error('Missing delayed write fixture.');
    const delayed = api;
    const timers: BrowserTimers = window;
    const original = timers.setTimeout;
    // The wait's 30 s deadline passes at once; every other timer keeps its delay.
    const deadline = spyOn(timers, 'setTimeout').mockImplementation((handler, ms) =>
      original(handler, ms === 30_000 ? 0 : ms),
    );
    try {
      const surface = await waitFor(() => {
        const found = canvasElement.querySelector<HTMLElement>('[contenteditable="true"]');
        if (!found) throw new Error('Waiting for the MDX surface.');
        return found;
      });
      await userEvent.type(surface, ' changed');
      await userEvent.click(saveButton(canvas));
      await waitFor(() => expect(delayed.requests).toHaveLength(1));
      await userEvent.click(canvas.getByRole('button', { name: 'Reopen fragment' }));
      await expect(await canvas.findByRole('alert')).toHaveTextContent('The previous save has not finished.');
      // Reported from the failure screen's effect, which can run after the alert is found.
      await waitFor(() => expect(openEditorChrome().noPage).toBe(true));
      deadline.mockRestore();
      await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(openEditorChrome().noPage).toBeUndefined());
    } finally {
      deadline.mockRestore();
      while (delayed.release) delayed.finish();
    }
  },
};

/** The actual app entry rebuilds its query client and access wrapper when its host changes the mount key. */
export const ReopenWholeCmsAppDuringSave: Story = {
  ...ReopenAfterPendingSave,
  beforeEach: () => {
    const restore = installStoryApi(new DelayedContentAPI(), { hosted: false });
    configureUI({
      ...getUIConfig(),
      contentClient: api,
      locales: { list: ['en'], defaultLocale: 'en' },
      memoryRouter: { initialPath: FROM_PAGE, onNavigate() {}, subscribe: () => () => {} },
    });
    return restore;
  },
  render: () => <ReopeningFragmentHost wholeApp />,
};

/** A fragment whose preview is taller than the screen. */
const TALL_FRAGMENT: LocalizedEntry = {
  ...FRAGMENT,
  localized: {
    ...FRAGMENT.localized,
    content: { mdx: Array.from({ length: 40 }, (_, n) => `Footer line ${n + 1}.`).join('\n\n') },
  },
};

/** On a phone the live preview sits under the editor at full width, and however tall it is, the editor keeps half the row. */
export const PhonePreviewSitsUnderTheEditor: Story = {
  parameters: {
    viewport: { options: { phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } } } },
  },
  globals: { viewport: { value: 'phone390', isRotated: false } },
  beforeEach: () => {
    const tall = new FragmentContentAPI();
    tall.entries.set(`${FRAGMENT.id}/en`, TALL_FRAGMENT);
    const restore = installStoryApi(tall, { hosted: false });
    return () => {
      localStorage.removeItem('conloca.mdxeditor.previewOpen');
      restore();
    };
  },
  render: () => <FragmentEditorRoute entry={FROM_LIST} />,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
    const { canvas, surface } = await openEditor(canvasElement);
    // A phone's header folds its actions behind More actions.
    await userEvent.click(canvas.getByRole('button', { name: 'More actions' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Show live preview' }));
    const frame = await canvas.findByTitle('Fragment preview', {}, { timeout: 10_000 });
    const editor = surface.closest('.conloca-mdx-editor-surround');
    const row = editor?.parentElement;
    const preview = [...(row?.children ?? [])].find((child) => child.contains(frame));
    if (!editor || !row || !preview) throw new Error('The editor row has no editor or preview.');
    await waitFor(() => expect(preview.scrollHeight).toBeGreaterThan(preview.clientHeight));
    await expect(editor.getBoundingClientRect().height).toBeGreaterThanOrEqual(row.getBoundingClientRect().height / 2);
    await expect(preview.getBoundingClientRect().width).toBe(row.getBoundingClientRect().width);
    await expect(preview.getBoundingClientRect().top).toBeGreaterThanOrEqual(editor.getBoundingClientRect().bottom);
  },
};

/**
 * A wide route keeps desktop formatting visible when preview halves only the editor surface; in that narrow surface the
 * toolbar is one row that scrolls sideways, so every control stays reachable by pointer and clear of the text.
 */
function widePreviewKeepsFormattingToolbar(width: 768 | 1000 | 1280): Story {
  const value = `wide${width}`;
  return {
    parameters: {
      viewport: { options: { [value]: { name: `Wide ${width}`, styles: { width: `${width}px`, height: '700px' } } } },
    },
    globals: { viewport: { value, isRotated: false } },
    beforeEach: () => {
      localStorage.removeItem('conloca.mdxeditor.previewOpen');
      const restore = installStoryApi(new FragmentContentAPI(), { hosted: false });
      return () => {
        localStorage.removeItem('conloca.mdxeditor.previewOpen');
        restore();
      };
    },
    render: () => <FragmentEditorRoute entry={FROM_LIST} production />,
    play: async ({ canvasElement }) => {
      await waitFor(() => expect(document.documentElement.clientWidth).toBe(width));
      const canvas = within(canvasElement);
      const editable = await canvas.findByRole('textbox', { name: 'editable markdown' }, { timeout: 10_000 });
      const toolbar = canvas.getByRole('toolbar');
      await userEvent.click(canvas.getByRole('button', { name: 'Show live preview' }));
      await canvas.findByTitle('Fragment preview', {}, { timeout: 10_000 });
      const editor = editable.closest<HTMLElement>('.conloca-mdx-editor-surround');
      if (!editor) throw new Error('The wide preview has no editor surface.');
      await waitFor(() => expect(editor.getBoundingClientRect().width).toBeLessThanOrEqual(width / 2));
      await expect(toolbar).toBeVisible();
      await expect(canvas.queryByRole('button', { name: 'Show formatting tools' })).not.toBeInTheDocument();
      await expectToolbarReachable(toolbar, editable);
    },
  };
}

export const WidePreviewKeepsFormattingToolbar = widePreviewKeepsFormattingToolbar(1000);
export const TabletPreviewKeepsFormattingReachable = widePreviewKeepsFormattingToolbar(768);
export const DesktopPreviewKeepsFormattingReachable = widePreviewKeepsFormattingToolbar(1280);

/** A fragment whose name is longer than any header row. */
const LONG_NAME =
  'pricing-page-footer-with-the-legal-links-the-newsletter-signup-the-social-icons-the-cookie-notice-and-the-contact-details-for-every-region-we-sell-in';

/** The embedding application's draft tools: a live header then carries the page draft menu too. */
const DRAFT_TOOLS = {
  listConflicts: async () => [],
  resolveConflict: async () => ({ ok: true }),
  discardPage: async () => ({ ok: true }),
  listVersions: async () => [],
  restoreVersion: async () => ({ ok: true, kept: [] }),
  listPageNotes: async () => [],
} satisfies DraftToolsHost;

const HEADER_VIEWPORTS = {
  viewport: {
    options: {
      phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      tablet768: { name: 'Tablet 768', styles: { width: '768px', height: '1024px' } },
      laptop1024: { name: 'Laptop 1024', styles: { width: '1024px', height: '768px' } },
      desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' } },
    },
  },
};
type HeaderViewport = keyof typeof HEADER_VIEWPORTS.viewport.options;

/** A live fragment with a long name and the page draft menu, its preview open or closed. */
function installLongLiveFragment(preview: 'open' | 'closed') {
  return () => {
    if (preview === 'open') localStorage.setItem('conloca.mdxeditor.previewOpen', '1');
    const next = new FragmentContentAPI();
    next.entries.set(`${FRAGMENT.id}/en`, { ...FRAGMENT, localized: { ...FRAGMENT.localized, name: LONG_NAME } });
    const restore = installStoryApi(next, { hosted: true });
    live = createFakeDocChannel({ mdx: FRAGMENT.localized.content.mdx });
    configureUI({ ...getUIConfig(), docChannel: live.channel, draftTools: DRAFT_TOOLS, siteId: FRAGMENT.site });
    return () => {
      localStorage.removeItem('conloca.mdxeditor.previewOpen');
      restore();
    };
  };
}

const viewportWidth = (size: HeaderViewport) =>
  Number.parseInt(HEADER_VIEWPORTS.viewport.options[size].styles.width, 10);

/**
 * At any width, preview open or closed, the header is one row: the title ends in an ellipsis and every control on the
 * row shares its line, so the header is as tall as its tallest control and the row's padding.
 */
function liveHeaderStaysOneRow(size: HeaderViewport, preview: 'open' | 'closed'): Story {
  return {
    parameters: HEADER_VIEWPORTS,
    globals: { viewport: { value: size, isRotated: false } },
    beforeEach: installLongLiveFragment(preview),
    render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
    play: async ({ canvasElement }) => {
      await waitFor(() => expect(document.documentElement.clientWidth).toBe(viewportWidth(size)));
      await openLiveEditor(canvasElement);
      await document.fonts.ready;
      const heading = within(canvasElement).getByRole('heading', { name: /^Edit:/, level: 1 });
      const header = heading.closest('header');
      if (!header) throw new Error('The title is not in a header.');
      const controls = [...header.querySelectorAll<HTMLElement>('button, a, [role="combobox"]')].filter((control) =>
        control.checkVisibility(),
      );
      await expect(controls.length).toBeGreaterThan(1);
      const middles = controls.map((control) => {
        const rect = control.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
      await expect(Math.max(...middles) - Math.min(...middles), 'every control on one line').toBeLessThanOrEqual(2);
      const tallest = Math.max(...controls.map((control) => control.getBoundingClientRect().height));
      // The row's 8px padding above and below its tallest control.
      await expect(Math.abs(header.getBoundingClientRect().height - (tallest + 16))).toBeLessThanOrEqual(2);
      await expect(heading.scrollWidth).toBeGreaterThan(heading.clientWidth);
      await expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
    },
  };
}

export const HeaderOneRowAt390 = liveHeaderStaysOneRow('phone390', 'closed');
export const HeaderOneRowAt390WithPreview = liveHeaderStaysOneRow('phone390', 'open');
export const HeaderOneRowAt768 = liveHeaderStaysOneRow('tablet768', 'closed');
export const HeaderOneRowAt768WithPreview = liveHeaderStaysOneRow('tablet768', 'open');
export const HeaderOneRowAt1024 = liveHeaderStaysOneRow('laptop1024', 'closed');
export const HeaderOneRowAt1024WithPreview = liveHeaderStaysOneRow('laptop1024', 'open');
export const HeaderOneRowAt1280 = liveHeaderStaysOneRow('desktop1280', 'closed');
export const HeaderOneRowAt1280WithPreview = liveHeaderStaysOneRow('desktop1280', 'open');

/**
 * Beside an open preview the empty "select a component" panel goes, so the text keeps the half the preview leaves it;
 * with the preview closed a desktop keeps the panel.
 */
function previewLeavesTheTextItsHalf(size: 'laptop1024' | 'desktop1280', preview: 'open' | 'closed'): Story {
  return {
    parameters: HEADER_VIEWPORTS,
    globals: { viewport: { value: size, isRotated: false } },
    beforeEach: installLongLiveFragment(preview),
    render: () => <FragmentEditorRoute entry={FROM_PAGE} />,
    play: async ({ canvasElement }) => {
      const width = viewportWidth(size);
      await waitFor(() => expect(document.documentElement.clientWidth).toBe(width));
      const { root } = await openLiveEditor(canvasElement);
      const hint = within(canvasElement).getByText('Select a component to edit its props.');
      const editor = root.closest<HTMLElement>('.conloca-mdx-editor-surround');
      if (!editor) throw new Error('The editor has no surface.');
      if (preview === 'open') {
        await expect(hint).not.toBeVisible();
        await expect(Math.abs(editor.getBoundingClientRect().width - width / 2)).toBeLessThanOrEqual(2);
      } else {
        await expect(hint).toBeVisible();
        await expect(editor.getBoundingClientRect().width).toBe(width - 320);
      }
    },
  };
}

export const PreviewLeavesTheTextItsHalfAt1024 = previewLeavesTheTextItsHalf('laptop1024', 'open');
export const PreviewLeavesTheTextItsHalfAt1280 = previewLeavesTheTextItsHalf('desktop1280', 'open');
export const DesktopWithoutPreviewKeepsThePropsPanel = previewLeavesTheTextItsHalf('desktop1280', 'closed');

/** Holds the fragment read until the story lets it through. */
class HeldReadContentAPI extends FragmentContentAPI {
  readonly read = Promise.withResolvers<void>();

  override async getLocalized(id: string, locale: string) {
    await this.read.promise;
    return super.getLocalized(id, locale);
  }
}
let heldRead = new HeldReadContentAPI();

const LOADING_VIEWPORTS = {
  viewport: {
    options: {
      phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      tablet768: { name: 'Tablet 768', styles: { width: '768px', height: '1024px' } },
      desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' } },
    },
  },
};

/** How the row holding `pane` lays it out beside its siblings. */
function rowDirection(pane: Element) {
  if (!pane.parentElement) throw new Error('The pane is not in a row.');
  return getComputedStyle(pane.parentElement).flexDirection;
}

function expectFragmentBoundary(actual: number, expected: number) {
  return expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
}

/**
 * While the fragment is read, the editor shows its own layout with no loading copy, then the fragment replaces it;
 * the skeleton's header row is as tall as the loaded header with its status line, at any text size, so the body does
 * not move. `embedded`: the shell's toolbar carries the header, so the skeleton draws none and draws the formatting
 * row where the real editor's lands. `textOnly`: the site offers a block component to pages, but the fragment's
 * vocabulary names none; Insert still offers its picture, table, divider and code, so the formatting row and its
 * placeholder both draw it.
 */
const loadingShowsTheEditorSkeleton = (
  size: keyof typeof LOADING_VIEWPORTS.viewport.options,
  text: 100 | 200 = 100,
  preview: 'closed' | 'open' = 'closed',
  embedded = false,
  textOnly = false,
): Story => ({
  parameters: LOADING_VIEWPORTS,
  globals: { viewport: { value: size, isRotated: false } },
  beforeEach: () => {
    const resetText = text === 200 ? largeText() : undefined;
    if (preview === 'open') localStorage.setItem('conloca.mdxeditor.previewOpen', '1');
    heldRead = new HeldReadContentAPI();
    const previousApi = getContentAPIClient();
    const previousUi = getUIConfig();
    setContentAPIClient(heldRead);
    if (embedded) configureUI({ ...previousUi, embeddedChrome: true });
    if (textOnly) {
      setMdxComponents([{ name: 'Callout', kind: 'flow', hasChildren: true, props: [] }]);
      setSiteRender({ vocabulary: defineFragmentComponents({ components: {} }) });
    }
    return () => {
      if (textOnly) {
        setMdxComponents([]);
        setSiteRender({});
      }
      heldRead.read.resolve();
      setContentAPIClient(previousApi);
      configureUI(previousUi);
      resetText?.();
      localStorage.removeItem('conloca.mdxeditor.previewOpen');
    };
  },
  render: () => <FragmentEditorRoute entry={FROM_LIST} production={embedded} />,
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(document.documentElement.clientWidth).toBe(
        Number.parseInt(LOADING_VIEWPORTS.viewport.options[size].styles.width, 10),
      ),
    );
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Loading fragment')).toHaveAttribute('role', 'status');
    await expect(canvasElement.querySelector('[aria-busy="true"] [data-slot="skeleton"]')).toBeVisible();
    await expect(canvas.queryByText('Loading fragment…')).not.toBeInTheDocument();
    // Nothing is reported until the read says what the fragment is: never named by the id in the address.
    await expect(openEditorChrome().page).toBeNull();
    await expect(openEditorChrome().noPage).toBeUndefined();
    const skeletonHeader = canvas.queryByTestId('editor-skeleton-header')?.getBoundingClientRect().height ?? 0;
    await expect(skeletonHeader === 0).toBe(embedded);
    const skeletonTools = canvas.queryByTestId('editor-skeleton-tools')?.getBoundingClientRect();
    await expect(skeletonTools !== undefined).toBe(embedded);
    if (textOnly) {
      const ghost = canvas.getByTestId('editor-skeleton-tools').querySelector('[aria-label="Insert"]');
      await expect(ghost).not.toBeNull();
    }
    const skeletonEditorElement = canvas.getByTestId('editor-skeleton-editor');
    const skeletonPropertiesElement = canvas.getByTestId('editor-skeleton-properties');
    const skeletonEditor = skeletonEditorElement.getBoundingClientRect();
    const skeletonProperties = skeletonPropertiesElement.getBoundingClientRect();
    const skeletonDirection = rowDirection(skeletonEditorElement);
    const skeletonPreview = canvas.queryByTestId('editor-skeleton-preview')?.getBoundingClientRect();
    await expect(skeletonPreview !== undefined).toBe(preview === 'open');
    heldRead.read.resolve();
    const surface = embedded ? (await openLiveEditor(canvasElement)).root : (await openEditor(canvasElement)).surface;
    if (embedded) await waitFor(() => expect(openEditorChrome().page?.title).toBe('Shared footer'));
    else await expect(openEditorChrome().page).toBeNull();
    // The skeleton is gone; an open preview may still be busy with its own render.
    await expect(canvas.queryByText('Loading fragment')).not.toBeInTheDocument();
    await expectFragmentBoundary(
      canvasElement.querySelector('header')?.getBoundingClientRect().height ?? 0,
      skeletonHeader,
    );
    const editor = surface.closest<HTMLElement>('.conloca-mdx-editor-surround');
    const properties = canvasElement.querySelector<HTMLElement>('.conloca-jsx-props-panel');
    if (!editor || !properties) throw new Error('The loaded fragment has no editor or properties pane.');
    const editorRect = editor.getBoundingClientRect();
    const propertiesRect = properties.getBoundingClientRect();
    await expectFragmentBoundary(editorRect.left, skeletonEditor.left);
    await expectFragmentBoundary(editorRect.right, skeletonEditor.right);
    await expectFragmentBoundary(editorRect.top, skeletonEditor.top);
    await expectFragmentBoundary(editorRect.bottom, skeletonEditor.bottom);
    if (skeletonProperties.width === 0) {
      await expectFragmentBoundary(propertiesRect.width, 0);
    } else {
      await expectFragmentBoundary(propertiesRect.left, skeletonProperties.left);
      await expectFragmentBoundary(propertiesRect.right, skeletonProperties.right);
      await expectFragmentBoundary(propertiesRect.top, skeletonProperties.top);
      await expectFragmentBoundary(propertiesRect.bottom, skeletonProperties.bottom);
    }
    await expect(rowDirection(editor)).toBe(skeletonDirection);
    if (textOnly) await expect(canvas.getByRole('button', { name: 'Insert' })).toBeVisible();
    if (skeletonTools) {
      const toolbar = canvasElement.querySelector('.mdxeditor-toolbar-wrap')?.getBoundingClientRect();
      if (!toolbar) throw new Error('The loaded fragment has no formatting row.');
      await expectFragmentBoundary(toolbar.left, skeletonTools.left);
      await expectFragmentBoundary(toolbar.right, skeletonTools.right);
      await expectFragmentBoundary(toolbar.top, skeletonTools.top);
      await expectFragmentBoundary(toolbar.bottom, skeletonTools.bottom);
    }
    if (skeletonPreview) {
      const frame = await canvas.findByTitle('Fragment preview', {}, { timeout: 10_000 });
      const pane = frame.closest<HTMLElement>('.conloca-mdx-editor-surround ~ *');
      if (!pane) throw new Error('The loaded fragment has no preview pane.');
      // Measured once the preview has drawn the fragment, the height its frame grows to.
      await waitFor(() => expect(frame.getBoundingClientRect().height).toBeGreaterThan(0), { timeout: 10_000 });
      const previewRect = pane.getBoundingClientRect();
      await expectFragmentBoundary(editor.getBoundingClientRect().bottom, skeletonEditor.bottom);
      await expectFragmentBoundary(previewRect.left, skeletonPreview.left);
      await expectFragmentBoundary(previewRect.right, skeletonPreview.right);
      await expectFragmentBoundary(previewRect.top, skeletonPreview.top);
      await expectFragmentBoundary(previewRect.bottom, skeletonPreview.bottom);
    }
  },
});
export const LoadingShowsTheEditorSkeleton: Story = loadingShowsTheEditorSkeleton('desktop1280');
export const MatchesTheLoadedHeaderOnAPhone: Story = loadingShowsTheEditorSkeleton('phone390');
export const MatchesTheLoadedHeaderAtLargeText: Story = loadingShowsTheEditorSkeleton('phone390', 200);
export const PreviewOpenKeepsItsPane: Story = loadingShowsTheEditorSkeleton('desktop1280', 100, 'open');
export const PreviewOpenKeepsItsPaneOnAPhone: Story = loadingShowsTheEditorSkeleton('phone390', 100, 'open');
export const MatchesTheLoadedLayoutOnATablet: Story = loadingShowsTheEditorSkeleton('tablet768');
export const PreviewOpenKeepsItsPaneOnATablet: Story = loadingShowsTheEditorSkeleton('tablet768', 100, 'open');
/** Embedded, the fragment has no header row: the skeleton draws the formatting row where the loaded one lands. */
export const EmbeddedMatchesTheLoadedToolsRow: Story = loadingShowsTheEditorSkeleton(
  'desktop1280',
  100,
  'closed',
  true,
);
export const EmbeddedMatchesTheLoadedToolsRowOnAPhone: Story = loadingShowsTheEditorSkeleton(
  'phone390',
  100,
  'closed',
  true,
);
export const EmbeddedMatchesTheLoadedToolsRowOnATablet: Story = loadingShowsTheEditorSkeleton(
  'tablet768',
  100,
  'closed',
  true,
);
export const EmbeddedMatchesTheLoadedToolsRowAtLargeText: Story = loadingShowsTheEditorSkeleton(
  'phone390',
  200,
  'closed',
  true,
);
export const EmbeddedPreviewOpenMatchesTheLoadedToolsRow: Story = loadingShowsTheEditorSkeleton(
  'desktop1280',
  100,
  'open',
  true,
);
/** A fragment whose vocabulary names no block component: Insert is still there, loaded and in its placeholder. */
export const EmbeddedTextOnlyVocabularyMatchesTheLoadedToolsRow: Story = loadingShowsTheEditorSkeleton(
  'desktop1280',
  100,
  'closed',
  true,
  true,
);
