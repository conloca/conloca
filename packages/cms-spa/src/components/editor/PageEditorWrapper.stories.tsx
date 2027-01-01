import {
  APIClientError,
  ContentAPIClient,
  type ContentEntry,
  type ContentManifest,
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
import { expect, fireEvent, screen, userEvent, waitFor, within } from 'storybook/test';
import { clickWhenInteractive } from '../../../.storybook/popup.js';
import { largeText } from '../../../.storybook/reachable.js';
import { createFakeDocChannel } from '../../../test/fake-doc-channel.js';
import '../../main.css';
import { openEditorChrome } from '../../editor-chrome.js';
import { revealEditedField } from '../../frame/editor-frame.js';
import { getMdxComponents, setMdxComponents } from '../../mdx-components.js';
import { setSelectedBlock } from '../../selected-block.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { Toaster } from '../toast.js';
import { editorModules } from './editor-modules.js';
import { dragTo, drawerItem, pointOn } from './PageEditorDrop.stories.js';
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
  fragments: ContentManifest[] = [];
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
    return { items: this.fragments, total: this.fragments.length };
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

/** Writes nothing over a version it was not told about, as the real one. */
class StrictContentAPI extends HeldSaveContentAPI {
  override async updateLocalized(input: UpdateInput) {
    const { etag } = this.page.localized;
    if (input.etag !== etag) return { success: false, reason: 'stale_write' as const, currentEtag: etag };
    return super.updateLocalized(input);
  }
}

/** Saves at once, and someone else saves the page between this save and its read-back. */
class OtherWriterContentAPI extends StrictContentAPI {
  override async updateLocalized(input: UpdateInput) {
    this.release();
    const result = await super.updateLocalized(input);
    if (!result.success) return result;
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

/** Holds the manifest refresh while an older cached manifest is available; `single` drops the French version. */
class HeldManifestContentAPI extends TranslatedContentAPI {
  manifestReads = 0;
  private readonly manifestGate = Promise.withResolvers<void>();
  private readonly localizedGate = Promise.withResolvers<void>();

  /** Reads of a page locale asked for after the manifest was let through. */
  localizedReads = 0;
  private manifestReleased = false;

  constructor(
    type: 'puck' | 'mdx',
    private readonly single = false,
    private readonly holdLocalized = false,
    /** `english only`: the page has no French, on a site that has; `untitled`: the page has no title. */
    private readonly variant?: 'english only' | 'untitled',
  ) {
    super(type);
  }

  releaseManifest(): void {
    this.manifestReleased = true;
    this.manifestGate.resolve();
  }

  releaseLocalized(): void {
    this.localizedGate.resolve();
  }

  override async getContent(id: string): Promise<ContentEntry | null> {
    this.manifestReads += 1;
    await this.manifestGate.promise;
    const entry = await super.getContent(id);
    if (!entry || !(this.single || this.variant === 'english only')) return entry;
    const { fr: _fr, ...locales } = entry.locales;
    return { ...entry, locales };
  }

  override async getLocalized(id: string, locale: string) {
    if (this.manifestReleased) this.localizedReads += 1;
    if (this.holdLocalized) await this.localizedGate.promise;
    const entry = await super.getLocalized(id, locale);
    if (!entry || this.variant !== 'untitled') return entry;
    return { ...entry, localized: { ...entry.localized, meta: { ...entry.localized.meta, title: '' } } };
  }

  override async getSitesConfig() {
    return this.single
      ? { sites: { default: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }
      : super.getSitesConfig();
  }
}

/** The content API of the story on screen, installed by its `beforeEach`. */
let api = new HeldSaveContentAPI();

/** The status `FrameNoticeRow` shows; the header's save status is a second, named one. */
const NOTICE = '[data-slot="banner"][role="status"]';

function createPageEditorRouter(locale?: string, puckConfig = CONFIG) {
  return createMemoryRouter([{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={puckConfig} /> }], {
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

/** The page is still loading: the editor's own layout stands in, announced as "Loading page", with no loading copy. */
async function expectTheEditorSkeleton(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await expect(canvas.getByText('Loading page')).toHaveAttribute('role', 'status');
  await expect(canvasElement.querySelector('[aria-busy="true"] [data-slot="skeleton"]')).toBeVisible();
  await expect(canvas.queryByText('Loading...')).not.toBeInTheDocument();
}

// A story's first wait for the MDX editor also waits for its code to load: about 0.9 s here, longer on a busy CI runner.
const mdxEditorLoad = { timeout: 5000 };

const meta = {
  title: 'Editor/PageEditorWrapper',
  parameters: { layout: 'fullscreen' },
  beforeEach: ({ parameters }) => {
    if (parameters.hosted !== true) return undefined;
    const previousUi = getUIConfig();
    configureUI({ ...previousUi, hosted: true });
    return () => configureUI(previousUi);
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Blocks are saved with Save inside a host app; on local files, where the other stories run, a page saves by itself. */
const WITH_SAVE = { hosted: true };

function navigationStory(
  source:
    | 'cold'
    | 'list'
    | 'missing'
    | 'filtered'
    | 'other site'
    | 'held body'
    | 'cached body'
    | 'removed'
    | 'matched'
    | 'racing versions'
    | 'dirty racing versions'
    | 'manifest behind body'
    | 'offline switch',
  type: 'puck' | 'mdx' = 'puck',
): Story {
  const locale = source === 'missing' || source === 'removed' ? 'fr' : 'en';
  let client: QueryClient;
  let manifestGate: ReturnType<typeof Promise.withResolvers<void>>;
  let bodyGate: ReturnType<typeof Promise.withResolvers<void>>;
  let reads: string[];
  return {
    beforeEach: async () => {
      // The first MDX story loads the editor bundle. Its download is not part of the offline switch.
      if (type === 'mdx') await editorModules.mdxEditor();
      const previous = getContentAPIClient();
      const wasOnline = onlineManager.isOnline();
      const config = getUIConfig();
      configureUI({
        ...config,
        siteId: 'website',
        dataBindings: { siteName: 'default', locale: 'en', routes: { pages: { collections: ['posts'] } } },
      });
      manifestGate = Promise.withResolvers<void>();
      bodyGate = Promise.withResolvers<void>();
      reads = [];
      class NavigationAPI extends TranslatedContentAPI {
        override async getContent(id: string) {
          reads.push('full');
          return super.getContent(id);
        }
        override async getContentManifest(id: string) {
          reads.push('manifest');
          await manifestGate.promise;
          if (source === 'manifest behind body') {
            const stale = englishManifest();
            stale.locales.en = { ...PAGE.localized, etag: 'last-served' };
            return stale;
          }
          if (source.endsWith('racing versions')) {
            this.page = {
              ...PAGE,
              localized: {
                ...PAGE.localized,
                etag: 'v2',
                content: { puckData: { root: { props: { title: 'New revision' } }, content: [] } },
              },
            };
          }
          return source === 'removed' ? englishManifest() : super.getContent(id);
        }
        override async getLocalizedWithManifest(manifest: ContentManifest, lang: string) {
          reads.push(`hint:${lang}`);
          if (source === 'removed' && lang === 'fr') return null;
          await bodyGate.promise;
          return super.getLocalized(manifest.id, lang);
        }
        override async getLocalized(id: string, lang: string) {
          reads.push(`localized:${lang}`);
          if (source === 'removed' && lang === 'fr') return null;
          await bodyGate.promise;
          return super.getLocalized(id, lang);
        }
        override async getData() {
          reads.push('context');
          return { items: [], total: 0 };
        }
      }
      client = new QueryClient(getUIConfig().queryClientOptions);
      const site = source === 'other site' ? 'another-site' : PAGE.site;
      if (!['cold', 'held body', 'matched', 'offline switch'].includes(source)) {
        const { content: _, ...version } = PAGE.localized;
        const manifest: ContentManifest = {
          id: PAGE.id,
          collection: PAGE.collection,
          site,
          kind: 'page',
          type: 'puck',
          locales: { en: { ...version, meta: { title: 'Old list title' } } },
        };
        if (source === 'removed') manifest.locales.fr = { ...version, locale: 'fr', pathname: '/fr/page' };
        client.setQueryData(['sites', site, 'pages', source === 'filtered' ? 'en' : undefined], {
          items: [manifest],
          total: 1,
        });
      }
      if (source === 'cached body' || source === 'matched') {
        client.setQueryData(['content', PAGE.id, 'en'], {
          ...PAGE,
          localized: {
            ...PAGE.localized,
            content: { puckData: { content: [], root: { props: { title: 'Unconfirmed body' } } } },
          },
        });
      }
      const navigation = new NavigationAPI(type);
      if (source === 'offline switch') client.setQueryData(['content', PAGE.id, 'fr'], navigation.frenchPage);
      setContentAPIClient(navigation);
      if (['cold', 'held body', 'matched', 'offline switch'].includes(source)) manifestGate.resolve();
      if (source !== 'held body' && source !== 'cached body' && source !== 'matched') bodyGate.resolve();
      return () => {
        manifestGate.resolve();
        bodyGate.resolve();
        client.clear();
        onlineManager.setOnline(wasOnline);
        configureUI(config);
        setContentAPIClient(previous);
      };
    },
    render: () => <SavingPageEditor client={client} locale={locale} />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      if (type === 'mdx') {
        await expect(await canvas.findByRole('heading', { name: 'Hello' }, mdxEditorLoad)).toBeVisible();
        onlineManager.setOnline(false);
        await chooseEditorLocale(canvasElement, 'fr');
        await expect(await canvas.findByRole('heading', { name: 'Bonjour' })).toBeVisible();
        await expect(reads.toSorted()).toEqual(['hint:en', 'manifest']);
        return;
      }
      if (source === 'removed') {
        await waitFor(() => expect(reads).toContain('hint:fr'));
        await expect(canvas.queryByRole('heading', { name: "This page didn't load" })).not.toBeInTheDocument();
        manifestGate.resolve();
      }
      if (source === 'missing' || source === 'filtered' || source === 'other site') {
        await waitFor(() => expect(reads).toContain('manifest'));
        await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
        manifestGate.resolve();
      }
      if (source === 'held body' || source === 'cached body' || source === 'matched') {
        await waitFor(() => expect(reads).toContain('context'));
        await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
        bodyGate.resolve();
      }
      await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5000 })).toHaveValue(
        locale === 'en' || source === 'removed' ? 'Page' : 'French page',
      );
      if (source === 'list') {
        const title = canvas.getByRole('textbox', { name: 'title' });
        await userEvent.clear(title);
        await userEvent.type(title, 'Unsaved title');
        manifestGate.resolve();
        await expect(await canvas.findByRole('combobox', { name: 'Locale' })).toBeVisible();
        await expect(title.isConnected).toBe(true);
        await expect(title).toHaveValue('Unsaved title');
      }
      if (source === 'offline switch') {
        onlineManager.setOnline(false);
        await chooseEditorLocale(canvasElement, 'fr');
        await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
      }
      if (source === 'removed') {
        await expect(reads).toContain('hint:en');
        return;
      }
      if (source === 'manifest behind body') {
        manifestGate.resolve();
        await waitFor(() => expect(reads.filter((read) => read === 'hint:en')).toHaveLength(2));
        await expect(await canvas.findByRole('textbox', { name: 'title' })).toHaveValue('Page');
        await expect(reads.toSorted()).toEqual(['context', 'hint:en', 'hint:en', 'manifest']);
        return;
      }
      if (source.endsWith('racing versions')) {
        const title = canvas.getByRole('textbox', { name: 'title' });
        if (source === 'dirty racing versions') await userEvent.type(title, ' local');
        manifestGate.resolve();
        await waitFor(() => expect(reads.filter((read) => read === 'hint:en')).toHaveLength(2));
        if (source === 'dirty racing versions') {
          await waitFor(() =>
            expect(client.getQueryData<LocalizedEntry>(['content', PAGE.id, 'en'])?.localized.etag).toBe('v2'),
          );
          await expect(title.isConnected).toBe(true);
          await expect(title).toHaveValue('Page local');
        } else {
          await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('New revision'));
        }
        return;
      }
      await expect(reads.toSorted()).toEqual(['context', 'manifest', `hint:${locale}`].toSorted());
    },
  };
}

export const OpensAfterOneManifestRead = navigationStory('cold');
export const OpensFromTheListBeforeManifestRefresh = navigationStory('list');
export const WaitsForTheManifestWhenTheListLacksTheLocale = navigationStory('missing');
export const IgnoresALanguageFilteredList = navigationStory('filtered');
export const IgnoresAnotherSitesList = navigationStory('other site');
export const WaitsForTheConfirmedBody = navigationStory('cached body');
export const RemovedListedLocaleFallsBackToEnglish = navigationStory('removed');
export const ReconcilesBodyWhenManifestLandsLater = navigationStory('racing versions');
export const AcceptsCurrentBodyAfterOneReconciliation = navigationStory('manifest behind body');
export const PreservesEditsWhenManifestLandsLater = navigationStory('dirty racing versions');
export const ValidatesOnlineBodyEvenWhenStoredEtagsMatch = navigationStory('matched');
export const SwitchesOfflineToAConfirmedCachedLocale = navigationStory('offline switch');
export const SwitchesOfflineToAConfirmedCachedMdxLocale = navigationStory('offline switch', 'mdx');
export const StartsTheDataContextBeforeTheBody = navigationStory('held body');
/** Open the current saved settings, edit one field, and wait for that write before opening the form again. */
async function saveSettingsField(
  canvas: ReturnType<typeof within>,
  label: 'Title' | 'Description',
  value: string,
  expectedTitle?: string,
) {
  await userEvent.click(canvas.getByRole('button', { name: 'Page settings' }));
  const dialog = within(await screen.findByRole('dialog'));
  if (expectedTitle !== undefined)
    await expect(dialog.getByRole('textbox', { name: /^Title/ })).toHaveValue(expectedTitle);
  const input = dialog.getByRole('textbox', { name: new RegExp(`^${label}`) });
  await userEvent.clear(input);
  await userEvent.type(input, value);
  await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

/** Consecutive settings writes keep the form fresh without saving or resetting the dirty Puck buffer. */
export const SettingsAndBodyUseSuccessiveAcknowledgedRevisions: Story = {
  parameters: WITH_SAVE,
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new (class extends HeldSaveContentAPI {
      override async updateLocalized(input: UpdateInput) {
        if (input.etag !== this.page.localized.etag)
          return { success: false, reason: 'stale_write' as const, currentEtag: this.page.localized.etag };
        const { meta: changes } = input.data;
        const { localized } = this.page;
        this.page = {
          ...this.page,
          localized: {
            ...localized,
            meta: {
              ...localized.meta,
              title: changes?.title ?? localized.meta.title,
              description: changes?.description ?? localized.meta.description,
            },
          },
        };
        return super.updateLocalized(input);
      }
    })();
    api.release();
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
  render: () => <SavingPageEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' });
    await userEvent.type(title, ' body draft');
    await saveSettingsField(canvas, 'Title', 'Saved title');
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('Page body draft');
    await saveSettingsField(canvas, 'Description', 'Saved description', 'Saved title');
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('Page body draft');
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.page.localized.content.puckData.root.props.title).toBe('Page body draft'));
    await expect(api.page.localized.meta).toMatchObject({ title: 'Saved title', description: 'Saved description' });
    await expect(api.saves).toBe(3);
  },
};

/** A settings read-back includes another writer's body; the next settings form and the dirty body now have different baselines. */
function mergedSettingsWrite(type: 'puck' | 'mdx'): Story {
  let settingsEtags: string[];
  let bodyEtags: string[];
  return {
    parameters: WITH_SAVE,
    beforeEach: () => {
      const previous = getContentAPIClient();
      settingsEtags = [];
      bodyEtags = [];
      api = new (class extends TranslatedContentAPI {
        override async updateLocalized({ etag, data }: UpdateInput) {
          (data.content ? bodyEtags : settingsEtags).push(etag);
          if (etag !== this.page.localized.etag)
            return { success: false, reason: 'stale_write' as const, currentEtag: this.page.localized.etag };
          const first = settingsEtags.length === 1;
          this.page = {
            ...this.page,
            localized: {
              ...this.page.localized,
              etag: first ? 'merged' : 'next',
              meta: {
                ...this.page.localized.meta,
                title: data.meta?.title ?? this.page.localized.meta.title,
                description: data.meta?.description ?? this.page.localized.meta.description,
              },
              content:
                data.content ??
                (type === 'mdx'
                  ? { mdx: 'Remote body' }
                  : { puckData: { root: { props: { title: 'Remote body' } }, content: [] } }),
            },
          };
          // The first writer's own etag is not that of the concurrent merged read-back.
          return { success: true, etag: first ? 'rename' : 'next' };
        }
      })(type);
      setContentAPIClient(api);
      return () => setContentAPIClient(previous);
    },
    render: () => <SavingPageEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const field =
        type === 'puck'
          ? await canvas.findByRole('textbox', { name: 'title' })
          : await canvas.findByRole('heading', { name: 'Hello' }, mdxEditorLoad);
      await userEvent.click(field);
      await userEvent.keyboard(' draft');
      await waitFor(() =>
        expect(canvas.getByRole('button', { name: 'Save' })).not.toHaveAttribute('aria-disabled', 'true'),
      );
      await saveSettingsField(canvas, 'Title', 'B');
      await saveSettingsField(canvas, 'Description', 'Second edit', 'B');
      await expect(settingsEtags).toEqual(['v1', 'merged']);
      if (type === 'puck') await expect(field).toHaveValue('Page draft');
      else await expect(field).toHaveTextContent('draft');
      await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
      await expect(
        await screen.findByRole('dialog', { name: 'This page changed while you were editing' }),
      ).toBeVisible();
      await expect(bodyEtags).toEqual(['v1']);
      await expect(api.page.localized.meta).toMatchObject({ title: 'B', description: 'Second edit' });
      await expect(
        type === 'mdx' ? api.page.localized.content.mdx : api.page.localized.content.puckData.root.props.title,
      ).toBe('Remote body');
    },
  };
}
export const MergedPuckSettingsKeepTheirOwnWriteRevision = mergedSettingsWrite('puck');
export const MergedMdxSettingsKeepTheirOwnWriteRevision = mergedSettingsWrite('mdx');

function editSettingsDuringWrite(type: 'puck' | 'mdx'): Story {
  let writes: { title: string | null | undefined; etag: string }[];
  let first: ReturnType<typeof Promise.withResolvers<void>>;
  return {
    beforeEach: () => {
      const previous = getContentAPIClient();
      first = Promise.withResolvers<void>();
      writes = [];
      api = new (class extends TranslatedContentAPI {
        override async updateLocalized({ etag, data }: UpdateInput) {
          writes.push({ title: data.meta?.title, etag });
          if (writes.length === 1) await first.promise;
          if (etag !== this.page.localized.etag)
            return { success: false, reason: 'stale_write' as const, currentEtag: this.page.localized.etag };
          const next = `v${writes.length + 1}`;
          const localized = this.page.localized;
          this.page = {
            ...this.page,
            localized: {
              ...localized,
              etag: next,
              meta: { ...localized.meta, title: data.meta?.title ?? localized.meta.title },
            },
          };
          return { success: true, etag: next };
        }
      })(type);
      setContentAPIClient(api);
      return () => {
        first.resolve();
        setContentAPIClient(previous);
      };
    },
    render: () => <SavingPageEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await userEvent.click(await canvas.findByRole('button', { name: 'Page settings' }));
      const form = within(await screen.findByRole('dialog'));
      const title = form.getByRole('textbox', { name: /^Title/ });
      await userEvent.clear(title);
      await userEvent.type(title, 'B');
      await userEvent.click(form.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(writes).toEqual([{ title: 'B', etag: 'v1' }]));
      await userEvent.clear(title);
      await userEvent.type(title, 'C');
      first.resolve();
      const save = await form.findByRole('button', { name: 'Save' });
      await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled', 'true'));
      await expect(title).toHaveValue('C');
      await userEvent.click(save);
      await waitFor(() =>
        expect(writes).toEqual([
          { title: 'B', etag: 'v1' },
          { title: 'C', etag: 'v2' },
        ]),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await expect(api.page.localized.meta.title).toBe('C');
    },
  };
}
export const PuckSettingsSaveEditsTypedDuringAWrite = editSettingsDuringWrite('puck');
export const MdxSettingsSaveEditsTypedDuringAWrite = editSettingsDuringWrite('mdx');

/** A language configured on the site may acquire a translation after this editor's manifest was read. */
export const AddedMdxTranslationKeepsItsAddressAndSettings: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new (class extends TranslatedContentAPI {
      override async getContentManifest() {
        return { ...englishManifest(), type: 'mdx' as const };
      }
      override async getLocalizedWithManifest(hint: ContentManifest, locale: string) {
        return hint.locales[locale] ? this.getLocalized(hint.id, locale) : null;
      }
    })('mdx');
    setContentAPIClient(api);
    return () => setContentAPIClient(previous);
  },
  render: () => <SavingPageEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('heading', { name: 'Hello' }, mdxEditorLoad)).toBeVisible();
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await canvas.findByRole('heading', { name: 'Bonjour' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Page settings' }));
    const dialog = within(await screen.findByRole('dialog'));
    await expect(dialog.getByRole('textbox', { name: /^Title/ })).toHaveValue('French page');
    await expect(dialog.getByDisplayValue('/fr/page')).toBeVisible();
  },
};

