import {
  APIClientError,
  ContentAPIClient,
  type ContentEntry,
  ErrorCodes,
  getContentAPIClient,
  type LocalizedEntry,
  setContentAPIClient,
} from '@conloca/content-api-client';
import type { Config } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { getMdxComponents, setMdxComponents } from '../../mdx-components.js';
import { setSelectedBlock } from '../../selected-block.js';
import { getUIConfig } from '../../ui-config.js';
import { Toaster } from '../toast.js';
import { PageEditorWrapper } from './PageEditorWrapper.js';

/**
 * The page editor as its route mounts it, loading and saving the page through the content API. The API answers in
 * memory and holds each save until the story lets it through, so a story can type while a save is out.
 */

type UpdateInput = Parameters<ContentAPIClient['updateLocalized']>[0];

/** A block that reads its data as the page resolves, as a site's feed does, so resolving the page takes a while. */
const CONFIG: Config = {
  components: {
    Feed: {
      fields: {},
      resolveData: async (data) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return data;
      },
      render: () => <p>Feed</p>,
    },
  },
};

const PAGE: LocalizedEntry = {
  id: 'vx-page',
  type: 'puck',
  kind: 'page',
  site: 'default',
  collection: 'pages',
  localized: {
    locale: 'en',
    pathname: '/page',
    etag: 'v1',
    created: '2026-10-28T00:00:00.000Z',
    modified: '2026-10-28T00:00:00.000Z',
    meta: { title: 'Page' },
    content: {
      puckData: { content: [{ type: 'Feed', props: { id: 'Feed-1' } }], root: { props: { title: 'Page' } } },
    },
  },
};

/** The stored page, with each save held until `release` is called. */
class HeldSaveContentAPI extends ContentAPIClient {
  page = PAGE;
  saves = 0;
  savedLocales: string[] = [];
  reads = 0;
  private gate = Promise.withResolvers<void>();

  release(): void {
    this.gate.resolve();
  }

  override async getContent(id: string): Promise<ContentEntry | null> {
    const { localized, ...identity } = this.page;
    return id === identity.id ? { ...identity, locales: { [localized.locale]: localized } } : null;
  }

  override async getLocalized(id: string, locale: string) {
    this.reads += 1;
    return id === this.page.id && locale === this.page.localized.locale ? this.page : null;
  }

  override async getFragments() {
    return { items: [], total: 0 };
  }

  override async getSitesConfig() {
    return { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
  }

  override async updateLocalized({ data, locale }: UpdateInput): ReturnType<ContentAPIClient['updateLocalized']> {
    this.saves += 1;
    this.savedLocales.push(locale);
    await this.gate.promise;
    const etag = `v${this.saves + 1}`;
    const { localized } = this.page;
    this.page = { ...this.page, localized: { ...localized, etag, content: { ...localized.content, ...data.content } } };
    return { success: true, etag };
  }
}

/** Saves at once, and someone else saves the page between this save and its read-back. */
class OtherWriterContentAPI extends HeldSaveContentAPI {
  override async updateLocalized(input: UpdateInput) {
    this.release();
    const result = await super.updateLocalized(input);
    const { localized } = this.page;
    this.page = {
      ...this.page,
      localized: {
        ...localized,
        etag: 'theirs',
        content: { puckData: { ...localized.content.puckData, root: { props: { title: 'Their title' } } } },
      },
    };
    return result;
  }
}

/** Refuses every save as the backend does when the page is too large to keep, or it has no room to load it now. */
class RefusingContentAPI extends HeldSaveContentAPI {
  constructor(private reason: 'page_too_large' | 'busy') {
    super();
  }

  override async updateLocalized() {
    this.saves += 1;
    return { success: false, reason: this.reason, error: new Error(this.reason) };
  }
}

/** A page with both English and French versions, so an explicit locale must override the default. */
class TranslatedContentAPI extends HeldSaveContentAPI {
  frenchPage: LocalizedEntry;

  constructor(type: 'puck' | 'mdx') {
    super();
    this.page = {
      ...PAGE,
      type,
      localized: { ...PAGE.localized, content: type === 'mdx' ? { mdx: '# Hello' } : PAGE.localized.content },
    };
    this.frenchPage = {
      ...this.page,
      localized: {
        ...PAGE.localized,
        locale: 'fr',
        pathname: '/fr/page',
        meta: { title: 'French page' },
        content:
          type === 'mdx'
            ? { mdx: '# Bonjour' }
            : { puckData: { content: [], root: { props: { title: 'French page' } } } },
      },
    };
  }

  override async getContent(id: string): Promise<ContentEntry | null> {
    const entry = await super.getContent(id);
    return entry ? { ...entry, locales: { ...entry.locales, fr: this.frenchPage.localized } } : null;
  }

  override async getLocalized(id: string, locale: string) {
    return id === this.page.id && locale === 'fr' ? this.frenchPage : super.getLocalized(id, locale);
  }

  override async getSitesConfig() {
    return { sites: { default: { locales: ['en', 'fr'], defaultLocale: 'en' } }, globalLocales: ['en', 'fr'] };
  }
}

/** MDX page translations can exist outside the site's global creation locales. */
class IncompleteGlobalLocaleContentAPI extends TranslatedContentAPI {
  constructor(private readonly configuredLocales: string[]) {
    super('mdx');
  }

  override async getSitesConfig() {
    return {
      sites: { default: { locales: ['en', 'fr', 'nl'], defaultLocale: 'en' } },
      globalLocales: this.configuredLocales,
    };
  }
}

/** A site supports Dutch, but this page has only English and French translations. */
class PartlyTranslatedContentAPI extends TranslatedContentAPI {
  override async getSitesConfig() {
    return {
      sites: { default: { locales: ['en', 'fr', 'nl'], defaultLocale: 'en' } },
      globalLocales: ['en', 'fr', 'nl'],
    };
  }
}

/** A page with three existing translations selectable inside the editor. */
class ThreeLocaleContentAPI extends TranslatedContentAPI {
  readonly dutchPage: LocalizedEntry;