/** Text typed while a save is out stays in the editor once the save lands, still unsaved, and the next save keeps it. */
export const TypingDuringASaveKeepsTheText: Story = {
  parameters: WITH_SAVE,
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
    await expect(canvas.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'false');
    // The same editor: the save did not replace it, which would also have dropped its focus and selection.
    await expect(title.isConnected).toBe(true);

    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.page.localized.content.puckData.root.props.title).toBe('Saved part and more'));
  },
};

let autosaveClient: QueryClient;
/**
 * On local files the page saves by itself. A block added elsewhere appears while the author stays in the field, and
 * undo takes back what the author typed, not that block.
 */
export const SavesByItselfAndTakesInAChangeFromElsewhere: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new StrictContentAPI();
    api.release();
    setContentAPIClient(api);
    autosaveClient = new QueryClient(getUIConfig().queryClientOptions);
    return () => {
      autosaveClient.clear();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor client={autosaveClient} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const saved = () => {
      const { root, content } = api.page.localized.content.puckData;
      return { title: root.props.title, blocks: content.length };
    };
    const shownBlocks = () => canvasElement.querySelector('iframe')?.contentDocument?.querySelectorAll('p').length;
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await waitFor(() => expect(shownBlocks()).toBe(1), { timeout: 5000 });
    await expect(canvas.queryByRole('button', { name: 'Save' })).toBeNull();
    await expect(api.saves).toBe(0);

    await userEvent.type(title, ' typed');
    await waitFor(() => expect(saved()).toEqual({ title: 'Page typed', blocks: 1 }), { timeout: 5000 });
    await expect(api.saves).toBe(1);

    const { localized } = api.page;
    const { puckData } = localized.content;
    const blocks = [...puckData.content, { type: 'Feed', props: { id: 'Feed-2' } }];
    api.page = {
      ...api.page,
      localized: { ...localized, etag: 'elsewhere', content: { puckData: { ...puckData, content: blocks } } },
    };
    await autosaveClient.invalidateQueries({ queryKey: ['content'] });
    await waitFor(() => expect(shownBlocks()).toBe(2), { timeout: 5000 });
    await expect(title).toHaveFocus();
    await userEvent.keyboard(' on');
    await expect(title).toHaveValue('Page typed on');
    await waitFor(() => expect(saved()).toEqual({ title: 'Page typed on', blocks: 2 }), { timeout: 5000 });

    const undo = canvas.getByRole('button', { name: /^undo$/i });
    await waitFor(async () => {
      await userEvent.click(undo);
      await expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Page');
    });
    await waitFor(() => expect(saved()).toEqual({ title: 'Page', blocks: 2 }), { timeout: 5000 });
    await expect(shownBlocks()).toBe(2);
  },
};

/**
 * A page someone else saved between this save and its read-back is not this editor's own: the editor stays as the author
 * left it, and the next save cannot write over their change without the conflict dialog.
 */
export const AnotherSaveBeforeTheReadBackKeepsTheEditor: Story = {
  parameters: WITH_SAVE,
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

    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My title');

    await userEvent.type(title, ' again');
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await expect(await screen.findByRole('dialog', { name: /changed while you were editing/ })).toBeVisible();
    await expect(api.page.localized.content.puckData.root.props.title).toBe('Their title');
  },
};

/** A refused save tells the editor why, keeps the edits unsaved, and never opens the conflict dialog. */
function refusedSave(reason: 'page_too_large' | 'busy', message: string): Story {
  return {
    parameters: WITH_SAVE,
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
      // The status badge says the save failed, and Save stays enabled, so the kept edits can be saved again.
      await expect(canvas.getByText('Not saved')).toBeVisible();
      await expect(canvas.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'false');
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

function pickLocaleOption(locale: string) {
  return clickWhenInteractive(() => within(document.body).getByTestId(`locale-option-${locale}`));
}

async function chooseEditorLocale(canvasElement: HTMLElement, locale: string) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole('combobox', { name: 'Locale' }, { timeout: 10_000 }));
  await pickLocaleOption(locale);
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
      // The locale list's own options: Puck's zoom `<select>` and the MDX toolbar's lists share the document.
      const choices = await within(document.body).findAllByTestId(/^locale-option-/);
      await expect(choices.map((choice) => choice.textContent)).toEqual(
        count === 3 ? ['en', 'fr', 'nl'] : ['en', 'fr'],
      );
      await pickLocaleOption('fr');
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
      await expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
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
      await expect(await canvas.findByRole('heading', { name: 'Hello' }, mdxEditorLoad)).toBeVisible();
      await chooseEditorLocale(canvasElement, 'fr');
      await expect(await canvas.findByRole('heading', { name: 'Bonjour' })).toBeVisible();
      if (configuredLocales.includes('nl')) {
        await chooseEditorLocale(canvasElement, 'nl');
        await waitFor(() => expect(canvas.getByRole('combobox', { name: 'Locale' })).toHaveTextContent('nl'));
        await expect(canvas.queryByText('Not found')).not.toBeInTheDocument();
        await expect(canvas.queryByRole('heading', { name: 'Bonjour' })).not.toBeInTheDocument();
        await expect(canvas.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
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
  parameters: WITH_SAVE,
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
    const options = await within(document.body).findAllByTestId(/^locale-option-/);
    await expect(options.map((option) => option.textContent)).toEqual(['en', 'fr']);
    await expect(within(document.body).queryByRole('option', { name: 'nl' })).not.toBeInTheDocument();
    await pickLocaleOption('fr');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My English draft');
    await expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
    await expect(api.saves).toBe(0);
  },
};

/** The real locale dropdown must use the existing Cancel, Discard and Save navigation decisions. */
let localeSelectorRouter: ReturnType<typeof createMemoryRouter>;
export const ChoosingLocaleProtectsUnsavedEdits: Story = {
  parameters: WITH_SAVE,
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
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My unsaved English title');
    await expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=en&panel=settings');

    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=fr&panel=settings');
    await expect(localeSelectorRouter.state.historyAction).toBe('REPLACE');
    await chooseEditorLocale(canvasElement, 'en');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Page'));

    const savedTitle = canvas.getByRole('textbox', { name: 'title' });
    await userEvent.clear(savedTitle);
    await userEvent.type(savedTitle, 'My saved English title');
    await chooseEditorLocale(canvasElement, 'nl');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Save & Continue' }));
    await waitFor(() => expect(api.saves).toBe(1));
    await expect(api.savedLocales).toEqual(['en']);
    await expect(savedTitle).toHaveValue('My saved English title');
    await expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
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
  parameters: WITH_SAVE,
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
    await userEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));
    await waitFor(() => expect(api.saves).toBe(1));
    await expect(screen.getByRole('button', { name: 'Save & Continue' })).toHaveAttribute('aria-disabled', 'true');
    await expect(screen.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await chooseEditorLocale(canvasElement, 'nl');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    api.release();
    await waitFor(() => expect(api.page.localized.content.puckData.root.props.title).toBe('My English draft'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save & Continue' })).not.toHaveAttribute('aria-disabled'),
    );
    await expect(localeSelectorRouter.state.location.search).toBe('?locale=en');
    await expect(canvas.getByRole('combobox', { name: 'Locale', hidden: true })).toHaveTextContent('en');
    await expect(screen.getByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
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
    await expectTheEditorSkeleton(canvasElement);
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();

    staleManifestApi.releaseManifest();
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 10_000 });
    await expect(title).toHaveValue('French page');
    await expect(staleManifestApi.manifestReads).toBe(1);
  },
};

/**
 * While the page is read, the editor shows its own layout, then the page replaces it. The page is opened cold (nothing
 * cached), from the list, which says its kind: the skeleton draws that editor's header, wrapping as it will. The
 * route's read and the editor's own hand over through one skeleton: its status node is never replaced.
 */
const LOADING_VIEWPORTS = {
  viewport: {
    options: {
      phone320: { name: 'Phone 320', styles: { width: '320px', height: '640px' } },
      phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      tablet768: { name: 'Tablet 768', styles: { width: '768px', height: '1024px' } },
      tablet800: { name: 'Tablet 800', styles: { width: '800px', height: '1024px' } },
      desktop1260: { name: 'Desktop 1260', styles: { width: '1260px', height: '800px' } },
      desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' } },
      desktop1728: { name: 'Desktop 1728', styles: { width: '1728px', height: '1117px' } },
    },
  },
};

function expectEditorBoundary(actual: number, expected: number) {
  return expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
}

type Edges = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
const EDGES = ['left', 'right', 'top', 'bottom'] as const;

/** The edges, of each named loaded rectangle, more than 2px from where the skeleton drew it: empty when none moved. */
function movedEdges(pairs: readonly (readonly [string, Edges, Edges])[]) {
  return pairs.flatMap(([name, loaded, drawn]) =>
    EDGES.filter((edge) => Math.abs(loaded[edge] - drawn[edge]) > 2).map(
      (edge) => `${name}.${edge}: ${loaded[edge]} vs ${drawn[edge]}`,
    ),
  );
}

type Pane = 'editor' | 'palette' | 'properties' | 'nav';
const PANES: readonly Pane[] = ['editor', 'palette', 'properties', 'nav'];

/** The skeleton's canvas: the frame the page is drawn in, and the bar of zoom and device controls above it. */
interface CanvasSkeleton {
  frame?: DOMRect;
  controls?: DOMRect;
  controlItems: DOMRect[];
}