  constructor(type: 'puck' | 'mdx') {
    super(type);
    this.dutchPage = {
      ...this.page,
      localized: {
        ...PAGE.localized,
        locale: 'nl',
        pathname: '/nl/page',
        meta: { title: 'Dutch page' },
        content:
          type === 'mdx' ? { mdx: '# Hallo' } : { puckData: { content: [], root: { props: { title: 'Dutch page' } } } },
      },
    };
  }

  override async getContent(id: string): Promise<ContentEntry | null> {
    const entry = await super.getContent(id);
    return entry ? { ...entry, locales: { ...entry.locales, nl: this.dutchPage.localized } } : null;
  }

  override async getLocalized(id: string, locale: string) {
    return id === this.page.id && locale === 'nl' ? this.dutchPage : super.getLocalized(id, locale);
  }

  override async getSitesConfig() {
    return {
      sites: { default: { locales: ['en', 'fr', 'nl'], defaultLocale: 'en' } },
      globalLocales: ['en', 'fr', 'nl'],
    };
  }
}

/** Holds the manifest refresh while an older cached manifest is available. */
class HeldManifestContentAPI extends TranslatedContentAPI {
  manifestReads = 0;
  private readonly manifestGate = Promise.withResolvers<void>();

  releaseManifest(): void {
    this.manifestGate.resolve();
  }

  override async getContent(id: string): Promise<ContentEntry | null> {
    this.manifestReads += 1;
    await this.manifestGate.promise;
    return super.getContent(id);
  }
}

/** The content API of the story on screen, installed by its `beforeEach`. */
let api = new HeldSaveContentAPI();

function createPageEditorRouter(locale?: string) {
  return createMemoryRouter([{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={CONFIG} /> }], {
    initialEntries: [`/pages/${PAGE.id}${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`],
  });
}

function SavingPageEditor({
  locale,
  client,
  router: providedRouter,
}: {
  locale?: string;
  client?: QueryClient;
  router?: ReturnType<typeof createMemoryRouter>;
} = {}) {
  const [queryClient] = useState(
    () => client ?? new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }),
  );
  // The unsaved-changes guard needs a data router.
  const [router] = useState(() => providedRouter ?? createPageEditorRouter(locale));
  return (
    <QueryClientProvider client={queryClient}>
      <div style={{ height: '800px' }}>
        <RouterProvider router={router} />
        <Toaster />
      </div>
    </QueryClientProvider>
  );
}

/** Long enough for a save that landed to reach the screen: the cache update, a resolve of the page, two renders. */
const afterTheSaveLands = () => new Promise((resolve) => setTimeout(resolve, 1000));

const meta = {
  title: 'Editor/PageEditorWrapper',
  parameters: { layout: 'fullscreen' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Text typed while a save is out stays in the editor once the save lands, still unsaved, and the next save keeps it. */
export const TypingDuringASaveKeepsTheText: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new HeldSaveContentAPI();
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
  render: () => <SavingPageEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await userEvent.clear(title);
    await userEvent.type(title, 'Saved part');
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saves).toBe(1));

    await userEvent.type(title, ' and more');
    const readsBefore = api.reads;
    api.release();
    // The save reads the page back once it is written.
    await waitFor(() => expect(api.reads).toBe(readsBefore + 1));
    await afterTheSaveLands();

    await expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Saved part and more');
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeEnabled();
    // The same editor: the save did not replace it, which would also have dropped its focus and selection.
    await expect(title.isConnected).toBe(true);

    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.page.localized.content.puckData.root.props.title).toBe('Saved part and more'));
  },
};

/**
 * A page someone else saved between this save and its read-back is not this editor's own: the editor opens their
 * page, so the next save cannot write over their change without the conflict dialog.
 */
export const AnotherSaveBeforeTheReadBackReloadsTheEditor: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new OtherWriterContentAPI();
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
  render: () => <SavingPageEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await userEvent.clear(title);
    await userEvent.type(title, 'My title');
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.reads).toBeGreaterThan(1));
    await afterTheSaveLands();

    await expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Their title');
  },
};

/** A refused save tells the editor why, keeps the edits unsaved, and never opens the conflict dialog. */
function refusedSave(reason: 'page_too_large' | 'busy', message: string): Story {
  return {
    beforeEach: () => {
      const previous = getContentAPIClient();
      api = new RefusingContentAPI(reason);
      setContentAPIClient(api);
      return () => setContentAPIClient(previous);
    },
    render: () => <SavingPageEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
      await userEvent.clear(title);
      await userEvent.type(title, 'Kept title');
      await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.saves).toBe(1));

      // The toast fades in once mounted.
      await waitFor(() => expect(canvas.getByText(message)).toBeVisible(), { timeout: 5000 });
      await expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Kept title');
      // The save button shows the error state and stays enabled, so the kept edits can be saved again.
      await expect(canvas.getByRole('button', { name: 'Error' })).toBeEnabled();
      await expect(canvas.queryByRole('dialog')).toBeNull();
    },
  };
}

export const PageTooLargeKeepsTheEdits: Story = refusedSave(
  'page_too_large',
  'This page is too large to save. Remove some content, then save again.',
);

export const BusyKeepsTheEdits: Story = refusedSave(
  'busy',
  'Too many large pages are open on this branch. Try again in a moment.',
);
/** Opening a translated Puck page honors the locale selected on the page list. */
export const OpensTheSelectedPuckLocale: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new TranslatedContentAPI('puck');
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
  render: () => <SavingPageEditor locale="fr" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await expect(title).toHaveValue('French page');
  },
};

async function chooseEditorLocale(canvasElement: HTMLElement, locale: string) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole('combobox', { name: 'Locale' }, { timeout: 10_000 }));
  await userEvent.click(await within(document.body).findByRole('option', { name: locale }));
}