function canvasSkeleton(canvasElement: HTMLElement): CanvasSkeleton {
  const controls = canvasElement.querySelector('[data-testid="editor-skeleton-canvas-controls"]');
  return {
    frame: canvasElement.querySelector('[data-testid="editor-skeleton-frame"]')?.getBoundingClientRect(),
    controls: controls?.getBoundingClientRect(),
    controlItems: controls ? visibleRects(controls, '[data-slot="skeleton"]') : [],
  };
}

/** The shown matches, left to right. */
function visibleRects(root: Element, selector: string) {
  return [...root.querySelectorAll(selector)]
    .map((node) => node.getBoundingClientRect())
    .filter((rect) => rect.width > 0)
    .toSorted((a, b) => a.left - b.left);
}

/** Puck's canvas frame, its controls bar and each control in it lie within 2px of where the skeleton drew them. */
async function expectPuckCanvasGeometry(canvasElement: HTMLElement, skeleton: CanvasSkeleton) {
  const frame = canvasElement.querySelector('[class*="_PuckCanvas-inner_"]');
  const controls = canvasElement.querySelector('[class*="_PuckCanvas-controls_"]');
  if (!frame || !controls) throw new Error('The loaded Puck canvas has no frame or controls bar.');
  const items = visibleRects(controls, 'button, select');
  // Infinitely far, so a shape the skeleton lacks shows as moved.
  const missing = {
    left: Number.NEGATIVE_INFINITY,
    right: Number.NEGATIVE_INFINITY,
    top: Number.NEGATIVE_INFINITY,
    bottom: Number.NEGATIVE_INFINITY,
  };
  await expect(
    movedEdges([
      ['frame', frame.getBoundingClientRect(), skeleton.frame ?? missing],
      ['controls', controls.getBoundingClientRect(), skeleton.controls ?? missing],
      ...items.map((item, index) => [`control ${index}`, item, skeleton.controlItems[index] ?? missing] as const),
    ]),
  ).toEqual([]);
  await expect(skeleton.controlItems.length).toBe(items.length);
}

/** The vertical centre of the icon inside `button`. */
function iconCentre(button: Element | null): number {
  const icon = button?.querySelector('svg');
  if (!icon) throw new Error('The canvas controls have no such icon button.');
  const rect = icon.getBoundingClientRect();
  return (rect.top + rect.bottom) / 2;
}

/** Embedded, the canvas's Undo icon is centred with Puck's device icons, within 1px. */
async function expectUndoCentredWithDeviceIcons(canvasElement: HTMLElement) {
  const controls = canvasElement.querySelector('[class*="_ViewportControls-actionsInner_"]');
  if (!controls) throw new Error('The loaded Puck canvas has no controls.');
  const undo = iconCentre(controls.querySelector('[aria-label="Undo"]'));
  const device = iconCentre(controls.querySelector('button[title*="Mobile"]'));
  await expect(Math.abs(undo - device)).toBeLessThanOrEqual(1);
}

/**
 * Embedded, the canvas controls row lies on the screen and every control in it can be reached: on the screen, or by
 * scrolling the row when it is wider than the screen; none is cut off where scrolling cannot reach. The page does not
 * scroll sideways for them.
 */
async function expectCanvasControlsReachable(canvasElement: HTMLElement) {
  const row = canvasElement.querySelector<HTMLElement>('[class*="_ViewportControls-actionsInner_"]');
  if (!row) throw new Error('The loaded Puck canvas has no controls.');
  const width = document.documentElement.clientWidth;
  await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  const box = row.getBoundingClientRect();
  await expect(box.left).toBeGreaterThanOrEqual(0);
  await expect(box.right).toBeLessThanOrEqual(width);
  const cutOff = () =>
    visibleRects(row, 'button, select')
      .filter((rect) => rect.left < box.left - 0.5 || rect.right > box.right + 0.5)
      .map((rect) => `${rect.left}..${rect.right}`);
  row.scrollLeft = 0;
  const atStart = visibleRects(row, 'button, select');
  await expect(atStart[0]?.left ?? box.left).toBeGreaterThanOrEqual(box.left - 0.5);
  if (row.scrollWidth > row.clientWidth) {
    await expect(['auto', 'scroll']).toContain(getComputedStyle(row).overflowX);
    row.scrollLeft = row.scrollWidth;
    const atEnd = visibleRects(row, 'button, select');
    await expect(atEnd.at(-1)?.right ?? box.right).toBeLessThanOrEqual(box.right + 0.5);
    row.scrollLeft = 0;
  } else {
    await expect(cutOff()).toEqual([]);
  }
}

/** Each of the loaded editor's panes lies within 2px of the skeleton's; a pane the skeleton keeps at zero width stays so. */
async function expectLoadingBodyGeometry(
  canvasElement: HTMLElement,
  page: LoadingPage,
  skeleton: Record<Pane, DOMRect | undefined> & { canvas: CanvasSkeleton; tools?: DOMRect },
) {
  if (page.endsWith('puck')) {
    const loaded = {
      editor: canvasElement.querySelector<HTMLElement>('[class*="_PuckCanvas_"]'),
      palette: canvasElement.querySelector<HTMLElement>('[class*="_Sidebar--left_"]'),
      properties: canvasElement.querySelector<HTMLElement>('[class*="_Sidebar--right_"]'),
      nav: canvasElement.querySelector<HTMLElement>('[class*="PuckLayout-nav"]'),
    };
    // Puck keeps its room on a short screen: the editor scrolls rather than crushing the canvas.
    const surface = canvasElement.querySelector('[data-canvas-surface]');
    if (!surface) throw new Error('The loaded Puck editor has no canvas surface.');
    await expect(getComputedStyle(surface).minHeight).toBe('400px');
    const moved = PANES.flatMap((name) => {
      const pane = loaded[name];
      const drawn = skeleton[name];
      if (!pane || !drawn) throw new Error(`The loaded Puck editor or its skeleton has no ${name} pane.`);
      const bounds = pane.getBoundingClientRect();
      if (drawn.width !== 0) return movedEdges([[name, bounds, drawn]]);
      return bounds.width > 2 ? [`${name}.width: ${bounds.width} vs 0`] : [];
    });
    await expect(moved).toEqual([]);
    await expectPuckCanvasGeometry(canvasElement, skeleton.canvas);
    // The rail is as big as its items need: none of its labels is cut off.
    const { nav } = loaded;
    if (!nav) throw new Error('The loaded Puck editor has no plugin rail.');
    await expect(nav.scrollWidth).toBeLessThanOrEqual(nav.clientWidth);
    await expect(nav.scrollHeight).toBeLessThanOrEqual(nav.clientHeight);
    return;
  }
  const editor = canvasElement.querySelector<HTMLElement>('.conloca-mdx-editor-surround');
  const properties = canvasElement.querySelector<HTMLElement>('.conloca-jsx-props-panel');
  if (!editor || !properties || !skeleton.editor || !skeleton.properties) {
    throw new Error('The loaded MDX editor or its skeleton has no editor or properties pane.');
  }
  const editorBounds = editor.getBoundingClientRect();
  const propertiesBounds = properties.getBoundingClientRect();
  await expectEditorBoundary(editorBounds.left, skeleton.editor.left);
  await expectEditorBoundary(editorBounds.right, skeleton.editor.right);
  await expectEditorBoundary(propertiesBounds.left, skeleton.properties.left);
  await expectEditorBoundary(propertiesBounds.right, skeleton.properties.right);
  // Embedded, the formatting row is always shown at the top of the editor pane, where the skeleton drew its place.
  if (!page.startsWith('embedded')) return;
  const toolbar = canvasElement.querySelector('.mdxeditor-toolbar-wrap');
  if (!toolbar || !skeleton.tools) throw new Error('The loaded MDX editor or its skeleton has no formatting row.');
  await expect(movedEdges([['tools', toolbar.getBoundingClientRect(), skeleton.tools]])).toEqual([]);
}

/** The header's visible controls, left to right: what sits in the header row, not what floats below it. */
function headerControls(header: Element, selector: string) {
  const row = header.getBoundingClientRect();
  return [...header.querySelectorAll(selector)]
    .map((control) => control.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.top >= row.top && rect.bottom <= row.bottom);
}

/** The loaded Puck header fills the skeleton's row, and each of its controls sits where the skeleton drew it. */
async function expectPuckHeaderGeometry(canvasElement: HTMLElement, skeleton: { row: DOMRect; controls: DOMRect[] }) {
  const header = canvasElement.querySelector('header');
  if (!header) throw new Error('The loaded Puck editor has no header.');
  const controls = headerControls(header, 'button, a[href]');
  await expect(controls.length).toBe(skeleton.controls.length);
  await expect(
    movedEdges([
      ['header', header.getBoundingClientRect(), skeleton.row],
      ...controls.map((control, index) => [`control ${index}`, control, skeleton.controls[index] ?? control] as const),
    ]),
  ).toEqual([]);
}

type LoadingPage =
  | 'puck'
  | 'one-locale puck'
  | 'untitled puck'
  | 'embedded puck'
  | 'single-locale live mdx'
  | 'two-locale saved mdx'
  | 'embedded single-locale live mdx'
  | 'embedded two-locale saved mdx';

/** Text at 150 %, the size between the large-text stories' 200 % and the default; returns its undo. */
function textAt150() {
  document.documentElement.style.fontSize = '150%';
  return () => document.documentElement.style.removeProperty('font-size');
}