function editorLocaleSelection(type: 'puck' | 'mdx', count: 2 | 3): Story {
  return {
    beforeEach: () => {
      const previous = getContentAPIClient();
      api = count === 3 ? new ThreeLocaleContentAPI(type) : new TranslatedContentAPI(type);
      setContentAPIClient(api);
      return () => setContentAPIClient(previous);
    },
    render: () => <SavingPageEditor locale="en" />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const selector = await canvas.findByRole('combobox', { name: 'Locale' }, { timeout: 10_000 });
      await userEvent.click(selector);
      const choices = await within(document.body).findAllByRole('option');
      await expect(choices.map((choice) => choice.textContent)).toEqual(
        count === 3 ? ['en', 'fr', 'nl'] : ['en', 'fr'],
      );
      await userEvent.click(within(document.body).getByRole('option', { name: 'fr' }));
      const assertLocale = async (title: string, heading: string) => {
        if (type === 'puck') {
          await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue(title), {
            timeout: 10_000,
          });
        } else {
          await expect(await canvas.findByRole('heading', { name: heading })).toBeVisible();
        }
      };
      await assertLocale('French page', 'Bonjour');
      if (count === 3) {
        await chooseEditorLocale(canvasElement, 'nl');
        await assertLocale('Dutch page', 'Hallo');
      }
      await chooseEditorLocale(canvasElement, 'en');
      await assertLocale('Page', 'Hello');
      await expect(canvas.queryByRole('heading', { name: 'Unsaved Changes' })).not.toBeInTheDocument();
    },
  };
}

export const TwoPuckLocalesUseTheEditorSelector: Story = editorLocaleSelection('puck', 2);
export const ThreePuckLocalesUseTheEditorSelector: Story = editorLocaleSelection('puck', 3);
export const TwoMdxLocalesUseTheEditorSelector: Story = editorLocaleSelection('mdx', 2);
export const ThreeMdxLocalesUseTheEditorSelector: Story = editorLocaleSelection('mdx', 3);

function mdxExistingLocalesRemainSelectable(configuredLocales: string[]): Story {
  return {
    beforeEach: () => {
      const previous = getContentAPIClient();
      api = new IncompleteGlobalLocaleContentAPI(configuredLocales);
      setContentAPIClient(api);
      return () => setContentAPIClient(previous);
    },
    render: () => <SavingPageEditor locale="en" />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await expect(await canvas.findByRole('heading', { name: 'Hello' })).toBeVisible();
      await chooseEditorLocale(canvasElement, 'fr');
      await expect(await canvas.findByRole('heading', { name: 'Bonjour' })).toBeVisible();
      if (configuredLocales.includes('nl')) {
        await chooseEditorLocale(canvasElement, 'nl');
        await waitFor(() => expect(canvas.getByRole('combobox', { name: 'Locale' })).toHaveTextContent('nl'));
        await expect(canvas.queryByText('Failed to load page: Not found')).not.toBeInTheDocument();
        await expect(canvas.queryByRole('heading', { name: 'Bonjour' })).not.toBeInTheDocument();
        await expect(canvas.getByRole('button', { name: 'Save' })).toBeDisabled();
      }
      await chooseEditorLocale(canvasElement, 'en');
      await expect(await canvas.findByRole('heading', { name: 'Hello' })).toBeVisible();
    },
  };
}

export const MdxExistingLocalesRemainSelectable: Story = mdxExistingLocalesRemainSelectable(['en']);
export const MdxNewTranslationLocalesRemainSelectable: Story = mdxExistingLocalesRemainSelectable(['en', 'nl']);

/** Puck can edit existing translations; a site language without a page version cannot be selected. */
export const OnlyExistingPuckLocalesAreSelectable: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new PartlyTranslatedContentAPI('puck');
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
  render: () => <SavingPageEditor locale="en" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await userEvent.clear(title);
    await userEvent.type(title, 'My English draft');
    await userEvent.click(canvas.getByRole('combobox', { name: 'Locale' }));
    const options = await within(document.body).findAllByRole('option');
    await expect(options.map((option) => option.textContent)).toEqual(['en', 'fr']);
    await expect(within(document.body).queryByRole('option', { name: 'nl' })).not.toBeInTheDocument();
    await userEvent.click(within(document.body).getByRole('option', { name: 'fr' }));
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My English draft');
    await expect(canvas.getByRole('combobox', { name: 'Locale' })).toHaveTextContent('en');
    await expect(api.saves).toBe(0);
  },
};

/** The real locale dropdown must use the existing Cancel, Discard and Save navigation decisions. */
let localeSelectorRouter: ReturnType<typeof createMemoryRouter>;
export const ChoosingLocaleProtectsUnsavedEdits: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new ThreeLocaleContentAPI('puck');
    setContentAPIClient(api);
    localeSelectorRouter = createPageEditorRouter('en');
    return () => {
      api.release();
      localeSelectorRouter.dispose();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor router={localeSelectorRouter} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await localeSelectorRouter.navigate('/pages/vx-page?locale=en&panel=settings');
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await userEvent.clear(title);
    await userEvent.type(title, 'My unsaved English title');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My unsaved English title');
    await expect(canvas.getByRole('combobox', { name: 'Locale' })).toHaveTextContent('en');
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=en&panel=settings');

    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Discard Changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=fr&panel=settings');
    await expect(localeSelectorRouter.state.historyAction).toBe('REPLACE');
    await chooseEditorLocale(canvasElement, 'en');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Page'));

    const savedTitle = canvas.getByRole('textbox', { name: 'title' });
    await userEvent.clear(savedTitle);
    await userEvent.type(savedTitle, 'My saved English title');
    await chooseEditorLocale(canvasElement, 'nl');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Save & Continue' }));
    await waitFor(() => expect(api.saves).toBe(1));
    await expect(api.savedLocales).toEqual(['en']);
    await expect(savedTitle).toHaveValue('My saved English title');
    await expect(canvas.getByRole('combobox', { name: 'Locale' })).toHaveTextContent('en');
    api.release();
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Dutch page'), {
      timeout: 10_000,
    });
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=nl&panel=settings');
    await chooseEditorLocale(canvasElement, 'en');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('My saved English title'));
  },
};

/** Canceling a pending save must not later resume its old locale destination. */
export const CanceledSaveKeepsTheLatestLocaleChoice: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new ThreeLocaleContentAPI('puck');
    setContentAPIClient(api);
    localeSelectorRouter = createPageEditorRouter('en');
    return () => {
      api.release();
      localeSelectorRouter.dispose();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor router={localeSelectorRouter} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await userEvent.clear(title);
    await userEvent.type(title, 'My English draft');
    await chooseEditorLocale(canvasElement, 'fr');
    await userEvent.click(await canvas.findByRole('button', { name: 'Save & Continue' }));
    await waitFor(() => expect(api.saves).toBe(1));
    await expect(canvas.getByRole('button', { name: 'Save & Continue' })).toBeDisabled();
    await expect(canvas.getByRole('button', { name: 'Discard Changes' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));

    await chooseEditorLocale(canvasElement, 'nl');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    api.release();
    await waitFor(() => expect(api.page.localized.content.puckData.root.props.title).toBe('My English draft'));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Save & Continue' })).toBeEnabled());
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=en');
    await expect(canvas.getByRole('combobox', { name: 'Locale' })).toHaveTextContent('en');
    await expect(canvas.getByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();

    await userEvent.click(canvas.getByRole('button', { name: 'Discard Changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Dutch page'));
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=nl');
    await expect(api.savedLocales).toEqual(['en']);
  },
};

/** The selected locale can be newer than the editor's cached manifest. */
let staleManifestApi: HeldManifestContentAPI;
let staleManifestClient: QueryClient;
export const OpensTheSelectedLocaleAfterManifestRefresh: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    staleManifestApi = new HeldManifestContentAPI('puck');
    // Match production: the cached manifest is only one minute old, within its five-minute freshness window.
    staleManifestClient = new QueryClient(getUIConfig().queryClientOptions);
    const { localized, ...identity } = PAGE;
    staleManifestClient.setQueryData(
      ['content', PAGE.id],
      { ...identity, locales: { en: localized } },
      { updatedAt: Date.now() - 60_000 },
    );
    setContentAPIClient(staleManifestApi);
    return () => {
      staleManifestApi.releaseManifest();
      staleManifestClient.clear();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor locale="fr" client={staleManifestClient} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(staleManifestApi.manifestReads).toBe(1));
    await expect(canvas.getByText('Loading...')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();

    staleManifestApi.releaseManifest();
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await expect(title).toHaveValue('French page');
    await expect(staleManifestApi.manifestReads).toBe(1);
  },
};

/** MDX pages open the selected locale through the same page route. */
export const OpensTheSelectedMdxLocale: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new TranslatedContentAPI('mdx');
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
  render: () => <SavingPageEditor locale="fr" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Edit: /fr/page' })).toBeVisible();
    await expect(await canvas.findByRole('heading', { name: 'Bonjour' })).toBeVisible();
  },
};

/** A confirmed locale change waits for the next body while the selected JSX block is still mounted. */
class HeldMdxLocaleReadContentAPI extends TranslatedContentAPI {
  readonly localeReadStarted = Promise.withResolvers<void>();
  private readonly localeGate = Promise.withResolvers<void>();

  constructor() {
    super('mdx');
    this.page = {
      ...this.page,
      localized: {
        ...this.page.localized,
        content: { mdx: '<Callout title="Original title">\n\nEnglish body\n\n</Callout>\n' },
      },
    };
    this.release();
  }

  releaseLocale(): void {
    this.localeGate.resolve();
  }

  override async getLocalized(id: string, locale: string) {
    if (id === this.page.id && locale === 'fr') {
      this.localeReadStarted.resolve();
      await this.localeGate.promise;
    }
    return super.getLocalized(id, locale);
  }
}

let pendingMdxLocaleApi: HeldMdxLocaleReadContentAPI;
export const PendingMdxLocaleReadBlocksComponentEdits: Story = {
  name: 'Pending locale read blocks component edits',
  beforeEach: () => {
    const previous = getContentAPIClient();
    const previousComponents = getMdxComponents();
    pendingMdxLocaleApi = new HeldMdxLocaleReadContentAPI();
    api = pendingMdxLocaleApi;
    setContentAPIClient(api);
    setMdxComponents([
      { name: 'Callout', kind: 'flow', hasChildren: true, props: [{ name: 'title', type: 'string' }] },
    ]);
    return () => {
      pendingMdxLocaleApi.releaseLocale();
      setSelectedBlock(null);
      setMdxComponents(previousComponents);
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor locale="en" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText('English body'));
    const title = await canvas.findByRole('textbox', { name: 'title' });
    await userEvent.clear(title);
    await userEvent.type(title, 'Saved component title');
    await userEvent.tab();
    await chooseEditorLocale(canvasElement, 'fr');
    await userEvent.click(await canvas.findByRole('button', { name: 'Save & Continue' }));
    await pendingMdxLocaleApi.localeReadStarted.promise;
    await waitFor(() => expect(canvas.getByRole('combobox', { name: 'Locale' })).toBeDisabled());

    // A real browser must refuse new typing on every editor surface while the next translation is in flight.
    await userEvent.click(title);
    await userEvent.keyboard(' late input');
    await userEvent.tab();
    if (!(title instanceof HTMLInputElement)) throw new Error('The component title must remain an input.');
    const duringRead = title.value;
    pendingMdxLocaleApi.releaseLocale();
    await expect(await canvas.findByRole('heading', { name: 'Bonjour' })).toBeVisible();
    await expect(duringRead).toBe('Saved component title');
    await expect(pendingMdxLocaleApi.page.localized.content.mdx).toContain('title="Saved component title"');
    await expect(pendingMdxLocaleApi.page.localized.content.mdx).not.toContain('late input');
    await expect(pendingMdxLocaleApi.frenchPage.localized.content).toEqual({ mdx: '# Bonjour' });

    // The completed transition must restore editing, including the same component's props when revisited.
    await chooseEditorLocale(canvasElement, 'en');
    await userEvent.click(await canvas.findByText('English body'));
    const reopened = await canvas.findByRole('textbox', { name: 'title' });
    await expect(reopened).toHaveValue('Saved component title');
    await userEvent.type(reopened, ' again');
    await userEvent.tab();
    await userEvent.click(await canvas.findByRole('button', { name: 'Save' }, { timeout: 3000 }));
    await waitFor(() =>
      expect(pendingMdxLocaleApi.page.localized.content.mdx).toContain('Saved component title again'),
    );
    await expect(pendingMdxLocaleApi.savedLocales).toEqual(['en', 'en']);
  },
};