let loadingApi: HeldManifestContentAPI;
let loadingClient: QueryClient;
let loadingRouter: ReturnType<typeof createMemoryRouter>;
const loadingShowsTheEditorSkeleton = (
  page: LoadingPage,
  size: keyof typeof LOADING_VIEWPORTS.viewport.options,
  text: 100 | 150 | 200 = 100,
): Story => ({
  parameters: LOADING_VIEWPORTS,
  globals: { viewport: { value: size, isRotated: false } },
  beforeEach: () => {
    const resetText = text === 200 ? largeText() : text === 150 ? textAt150() : undefined;
    const type = page.endsWith('puck') ? 'puck' : 'mdx';
    const previous = getContentAPIClient();
    const previousUi = getUIConfig();
    configureUI({
      ...previousUi,
      ...(page.startsWith('embedded') ? { embeddedChrome: true } : {}),
      ...(page.endsWith('live mdx') ? { docChannel: createFakeDocChannel({ mdx: '# Hello' }).channel } : {}),
    });
    loadingApi = new HeldManifestContentAPI(
      type,
      page.endsWith('live mdx'),
      type === 'puck',
      page === 'one-locale puck' ? 'english only' : page === 'untitled puck' ? 'untitled' : undefined,
    );
    loadingClient = new QueryClient(getUIConfig().queryClientOptions);
    loadingRouter = createMemoryRouter([{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={CONFIG} /> }], {
      initialEntries: [{ pathname: `/pages/${PAGE.id}`, state: { page: { type, pathname: PAGE.localized.pathname } } }],
    });
    setContentAPIClient(loadingApi);
    return () => {
      loadingApi.releaseManifest();
      loadingApi.releaseLocalized();
      loadingClient.clear();
      setContentAPIClient(previous);
      configureUI(previousUi);
      resetText?.();
    };
  },
  render: () => <SavingPageEditor client={loadingClient} router={loadingRouter} />,
  play: async ({ canvasElement }) => {
    const type = page.endsWith('puck') ? 'puck' : 'mdx';
    const width = Number.parseInt(LOADING_VIEWPORTS.viewport.options[size].styles.width, 10);
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(width));
    await waitFor(() => expect(loadingApi.manifestReads).toBe(1));
    // Only the held page read is left in flight: the sites config the header's locales come from has landed.
    await waitFor(() => expect(loadingClient.isFetching()).toBe(1));
    await expectTheEditorSkeleton(canvasElement);
    // Every page editor reports its header once it is open: until then an embedding toolbar holds its places.
    await expect(openEditorChrome().page).toBeNull();
    await expect(openEditorChrome().noPage).toBeUndefined();
    const canvas = within(canvasElement);
    const status = canvas.getByText('Loading page');
    // Any other "Loading page" node seen before the page lands is a remount: a second announcement of the same wait.
    let replacedStatus = false;
    const observer = new MutationObserver(() => {
      // queryAll: two regions at once is the remount case, and a throw in an observer callback would be swallowed.
      if (canvas.queryAllByText('Loading page').some((node) => node !== status)) replacedStatus = true;
    });
    observer.observe(canvasElement, { childList: true, subtree: true });
    if (type === 'puck') {
      // Puck's header lists the page's own locales, known from its versions: measured once those land, its read held.
      loadingApi.releaseManifest();
      await waitFor(() => expect(loadingApi.localizedReads).toBeGreaterThan(0));
    }
    const skeletonHeader = canvas.queryByTestId('editor-skeleton-header')?.getBoundingClientRect().height ?? 0;
    const skeleton = {
      tools: canvas.queryByTestId('editor-skeleton-tools')?.getBoundingClientRect(),
      editor: canvas.queryByTestId('editor-skeleton-editor')?.getBoundingClientRect(),
      palette: canvas.queryByTestId('editor-skeleton-palette')?.getBoundingClientRect(),
      properties: canvas.queryByTestId('editor-skeleton-properties')?.getBoundingClientRect(),
      nav: canvas.queryByTestId('editor-skeleton-nav')?.getBoundingClientRect(),
      canvas: canvasSkeleton(canvasElement),
    };
    const skeletonHeaderRow = canvas.queryByTestId('editor-skeleton-header');
    // The title's shape comes first; the rest are the controls.
    const puckHeader = skeletonHeaderRow && {
      row: skeletonHeaderRow.getBoundingClientRect(),
      controls: headerControls(skeletonHeaderRow, '[data-slot="skeleton"]').slice(1),
    };
    loadingApi.releaseManifest();
    loadingApi.releaseLocalized();
    // Puck's fields panel is closed on a phone and in the shell, so its editor shows as Puck's own root. A phone's MDX
    // header folds its actions behind More actions; an embedded MDX page has no header, its formatting row shown.
    await waitFor(
      () =>
        expect(
          page.endsWith('puck')
            ? canvasElement.querySelector('[class*="Puck"]')
            : page.startsWith('embedded')
              ? canvasElement.querySelector('.mdxeditor-toolbar-wrap')
              : size === 'phone390'
                ? canvas.getByRole('button', { name: 'More actions' })
                : canvas.getByRole('link', { name: 'Open published page in a new tab' }),
        ).toBeVisible(),
      { timeout: 10_000 },
    );
    await waitFor(() => expect(canvasElement.querySelector('[aria-busy="true"]')).toBeNull());
    observer.disconnect();
    // The same node all along: the skeleton neither remounted nor announced a second time.
    await expect(replacedStatus).toBe(false);
    // The loaded header takes the skeleton's row, so the canvas below does not move when the page lands.
    await expectEditorBoundary(
      canvasElement.querySelector('header')?.getBoundingClientRect().height ?? 0,
      skeletonHeader,
    );
    await expectLoadingBodyGeometry(canvasElement, page, skeleton);
    if (
      page.startsWith('embedded') &&
      type === 'mdx' &&
      (size === 'tablet768' || size === 'desktop1260') &&
      text === 100
    ) {
      // The in-between widths these stories are for: the formatting row wrapped onto a second line.
      const toolbar = canvasElement.querySelector('.mdxeditor-toolbar-wrap')?.getBoundingClientRect();
      await expect(toolbar?.height).toBeGreaterThan(60);
    }
    if (page === 'embedded puck') {
      await expectUndoCentredWithDeviceIcons(canvasElement);
      await expectCanvasControlsReachable(canvasElement);
    }
    await expect(openEditorChrome().noPage).toBeUndefined();
    if (page.startsWith('embedded')) await waitFor(() => expect(openEditorChrome().page).not.toBeNull());
    if (type === 'puck' && page !== 'embedded puck') {
      if (!puckHeader) throw new Error('The Puck skeleton has no header.');
      await expectPuckHeaderGeometry(canvasElement, puckHeader);
    }
  },
});
export const LoadingShowsTheEditorSkeleton: Story = loadingShowsTheEditorSkeleton('puck', 'desktop1280');
export const PuckMatchesTheLoadedHeaderOnAPhone: Story = loadingShowsTheEditorSkeleton('puck', 'phone390');
export const PuckMatchesTheLoadedHeaderAtLargeText: Story = loadingShowsTheEditorSkeleton('puck', 'phone390', 200);
export const PuckMatchesTheLoadedHeaderAtLargeTextOnADesktop: Story = loadingShowsTheEditorSkeleton(
  'puck',
  'desktop1280',
  200,
);
/**
 * From 638px to about 875px the header's width shares the columns' room, title included. A title is not known before
 * the page is read, so the skeleton draws Puck's own for an untitled page; with that title the columns hold still.
 */
export const PuckKeepsItsColumnsOnATablet: Story = loadingShowsTheEditorSkeleton('untitled puck', 'tablet768');
export const PuckKeepsItsColumnsOnAWideTablet: Story = loadingShowsTheEditorSkeleton('untitled puck', 'tablet800');
/** A page in one locale on a two-locale site: Puck's header has no locale picker, so neither has the skeleton. */
export const OneLocalePuckHasNoLocalePicker: Story = loadingShowsTheEditorSkeleton('one-locale puck', 'desktop1280');
export const EmbeddedPuckHasNoHeaderRow: Story = loadingShowsTheEditorSkeleton('embedded puck', 'desktop1280');
export const EmbeddedPuckHasNoHeaderRowOnAPhone: Story = loadingShowsTheEditorSkeleton('embedded puck', 'phone390');
export const EmbeddedPuckHasNoHeaderRowOnASmallPhone: Story = loadingShowsTheEditorSkeleton(
  'embedded puck',
  'phone320',
);
export const MdxLoadingShowsTheEditorSkeleton: Story = loadingShowsTheEditorSkeleton(
  'two-locale saved mdx',
  'desktop1280',
);
export const MdxMatchesTheLoadedHeaderOnAPhone: Story = loadingShowsTheEditorSkeleton(
  'two-locale saved mdx',
  'phone390',
);
export const LiveMdxMatchesTheLoadedHeader: Story = loadingShowsTheEditorSkeleton(
  'single-locale live mdx',
  'desktop1280',
);
export const LiveMdxMatchesTheLoadedHeaderOnAPhone: Story = loadingShowsTheEditorSkeleton(
  'single-locale live mdx',
  'phone390',
);
/** Embedded, an MDX page has no header row: the skeleton draws the formatting row where the loaded one lands. */
export const EmbeddedLiveMdxMatchesTheLoadedToolsRow: Story = loadingShowsTheEditorSkeleton(
  'embedded single-locale live mdx',
  'desktop1280',
);
export const EmbeddedLiveMdxMatchesTheLoadedToolsRowOnAPhone: Story = loadingShowsTheEditorSkeleton(
  'embedded single-locale live mdx',
  'phone390',
);
export const EmbeddedMdxMatchesTheLoadedToolsRow: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'desktop1280',
);
export const EmbeddedMdxMatchesTheLoadedToolsRowOnAPhone: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'phone390',
);
/** At 768 the pane is too narrow for the formatting row's one line and too wide to scroll it: it wraps in two. */
export const EmbeddedMdxMatchesTheLoadedToolsRowOnATablet: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'tablet768',
);
/** A 940px pane is 6px short of the formatting row's one line: the narrowest placeholder that still wraps with it. */
export const EmbeddedMdxMatchesTheLoadedToolsRowJustShortOfOneLine: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'desktop1260',
);
/** At 200 % text the toolbar's icons keep their pixels while its spacing and select grow: so does the skeleton. */
export const EmbeddedMdxMatchesTheLoadedToolsRowAtLargeText: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'phone390',
  200,
);
export const EmbeddedMdxMatchesTheLoadedToolsRowAtLargeTextOnATablet: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'tablet768',
  200,
);
export const EmbeddedMdxMatchesTheLoadedToolsRowAtLargeTextOnADesktop: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'desktop1280',
  200,
);
/**
 * At 150 % text a 1248px pane holds the formatting row on one line, where a placeholder that grew all its sizes with the
 * text would wrap it: its icons keep their pixels.
 */
export const EmbeddedMdxMatchesTheLoadedToolsRowAtMidText: Story = loadingShowsTheEditorSkeleton(
  'embedded two-locale saved mdx',
  'desktop1728',
  150,
);

/** The room a phone keyboard leaves: 60 % of a 390×844 phone, the size the frame shrinks to. */
const KEYBOARD_VIEWPORTS = {
  viewport: {
    options: { phone390Keyboard: { name: 'Phone 390, keyboard open', styles: { width: '390px', height: '506px' } } },
  },
};

/** With the keyboard open Puck's bottom tab bar steps aside: the focused field stays in view, nothing fixed over it. */
export const KeyboardHidesPuckTabs: Story = {
  parameters: KEYBOARD_VIEWPORTS,
  globals: { viewport: { value: 'phone390Keyboard', isRotated: false } },
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new HeldSaveContentAPI();
    setContentAPIClient(api);
    return () => {
      delete document.documentElement.dataset.keyboard;
      setContentAPIClient(previous);
    };
  },
  render: function KeyboardEditor() {
    const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    const [router] = useState(() => createPageEditorRouter());
    return (
      <QueryClientProvider client={queryClient}>
        <div style={{ height: '100dvh' }}>
          <RouterProvider router={router} />
        </div>
      </QueryClientProvider>
    );
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
    const canvas = within(canvasElement);
    // A phone opens the page's fields from Puck's tab bar, then types into one.
    const fields = await waitFor(
      () => {
        const nav = canvasElement.querySelector<HTMLElement>('[class*="PuckLayout-nav"]');
        if (!nav) throw new Error('Puck has no tab bar yet.');
        return within(nav).getByText('Fields');
      },
      { timeout: 10_000 },
    );
    await userEvent.click(fields);
    const title = await canvas.findByRole('textbox', { name: 'title' });
    title.focus();
    document.documentElement.dataset.keyboard = 'open';
    // What the page runs on `viewport.keyboard`, once Puck's panel has finished opening.
    await waitFor(async () => {
      revealEditedField(document);
      const field = title.getBoundingClientRect();
      await expect(field.top, 'the field is below the top').toBeGreaterThanOrEqual(0);
      await expect(field.bottom, 'the field is above the keyboard').toBeLessThanOrEqual(window.innerHeight);
    });
    const tabs = canvasElement.querySelector<HTMLElement>('[class*="PuckLayout-nav"]');
    await expect(tabs, 'Puck draws its tab bar').not.toBeNull();
    await expect(tabs?.getBoundingClientRect().height, 'the tab bar steps aside').toBe(0);
    const layout = canvasElement.querySelector<HTMLElement>('[class*="_PuckLayout-inner_"]');
    if (!layout) throw new Error('Puck has no layout grid.');
    await expect(getComputedStyle(layout).gridTemplateRows.split(' ').at(-1), 'no empty band where it was').toBe('0px');
  },
};

/** A page opened by its address alone has no known kind: the skeleton guesses no header row, only the body. */
export const UnknownPageKindHasNoHeaderRow: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    loadingApi = new HeldManifestContentAPI('mdx', false, true);
    setContentAPIClient(loadingApi);
    return () => {
      loadingApi.releaseManifest();
      loadingApi.releaseLocalized();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor />,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(loadingApi.manifestReads).toBe(1));
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Loading page')).toHaveAttribute('role', 'status');
    await expect(canvas.queryByTestId('editor-skeleton-header')).toBeNull();
    await expect(canvasElement.querySelector('[data-slot="skeleton"].h-full')).toBeNull();
    loadingApi.releaseManifest();
    const skeletonHeader = await canvas.findByTestId('editor-skeleton-header');
    const skeletonHeaderHeight = skeletonHeader.getBoundingClientRect().height;
    loadingApi.releaseLocalized();
    await waitFor(() => expect(canvas.getByRole('link', { name: 'Open published page in a new tab' })).toBeVisible());
    await expect(canvasElement.querySelector('header')?.getBoundingClientRect().height ?? 0).toBe(skeletonHeaderHeight);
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
    await expect(await canvas.findByRole('heading', { name: 'Bonjour' }, mdxEditorLoad)).toBeVisible();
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
    await userEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));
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

let fragmentClient: QueryClient;
let fragmentRouter: ReturnType<typeof createMemoryRouter>;

/** The site's fragments are these from now on, and the open editor reads them again. */
async function listFragments(...ids: string[]): Promise<void> {
  const { locale, etag, created, modified } = PAGE.localized;
  api.fragments = ids.map((id) => ({
    id,
    kind: 'fragment',
    type: 'mdx',
    collection: 'fragments',
    locales: { en: { locale, etag, created, modified, name: id, meta: { title: `Shared ${id}` } } },
  }));
  await fragmentClient.refetchQueries({ queryKey: ['fragments'] });
}

/** A page whose one block holds text typed on the canvas, on a site whose fragments change while it is open. */
const withChangingFragments = {
  parameters: WITH_SAVE,
  beforeEach: () => {
    const previous = getContentAPIClient();
    api = new HeldSaveContentAPI();
    setContentAPIClient(api);
    fragmentClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    fragmentRouter = createPageEditorRouter(undefined, {
      categories: { other: { title: 'Other', components: ['Feed'] } },
      components: {
        Feed: {
          fields: { intro: { type: 'text', contentEditable: true } },
          defaultProps: { intro: 'Latest news' },
          render: ({ intro }) => <p style={{ height: 160 }}>{intro}</p>,
        },
      },
    });
    return () => {
      fragmentRouter.dispose();
      fragmentClient.clear();
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor client={fragmentClient} router={fragmentRouter} />,
} satisfies Story;

/** The block's text on the canvas, once it can be typed in. */
async function textOnCanvas(canvasElement: HTMLElement): Promise<HTMLElement> {
  const text = await waitFor(
    () => {
      const canvas = canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument;
      const found = canvas?.querySelector<HTMLElement>('[data-puck-component="Feed-1"] [data-puck-overlay-portal]');
      if (!found?.firstChild) throw new Error('the block has not rendered its text yet');
      return found;
    },
    { timeout: 10_000 },
  );
  await userEvent.hover(text);
  await waitFor(() => expect(text.isContentEditable).toBe(true));
  return text;
}

/** A fragment that joins or leaves the block list does not interrupt text selected on the canvas. */
export const ChangingFragmentsKeepTheTextSelectedOnTheCanvas: Story = {
  ...withChangingFragments,
  play: async ({ canvasElement }) => {
    const editor = within(canvasElement);
    const text = await textOnCanvas(canvasElement);
    text.focus();
    text.click();
    const canvas = text.ownerDocument;
    canvas.getSelection()?.setBaseAndExtent(text.firstChild ?? text, 7, text.firstChild ?? text, 11);
    const expectSelected = async () => {
      await expect(text.isConnected).toBe(true);
      await expect(canvas.activeElement).toBe(text);
      await expect(canvas.getSelection()?.toString()).toBe('news');
    };
    await expectSelected();
    await expect(editor.queryByRole('button', { name: 'Collapse Fragments' })).toBeNull();

    await listFragments('footer', 'banner');
    await expect(await editor.findByTestId('drawer-item:Fragment_footer')).toHaveTextContent('Shared footer');
    await expectSelected();

    await listFragments('banner');
    await waitFor(() => expect(editor.queryByTestId('drawer-item:Fragment_footer')).toBeNull());
    await expect(editor.getByTestId('drawer-item:Fragment_banner')).toBeVisible();
    await expectSelected();
  },
};

/** Someone else stores `intro` in the page's block, and the open editor reads the page again. */
async function changeIntroElsewhere(intro: string): Promise<void> {
  const { localized } = api.page;
  const puckData = { ...localized.content.puckData, content: [{ type: 'Feed', props: { id: 'Feed-1', intro } }] };
  api.page = { ...api.page, localized: { ...localized, etag: intro, content: { puckData } } };
  await fragmentClient.refetchQueries({ queryKey: ['content', PAGE.id] });
}

/** Text changed elsewhere shows on the canvas by itself, until the first press on the canvas. */
export const TextChangedElsewhereShowsUntilTheCanvasIsPressed: Story = {
  ...withChangingFragments,
  play: async ({ canvasElement }) => {
    await textOnCanvas(canvasElement);
    await changeIntroElsewhere('First change');
    await waitFor(async () => expect(await textOnCanvas(canvasElement)).toHaveTextContent('First change'), {
      timeout: 10_000,
    });

    const text = await textOnCanvas(canvasElement);
    await userEvent.click(text);
    await changeIntroElsewhere('Second change');
    await afterTheSaveLands();
    await expect(text.isConnected).toBe(true);
    await expect(text).toHaveTextContent('First change');
  },
};

/** A fragment deleted elsewhere while it is dragged onto the page: the drop still adds a block, which Undo removes. */
export const DroppingAFragmentThatIsGoneKeepsTheEditor: Story = {
  ...withChangingFragments,
  play: async ({ canvasElement }) => {
    const editor = within(canvasElement);
    const text = await textOnCanvas(canvasElement);
    const blocks = () => text.ownerDocument.querySelectorAll('[data-puck-component]');
    await listFragments('footer', 'banner');
    await editor.findByTestId('drawer-item:Fragment_footer');

    await dragTo(drawerItem(canvasElement, 'Fragment_footer'), pointOn(canvasElement, text), async () => {
      await listFragments('banner');
      await waitFor(() => expect(editor.queryByTestId('drawer-item:Fragment_footer')).toBeNull());
    });
    await waitFor(() => expect(blocks()).toHaveLength(2), { timeout: 5_000 });

    const undo = editor.getByRole('button', { name: 'undo' });
    await waitFor(() => expect(undo).toBeEnabled(), { timeout: 5_000 });
    await userEvent.click(undo);
    await waitFor(() => expect(blocks()).toHaveLength(1));
    await expect(text.isConnected).toBe(true);
    // The undo brings back the block list of its step, which still had the fragment.
    await waitFor(() => expect(editor.queryByTestId('drawer-item:Fragment_footer')).toBeNull());
    await expect(editor.getByTestId('drawer-item:Fragment_banner')).toBeVisible();
  },
};

/** A locale added in the background must not replace the open editor or its unsaved text. */
let localeUpdateClient: QueryClient;
export const AddingEnglishKeepsTheCurrentEdit: Story = {
  parameters: WITH_SAVE,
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
    await expect(canvas.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'false');
  },
};

/** A fallback URL must identify the displayed language before another translation becomes available. */
let fallbackLocaleRouter: ReturnType<typeof createMemoryRouter>;
let fallbackLocaleClient: QueryClient;
export const FallbackLocaleCanSwitchToANewTranslation: Story = {
  parameters: WITH_SAVE,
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
    await expect(await screen.findByRole('heading', { name: 'Save changes to French page?' })).toBeVisible();
    await expect(fallbackLocaleRouter.state.location.search).toBe('?locale=fr&panel=settings');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My French draft');
    await chooseEditorLocale(canvasElement, 'en');
    await expect(await screen.findByRole('heading', { name: 'Save changes to French page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Page'));
    await expect(fallbackLocaleRouter.state.location.search).toBe('?locale=en&panel=settings');
  },
};

/** Changing locale opens another editor, so dirty navigation needs the same decision as leaving the page. */
let localeNavigationRouter: ReturnType<typeof createMemoryRouter>;
export const ChangingLocaleProtectsUnsavedEdits: Story = {
  parameters: WITH_SAVE,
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
    await expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await localeNavigationRouter.navigate('/pages/vx-page?locale=en');
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('Page'));

    const title = canvas.getByRole('textbox', { name: 'title' });
    await userEvent.clear(title);
    await userEvent.type(title, 'My unsaved English title');
    await expect(canvas.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'false');

    // Other query parameters keep the same editor and do not ask to discard its draft.
    await localeNavigationRouter.navigate('/pages/vx-page?locale=en&panel=settings');
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=en&panel=settings');
    await expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My unsaved English title');

    await localeNavigationRouter.navigate('/pages/vx-page?locale=fr');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=en&panel=settings');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My unsaved English title');
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=en&panel=settings');

    await localeNavigationRouter.navigate('/pages/vx-page?locale=fr');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
    await expect(localeNavigationRouter.state.location.search).toBe('?locale=fr');
    await expect(title.isConnected).toBe(false);
  },
};