/** A locale added in the background must not replace the open editor or its unsaved text. */
let localeUpdateClient: QueryClient;
export const AddingEnglishKeepsTheCurrentEdit: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    const translatedApi = new TranslatedContentAPI('puck');
    translatedApi.page = translatedApi.frenchPage;
    api = translatedApi;
    localeUpdateClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    });
    setContentAPIClient(api);
    return () => {
      localeUpdateClient.clear();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor client={localeUpdateClient} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await expect(title).toHaveValue('French page');
    await userEvent.clear(title);
    await userEvent.type(title, 'My unsaved French title');

    // The route still has no locale query. A background update now adds the preferred default.
    api.page = PAGE;
    await localeUpdateClient.refetchQueries({ type: 'active' });
    await afterTheSaveLands();

    await expect(title.isConnected).toBe(true);
    await expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('My unsaved French title');
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeEnabled();
  },
};

/** A fallback URL must identify the displayed language before another translation becomes available. */
let fallbackLocaleRouter: ReturnType<typeof createMemoryRouter>;
let fallbackLocaleClient: QueryClient;
export const FallbackLocaleCanSwitchToANewTranslation: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    const translatedApi = new TranslatedContentAPI('puck');
    translatedApi.page = translatedApi.frenchPage;
    api = translatedApi;
    fallbackLocaleClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    });
    fallbackLocaleRouter = createMemoryRouter(
      [{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={CONFIG} /> }],
      { initialEntries: ['/pages/vx-page?locale=en&panel=settings'] },
    );
    setContentAPIClient(api);
    return () => {
      fallbackLocaleRouter.dispose();
      fallbackLocaleClient.clear();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor router={fallbackLocaleRouter} client={fallbackLocaleClient} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await expect(title).toHaveValue('French page');
    await userEvent.clear(title);
    await userEvent.type(title, 'My French draft');
    api.page = PAGE;
    await fallbackLocaleClient.refetchQueries({ type: 'active' });
    await afterTheSaveLands();
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My French draft');
    await chooseEditorLocale(canvasElement, 'en');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await expect(fallbackLocaleRouter.state.location.search).toBe('?locale=fr&panel=settings');
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My French draft');
    await chooseEditorLocale(canvasElement, 'en');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Discard Changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Page'));
    await expect(fallbackLocaleRouter.state.location.search).toBe('?locale=en&panel=settings');
  },
};

/** Changing locale opens another editor, so dirty navigation needs the same decision as leaving the page. */
let localeNavigationRouter: ReturnType<typeof createMemoryRouter>;
export const ChangingLocaleProtectsUnsavedEdits: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new TranslatedContentAPI('puck');
    setContentAPIClient(api);
    localeNavigationRouter = createPageEditorRouter('en');
    return () => {
      localeNavigationRouter.dispose();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor router={localeNavigationRouter} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 })).toHaveValue('Page');

    // A clean editor can change locale without a confirmation.
    await localeNavigationRouter.navigate('/pages/vx-page?locale=fr');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
    await expect(canvas.queryByRole('heading', { name: 'Unsaved Changes' })).not.toBeInTheDocument();
    await localeNavigationRouter.navigate('/pages/vx-page?locale=en');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Page'));

    const title = canvas.getByRole('textbox', { name: 'title' });
    await userEvent.clear(title);
    await userEvent.type(title, 'My unsaved English title');
    await expect(canvas.getByRole('button', { name: 'Save' })).toBeEnabled();

    // Other query parameters keep the same editor and do not ask to discard its draft.
    await localeNavigationRouter.navigate('/pages/vx-page?locale=en&panel=settings');
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=en&panel=settings');
    await expect(canvas.queryByRole('heading', { name: 'Unsaved Changes' })).not.toBeInTheDocument();
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My unsaved English title');

    await localeNavigationRouter.navigate('/pages/vx-page?locale=fr');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=en&panel=settings');
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(canvas.queryByRole('heading', { name: 'Unsaved Changes' })).not.toBeInTheDocument());
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My unsaved English title');
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=en&panel=settings');

    await localeNavigationRouter.navigate('/pages/vx-page?locale=fr');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Discard Changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=fr');
    await expect(title.isConnected).toBe(false);
  },
};

/** Individual manifest requests can fail, disappear, or be replaced while the route waits. */
class ControlledManifestContentAPI extends TranslatedContentAPI {
  readonly manifestIds: string[] = [];
  private readonly pending: ReturnType<typeof Promise.withResolvers<ContentEntry | null>>[] = [];

  get manifestReads(): number {
    return this.manifestIds.length;
  }

  override async getContent(id: string): Promise<ContentEntry | null> {
    this.manifestIds.push(id);
    const request = Promise.withResolvers<ContentEntry | null>();
    this.pending.push(request);
    return request.promise;
  }

  releaseManifest(read: number, result: 'english' | 'translated' | 'missing' = 'english'): void {
    const manifest = englishManifest();
    if (result === 'translated') manifest.locales.fr = this.frenchPage.localized;
    this.pending[read - 1]?.resolve(result === 'missing' ? null : manifest);
  }

  failManifest(
    read: number,
    failure: Error = new APIClientError('Manifest refresh failed', ErrorCodes.FETCH_ERROR, { kind: 'network' }),
  ): void {
    this.pending[read - 1]?.reject(failure);
  }

  releasePending(): void {
    for (const request of this.pending) request.resolve(null);
  }
}

function englishManifest(): ContentEntry {
  const { localized, ...identity } = PAGE;
  return { ...identity, locales: { en: localized } };
}

let manifestRecoveryApi: ControlledManifestContentAPI;
let manifestRecoveryClient: QueryClient;
let manifestRecoveryRouter: ReturnType<typeof createMemoryRouter>;

function prepareManifestRecovery(cacheAge = 60_000, locale = 'fr') {
  const previous = getContentAPIClient();
  manifestRecoveryApi = new ControlledManifestContentAPI('puck');
  manifestRecoveryClient = new QueryClient(getUIConfig().queryClientOptions);
  manifestRecoveryClient.setQueryData(['content', PAGE.id], englishManifest(), { updatedAt: Date.now() - cacheAge });
  manifestRecoveryRouter = createPageEditorRouter(locale);
  setContentAPIClient(manifestRecoveryApi);
  return () => {
    manifestRecoveryApi.releasePending();
    manifestRecoveryRouter.dispose();
    manifestRecoveryClient.clear();
    setContentAPIClient(previous);
  };
}

function RecoveringManifestEditor() {
  return <SavingPageEditor client={manifestRecoveryClient} router={manifestRecoveryRouter} />;
}

/** Entering the editor refreshes cached locale choices before they become the only editing route. */
function refreshPageLocalesOnEntry(translated: boolean): Story {
  return {
    beforeEach: () => {
      const previous = getContentAPIClient();
      manifestRecoveryApi = new ControlledManifestContentAPI('puck');
      manifestRecoveryClient = new QueryClient(getUIConfig().queryClientOptions);
      const cached = englishManifest();
      if (!translated) cached.locales.fr = manifestRecoveryApi.frenchPage.localized;
      manifestRecoveryClient.setQueryData(['content', PAGE.id], cached, { updatedAt: Date.now() - 60_000 });
      manifestRecoveryRouter = createPageEditorRouter('en');
      setContentAPIClient(manifestRecoveryApi);
      return () => {
        manifestRecoveryApi.releasePending();
        manifestRecoveryRouter.dispose();
        manifestRecoveryClient.clear();
        setContentAPIClient(previous);
      };
    },
    render: () => <RecoveringManifestEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
      await expect(canvas.getByText('Loading...')).toBeVisible();
      await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
      manifestRecoveryApi.releaseManifest(1, translated ? 'translated' : 'english');
      await expect(await canvas.findByRole('textbox', { name: 'title' })).toHaveValue('Page');
      if (translated) {
        await chooseEditorLocale(canvasElement, 'fr');
        await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
      } else {
        await expect(canvas.queryByRole('combobox', { name: 'Locale' })).not.toBeInTheDocument();
      }
      await expect(manifestRecoveryApi.manifestReads).toBe(1);
    },
  };
}

export const NewPuckLocalesAppearOnEntry: Story = refreshPageLocalesOnEntry(true);
export const RemovedPuckLocalesDisappearOnEntry: Story = refreshPageLocalesOnEntry(false);

/** A failed entry refresh may use an existing locale, while making the unconfirmed versions explicit. */
export const OpensCachedLocaleAfterAnEntryRefreshFailure: Story = {
  beforeEach: () => prepareManifestRecovery(60_000, 'en'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.failManifest(1);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2), { timeout: 5_000 });
    manifestRecoveryApi.failManifest(2);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 });
    await expect(title).toHaveValue('Page');
    await expect(canvas.getByRole('status')).toHaveTextContent('Showing cached page versions');
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(3));
    manifestRecoveryApi.releaseManifest(3, 'translated');
    await waitFor(() => expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument());
    await expect(title.isConnected).toBe(true);
    await chooseEditorLocale(canvasElement, 'fr');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
  },
};

/** An error from a previous visit must not decide the next entry without a fresh request. */
function reenterAfterCachedFailure(locale: 'en' | 'fr'): Story {
  return {
    beforeEach: () => prepareManifestRecovery(60_000, 'en'),
    render: () => <RecoveringManifestEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const failure = new APIClientError('Service unavailable', ErrorCodes.FETCH_ERROR, { status: 503 });
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
      manifestRecoveryApi.failManifest(1, failure);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2), { timeout: 5_000 });
      manifestRecoveryApi.failManifest(2, failure);
      await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 })).toHaveValue('Page');
      await manifestRecoveryRouter.navigate('/pages/vx-other?locale=en');
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(3));
      await manifestRecoveryRouter.navigate(`/pages/${PAGE.id}?locale=${locale}`);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(4));
      // Let the held request's first render paint; Puck's own resolver can also temporarily hide its textbox.
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      await expect(canvas.getByText('Loading...')).toBeVisible();
      await expect(canvas.queryByRole('status')).not.toBeInTheDocument();
      await expect(canvas.queryByText(/Failed to load page/)).not.toBeInTheDocument();
      await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
      manifestRecoveryApi.releaseManifest(4, 'translated');
      await expect(await canvas.findByRole('textbox', { name: 'title' })).toHaveValue(
        locale === 'fr' ? 'French page' : 'Page',
      );
      await expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument();
      if (locale === 'en') {
        await chooseEditorLocale(canvasElement, 'fr');
        await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
      }
    },
  };
}

export const ReentersACachedLocaleAfterAnEarlierFailure = reenterAfterCachedFailure('en');
export const ReentersANewLocaleAfterAnEarlierFailure = reenterAfterCachedFailure('fr');

function prepareOfflineManifestRecovery(locale: 'en' | 'fr') {
  const wasOnline = onlineManager.isOnline();
  const cleanup = prepareManifestRecovery(60_000, locale);
  // Seed the cached English page and fragment list before opening the editor offline.
  manifestRecoveryClient.setQueryData(['content', PAGE.id, 'en'], PAGE);
  manifestRecoveryClient.setQueryData(['fragments', undefined, undefined], { items: [], total: 0 });
  onlineManager.setOnline(false);
  return () => {
    cleanup();
    onlineManager.setOnline(wasOnline);
  };
}