/** Individual manifest requests can fail, disappear, or be replaced while the route waits. */
class ControlledManifestContentAPI extends TranslatedContentAPI {
  readonly manifestIds: string[] = [];
  readonly reconnectBody = Promise.withResolvers<void>();
  holdBody = false;
  transientBodyFailure?: 'unavailable' | 'network';
  writeEtags: (string | undefined)[] = [];
  override async updateLocalized(input: UpdateInput) {
    this.writeEtags.push(input.etag);
    return super.updateLocalized(input);
  }
  override async getLocalized(id: string, locale: string) {
    if (this.holdBody) await this.reconnectBody.promise;
    if (this.transientBodyFailure) {
      const standalone = new ContentAPIClient({
        fetch: Object.assign(
          async () => {
            if (this.transientBodyFailure === 'network') throw new TypeError('Connection lost');
            return new Response(null, { status: 503 });
          },
          { preconnect: fetch.preconnect },
        ),
      });
      return standalone.getLocalized(id, locale);
    }
    return super.getLocalized(id, locale);
  }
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
    this.reconnectBody.resolve();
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
      await expectTheEditorSkeleton(canvasElement);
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
    await expect(canvasElement.querySelector(NOTICE)).toHaveTextContent('Showing cached page versions');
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
      await expectTheEditorSkeleton(canvasElement);
      await expect(canvasElement.querySelector(NOTICE)).toBeNull();
      await expect(canvas.queryByRole('heading', { name: "This page didn't load" })).not.toBeInTheDocument();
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

export const OfflinePageWithoutItsLinkedData: Story = {
  beforeEach: () => {
    const config = getUIConfig();
    configureUI({
      ...config,
      dataBindings: { siteName: 'default', locale: 'en', routes: { pages: { collections: ['posts'] } } },
    });
    const cleanup = prepareOfflineManifestRecovery('en');
    manifestRecoveryApi.getData = async () => ({ items: [], total: 0 });
    return () => {
      cleanup();
      configureUI(config);
    };
  },
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('Reconnect to load the pages and data this page shows.')).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
    onlineManager.setOnline(true);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1);
    await expect(await canvas.findByRole('textbox', { name: 'title' })).toHaveValue('Page');
  },
};

/** A paused refresh must not strand an already cached page in a loading screen. */
export const OpensCachedLocaleWhileOffline: Story = {
  beforeEach: () => prepareOfflineManifestRecovery('en'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 });
    await expect(title).toHaveValue('Page');
    await expect(canvasElement.querySelector(NOTICE)).toHaveTextContent('Showing cached page versions');
    await expect(manifestRecoveryApi.manifestReads).toBe(0);
    await userEvent.clear(title);
    await userEvent.type(title, 'My offline draft');
    manifestRecoveryApi.holdBody = true;
    onlineManager.setOnline(true);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.releaseManifest(1, 'translated');
    await waitFor(() => expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument());
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My offline draft');
    manifestRecoveryApi.page = {
      ...PAGE,
      localized: {
        ...PAGE.localized,
        etag: 'remote',
        content: { puckData: { content: [], root: { props: { title: 'Changed remotely' } } } },
      },
    };
    manifestRecoveryApi.reconnectBody.resolve();
    await waitFor(() =>
      expect(manifestRecoveryClient.getQueryData<LocalizedEntry>(['content', PAGE.id, 'en'])?.localized.etag).toBe(
        'remote',
      ),
    );
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('My offline draft');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
  },
};

/** A terminal body refusal wins even over the offline body that was already admitted for editing. */
export const OfflineDraftClosesOnBodyRefusal: Story = {
  beforeEach: () => prepareOfflineManifestRecovery('en'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5000 });
    await userEvent.type(title, ' offline');
    manifestRecoveryApi.holdBody = true;
    onlineManager.setOnline(true);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    // The page is still listed; it is the localized read that refuses access.
    manifestRecoveryApi.releaseManifest(1);
    manifestRecoveryApi.reconnectBody.reject(
      new APIClientError('Body access refused', ErrorCodes.FETCH_ERROR, { status: 403 }),
    );
    await expect(await canvas.findByText('Body access refused', {}, { timeout: 5000 })).toBeVisible();
    await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
  },
};

/** A cached locale opened offline keeps its dirty buffer and original write precondition through a failed recheck. */
function retryDirtyTranslation(failure: 'unavailable' | 'network'): Story {
  return {
    parameters: WITH_SAVE,
    beforeEach: () => {
      const wasOnline = onlineManager.isOnline();
      const cleanup = prepareManifestRecovery(60_000, 'en');
      manifestRecoveryClient.setQueryData(['content', PAGE.id, 'fr'], manifestRecoveryApi.frenchPage);
      return () => {
        cleanup();
        onlineManager.setOnline(wasOnline);
      };
    },
    render: () => <RecoveringManifestEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
      manifestRecoveryApi.releaseManifest(1, 'translated');
      await expect(await canvas.findByRole('textbox', { name: 'title' })).toHaveValue('Page');
      onlineManager.setOnline(false);
      await chooseEditorLocale(canvasElement, 'fr');
      const title = await canvas.findByRole('textbox', { name: 'title' });
      await waitFor(() => expect(title).toHaveValue('French page'));
      await userEvent.type(title, ' local');
      manifestRecoveryApi.transientBodyFailure = failure;
      onlineManager.setOnline(true);
      await expect(
        await canvas.findByText(/Could not check for changes to this translation/, {}, { timeout: 5000 }),
      ).toBeVisible();
      const retry = canvas.getByRole('button', { name: 'Try again' });
      await expect(retry).toBeVisible();
      await expect(title.isConnected).toBe(true);
      await expect(title).toHaveValue('French page local');
      manifestRecoveryApi.transientBodyFailure = undefined;
      manifestRecoveryApi.frenchPage = {
        ...manifestRecoveryApi.frenchPage,
        localized: {
          ...manifestRecoveryApi.frenchPage.localized,
          etag: 'v2',
          content: { puckData: { root: { props: { title: 'Remote French title' } }, content: [] } },
        },
      };
      await userEvent.click(retry);
      await waitFor(() => expect(canvas.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument());
      await waitFor(() =>
        expect(manifestRecoveryClient.getQueryData<LocalizedEntry>(['content', PAGE.id, 'fr'])?.localized.etag).toBe(
          'v2',
        ),
      );
      await expect(title.isConnected).toBe(true);
      await expect(title).toHaveValue('French page local');
      await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(manifestRecoveryApi.writeEtags).toEqual(['v1']));
      manifestRecoveryApi.release();
    },
  };
}
export const RetriesTransientBodyFailureWithoutLosingOfflineTranslation = retryDirtyTranslation('unavailable');
export const RetriesLostConnectionWithoutLosingOfflineTranslation = retryDirtyTranslation('network');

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
    await expect(canvas.queryByText('Not found')).not.toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: 'Back to pages' })).toBeVisible();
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
    await expect(await canvas.findByRole('heading', { name: "This page didn't load" })).toBeVisible();
    await waitFor(() => expect(openEditorChrome().noPage).toBe(true));
    await expect(canvas.getByText('Reconnect to load this page version.')).toBeVisible();
    await expect(canvas.queryByText('Not found')).not.toBeInTheDocument();
    await expect(canvas.getByRole('button', { name: 'Back to pages' })).toBeVisible();
    await expect(api.reads).toBe(0);
    onlineManager.setOnline(true);
    await expect(await canvas.findByRole('heading', { name: 'Hello' }, { timeout: 5_000 })).toBeVisible();
    await expect(canvas.queryByRole('heading', { name: "This page didn't load" })).not.toBeInTheDocument();
    // The failure screen going drops its hold: the page editor that opened is free to report its header.
    await waitFor(() => expect(openEditorChrome().noPage).toBeUndefined());
  },
};