/** A paused refresh must not strand an already cached page in a loading screen. */
export const OpensCachedLocaleWhileOffline: Story = {
  beforeEach: () => prepareOfflineManifestRecovery('en'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 });
    await expect(title).toHaveValue('Page');
    await expect(canvas.getByRole('status')).toHaveTextContent('Showing cached page versions');
    await expect(manifestRecoveryApi.manifestReads).toBe(0);
    await userEvent.clear(title);
    await userEvent.type(title, 'My offline draft');
    onlineManager.setOnline(true);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1, 'translated');
    await waitFor(() => expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument());
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My offline draft');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Discard Changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
  },
};

/** A known translation can still require a network read for its localized content. */
export const OfflineSwitchToAnUncachedTranslationWaitsForConnection: Story = {
  beforeEach: () => {
    const cleanup = prepareOfflineManifestRecovery('en');
    const cached = englishManifest();
    cached.locales.fr = manifestRecoveryApi.frenchPage.localized;
    manifestRecoveryClient.setQueryData(['content', PAGE.id], cached);
    return cleanup;
  },
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 })).toHaveValue('Page');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await canvas.findByText(/Reconnect to load this page version/)).toBeVisible();
    await expect(canvas.queryByText('Failed to load page: Not found')).not.toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: 'Back to Pages' })).toBeVisible();
    await expect(manifestRecoveryRouter.state.location.search).toBe('?locale=fr');
    onlineManager.setOnline(true);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1, 'translated');
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 })).toHaveValue('French page');
  },
};

/** A known MDX version can be absent from the local content cache while the browser is offline. */
export const OfflineMdxEntryWaitsForUncachedContent: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    const wasOnline = onlineManager.isOnline();
    api = new TranslatedContentAPI('mdx');
    manifestRecoveryClient = new QueryClient(getUIConfig().queryClientOptions);
    const { localized, ...identity } = api.page;
    manifestRecoveryClient.setQueryData(
      ['content', PAGE.id],
      { ...identity, locales: { en: localized } },
      { updatedAt: Date.now() - 60_000 },
    );
    manifestRecoveryRouter = createPageEditorRouter('en');
    setContentAPIClient(api);
    onlineManager.setOnline(false);
    return () => {
      manifestRecoveryRouter.dispose();
      manifestRecoveryClient.clear();
      setContentAPIClient(previous);
      onlineManager.setOnline(wasOnline);
    };
  },
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Failed to load page: Reconnect to load this page version.')).toBeVisible();
    await expect(canvas.queryByText('Failed to load page: Not found')).not.toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: 'Back to Pages' })).toBeVisible();
    await expect(api.reads).toBe(0);
    onlineManager.setOnline(true);
    await expect(await canvas.findByRole('heading', { name: 'Hello' }, { timeout: 5_000 })).toBeVisible();
    await expect(canvas.queryByText(/Failed to load page/)).not.toBeInTheDocument();
  },
};

/** A missing requested locale cannot be declared absent while the manifest request is paused. */
export const WaitsForConnectionBeforeResolvingAnUncachedLocale: Story = {
  beforeEach: () => prepareOfflineManifestRecovery('fr'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Reconnect to load the latest page versions/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Back to Pages' })).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
    await expect(manifestRecoveryRouter.state.location.search).toBe('?locale=fr');
    await expect(manifestRecoveryApi.manifestReads).toBe(0);
    onlineManager.setOnline(true);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1, 'translated');
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 })).toHaveValue('French page');
  },
};

/** A background manifest failure and its retry must keep the mounted editor and its dirty-state guard. */
export const KeepsDirtyEditorAfterABackgroundManifestFailure: Story = {
  beforeEach: () => prepareManifestRecovery(60_000, 'en'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1, 'translated');
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 });
    await userEvent.clear(title);
    await userEvent.type(title, 'Draft survives a failed refresh');
    void manifestRecoveryClient.invalidateQueries({ queryKey: ['content', PAGE.id], exact: true });
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2));
    manifestRecoveryApi.failManifest(2);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(3), { timeout: 5_000 });
    manifestRecoveryApi.failManifest(3);
    await expect(await canvas.findByRole('status')).toHaveTextContent('Showing cached page versions');
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('Draft survives a failed refresh');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await expect(title).toHaveValue('Draft survives a failed refresh');
    await expect(manifestRecoveryRouter.state.location.search).toBe('?locale=en');
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(4));
    manifestRecoveryApi.releaseManifest(4, 'translated');
    await waitFor(() => expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument());
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('Draft survives a failed refresh');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await canvas.findByRole('heading', { name: 'Unsaved Changes' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Discard Changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
  },
};

/** A known HTTP access refusal must retain the existing failure behavior even when a page is cached. */
function refusesCachedPage(status: 401 | 403, alreadyEditing = false): Story {
  return {
    beforeEach: () => prepareManifestRecovery(60_000, 'en'),
    render: () => <RecoveringManifestEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
      let read = 1;
      if (alreadyEditing) {
        manifestRecoveryApi.releaseManifest(1, 'translated');
        const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 });
        await userEvent.clear(title);
        await userEvent.type(title, 'Draft before access was refused');
        void manifestRecoveryClient.invalidateQueries({ queryKey: ['content', PAGE.id], exact: true });
        read = 2;
        await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(read));
      }
      const failure = new APIClientError('Access refused', ErrorCodes.FETCH_ERROR, { status });
      manifestRecoveryApi.failManifest(read, failure);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(read + 1), { timeout: 5_000 });
      manifestRecoveryApi.failManifest(read + 1, failure);
      await expect(await canvas.findByText('Failed to load page: Access refused')).toBeVisible();
      await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
      await expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument();
    },
  };
}

export const CachedPageRespectsUnauthorizedResponse = refusesCachedPage(401);
export const CachedPageRespectsForbiddenResponse = refusesCachedPage(403);
export const EditingPageRespectsAccessRevocation = refusesCachedPage(403, true);