/** A missing requested locale cannot be declared absent while the manifest request is paused. */
export const WaitsForConnectionBeforeResolvingAnUncachedLocale: Story = {
  beforeEach: () => prepareOfflineManifestRecovery('fr'),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Reconnect to load the latest page versions/)).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Back to pages' })).toBeVisible();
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
  parameters: WITH_SAVE,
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
    await waitFor(() => expect(canvasElement.querySelector(NOTICE)).toHaveTextContent('Showing cached page versions'));
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('Draft survives a failed refresh');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(title).toHaveValue('Draft survives a failed refresh');
    await expect(manifestRecoveryRouter.state.location.search).toBe('?locale=en');
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(4));
    manifestRecoveryApi.releaseManifest(4, 'translated');
    await waitFor(() => expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument());
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('Draft survives a failed refresh');
    await chooseEditorLocale(canvasElement, 'fr');
    await expect(await screen.findByRole('heading', { name: 'Save changes to Page?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(canvas.getByRole('textbox', { name: 'title' })).toHaveValue('French page'));
  },
};

/**
 * A known HTTP access refusal must retain the existing failure behavior even when a page is cached. `editing` opens the
 * page first: with `typed` the author has edited it, with `embedded` an embedding shell's toolbar holds its header.
 */
function refusesCachedPage(status: 401 | 403, editing?: 'typed' | 'embedded'): Story {
  return {
    beforeEach: () => {
      const previousUi = getUIConfig();
      if (editing === 'embedded') configureUI({ ...previousUi, embeddedChrome: true });
      const cleanup = prepareManifestRecovery(60_000, 'en');
      return () => {
        cleanup();
        configureUI(previousUi);
      };
    },
    render: () => <RecoveringManifestEditor />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
      let read = 1;
      if (editing) {
        manifestRecoveryApi.releaseManifest(1, 'translated');
        if (editing === 'typed') {
          const title = await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 });
          await userEvent.clear(title);
          await userEvent.type(title, 'Draft before access was refused');
        } else {
          // Embedded, the page's fields follow the selection; the reported header proves the editor is open.
          await waitFor(() => expect(openEditorChrome().page).not.toBeNull(), { timeout: 5_000 });
        }
        void manifestRecoveryClient.invalidateQueries({ queryKey: ['content', PAGE.id], exact: true });
        read = 2;
        await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(read));
      }
      const failure = new APIClientError('Access refused', ErrorCodes.FETCH_ERROR, { status });
      manifestRecoveryApi.failManifest(read, failure);
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(read + 1), { timeout: 5_000 });
      manifestRecoveryApi.failManifest(read + 1, failure);
      await expect(await canvas.findByRole('heading', { name: "This page didn't load" })).toBeVisible();
      await expect(canvas.getByText('Access refused')).toBeVisible();
      // No page editor follows: an embedding toolbar holds no places for its actions, the open page's header gone too.
      await waitFor(() => expect(openEditorChrome().noPage).toBe(true));
      await expect(openEditorChrome().page).toBeNull();
      await expect(canvas.queryByRole('textbox', { name: 'title' })).not.toBeInTheDocument();
      await expect(canvas.queryByText(/Showing cached page versions/)).not.toBeInTheDocument();
      if (editing !== 'typed') return;
      // The author's text is offered, and is back in the editor once the page may be read again.
      await expect(await canvas.findByRole('button', { name: 'Download my version' })).toBeVisible();
      await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(read + 2));
      manifestRecoveryApi.releaseManifest(read + 2, 'translated');
      await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 5_000 })).toHaveValue(
        'Draft before access was refused',
      );
    },
  };
}

export const CachedPageRespectsUnauthorizedResponse = refusesCachedPage(401);
export const CachedPageRespectsForbiddenResponse = refusesCachedPage(403);
export const EditingPageRespectsAccessRevocation = refusesCachedPage(403, 'typed');
export const EmbeddedEditingPageRespectsAccessRevocation = refusesCachedPage(403, 'embedded');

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
    await expect(canvasElement.querySelector(NOTICE)).toHaveTextContent('Showing cached page versions');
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
      await expect(await canvas.findByRole('heading', { name: "This page didn't load" })).toBeVisible();
      await expect(canvas.getByText('Unexpected page failure')).toBeVisible();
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
    await expect(await canvas.findByRole('heading', { name: "This page didn't load" })).toBeVisible();
    await expect(canvas.getByText('Not found')).toBeVisible();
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
    await expectTheEditorSkeleton(canvasElement);
    manifestRecoveryApi.releaseManifest(1);
    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 3_000 })).toHaveValue('Page');
    await expect(manifestRecoveryApi.manifestReads).toBe(1);
  },
};

/** A page that didn't load says so in an empty state: the server's message, Try again first, Back to pages beside it. */
export const LoadErrorOffersTryAgain: Story = {
  beforeEach: () => prepareManifestRecovery(),
  render: () => <RecoveringManifestEditor />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(1));
    manifestRecoveryApi.failManifest(1);
    await waitFor(() => expect(manifestRecoveryApi.manifestReads).toBe(2), { timeout: 5_000 });
    manifestRecoveryApi.failManifest(2);
    const heading = await canvas.findByRole('heading', { name: "This page didn't load" });
    const state = heading.closest<HTMLElement>('[data-slot="empty-state"]');
    if (!state) throw new Error('the load error is not an empty state');
    const failure = within(state);
    await expect(failure.getByText('ERROR')).toBeVisible();
    await expect(failure.getByText('Manifest refresh failed')).toBeVisible();
    await expect(failure.getByRole('button', { name: 'Try again' })).toHaveClass('bg-primary');
    await expect(failure.getByRole('button', { name: 'Back to pages' })).toHaveClass('bg-panel');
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
    await expect(await canvas.findByRole('heading', { name: "This page didn't load" })).toBeVisible();
    await expect(canvas.getByText('Manifest refresh failed')).toBeVisible();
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
    await expect(await canvas.findByRole('heading', { name: "This page didn't load" })).toBeVisible();
    await expect(canvas.getByText('Not found')).toBeVisible();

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
    await expectTheEditorSkeleton(canvasElement);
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
    await expectTheEditorSkeleton(canvasElement);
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
    await expectTheEditorSkeleton(canvasElement);
    manifestRecoveryApi.releaseManifest(3);

    await expect(await canvas.findByRole('textbox', { name: 'title' }, { timeout: 3_000 })).toHaveValue('Page');
    await expect(manifestRecoveryApi.manifestIds).toEqual([PAGE.id, 'vx-other', PAGE.id]);
  },
};

const HERO_CONFIG: Config = {
  components: { Hero: { fields: { title: { type: 'text' } }, render: ({ title }) => <h1>{title}</h1> } },
};
const HERO_PAGE = {
  content: [{ type: 'Hero', props: { id: 'Hero-1', title: 'First text' } }],
  root: { props: {} },
  zones: {},
};

/** The server of a page edited live: its entry names a live edit's version only once the page itself is read. */
class LivePageContentAPI extends HeldSaveContentAPI {
  override page: LocalizedEntry = {
    ...PAGE,
    localized: { ...PAGE.localized, content: { puckData: HERO_PAGE } },
  };
  listFails = false;
  private served = 'v1';

  override async getContent(id: string) {
    const entry = await super.getContent(id);
    return entry && { ...entry, locales: { en: { ...this.page.localized, etag: this.served } } };
  }

  override async getLocalized(id: string, locale: string) {
    const page = await super.getLocalized(id, locale);
    this.served = this.page.localized.etag;
    return page;
  }

  override async listAllContent() {
    if (this.listFails) throw new APIClientError('Unavailable', ErrorCodes.FETCH_ERROR, { status: 503 });
    return { items: [], total: 0 };
  }
}

let livePage: LivePageContentAPI;
let livePageClient: QueryClient;
let livePageRouter: ReturnType<typeof createMemoryRouter>;

/** Coming back to the tab reads the page again: the author's text, the selected block and Undo are all still there. */
export const LivePageKeepsItsEditorWhenReadAgain: Story = {
  beforeEach: () => {
    const previous = getContentAPIClient();
    const config = getUIConfig();
    configureUI({
      ...config,
      docChannel: createFakeDocChannel({ puckData: HERO_PAGE }).channel,
      embeddedChrome: true,
      hosted: true,
      dataBindings: { siteName: 'default', locale: 'en', routes: { pages: { pages: { prefix: '/' } } } },
    });
    livePage = new LivePageContentAPI();
    livePageClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } },
    });
    const { content: _, ...version } = PAGE.localized;
    const listed: ContentManifest = { ...livePage.page, locales: { en: version } };
    livePageClient.setQueryData(['sites', 'default', 'pages', undefined], { items: [listed], total: 1 });
    livePageRouter = createMemoryRouter(
      [{ path: '/pages/:id', element: <PageEditorWrapper puckConfig={HERO_CONFIG} /> }],
      {
        initialEntries: [`/pages/${PAGE.id}`],
      },
    );
    setContentAPIClient(livePage);
    return () => {
      livePageRouter.dispose();
      livePageClient.clear();
      configureUI(config);
      setContentAPIClient(previous);
    };
  },
  render: () => <SavingPageEditor client={livePageClient} router={livePageRouter} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = () =>
      canvasElement.querySelector<HTMLIFrameElement>('iframe#preview-frame')?.contentDocument?.querySelector('h1');
    await waitFor(() => expect(heading()).toHaveTextContent('First text'), { timeout: 10_000 });
    const block = heading();
    if (!block) throw new Error('the canvas shows no block');
    // Puck selects on a click it hears from inside the block, whose own content takes no pointer.
    await fireEvent.click(block);
    const title = await canvas.findByRole('textbox', { name: 'title' });
    await userEvent.clear(title);
    await userEvent.type(title, 'Typed text');
    await waitFor(() => expect(heading()).toHaveTextContent('Typed text'));
    livePage.page = {
      ...livePage.page,
      localized: {
        ...livePage.page.localized,
        etag: 'v2',
        content: {
          puckData: { ...HERO_PAGE, content: [{ type: 'Hero', props: { id: 'Hero-1', title: 'Typed text' } }] },
        },
      },
    };

    livePage.listFails = true;
    await livePageClient.invalidateQueries();
    await expect(await canvas.findByText(/^Could not check for changes to the pages and data/)).toBeVisible();
    await afterTheSaveLands();
    await expect(title.isConnected).toBe(true);
    await expect(title).toHaveValue('Typed text');
    await expect(heading()).toHaveTextContent('Typed text');

    livePage.listFails = false;
    await userEvent.click(canvas.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(canvas.queryByText(/^Could not check for changes/)).not.toBeInTheDocument());
    await expect(title).toHaveValue('Typed text');
    const undo = canvas.getByRole('button', { name: 'Undo' });
    await expect(undo).toBeEnabled();
    await userEvent.click(undo);
    await waitFor(() => expect(heading()).toHaveTextContent('First text'));
  },
};