export const CachedPageCanRetryAServiceFailure: Story = {
  beforeEach: () => prepareManifestRecovery(60_000, 'en'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    const failure = new APIClientError('Service unavailable', ErrorCodes.FETCH_ERROR, { status: 503 });
    manifestRecoveryApi.failManifest(1, failure);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2), { timeout: 5_000 });
    manifestRecoveryApi.failManifest(2, failure);
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 })).toHaveValue('Page');
    await expect(canvas.getByRole('status')).toHaveTextContent('Showing cached page versions');
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(3));
    manifestRecoveryApi.releaseManifest(3, 'translated');
    await waitFor(() => expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument());
    await chooseEditorLocale(canvasElement, 'fr');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
  },
};

function refusesUnknownFailure(failure: Error): Story {
  return {
    beforeEach: () => prepareManifestRecovery(60_000, 'en'),
    render: () => <RecoveringManifestEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
      manifestRecoveryApi.failManifest(1, failure);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2), { timeout: 5_000 });
      manifestRecoveryApi.failManifest(2, failure);
      await expect(await canvas.findByText('Failed to load page: Unexpected page failure')).toBeVisible();
      await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
    },
  };
}

export const CachedPageDoesNotHideAnUnknownFailure = refusesUnknownFailure(new Error('Unexpected page failure'));
export const CachedPageDoesNotHideATypeError = refusesUnknownFailure(new TypeError('Unexpected page failure'));

export const CachedPageRespectsConfirmedDeletion: Story = {
  beforeEach: () => prepareManifestRecovery(60_000, 'en'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1, 'translated');
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 })).toHaveValue('Page');
    void manifestRecoveryClient.invalidateQueries({ queryKey: ['content', PAGE.id], exact: true });
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2));
    manifestRecoveryApi.releaseManifest(2, 'missing');
    await expect(await canvas.findByText('Failed to load page: Not found')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
  },
};

/** An unchanged response still completes initialization and uses the available locale exactly once. */
export const FallsBackAfterAnUnchangedManifestRefresh: Story = {
  beforeEach: () => prepareManifestRecovery(),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    await expect(canvas.getByText('Loading...')).toBeVisible();
    manifestRecoveryApi.releaseManifest(1);
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 3_000 })).toHaveValue('Page');
    await expect(manifestRecoveryApi.manifestReads).toBe(1);
  },
};

/** A later successful refresh can recover even when the requested locale remains absent. */
export const RecoversAfterAManifestRefreshFailure: Story = {
  beforeEach: () => prepareManifestRecovery(),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.failManifest(1);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2), { timeout: 5_000 });
    manifestRecoveryApi.failManifest(2);
    await expect(await canvas.findByText('Failed to load page: Manifest refresh failed')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
    await expect(manifestRecoveryRouter.state.location.search).toBe('?locale=fr');
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(3));
    manifestRecoveryApi.releaseManifest(3);
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 3_000 })).toHaveValue('Page');
    await expect(manifestRecoveryApi.manifestReads).toBe(3);
  },
};

/** A manifest that temporarily returned null can recover without reusing that old result. */
export const RecoversWhenAMissingPageReappears: Story = {
  beforeEach: () => prepareManifestRecovery(),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1, 'missing');
    await expect(await canvas.findByText('Failed to load page: Not found')).toBeVisible();

    void manifestRecoveryClient.invalidateQueries({ queryKey: ['content', PAGE.id] });
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2));
    manifestRecoveryApi.releaseManifest(2);
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 3_000 })).toHaveValue('Page');
    await expect(manifestRecoveryApi.manifestReads).toBe(2);
  },
};

/** An invalidation can cancel a joined fetch; the route must wait for its replacement's current manifest. */
export const WaitsForAReplacementManifestRefresh: Story = {
  beforeEach: () => prepareManifestRecovery(6 * 60_000),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    void manifestRecoveryClient.invalidateQueries({ queryKey: ['content', PAGE.id] });
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2));
    // Let a canceled promise settle while the replacement request remains held.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await expect(canvas.getByText('Loading...')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();

    manifestRecoveryApi.releaseManifest(2, 'translated');
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 3_000 })).toHaveValue('French page');
    await expect(manifestRecoveryApi.manifestReads).toBe(2);
  },
};

/** Returning from a still-loading page starts a new entry, even if this page was ready before leaving. */
export const ReturningAfterAnInterruptedNavigationRefreshesLocales: Story = {
  beforeEach: () => prepareManifestRecovery(),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1);
    await expect(await canvas.findByRole('textbox', { name: 'title' })).toHaveValue('Page');
    await manifestRecoveryRouter.navigate('/pages/vx-other?locale=fr');
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2));
    await manifestRecoveryRouter.navigate(`/pages/${PAGE.id}?locale=en`);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(3));
    await expect(canvas.getByText('Loading...')).toBeVisible();
    manifestRecoveryApi.releaseManifest(3, 'translated');
    await expect(await canvas.findByRole('textbox', { name: 'title' })).toHaveValue('Page');
    await chooseEditorLocale(canvasElement, 'fr');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
  },
};

/** A refetch promise can settle while its observer is on another page; returning uses this page's live query. */
export const ReturningToAPageUsesItsCurrentManifest: Story = {
  beforeEach: () => prepareManifestRecovery(),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    await manifestRecoveryRouter.navigate('/pages/vx-other?locale=fr');
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2));
    manifestRecoveryApi.releaseManifest(1);
    await waitFor(() =>
      expect(manifestRecoveryClient.isFetching({ queryKey: ['content', PAGE.id], exact: true })).toBe(0),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    await manifestRecoveryRouter.navigate(`/pages/${PAGE.id}?locale=fr`);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(3));
    await expect(canvas.getByText('Loading...')).toBeVisible();
    manifestRecoveryApi.releaseManifest(3);

    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 3_000 })).toHaveValue('Page');
    await expect(manifestRecoveryApi.manifestIds).toEqual([PAGE.id, 'vx-other', PAGE.id]);
  },
};
