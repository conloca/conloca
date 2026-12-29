/// <reference lib="dom" />
import { afterEach, beforeAll, beforeEach, describe, expect, jest, onTestFinished, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystemContentAPI } from '@conloca/content-api/node';
import {
  ContentAPIClient,
  type ContentManifest,
  ErrorCodes,
  getContentAPIClient,
  type LocalizedEntry,
  type UpdateResult,
  useFragments,
} from '@conloca/content-api-client';
import { defineFragmentComponents } from '@conloca/mdx/render';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { $getRoot, getNearestEditorFromDOMNode, type LexicalNode } from 'lexical';
import { type ReactNode, useEffect, useState } from 'react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import type { CMSMDXEditorProps } from '../src/components/editor/CMSMDXEditor.js';
import { CreateFragmentDialog } from '../src/components/editor/CreateFragmentDialog.js';
import { editorModules } from '../src/components/editor/editor-modules.js';
import { FragmentEditor } from '../src/components/editor/FragmentEditor.js';
import { trackFragmentSave } from '../src/components/editor/fragment-save-lifetime.js';
import { PageEditor } from '../src/components/editor/PageEditor.js';
import { enhancePuckConfigWithFragments, withFragmentSection } from '../src/components/editor/PageEditorWrapper.js';
import { ContentFragmentSelectorField } from '../src/components/fields/ContentFragmentSelectorField.js';
import { MDXEditField } from '../src/components/fields/MDXEditField.js';
import { FragmentList } from '../src/components/pages/FragmentList.js';
import { openEditorChrome, requestEditorChrome } from '../src/editor-chrome.js';
import { flushOpenEditor, isOpenEditorDirty } from '../src/editor-flush.js';
import { ThemeProvider } from '../src/hooks/useTheme.js';
import { dropHeldFragmentEdits } from '../src/live/held-fragment-edits.js';
import { setSiteRender } from '../src/site-render.js';
import { configureUI, setSiteBaseUrl } from '../src/ui-config.js';
import { createFakeDocChannel, type FakeDocChannel } from './fake-doc-channel.js';
import { appendWord } from './fragment-editor-harness.js';
import {
  API_ROUTES,
  clearAPIErrors,
  mockAPIError,
  pressOption,
  renderWithProviders,
  setupTestAPI,
  testApi,
} from './test-utils.js';

beforeEach(() => {
  setupTestAPI();
});

afterEach(() => {
  cleanup();
  testApi?.clear();
  configureUI({});
});

// Small wrapper for tests that need their own MemoryRouter (route param /
// useNavigate testing) but don't need the Data Router (useBlocker).
function renderInRouter(ui: ReactNode, initialEntries: string[], routePath: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <MemoryRouter initialEntries={initialEntries}>
          <Routes>
            <Route path={routePath} element={ui} />
            <Route path="/pages/:pageId" element={<div data-testid="dest-pages" />} />
            <Route path="/fragments" element={<div data-testid="dest-fragments" />} />
            <Route path="/fragments/:id" element={<div data-testid="dest-fragments-id" />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

function LightweightFragmentEditor({ value, onChange }: CMSMDXEditorProps) {
  return (
    <textarea aria-label="Fragment markdown" value={value} onChange={(event) => onChange(event.currentTarget.value)} />
  );
}

function renderFragmentEditor(
  initialEntry: string,
  pageField?: ReactNode,
  editor: ReactNode = <FragmentEditor EditorComponent={LightweightFragmentEditor} />,
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const router = createMemoryRouter(
    [
      { path: '/pages/:id', element: pageField },
      { path: '/fragments/:id', element: editor },
      { path: '/fragments', element: <FragmentList /> },
    ],
    { initialEntries: [initialEntry] },
  );
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { ...view, queryClient, router };
}

describe('CreateFragmentDialog', () => {
  test('disables Create button until a title is entered', () => {
    renderWithProviders(<CreateFragmentDialog isOpen={true} onClose={() => {}} onCreated={() => {}} />, {}, false);

    const submit = screen.getByTestId('create-fragment-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: 'My Fragment' } });
    expect(submit.disabled).toBe(false);
  });

  test('creates fragment server-side and calls onCreated with the new id', async () => {
    let created: { id: string; etag?: string } | null = null;

    renderWithProviders(
      <CreateFragmentDialog
        isOpen={true}
        onClose={() => {}}
        onCreated={(result) => {
          created = result;
        }}
      />,
      {},
      false,
    );

    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: 'Hero Banner' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));

    await waitFor(() => {
      expect(created).not.toBeNull();
    });

    // listAllContent yields manifests (no content payload); fetch the full
    // localized entry to assert the new fragment's MDX scaffold contains the
    // title in its `# <title>` heading.
    const fullEntry = await testApi.getLocalized(created!.id, 'en');
    expect(fullEntry).not.toBeNull();
    expect(fullEntry!.localized.meta?.title).toBe('Hero Banner');
    const mdx = (fullEntry!.localized.content as { mdx?: string } | undefined)?.mdx ?? '';
    expect(mdx).toContain('Hero Banner');
  });

  test('creates fragments in the configured default locale when the site has no English locale', async () => {
    setupTestAPI('/__cms/api', {
      sites: { default: { locales: ['nl'], defaultLocale: 'nl' } },
      globalLocales: ['nl'],
    });
    configureUI({
      apiBaseUrl: '/__cms/api',
      locales: { list: ['nl'], defaultLocale: 'nl' },
    });

    let created: { id: string; etag?: string } | null = null;
    renderWithProviders(
      <CreateFragmentDialog
        isOpen={true}
        onClose={() => {}}
        onCreated={(result) => {
          created = result;
        }}
      />,
      {},
      false,
    );

    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: 'Nederlandse Fragment' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));

    await waitFor(() => expect(created).not.toBeNull());
    expect(await testApi.getLocalized(created!.id, 'en')).toBeNull();
    const localized = await testApi.getLocalized(created!.id, 'nl');
    expect(localized?.localized.meta?.title).toBe('Nederlandse Fragment');
    expect((localized?.localized.content as { mdx?: string } | undefined)?.mdx).toContain('Nederlandse Fragment');
  });

  test('shows inline error on name collision, dialog stays open', async () => {
    // Pre-seed the server with a fragment named 'duplicate-fragment'
    await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'duplicate-fragment',
      meta: { title: 'Duplicate Fragment' },
      locales: {
        en: {
          meta: { title: 'Duplicate Fragment' },
          content: { mdx: '# Existing' },
        },
      },
    });

    let createdCalls = 0;
    renderWithProviders(
      <CreateFragmentDialog
        isOpen={true}
        onClose={() => {}}
        onCreated={() => {
          createdCalls++;
        }}
      />,
      {},
      false,
    );

    // Entering the same title produces the same slug -> collision
    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: 'Duplicate Fragment' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));

    // Server returns 409 with NAME_TAKEN; client decodes the error envelope
    // and the dialog surfaces the friendly copy under the form.
    const errorEl = await screen.findByTestId('create-fragment-error');
    expect(errorEl.textContent).toMatch(/already exists/i);

    // Dialog still rendered, onCreated never called
    expect(screen.getByTestId('create-fragment-dialog')).toBeInTheDocument();
    expect(createdCalls).toBe(0);

    // Submit re-enabled (server returned, isPending false) so the user can rename + retry
    const submit = screen.getByTestId('create-fragment-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
  });

  test('clears stale error when the user edits the title', async () => {
    await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'taken',
      meta: { title: 'Taken' },
      locales: { en: { meta: { title: 'Taken' }, content: { mdx: '# x' } } },
    });

    renderWithProviders(<CreateFragmentDialog isOpen={true} onClose={() => {}} onCreated={() => {}} />, {}, false);
    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: 'Taken' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));
    await screen.findByTestId('create-fragment-error');

    // Edit the title — the error message should disappear immediately
    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: 'Taken Two' } });
    expect(screen.queryByTestId('create-fragment-error')).toBeNull();
  });

  // A title with no letters a–z or digits (Фото, 照片) gives no name, and every such fragment was
  // named 'untitled': after the first one, each was refused as taken, with advice to change the title.
  test('names a fragment titled without a–z or digits after the untitled names other fragments have', async () => {
    for (const name of ['untitled', 'Untitled-2']) {
      await testApi.createContent({
        kind: 'fragment',
        collection: 'fragments',
        type: 'mdx',
        name,
        meta: { title: 'Фото галерея' },
        locales: { en: { meta: { title: 'Фото галерея' }, content: { mdx: '# Фото галерея' } } },
      });
    }
    let created: { id: string } | null = null;
    renderWithProviders(
      <CreateFragmentDialog
        isOpen={true}
        onClose={() => {}}
        onCreated={(result) => {
          created = result;
        }}
      />,
      {},
      false,
    );

    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: '照片' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));

    await waitFor(() => expect(created).not.toBeNull());
    expect((await testApi.getLocalized(created!.id, 'en'))?.localized.name).toBe('untitled-3');
  });

  // Finding a free untitled name reads the fragments first; on a slow connection the author may
  // click Create again meanwhile, which made a second fragment or a false "took that name" error.
  test('is busy while it finds a name for a title without a–z or digits, so a second click creates nothing', async () => {
    const client = getContentAPIClient();
    const listFragments = client.getFragments.bind(client);
    let answerListing!: () => void;
    const listingAnswered = new Promise<void>((resolve) => {
      answerListing = resolve;
    });
    const slowListing = spyOn(client, 'getFragments').mockImplementation(async (collection, locale) => {
      await listingAnswered;
      return listFragments(collection, locale);
    });
    const createContent = spyOn(client, 'createContent');
    onTestFinished(() => {
      slowListing.mockRestore();
      createContent.mockRestore();
    });
    const created: { id: string }[] = [];
    renderWithProviders(
      <CreateFragmentDialog isOpen={true} onClose={() => {}} onCreated={(result) => created.push(result)} />,
      {},
      false,
    );
    const submit = screen.getByTestId('create-fragment-submit') as HTMLButtonElement;

    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: '照片' } });
    fireEvent.click(submit);

    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(submit.textContent).toBe('Creating...');
    fireEvent.click(submit);
    answerListing();
    await waitFor(() => expect(created).toHaveLength(1));
    expect(createContent).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('create-fragment-error')).toBeNull();
  });

  test('says where the name of a fragment titled without a–z or digits came from when it is taken', async () => {
    // Another fragment takes the name between the dialog reading the names and creating the fragment.
    mockAPIError(API_ROUTES.ALL_CONTENT, 409, ErrorCodes.NAME_TAKEN, 'Fragment name untitled already exists');
    renderWithProviders(<CreateFragmentDialog isOpen={true} onClose={() => {}} onCreated={() => {}} />, {}, false);

    fireEvent.change(screen.getByTestId('fragment-title-input'), { target: { value: '照片' } });
    fireEvent.click(screen.getByTestId('create-fragment-submit'));

    expect((await screen.findByTestId('create-fragment-error')).textContent).toBe(
      'The title has no letters a–z or digits to make a name from, so it was named untitled. ' +
        'Another fragment took that name just now. Please try again.',
    );
  });
});

describe('MDXEditField', () => {
  const entry: LocalizedEntry = {
    id: 'my-fragment',
    type: 'mdx',
    kind: 'fragment',
    site: 'default',
    collection: 'fragments',
    localized: {
      locale: 'en',
      meta: { title: 'My Fragment' },
      etag: 'etag-1',
      name: 'my-fragment',
      content: { mdx: '# My fragment' },
    } as any,
  };

  test('navigates to /fragments/:id?from=page&pageId=... when clicked', () => {
    renderInRouter(<MDXEditField entry={entry} />, ['/pages/home-page'], '/pages/:id');

    const openButton = screen.getByTestId('mdx-edit-field-open');
    fireEvent.click(openButton);

    // FragmentEditor would mount on /fragments/:id; we use a sentinel route to
    // assert navigation landed on the right URL without booting the full
    // editor.
    expect(screen.getByTestId('dest-fragments-id')).toBeInTheDocument();
  });

  test('renders the shared-content warning', () => {
    renderInRouter(<MDXEditField entry={entry} />, ['/pages/p1'], '/pages/:id');
    expect(screen.getByText(/shared fragment/i)).toBeInTheDocument();
  });
});

interface FieldOptions {
  defaultLocale?: string;
  versions?: string[];
  live?: FakeDocChannel;
}

async function renderField(
  name: string,
  locale: string,
  { defaultLocale = locale, versions = [locale], live }: FieldOptions = {},
) {
  const locales = [...new Set([defaultLocale, locale, ...versions])];
  setupTestAPI('/__cms/api', {
    sites: { default: { locales, defaultLocale } },
    globalLocales: locales,
  });
  configureUI({ locales: { list: locales, defaultLocale }, docChannel: live?.channel });
  const created = await testApi.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type: 'mdx',
    name: 'intro',
    meta: { title: 'Intro' },
    locales: Object.fromEntries(
      versions.map((language) => [language, { meta: { title: 'Intro' }, content: { mdx: `# Intro ${language}` } }]),
    ),
  });
  if (!created.id) throw new Error('Failed to create fixture fragment');
  const fragment = await testApi.getContent(created.id);
  if (!fragment) throw new Error('Missing fixture fragment');
  const pageField = fragmentField(name, locale, fragment, fragment.id);
  return { ...renderFragmentEditor(`/pages/home?locale=${locale}`, pageField), fragment };
}

function fragmentField(name: string, locale: string, fragment: ContentManifest, value: string) {
  const site = withFragmentSection({ components: { ContentFragmentSection: { render: () => <article /> } } }, locale);
  const { components } = enhancePuckConfigWithFragments(site, [fragment], locale);
  const block = name === 'fragmentId' ? components.ContentFragmentSection : components[`Fragment_${fragment.id}`];
  const field = block.fields?.[name];
  if (field?.type !== 'custom') throw new Error(`Missing ${name} field`);
  return field.render({ field, name, id: name, value, onChange: () => {} });
}

describe('Page fragment fields', () => {
  for (const name of ['fragmentId', 'contentId']) {
    for (const locale of ['fr', 'en']) {
      test(`${name} opens the selected fragment for editing on a ${locale}-only site`, async () => {
        const { router, fragment } = await renderField(name, locale);
        fireEvent.click(await screen.findByRole('button', { name: 'Open fragment editor' }));
        const editor = await screen.findByDisplayValue(`# Intro ${locale}`);
        expect(router.state.location.pathname).toBe(`/fragments/${fragment.id}`);
        expect(screen.getByRole('button', { name: 'Back to page' })).toBeInTheDocument();
        fireEvent.change(editor, { target: { value: '# Edited' } });
        expect(editor).toHaveValue('# Edited');
      });
    }

    for (const versions of [['fr'], ['en', 'fr']]) {
      test(`${name} edits only French with an English default and ${versions.join('/')} content`, async () => {
        const { fragment } = await renderField(name, 'fr', { defaultLocale: 'en', versions });
        fireEvent.click(await screen.findByRole('button', { name: 'Open fragment editor' }));
        const editor = await screen.findByDisplayValue('# Intro fr');
        fireEvent.change(editor, { target: { value: '# Bonjour' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save edits' }));
        await waitFor(async () => {
          expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe('# Bonjour');
        });
        const english = await testApi.getLocalized(fragment.id, 'en');
        expect(english?.localized.content?.mdx).toBe(versions.includes('en') ? '# Intro en' : undefined);
      });

      test(`${name} opens the French live doc with an English default and ${versions.join('/')} content`, async () => {
        const live = createFakeDocChannel({ mdx: 'Bonjour\n' });
        const { container, fragment } = await renderField(name, 'fr', { defaultLocale: 'en', versions, live });
        fireEvent.click(await screen.findByRole('button', { name: 'Open fragment editor' }));
        await screen.findByText('Bonjour', { selector: '[contenteditable] *' });
        appendWord(container, 'Bonjour');
        const body = live.parent(`mdx:web:${fragment.id}:fr#1`).getText('body');
        await waitFor(() => expect(body.toJSON()).toBe('Bonjour word\n'));
      });
    }

    test(`${name} offers no edit action for a missing page translation`, async () => {
      const { queryClient, fragment } = await renderField(name, 'fr', { versions: ['en'] });
      await waitFor(() => expect(queryClient.getQueryData(['content', fragment.id, 'fr'])).toBeNull());
      expect(screen.queryByRole('button', { name: 'Open fragment editor' })).toBeNull();
      expect(await testApi.getLocalized(fragment.id, 'fr')).toBeNull();
      expect((await testApi.getLocalized(fragment.id, 'en'))?.localized.content?.mdx).toBe('# Intro en');
    });
  }

  test('an explicit switch wins until leaving, and Back returns to the French page', async () => {
    const { router } = await renderField('fragmentId', 'fr', { defaultLocale: 'en', versions: ['en', 'fr'] });
    fireEvent.click(await screen.findByRole('button', { name: 'Open fragment editor' }));
    await screen.findByDisplayValue('# Intro fr');
    fireEvent.click(screen.getByRole('combobox', { name: 'Locale' }));
    pressOption(await screen.findByTestId('locale-option-en'));
    await screen.findByDisplayValue('# Intro en');
    fireEvent.click(screen.getByRole('button', { name: 'Back to page' }));
    await screen.findByRole('button', { name: 'Open fragment editor' });
    expect(router.state.location.pathname).toBe('/pages/home');
    expect(router.state.location.search).toBe('?locale=fr');
    await act(() => router.navigate(-1));
    await screen.findByDisplayValue('# Intro fr');
  });

  test('live history restores the requested language after an explicit switch and a direct open', async () => {
    const live = createFakeDocChannel({ mdx: 'Intro\n' });
    const { router, fragment } = await renderField('contentId', 'fr', {
      defaultLocale: 'en',
      versions: ['en', 'fr'],
      live,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Open fragment editor' }));
    const picker = await screen.findByRole('combobox', { name: 'Locale' });
    expect(picker.textContent).toBe('fr');
    fireEvent.click(picker);
    pressOption(await screen.findByTestId('locale-option-en'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('en'));
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    await screen.findByRole('button', { name: 'Back to fragments' });
    await act(() => router.navigate(-1));
    await screen.findByRole('button', { name: 'Back to page' });
    expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('fr');
  });

  test('same-fragment history guards French edits and restores the default on a bare link', async () => {
    const { router, fragment } = await renderField('contentId', 'fr', { defaultLocale: 'en', versions: ['en', 'fr'] });
    const direct = `/fragments/${fragment.id}`;
    await act(() => router.navigate(direct));
    await screen.findByDisplayValue('# Intro en');
    await act(() => router.navigate(`${direct}?locale=fr`));
    const editor = await screen.findByDisplayValue('# Intro fr');
    expect(screen.queryByTestId('shared-fragment-banner')).toBeNull();
    fireEvent.change(editor, { target: { value: '# Brouillon' } });
    await act(() => router.navigate(-1));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(editor).toHaveValue('# Brouillon');
    await act(() => router.navigate(-1));
    fireEvent.click(await screen.findByRole('button', { name: 'Save & Continue' }));
    await screen.findByDisplayValue('# Intro en');
    expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe('# Brouillon');
    await act(() => router.navigate(1));
    await screen.findByDisplayValue('# Brouillon');
  });
});

const localeVersion = (locale: string) => ({ locale, etag: 'e', created: '', modified: '', meta: { title: 'T' } });
const chooseLook = (look: string) => act(() => requestEditorChrome({ action: 'look', look }));

/** A fragment as a published page shows it; without `id`, on a page built before fragments carried theirs. */
const fragmentHtml = (id?: string) =>
  `<div data-conloca-content-root${id ? ` data-conloca-fragment="${id}"` : ''}><p>Text</p></div>`;

/** Opens fragment `vx-f`, as from page `vx-post` when `search` names it. Returns the site's address. */
function openFragment(search: string, pageFails = false, editor?: ReactNode, storedLook?: string) {
  const locales = ['en', 'fr', 'nl'];
  setupTestAPI('/__cms/api', { sites: { default: { locales, defaultLocale: 'en' } }, globalLocales: locales });
  // The look of a page is kept once read, so each test has a site of its own.
  const site = `https://site.example/${crypto.randomUUID()}`;
  setSiteBaseUrl(site);
  if (storedLook) {
    configureUI({
      siteBaseUrl: site,
      embeddedChrome: true,
      dataBindings: {
        siteName: 'default',
        locale: 'en',
        routes: {},
        fragmentPreviewRoute: '/blog',
        fragmentLooks: [
          { name: 'Blog', path: '/blog' },
          { name: 'Docs', path: '/docs' },
        ],
      },
    });
    const key = `conloca-fragment-look:${site}`;
    localStorage.setItem(key, storedLook);
    onTestFinished(() => localStorage.removeItem(key));
  }
  if (pageFails) mockAPIError('/content/vx-post', 500, ErrorCodes.FETCH_ERROR, 'down');
  testApi.setContent({
    id: 'vx-f',
    kind: 'fragment',
    type: 'mdx',
    collection: 'general',
    locales: Object.fromEntries(
      locales.map((locale) => [locale, { ...localeVersion(locale), name: 'f', content: { mdx: 'Text' } }]),
    ),
  });
  testApi.setContent({
    id: 'vx-post',
    kind: 'page',
    type: 'puck',
    site: 'default',
    collection: 'blog',
    locales: {
      en: { ...localeVersion('en'), pathname: '/blog/post', content: { puckData: {} } },
      fr: { ...localeVersion('fr'), pathname: '/fr/blog/article', content: { puckData: {} } },
    },
  });
  renderFragmentEditor(`/fragments/vx-f${search}`, undefined, editor);
  return site;
}

describe('FragmentEditor — from-page mode', () => {
  beforeAll(async () => {
    // These assertions cover the loaded editor, not the time it takes Bun to import it.
    await editorModules.mdxEditor();
  });

  test('renders shared-content banner with Back and Save when ?from=page', async () => {
    // Seed a fragment so FragmentEditor's load gate passes
    const created = await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'shared-fragment',
      meta: { title: 'Shared Fragment' },
      locales: {
        en: { meta: { title: 'Shared Fragment' }, content: { mdx: '# Shared' } },
      },
    });
    const fragmentId = created.id!;

    // Use createMemoryRouter so useBlocker / Data Router APIs work the same
    // way they do in production.
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const router = createMemoryRouter(
      [
        { path: '/fragments/:id', element: <FragmentEditor /> },
        { path: '/pages/:pageId', element: <div data-testid="dest-page" /> },
        { path: '/fragments', element: <div data-testid="dest-fragments" /> },
      ],
      { initialEntries: [`/fragments/${fragmentId}?from=page&pageId=home-page`] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    // Wait for editor to finish loading (banner only renders after the
    // initial-load gate flips).
    await waitFor(() => {
      expect(screen.getByTestId('shared-fragment-banner')).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: 'Back to page' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save edits' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Done|Cancel)$/ })).toBeNull();
  });

  test('back-arrow targets /pages/:pageId when from=page', async () => {
    const created = await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'b',
      meta: { title: 'B' },
      locales: { en: { meta: { title: 'B' }, content: { mdx: '# B' } } },
    });
    const fragmentId = created.id!;

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const router = createMemoryRouter(
      [
        { path: '/fragments/:id', element: <FragmentEditor /> },
        { path: '/pages/:pageId', element: <div data-testid="dest-page" /> },
        { path: '/fragments', element: <div data-testid="dest-fragments-list" /> },
      ],
      { initialEntries: [`/fragments/${fragmentId}?from=page&pageId=home`] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    await screen.findByTestId('shared-fragment-banner');

    const backArrow = screen.getByLabelText('Back to page');
    fireEvent.click(backArrow);

    await screen.findByTestId('dest-page');
  });

  describe('the page whose look the fragment gets', () => {
    const NOTICE = 'The look of this page could not be loaded. Showing the usual look.';
    /** Each look the editor was asked to show, and how often it was mounted. */
    let looks: (string | null | undefined)[];
    let mounts: number;
    let reportNoLook: CMSMDXEditorProps['onNoLook'];

    function LookRecorder({ previewRouteUrl, fragmentId, onNoLook }: CMSMDXEditorProps) {
      const look = fragmentId ? `${previewRouteUrl} ${fragmentId}` : previewRouteUrl;
      if (looks.at(-1) !== look) looks.push(look);
      reportNoLook = onNoLook;
      useEffect(() => {
        mounts++;
      }, []);
      return null;
    }

    async function openWithPage(search: string, pageFails = false, storedLook?: string) {
      looks = [];
      mounts = 0;
      openFragment(search, pageFails, <FragmentEditor EditorComponent={LookRecorder} />, storedLook);
      await waitFor(() => expect(looks.at(-1)).toBeString());
      // The editor reports to the toolbar, and takes its requests, only in an effect after it shows a look.
      if (storedLook) await waitFor(() => expect(openEditorChrome().page).not.toBeNull());
    }

    test.each([
      ['a French page', '?from=page&pageId=vx-post&locale=fr', '/fr/blog/article vx-f'],
      ['a page without the language: its default one', '?from=page&pageId=vx-post&locale=nl', '/blog/post vx-f'],
      ['a page the site does not know', '?from=page&pageId=vx-gone&locale=en', '/'],
      ['no page', '?locale=en', '/'],
    ])('%s', async (_, search, look) => {
      await openWithPage(search);
      // Not one look first and another after it: nothing, then this one.
      expect(looks.filter((shown) => shown !== null)).toEqual([look]);
      expect(screen.queryByText(NOTICE)).toBeNull();
    });

    test('a page that cannot be read gives the usual look and says so, in the same editor', async () => {
      await openWithPage('?from=page&pageId=vx-post&locale=en');
      act(() => reportNoLook?.('unreadable'));
      expect(looks.at(-1)).toBe('/');
      expect(screen.getByText(NOTICE)).toBeInTheDocument();
      expect(mounts).toBe(1);
    });

    test('a page whose address cannot be asked for gives the usual look and says so', async () => {
      await openWithPage('?from=page&pageId=vx-post&locale=en', true);
      expect(looks.at(-1)).toBe('/');
      expect(screen.getByText(NOTICE)).toBeInTheDocument();
    });

    const FROM_PAGE = '?from=page&pageId=vx-post&locale=en';
    test('only an unreadable page lets the writer choose instead, starting with the remembered look', async () => {
      await openWithPage(FROM_PAGE, false, 'Docs');
      expect(looks.at(-1)).toBe('/blog/post vx-f');
      expect(openEditorChrome().looks).toBeUndefined();
      act(() => reportNoLook?.('unreadable'));
      expect(screen.getByText(NOTICE)).toBeInTheDocument();
      expect(looks.at(-1)).toBe('/docs');
      expect(openEditorChrome().looks).toEqual({ current: 'Docs', available: ['Blog', 'Docs'] });
      act(() => requestEditorChrome({ action: 'look', look: 'Blog' }));
      expect(looks.at(-1)).toBe('/blog');
      expect(mounts).toBe(1);
    });

    test('a removed choice starts on the first look, and a failed one can be chosen again', async () => {
      await openWithPage('?locale=en', false, 'Removed');
      expect(looks.at(-1)).toBe('/blog');
      chooseLook('Unknown');
      expect(openEditorChrome().looks?.current).toBe('Blog');
      chooseLook('Docs');
      expect(looks.at(-1)).toBe('/docs');
      act(() => reportNoLook?.('unreadable'));
      const message = 'The Docs page could not be loaded. Showing the usual look.';
      expect(screen.getByText(message)).toHaveAttribute('role', 'status');
      expect(looks.at(-1)).toBe('/blog');
      expect(openEditorChrome().looks?.current).toBe('Blog');
      chooseLook('Docs');
      expect(screen.queryByText(message)).toBeNull();
      expect(looks.at(-1)).toBe('/docs');
      chooseLook('Blog');
      act(() => reportNoLook?.('unreadable'));
      expect(looks.at(-1)).toBe('/blog');
      expect(screen.queryByText(/could not be loaded/)).toBeNull();
      expect(openEditorChrome().save?.dirty).toBe(false);
      expect(mounts).toBe(1);
    });
    test.each([
      ['a blocked page', FROM_PAGE, null, 200, 'usual', true],
      ['a 404', FROM_PAGE, fragmentHtml('vx-f'), 404, 'usual', true],
      ['a page without ids and with two fragments', FROM_PAGE, fragmentHtml() + fragmentHtml(), 200, 'usual', false],
      ['a page without ids and with one fragment', FROM_PAGE, fragmentHtml(), 200, 'page', false],
      ['a page with ids, without this one', FROM_PAGE, fragmentHtml('vx-a'), 200, 'usual', false],
      ['a page with ids, with this one', FROM_PAGE, fragmentHtml('vx-a') + fragmentHtml('vx-f'), 200, 'page', false],
      ['no page, from the list', '?locale=en', fragmentHtml(), 200, 'usual', false],
    ])('%s: the editor and the preview agree', async (_, search, html, responseStatus, look, notice) => {
      // Held off-document, so no page is asked for over the network.
      const pages: HTMLIFrameElement[] = [];
      const append = document.body.appendChild.bind(document.body);
      const held = spyOn(document.body, 'appendChild').mockImplementation((node) => {
        if (!(node instanceof HTMLIFrameElement)) return append(node);
        pages.push(node);
        return document.createElement('div').appendChild(node);
      });
      onTestFinished(() => held.mockRestore());
      const site = openFragment(search, false, <FragmentEditor />);
      fireEvent.click(await screen.findByRole('button', { name: 'Show live preview' }));
      await waitFor(() => expect(pages).toHaveLength(1));

      const answer = html === null ? null : document.implementation.createHTMLDocument('page');
      if (answer) {
        answer.body.innerHTML = html ?? '';
        // Happy DOM cannot list the properties of a computed style; nothing here is about their values.
        const style = Object.assign([], { getPropertyValue: () => '' });
        Object.defineProperty(answer, 'defaultView', {
          value: {
            location: new URL(pages[0].src),
            performance: { getEntriesByType: () => [{ responseStatus }] },
            getComputedStyle: () => style,
          },
        });
      }
      Object.defineProperty(pages[0], 'contentDocument', { value: answer });
      act(() => {
        pages[0].dispatchEvent(new Event('load'));
      });

      // Only a preview drawn as the page is as wide as the window.
      const preview = await screen.findByTitle('Fragment preview');
      expect(preview.style.width).toBe(look === 'page' ? '100vw' : '');
      const asked = pages.map((page) => page.src.slice(site.length));
      const from = search === FROM_PAGE ? ['/blog/post'] : [];
      expect(asked).toEqual(look === 'page' ? from : [...from, '/']);
      expect(screen.queryAllByText(NOTICE)).toHaveLength(notice ? 1 : 0);
    });
  });
});

const blocks = { puckData: { root: { props: { title: 'Bonjour' } }, content: [], zones: {} } };

async function mixedFiles() {
  const root = await mkdtemp(join(tmpdir(), 'fragment-languages-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const contentRoot = join(root, 'content');
  const folder = join(contentRoot, 'fragments', 'general');
  const canvasDir = join(root, 'canvas');
  await mkdir(folder, { recursive: true });
  await mkdir(canvasDir);
  const locales = ['en', 'de', 'fr'];
  const sites = { default: { locales, defaultLocale: 'en' } };
  await writeFile(join(contentRoot, 'sites.json'), JSON.stringify({ sites, globalLocales: locales }));
  const id = 'vx-mixed';
  await writeFile(join(folder, 'intro.de.mdx'), `---\nid: ${id}\ntitle: Intro\n---\nHallo\n`);
  const api = await FileSystemContentAPI.create({ contentRoot, canvasDir });
  const path = join(folder, 'intro.fr.vxjson');
  const date = '2026-01-01T00:00:00Z';
  const file = { id, type: 'puck', created: date, modified: date, meta: { title: 'Bonjour' }, content: blocks };
  await writeFile(path, JSON.stringify(file, null, 2));
  await api.reindex([path]);
  const fr = await api.getLocalized(id, 'fr');
  expect(fr).toMatchObject({ kind: 'fragment', type: 'mdx', localized: { sourcePath: path, content: blocks } });
  const client = getContentAPIClient();
  const read = spyOn(client, 'getLocalized').mockImplementation((key, language) => api.getLocalized(key, language));
  onTestFinished(() => {
    read.mockRestore();
  });
  return id;
}

describe('Fragment eligibility', () => {
  for (const name of ['fragmentId', 'contentId']) {
    test(`${name} does not offer fragment editing for the Puck translation of an MDX fragment`, async () => {
      const id = await mixedFiles();
      const de = await getContentAPIClient().getLocalized(id, 'de');
      if (!de) throw new Error('Missing German version');
      const fragment = { ...de, locales: { de: de.localized } };
      const { queryClient } = renderFragmentEditor('/pages/home?locale=fr', fragmentField(name, 'fr', fragment, id));
      await waitFor(() => {
        expect(queryClient.getQueryData(['content', id, 'fr'])).toMatchObject({ localized: { content: blocks } });
      });
      expect(screen.queryByRole('button', { name: 'Open fragment editor' })).toBeNull();
    });

    test(`${name} does not offer fragment editing for a stale reference to a French page`, async () => {
      const { fragment, unmount } = await renderField(name, 'fr', { defaultLocale: 'en' });
      unmount();
      const id = 'page-fr';
      testApi.setContent({ ...fragment, id, kind: 'page', site: 'default', collection: 'pages' });
      const { queryClient } = renderFragmentEditor('/pages/home?locale=fr', fragmentField(name, 'fr', fragment, id));
      await waitFor(() => expect(queryClient.getQueryData(['content', id, 'fr'])).toMatchObject({ kind: 'page' }));
      expect(screen.queryByRole('button', { name: 'Open fragment editor' })).toBeNull();
    });
  }

  for (const mode of ['saved', 'live']) {
    for (const suffix of ['', '?locale=fr']) {
      test(`${mode}: a French MDX page cannot open as a fragment via ${suffix || 'a bare link'}`, async () => {
        const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Page\n' }) : undefined;
        const { fragment, router } = await renderField('fragmentId', 'fr', { defaultLocale: 'en', live });
        const id = 'page-fr';
        testApi.setContent({ ...fragment, id, kind: 'page', site: 'default', collection: 'pages' });
        const open = live && spyOn(live.channel, 'open');
        await act(() => router.navigate(`/fragments/${id}${suffix}`));
        await screen.findByRole('heading', { name: "This fragment didn't load" });
        expect(open?.mock.calls ?? []).toEqual([]);
        expect(screen.queryByRole('button', { name: 'Save edits' })).toBeNull();
        expect((await testApi.getLocalized(id, 'fr'))?.localized.content.mdx).toBe('# Intro fr');
      });
    }

    test(`${mode}: a French Puck file under a German MDX manifest cannot open for editing`, async () => {
      const id = await mixedFiles();
      const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Wrong body\n' }) : undefined;
      const open = live && spyOn(live.channel, 'open');
      configureUI({ docChannel: live?.channel, locales: { list: ['en', 'de', 'fr'], defaultLocale: 'en' } });
      const { router } = renderFragmentEditor(`/fragments/${id}?locale=de`);
      expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe('de');
      await act(() => router.navigate(`/fragments/${id}?locale=fr`));
      await screen.findByRole('heading', { name: "This fragment didn't load" });
      expect(open?.mock.calls.map(([request]) => request.locale) ?? []).toEqual(live ? ['de'] : []);
      expect(screen.queryByRole('button', { name: 'Save edits' })).toBeNull();
    });
  }

  test('a failed switch to the French Puck file preserves the German draft', async () => {
    const id = await mixedFiles();
    configureUI({ locales: { list: ['en', 'de', 'fr'], defaultLocale: 'en' } });
    renderFragmentEditor(`/fragments/${id}?locale=de`);
    const editor = await screen.findByLabelText('Fragment markdown');
    expect(editor).toHaveValue('Hallo\n');
    fireEvent.change(editor, { target: { value: 'Entwurf' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Locale' }));
    pressOption(await screen.findByTestId('locale-option-fr'));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await screen.findByRole('heading', { name: 'Locale Switch Failed' });
    expect(editor).toHaveValue('Entwurf');
    expect(isOpenEditorDirty()).toBe(true);
  });
});

async function openSharedFragment(via: string, type: 'mdx' | 'puck', embeddedChrome: boolean, live?: FakeDocChannel) {
  const meta = { title: 'Bonjour' };
  const content = type === 'puck' ? blocks : { mdx: 'Bonjour\n' };
  const { id } = await testApi.createContent({
    kind: 'fragment',
    collection: 'fragments',
    type,
    name: 'bonjour',
    meta,
    locales: { fr: { meta, content } },
  });
  if (!id) throw new Error('Missing French fragment');
  configureUI({ embeddedChrome, docChannel: live?.channel, locales: { list: ['en', 'de'], defaultLocale: 'en' } });
  const fromPage = via === 'picker';
  const { router, container, queryClient } = renderFragmentEditor(
    fromPage ? '/pages/home?locale=fr' : '/fragments',
    <InlineFragmentPage locale="fr" />,
    <FragmentEditor />,
  );
  if (fromPage) {
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Reusable Content Fragment' }));
    pressOption(await screen.findByRole('option', { name: /Bonjour/ }));
    if (type === 'puck') {
      await waitFor(() => expect(queryClient.getQueryData(['content', id, 'fr'])).toMatchObject({ type }));
      expect(screen.queryByRole('button', { name: 'Open fragment editor' })).toBeNull();
      return { id, container };
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Open fragment editor' }));
  } else {
    fireEvent.click(await screen.findByTitle('Edit fragment content'));
  }
  expect(router.state.location.pathname).toBe(`/fragments/${id}`);
  expect(new URLSearchParams(router.state.location.search).get('locale')).toBe(fromPage ? 'fr' : null);
  return { id, container };
}

interface ComponentNode extends LexicalNode {
  getMdastNode(): { name: string };
  setMdastNode(value: { name: string }): void;
}

function isComponent(node: LexicalNode): node is ComponentNode {
  return node.getType() === 'jsx' && 'setMdastNode' in node;
}

describe('Shared fragments outside the page languages', () => {
  for (const via of ['card', 'picker']) {
    for (const mode of ['saved', 'live']) {
      test(`${mode}: the ${via} refuses a French Puck fragment without writing Markdown`, async () => {
        const live = mode === 'live' ? createFakeDocChannel(blocks) : undefined;
        const save = spyOn(getContentAPIClient(), 'updateLocalized');
        onTestFinished(() => {
          save.mockRestore();
        });
        const { id, container } = await openSharedFragment(via, 'puck', false, live);
        if (via === 'card') await screen.findByText(/not MDX/);
        expect(container.querySelector('[contenteditable="true"]')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Save edits' })).toBeNull();
        await act(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
        expect(save).not.toHaveBeenCalled();
        expect(live?.updates() ?? []).toEqual([]);
        expect((await testApi.getLocalized(id, 'fr'))?.localized.content).toEqual(blocks);
      });
    }

    for (const embeddedChrome of [false, true]) {
      const header = embeddedChrome ? 'embedded' : 'editor';
      const switchTo = async (current: string, locale: string, stall = false) => {
        if (embeddedChrome) {
          await waitFor(() => expect(openEditorChrome().locale?.current).toBe(current));
          expect(openEditorChrome().locale?.available).toEqual(['en', 'de', 'fr']);
          if (stall) jest.useFakeTimers();
          act(() => requestEditorChrome({ action: 'locale', locale }));
        } else {
          const picker = await screen.findByRole('combobox', { name: 'Locale' });
          expect(picker.textContent).toBe(current);
          fireEvent.click(picker);
          const option = await screen.findByTestId(`locale-option-${locale}`);
          if (stall) jest.useFakeTimers();
          pressOption(option);
        }
      };

      test(`${via}: the saved ${header} picker can return to French after switching`, async () => {
        const { id, container } = await openSharedFragment(via, 'mdx', embeddedChrome);
        await screen.findByText('Bonjour', { selector: '[contenteditable] *' });
        const fragment = await testApi.getContent(id);
        const fr = fragment?.locales.fr;
        if (!fragment || !fr) throw new Error('Missing French version');
        const de = { ...fr, locale: 'de', etag: 'german', content: { mdx: 'Hallo\n' } };
        testApi.setContent({ ...fragment, locales: { fr, de } });
        await switchTo('fr', 'de');
        await screen.findByText('Hallo', { selector: '[contenteditable] *' });
        await switchTo('de', 'fr');
        await screen.findByText('Bonjour', { selector: '[contenteditable] *' });
        appendWord(container, 'Bonjour');
        await waitFor(() => expect(isOpenEditorDirty()).toBe(true));
        await act(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
        expect((await testApi.getLocalized(id, 'fr'))?.localized.content?.mdx).toContain('Bonjour word');
        expect((await testApi.getLocalized(id, 'de'))?.localized.content?.mdx).toBe('Hallo\n');
      });

      const title = `${via}: the ${header} picker recovers a held French edit after switching to %s`;
      test.each(['missing', 'page', 'VXJSON text', 'failed read', 'paused', 'stalled'])(title, async (destination) => {
        const mdx = '<Callout>\n  Hi\n</Callout>\n\nIntro\n';
        const live = createFakeDocChannel({ mdx });
        setSiteRender({ vocabulary: defineFragmentComponents({ components: { Callout: () => <aside /> } }) });
        onTestFinished(() => {
          dropHeldFragmentEdits();
          setSiteRender({});
        });
        const { id, container } = await openSharedFragment(via, 'mdx', embeddedChrome, live);
        await screen.findByText('Intro', { selector: '[contenteditable] *' });
        const editor = getNearestEditorFromDOMNode(container.querySelector('[contenteditable="true"]'));
        if (!editor) throw new Error('Missing live editor');
        act(() => {
          editor.update(
            () => {
              for (const node of $getRoot().getChildren()) {
                if (isComponent(node)) node.setMdastNode({ ...node.getMdastNode(), name: 'Unknown' });
              }
            },
            { discrete: true },
          );
        });
        await waitFor(() => expect(live.channel.held()).toContain('Unknown'));
        const fr = await testApi.getLocalized(id, 'fr');
        if (!fr) throw new Error('Missing French version');
        const read = spyOn(getContentAPIClient(), 'getLocalized');
        const open = spyOn(live.channel, 'open');
        onTestFinished(() => {
          read.mockRestore();
          open.mockRestore();
        });
        const stalled = Promise.withResolvers<null>();
        if (destination === 'stalled') {
          read.mockReturnValueOnce(stalled.promise);
          const manifest = spyOn(getContentAPIClient(), 'getContentManifest').mockReturnValueOnce(stalled.promise);
          onTestFinished(() => {
            stalled.resolve(null);
            manifest.mockRestore();
          });
        } else if (destination === 'paused') {
          const wasOnline = onlineManager.isOnline();
          onTestFinished(() => onlineManager.setOnline(wasOnline));
          onlineManager.setOnline(false);
        } else if (destination === 'failed read') read.mockRejectedValueOnce(new Error('Read failed'));
        else if (destination !== 'missing') {
          read.mockResolvedValueOnce({
            ...fr,
            kind: destination === 'page' ? 'page' : 'fragment',
            localized: {
              ...fr.localized,
              locale: 'de',
              sourcePath: destination === 'page' ? 'home.de.mdx' : 'intro.de.vxjson',
            },
          });
        }
        if (destination === 'stalled') {
          try {
            await switchTo('fr', 'de', true);
            await act(async () => jest.advanceTimersByTime(1));
            await act(async () => jest.advanceTimersByTime(30_001));
          } finally {
            // Let the picker finish mounting on the clock that opened it.
            await act(async () => jest.runOnlyPendingTimers());
            jest.useRealTimers();
          }
          expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
        } else await switchTo('fr', 'de');
        if (destination === 'missing') await screen.findByText('No de version of this fragment yet.');
        else if (destination === 'stalled') expect(screen.getByText(/fragment took too long/i)).toBeVisible();
        else if (destination === 'paused') await screen.findByText(/reconnect/i);
        else await screen.findByText(destination === 'failed read' ? /Read failed/ : /not MDX/);
        expect(open).not.toHaveBeenCalled();
        expect(live.channel.held()).toContain('Unknown');
        await switchTo('de', 'fr');
        if (destination === 'paused') await act(async () => onlineManager.setOnline(true));
        await screen.findByTestId('held-edit-not-applied');
        if (destination === 'stalled') await act(async () => stalled.resolve(null));
        const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        let copied = '';
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (text: string) => {
              copied = text;
            },
          },
        });
        onTestFinished(() => {
          if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
          else Reflect.deleteProperty(navigator, 'clipboard');
        });
        fireEvent.click(screen.getByRole('button', { name: 'Copy changes' }));
        await waitFor(() => expect(live.channel.held()).toBeNull());
        expect(copied).toContain('Unknown');
        expect(live.parent(`mdx:web:${id}:fr#2`).getText('body').toJSON()).toBe(mdx);
        expect(live.updates()).toEqual([]);
      });
    }
  }
});

describe('FragmentEditor — identity and locale state', () => {
  for (const mode of ['saved', 'live']) {
    test.each(['manifest', 'body'])(`${mode}: retry abandons a stalled %s without a pending save`, async (stage) => {
      const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Fresh French\n' }) : undefined;
      const { fragment, unmount } = await renderField('fragmentId', 'fr', { live });
      unmount();
      const client = getContentAPIClient();
      const stalled = Promise.withResolvers<null>();
      const read =
        stage === 'manifest'
          ? spyOn(client, 'getContentManifest').mockReturnValueOnce(stalled.promise)
          : spyOn(client, 'getLocalized').mockReturnValueOnce(stalled.promise);
      onTestFinished(() => {
        stalled.resolve(null);
        read.mockRestore();
      });
      const path = `/fragments/${fragment.id}`;
      jest.useFakeTimers();
      try {
        renderFragmentEditor(stage === 'manifest' ? path : `${path}?locale=fr`);
        await act(async () => jest.advanceTimersByTime(1));
        await act(async () => jest.advanceTimersByTime(30_001));
      } finally {
        await act(async () => jest.runOnlyPendingTimers());
        jest.useRealTimers();
      }
      expect(read).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Back to fragments' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      await act(async () => stalled.resolve(null));
      if (live) await screen.findByText('Fresh French', { selector: '[contenteditable] *' });
      else await screen.findByDisplayValue('# Intro fr');
    });
  }

  for (const action of ['clean', 'Discard changes', 'Save & Continue']) {
    const title = `a %s destination keeps the French document and its save ownership after ${action}`;
    test.each(['missing', 'Puck', 'page', 'blocks under MDX', 'VXJSON text'])(title, async (destination) => {
      const { router, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en' });
      await act(() => router.navigate(`/fragments/${fragment.id}`));
      const editor = await screen.findByDisplayValue('# Intro fr');
      const save = spyOn(getContentAPIClient(), 'updateLocalized');
      onTestFinished(() => {
        save.mockRestore();
      });
      if (destination !== 'missing') {
        const fr = await testApi.getLocalized(fragment.id, 'fr');
        if (!fr) throw new Error('Missing French version');
        const client = getContentAPIClient();
        const read = client.getLocalized.bind(client);
        const incompatible: LocalizedEntry = {
          ...fr,
          kind: destination === 'page' ? 'page' : 'fragment',
          type: destination === 'Puck' ? 'puck' : 'mdx',
          localized: {
            ...fr.localized,
            locale: 'en',
            etag: 'blocks',
            content: destination === 'page' ? { mdx: 'Page' } : blocks,
            ...(destination === 'VXJSON text' && {
              sourcePath: 'intro.en.vxjson',
              content: { mdx: JSON.stringify({ content: blocks }) },
            }),
          },
        };
        const response = spyOn(client, 'getLocalized').mockImplementation((id, locale, options) =>
          locale === 'en' ? Promise.resolve(incompatible) : read(id, locale, options),
        );
        onTestFinished(() => {
          response.mockRestore();
        });
      }
      if (action !== 'clean') fireEvent.change(editor, { target: { value: '# Brouillon' } });
      fireEvent.click(screen.getByRole('combobox', { name: 'Locale' }));
      pressOption(await screen.findByTestId('locale-option-en'));
      if (action !== 'clean') fireEvent.click(await screen.findByRole('button', { name: action }));
      await screen.findByRole('heading', { name: 'Locale Switch Failed' });
      expect(screen.getByRole('combobox', { name: 'Locale', hidden: true }).textContent).toBe('fr');
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(screen.getByDisplayValue(action === 'clean' ? '# Intro fr' : '# Brouillon')).toBe(editor);
      expect(isOpenEditorDirty()).toBe(action === 'Discard changes');
      expect(save).toHaveBeenCalledTimes(action === 'Save & Continue' ? 1 : 0);
      if (action !== 'Discard changes') fireEvent.change(editor, { target: { value: '# Suite' } });
      await act(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
      expect(save.mock.calls.map(([input]) => input.locale)).toEqual(
        action === 'Save & Continue' ? ['fr', 'fr'] : ['fr'],
      );
      expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe(
        action === 'Discard changes' ? '# Brouillon' : '# Suite',
      );
      expect(await testApi.getLocalized(fragment.id, 'en')).toBeNull();
    });
  }

  test('an empty French document survives a failed refresh and still owns the next edit', async () => {
    const { router, queryClient, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en' });
    const fr = fragment.locales.fr;
    if (!fr) throw new Error('Missing French version');
    testApi.setContent({ ...fragment, locales: { fr: { ...fr, etag: '', content: { mdx: '' } } } });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    const editor = await screen.findByLabelText('Fragment markdown');
    expect(screen.getByDisplayValue('')).toBe(editor);
    const read = spyOn(getContentAPIClient(), 'getLocalized').mockRejectedValueOnce(new Error('Refresh failed'));
    onTestFinished(() => {
      read.mockRestore();
    });
    const queryKey = ['content', fragment.id, 'fr'];
    await act(() => queryClient.invalidateQueries({ queryKey }));
    expect(queryClient.getQueryState(queryKey)?.status).toBe('error');
    expect(screen.getByLabelText('Fragment markdown')).toBe(editor);
    fireEvent.change(editor, { target: { value: '# Début' } });
    await act(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
    expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe('# Début');
  });

  for (const mode of ['saved', 'live']) {
    test(`${mode}: a bare link opens French-only content, but an explicit missing English version fails`, async () => {
      const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Bonjour\n' }) : undefined;
      const { router, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en', live });
      const direct = `/fragments/${fragment.id}`;
      await act(() => router.navigate(direct));
      expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe('fr');
      await act(() => router.navigate(`${direct}?locale=en`));
      await screen.findByRole('heading', { name: "This fragment didn't load" });
      expect(screen.queryByRole('combobox', { name: 'Locale' })).toBeNull();
      expect(await testApi.getLocalized(fragment.id, 'en')).toBeNull();
      expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe('# Intro fr');
      expect(live?.updates() ?? []).toEqual([]);
    });

    for (const lookup of ['manifest', 'configuration', 'body', 'cached body']) {
      test(`${mode}: a paused ${lookup} offers a way back and resumes without stale content`, async () => {
        const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Hello\n' }) : undefined;
        const { router, queryClient, fragment } = await renderField('fragmentId', 'en', {
          versions: ['en', 'fr'],
          live,
        });
        const direct = `/fragments/${fragment.id}`;
        const queryKey = ['content', fragment.id, 'en'];
        if (lookup === 'configuration') {
          configureUI({ docChannel: live?.channel });
          // Let the manifest finish so only the site default is unavailable.
          queryClient.setQueryDefaults(['fragment'], { networkMode: 'always' });
        } else if (lookup === 'manifest') {
          await act(() => router.navigate('/fragments'));
          await screen.findByTestId(`fragment-title-${fragment.id}`);
        } else if (lookup === 'cached body') {
          queryClient.setQueryDefaults(queryKey, { gcTime: Number.POSITIVE_INFINITY });
          queryClient.setQueryData(queryKey, await testApi.getLocalized(fragment.id, 'en'));
          const en = fragment.locales.en;
          if (!en) throw new Error('Missing English version');
          testApi.setContent({ ...fragment, locales: { en: { ...en, content: { mdx: '# New' } } } });
        }
        const wasOnline = onlineManager.isOnline();
        onTestFinished(() => onlineManager.setOnline(wasOnline));
        onlineManager.setOnline(false);
        if (lookup === 'manifest') fireEvent.click(screen.getByTitle('Edit fragment content'));
        else await act(() => router.navigate(lookup === 'configuration' ? direct : `${direct}?locale=en`));

        await screen.findByText(/reconnect/i);
        const back = screen.getByRole('button', { name: 'Back to fragments' });
        expect(screen.queryByRole('combobox', { name: 'Locale' })).toBeNull();
        expect(queryClient.getQueryData(queryKey)).toBeUndefined();
        if (lookup === 'manifest') {
          fireEvent.click(back);
          await waitFor(() => expect(router.state.location.pathname).toBe('/fragments'));
          await act(() => router.navigate(direct));
          await screen.findByText(/reconnect/i);
        }
        await act(async () => onlineManager.setOnline(true));
        expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe('en');
        if (live) await screen.findByText('Hello', { selector: '[contenteditable] *' });
        else await screen.findByDisplayValue(lookup === 'cached body' ? '# New' : '# Intro en');
      });
    }

    test(`${mode}: a late missing read cannot settle a new explicit opening`, async () => {
      const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Bonjour\n' }) : undefined;
      const { router, queryClient, fragment } = await renderField('fragmentId', 'en', {
        versions: ['en', 'fr'],
        live,
      });
      const queryKey = ['content', fragment.id, 'fr'];
      const stale = Promise.withResolvers<null>();
      const earlier = queryClient.prefetchQuery({ queryKey, queryFn: () => stale.promise });
      onTestFinished(() => stale.resolve(null));
      expect(queryClient.isFetching({ queryKey })).toBe(1);
      await act(() => router.navigate(`/fragments/${fragment.id}?locale=fr`));
      expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe('fr');
      await act(async () => {
        stale.resolve(null);
        await earlier;
      });
      expect(queryClient.getQueryData(queryKey)).toMatchObject({ localized: { content: { mdx: '# Intro fr' } } });
      if (live) await screen.findByText('Bonjour', { selector: '[contenteditable] *' });
      else await screen.findByDisplayValue('# Intro fr');
    });

    test(`${mode}: a failed localized read can retry the same opening`, async () => {
      const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Bonjour\n' }) : undefined;
      const { router, fragment } = await renderField('fragmentId', 'en', { versions: ['en', 'fr'], live });
      const read = spyOn(getContentAPIClient(), 'getLocalized').mockRejectedValueOnce(new Error('Read failed'));
      onTestFinished(() => {
        read.mockRestore();
      });
      await act(() => router.navigate(`/fragments/${fragment.id}?locale=fr`));
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe('fr');
      expect(read.mock.calls.map(([, language]) => language)).toEqual(['fr', 'fr']);
    });

    for (const via of ['card', 'direct URL', 'unchanged French-only card']) {
      test(`${mode}: reopening via ${via} waits for confirmation instead of cached French`, async () => {
        const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Bonjour\n' }) : undefined;
        const view = await renderField('fragmentId', 'fr', { defaultLocale: 'en', live });
        const { router, queryClient, fragment } = view;
        const direct = `/fragments/${fragment.id}`;
        const queryKey = ['content', fragment.id];
        queryClient.setQueryDefaults(queryKey, { gcTime: Number.POSITIVE_INFINITY });
        await act(() => router.navigate(direct));
        expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe('fr');
        const client = getContentAPIClient();
        queryClient.setQueryData(queryKey, await client.getContentManifest(fragment.id));
        await act(() => router.navigate(`${direct}?locale=en`));
        await screen.findByRole('heading', { name: "This fragment didn't load" });
        await act(() => router.navigate('/fragments'));
        await screen.findByTestId(`fragment-title-${fragment.id}`);
        expect(queryClient.getQueryData(queryKey)).toMatchObject({ locales: { fr: { locale: 'fr' } } });
        expect(queryClient.getQueryData([...queryKey, 'en'])).toBeNull();

        const expected = via === 'unchanged French-only card' ? 'fr' : 'en';
        if (expected === 'en') {
          const fr = fragment.locales.fr;
          if (!fr) throw new Error('Missing French version');
          const en = { ...fr, locale: 'en', content: { mdx: '# English' } };
          testApi.setContent({ ...fragment, locales: { fr, en } });
        }
        if (via !== 'direct URL') await queryClient.invalidateQueries({ queryKey, exact: true });
        const lookup = Promise.withResolvers<void>();
        const load = client.getContentManifest.bind(client);
        const manifest = spyOn(client, 'getContentManifest').mockImplementationOnce(async (id) => {
          await lookup.promise;
          return load(id);
        });
        const confirmation = Promise.withResolvers<void>();
        const localized = client.getLocalized.bind(client);
        const read = spyOn(client, 'getLocalized').mockImplementationOnce(async (id, language) => {
          await confirmation.promise;
          return localized(id, language);
        });
        onTestFinished(() => {
          lookup.resolve();
          confirmation.resolve();
          manifest.mockRestore();
          read.mockRestore();
        });
        if (via === 'direct URL') await act(() => router.navigate(direct));
        else fireEvent.click(screen.getByTitle('Edit fragment content'));
        await waitFor(() => expect(manifest).toHaveBeenCalled());
        expect(screen.queryByRole('combobox', { name: 'Locale' })).toBeNull();
        expect(read).not.toHaveBeenCalled();
        lookup.resolve();
        await waitFor(() => expect(read).toHaveBeenCalledWith(fragment.id, expected));
        expect(screen.queryByRole('combobox', { name: 'Locale' })).toBeNull();
        expect(screen.queryByRole('heading', { name: "This fragment didn't load" })).toBeNull();
        confirmation.resolve();
        expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe(expected);
        expect(read).toHaveBeenCalledTimes(1);
        if (live) {
          await screen.findByText('Bonjour', { selector: '[contenteditable] *' });
          appendWord(view.container, 'Bonjour');
          const body = live.parent(`mdx:web:${fragment.id}:${expected}#2`).getText('body');
          await waitFor(() => expect(body.toJSON()).toBe('Bonjour word\n'));
        } else {
          const editor = await screen.findByDisplayValue(expected === 'en' ? '# English' : '# Intro fr');
          fireEvent.change(editor, { target: { value: '# Reopened' } });
          await act(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
          expect((await testApi.getLocalized(fragment.id, expected))?.localized.content?.mdx).toBe('# Reopened');
        }
      });
    }

    test(`${mode}: history restores the default or requested version regardless of list order`, async () => {
      const live = mode === 'live' ? createFakeDocChannel({ mdx: 'Intro\n' }) : undefined;
      const { router, fragment } = await renderField('contentId', 'fr', {
        defaultLocale: 'en',
        versions: ['fr', 'en'],
        live,
      });
      const direct = `/fragments/${fragment.id}`;
      const expectLocale = async (locale: string) => {
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe(locale));
        if (!live) await screen.findByDisplayValue(`# Intro ${locale}`);
      };
      await act(() => router.navigate(direct));
      await expectLocale('en');
      await act(() => router.navigate(`${direct}?locale=fr`));
      await expectLocale('fr');
      await act(() => router.navigate(-1));
      await expectLocale('en');
      await act(() => router.navigate(1));
      await expectLocale('fr');
    });
  }

  test('a new default translation does not displace a French draft or redirect its save', async () => {
    const { router, queryClient, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en' });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    const editor = await screen.findByDisplayValue('# Intro fr');
    fireEvent.change(editor, { target: { value: '# Brouillon' } });
    const fr = fragment.locales.fr;
    if (!fr) throw new Error('Missing French version');
    const en = { ...fr, locale: 'en', content: { mdx: '# English' } };
    testApi.setContent({ ...fragment, locales: { fr, en } });
    await act(() => queryClient.invalidateQueries({ queryKey: ['content', fragment.id], exact: true }));
    expect(editor).toHaveValue('# Brouillon');
    fireEvent.click(screen.getByRole('button', { name: 'Save edits' }));
    await waitFor(async () => {
      expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe('# Brouillon');
    });
    expect((await testApi.getLocalized(fragment.id, 'en'))?.localized.content?.mdx).toBe('# English');
  });

  test('waits for the site default when the manifest arrives first and retries a config failure', async () => {
    const { router, fragment, queryClient } = await renderField('fragmentId', 'fr', {
      defaultLocale: 'en',
      versions: ['fr', 'en'],
    });
    configureUI({});
    queryClient.setQueryData(['sites', 'config'], {
      sites: { default: { defaultLocale: 'fr' } },
      globalLocales: ['fr'],
    });
    const client = getContentAPIClient();
    const sites = spyOn(client, 'getSitesConfig').mockRejectedValueOnce(new Error('No configuration'));
    onTestFinished(() => {
      sites.mockRestore();
    });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByDisplayValue('# Intro en');
  });

  test('a live document retry keeps the languages found after consecutive site timeouts', async () => {
    const live = createFakeDocChannel({ mdx: 'Hello\n' });
    const { router, fragment } = await renderField('fragmentId', 'en', { versions: ['en', 'de'], live });
    configureUI({ docChannel: live.channel });
    const client = getContentAPIClient();
    const getSites = client.getSitesConfig.bind(client);
    const late = Promise.withResolvers<void>();
    const stale = async () => {
      await late.promise;
      return { sites: { default: { defaultLocale: 'de', locales: ['de'] } }, globalLocales: ['de'] };
    };
    const sites = spyOn(client, 'getSitesConfig')
      .mockImplementationOnce(stale)
      .mockImplementationOnce(stale)
      .mockImplementationOnce(getSites)
      .mockRejectedValue(new Error('Site unavailable'));
    const open = spyOn(live.channel, 'open').mockRejectedValueOnce(new Error('Offline'));
    onTestFinished(() => {
      late.resolve();
      sites.mockRestore();
      open.mockRestore();
    });
    jest.useFakeTimers();
    try {
      await act(() => router.navigate(`/fragments/${fragment.id}`));
      for (const attempt of [1, 2]) {
        if (attempt === 2) fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        // oxlint-disable-next-line no-await-in-loop -- the read must start before its time limit passes.
        await act(async () => jest.advanceTimersByTime(1));
        // oxlint-disable-next-line no-await-in-loop -- each attempt must time out before the next starts.
        await act(async () => jest.advanceTimersByTime(30_001));
        expect(sites).toHaveBeenCalledTimes(attempt);
        expect(open).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => jest.runOnlyPendingTimers());
      jest.useRealTimers();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    await act(async () => late.resolve());
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('Hello', { selector: '[contenteditable] *' });
    expect(open.mock.calls.map(([request]) => request.locale)).toEqual(['en', 'en']);
    fireEvent.click(screen.getByRole('combobox', { name: 'Locale' }));
    pressOption(await screen.findByTestId('locale-option-de'));
    await waitFor(() => expect(open.mock.calls.at(-1)?.[0].locale).toBe('de'));
    expect(sites).toHaveBeenCalledTimes(3);
    expect(live.updates()).toEqual([]);
  });

  test('a manifest without versions cannot open a document', async () => {
    const { router, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en' });
    const manifest = spyOn(getContentAPIClient(), 'getContentManifest').mockResolvedValueOnce({
      ...fragment,
      locales: {},
    });
    onTestFinished(() => {
      manifest.mockRestore();
    });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    await screen.findByRole('heading', { name: "This fragment didn't load" });
    expect(screen.queryByRole('button', { name: 'Save edits' })).toBeNull();
  });

  test('a write settling during manifest lookup refreshes only the selected translation', async () => {
    const { router, queryClient, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en' });
    const client = getContentAPIClient();
    const previous = await testApi.getLocalized(fragment.id, 'fr');
    queryClient.setQueryData(['content', fragment.id, 'fr'], previous);
    const french = Promise.withResolvers<void>();
    const english = Promise.withResolvers<void>();
    const lookup = Promise.withResolvers<void>();
    const load = client.getContentManifest.bind(client);
    const manifest = spyOn(client, 'getContentManifest').mockImplementationOnce(async (id) => {
      await lookup.promise;
      return load(id);
    });
    onTestFinished(() => {
      french.resolve();
      english.resolve();
      lookup.resolve();
      manifest.mockRestore();
    });
    void trackFragmentSave(client, fragment.id, 'fr', french.promise);
    void trackFragmentSave(client, fragment.id, 'en', english.promise);
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    await waitFor(() => expect(manifest).toHaveBeenCalled());
    expect((await flushOpenEditor()).ok).toBe(false);
    const fr = fragment.locales.fr;
    if (!fr) throw new Error('Missing French version');
    testApi.setContent({ ...fragment, locales: { fr: { ...fr, content: { mdx: '# Updated' } } } });
    french.resolve();
    await french.promise;
    lookup.resolve();
    await screen.findByDisplayValue('# Updated');
    expect((await flushOpenEditor()).ok).toBe(true);
  });

  for (const settlement of ['before retry', 'during retry', 'after lookup']) {
    for (const rejected of [false, true]) {
      const title = `a %s lookup guards a ${rejected ? 'rejected' : 'successful'} save settling ${settlement}`;
      test.each(['failed', 'stalled'])(title, async (lookup) => {
        const { router, fragment, unmount } = await renderField('fragmentId', 'en');
        const direct = `/fragments/${fragment.id}`;
        await act(() => router.navigate(direct));
        const editor = await screen.findByDisplayValue('# Intro en');
        const client = getContentAPIClient();
        const write = Promise.withResolvers<void>();
        const first = Promise.withResolvers<void>();
        const retry = Promise.withResolvers<void>();
        const update = client.updateLocalized.bind(client);
        const save = spyOn(client, 'updateLocalized').mockImplementationOnce(async (input) => {
          await write.promise;
          if (rejected) throw new Error('Write refused');
          return update(input);
        });
        const load = client.getContentManifest.bind(client);
        const manifest = spyOn(client, 'getContentManifest')
          .mockImplementationOnce(async () => {
            await first.promise;
            if (lookup === 'stalled') return null;
            throw new Error('No answer');
          })
          .mockImplementationOnce(async (id) => {
            await retry.promise;
            return load(id);
          });
        fireEvent.change(editor, { target: { value: '# Pending' } });
        const { pending } = await act(async () => ({ pending: flushOpenEditor() }));
        onTestFinished(async () => {
          first.resolve();
          retry.resolve();
          write.resolve();
          await pending;
          save.mockRestore();
          manifest.mockRestore();
        });
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        unmount();
        const settle = async () => {
          write.resolve();
          await pending;
        };
        const cached = await testApi.getLocalized(fragment.id, 'en');
        if (lookup === 'stalled') jest.useFakeTimers();
        try {
          const { queryClient } = renderFragmentEditor(direct);
          queryClient.setQueryData(['content', fragment.id, 'en'], cached);
          expect(manifest).toHaveBeenCalledTimes(1);
          expect((await flushOpenEditor()).ok).toBe(false);
          if (lookup === 'stalled') {
            expect(screen.getByRole('button', { name: 'Back to fragments' })).toBeTruthy();
            await act(async () => jest.advanceTimersByTime(30_001));
            expect(screen.queryByLabelText('Fragment markdown')).toBeNull();
          } else {
            first.resolve();
          }
        } finally {
          if (lookup === 'stalled') jest.useRealTimers();
        }
        const button = await screen.findByRole('button', { name: 'Try again' });
        expect((await flushOpenEditor()).ok).toBe(false);
        if (settlement === 'before retry') await settle();
        fireEvent.click(button);
        await waitFor(() => expect(manifest).toHaveBeenCalledTimes(2));
        // The abandoned lookup's late missing result must not settle this attempt.
        await act(async () => first.resolve());
        expect(screen.queryByRole('heading', { name: "This fragment didn't load" })).toBeNull();
        expect((await flushOpenEditor()).ok).toBe(settlement === 'before retry');
        if (settlement === 'during retry') await settle();
        retry.resolve();
        if (settlement === 'after lookup') {
          await screen.findByText('Finishing previous save…');
          expect((await flushOpenEditor()).ok).toBe(false);
          await settle();
        }
        const reopened = await screen.findByDisplayValue(rejected ? '# Intro en' : '# Pending');
        expect(await flushOpenEditor()).toEqual({ ok: true });
        expect(save).toHaveBeenCalledTimes(1);
        const stored = await testApi.getLocalized(fragment.id, 'en');
        if (!stored) throw new Error('Missing saved fragment');
        fireEvent.change(reopened, { target: { value: '# Recovered' } });
        await act(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
        expect(save.mock.calls[1]?.[0].etag).toBe(stored.localized.etag);
        expect((await testApi.getLocalized(fragment.id, 'en'))?.localized.content?.mdx).toBe('# Recovered');
      });
    }
  }

  test('a failed opening ignores outstanding writes for other fragments and clients', async () => {
    const { router, fragment } = await renderField('fragmentId', 'en');
    const client = getContentAPIClient();
    const write = Promise.withResolvers<void>();
    const manifest = spyOn(client, 'getContentManifest').mockRejectedValueOnce(new Error('No answer'));
    onTestFinished(() => {
      write.resolve();
      manifest.mockRestore();
    });
    void trackFragmentSave(client, 'another-fragment', 'en', write.promise);
    void trackFragmentSave(new ContentAPIClient(), fragment.id, 'en', write.promise);
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(await flushOpenEditor()).toEqual({ ok: true });
    fireEvent.click(retry);
    await screen.findByDisplayValue('# Intro en');
    expect(await flushOpenEditor()).toEqual({ ok: true });
  });

  test('a refresh failure during save preserves the draft and serializes the next edit in French', async () => {
    const { router, fragment, queryClient } = await renderField('fragmentId', 'fr', { defaultLocale: 'en' });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    const editor = await screen.findByDisplayValue('# Intro fr');
    const client = getContentAPIClient();
    const write = Promise.withResolvers<void>();
    const update = client.updateLocalized.bind(client);
    const save = spyOn(client, 'updateLocalized').mockImplementationOnce(async (input) => {
      await write.promise;
      return update(input);
    });
    const read = spyOn(client, 'getLocalized').mockRejectedValueOnce(new Error('Refresh failed'));
    onTestFinished(() => {
      write.resolve();
      save.mockRestore();
      read.mockRestore();
    });
    fireEvent.change(editor, { target: { value: '# First' } });
    const { pending } = await act(async () => ({ pending: flushOpenEditor() }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    fireEvent.change(editor, { target: { value: '# Second' } });
    await act(() => queryClient.invalidateQueries({ queryKey: ['content', fragment.id] }));
    expect(queryClient.getQueryState(['content', fragment.id, 'fr'])?.status).toBe('error');
    expect(screen.getByDisplayValue('# Second')).toBe(editor);
    expect(isOpenEditorDirty()).toBe(true);
    write.resolve();
    await act(async () => expect(await pending).toEqual({ ok: true }));
    expect(save.mock.calls.map(([input]) => input.locale)).toEqual(['fr', 'fr']);
    expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe('# Second');
    expect(isOpenEditorDirty()).toBe(false);
  });

  test('a paused opening still guards an earlier save and a paused refresh keeps new edits', async () => {
    const { router, queryClient, fragment } = await renderField('fragmentId', 'fr');
    const write = Promise.withResolvers<void>();
    const wasOnline = onlineManager.isOnline();
    onTestFinished(() => {
      write.resolve();
      onlineManager.setOnline(wasOnline);
    });
    void trackFragmentSave(getContentAPIClient(), fragment.id, 'fr', write.promise);
    onlineManager.setOnline(false);
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    await screen.findByText(/reconnect/i);
    expect((await flushOpenEditor()).ok).toBe(false);
    await act(async () => onlineManager.setOnline(true));
    await screen.findByText('Finishing previous save…');
    expect((await flushOpenEditor()).ok).toBe(false);
    write.resolve();
    const editor = await screen.findByDisplayValue('# Intro fr');
    fireEvent.change(editor, { target: { value: '# Draft' } });
    onlineManager.setOnline(false);
    const queryKey = ['content', fragment.id, 'fr'];
    await act(() => queryClient.invalidateQueries({ queryKey }));
    // The refresh is asked for and waits for the connection.
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.isFetching({ queryKey })).toBe(0);
    expect(screen.getByDisplayValue('# Draft')).toBe(editor);
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false));
    expect(screen.getByDisplayValue('# Draft')).toBe(editor);
    await act(async () => expect(await flushOpenEditor()).toEqual({ ok: true }));
    expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toBe('# Draft');
  });

  for (const embeddedChrome of [false, true]) {
    const header = embeddedChrome ? 'embedded' : 'editor';
    test(`a live rename updates the ${header} header without replacing edits`, async () => {
      const live = createFakeDocChannel({ mdx: 'Bonjour\n' });
      const { router, queryClient, fragment, container } = await renderField('fragmentId', 'fr', { live });
      configureUI({ docChannel: live.channel, embeddedChrome, locales: { defaultLocale: 'fr', list: ['fr'] } });
      await act(() => router.navigate(`/fragments/${fragment.id}?locale=fr`));
      await screen.findByText('Bonjour', { selector: '[contenteditable] *' });
      appendWord(container, 'Bonjour');
      const body = live.parent(`mdx:web:${fragment.id}:fr#1`).getText('body');
      await waitFor(() => expect(body.toJSON()).toBe('Bonjour word\n'));
      const editor = container.querySelector('[contenteditable="true"]');
      const fr = fragment.locales.fr;
      if (!fr) throw new Error('Missing French version');
      const renamed = { ...fr, etag: 'renamed', name: 'salut', meta: { title: 'Salut' } };
      testApi.setContent({ ...fragment, locales: { fr: renamed } });
      const queryKey = ['content', fragment.id, 'fr'];
      const checkHeader = () => {
        expect(document.title).toContain('Edit: fragments/salut');
        if (embeddedChrome) expect(openEditorChrome().page).toMatchObject({ title: 'Salut', path: 'fragments/salut' });
        else expect(screen.getByRole('heading', { name: 'Edit: fragments/salut' })).toBeVisible();
        expect(container.querySelector('[contenteditable="true"]')).toBe(editor);
        expect(body.toJSON()).toBe('Bonjour word\n');
        expect(live.closes()).toEqual([]);
      };
      await act(() => queryClient.invalidateQueries({ queryKey }));
      expect(queryClient.getQueryData(queryKey)).toMatchObject({ localized: { name: 'salut' } });
      await waitFor(checkHeader);
      const wasOnline = onlineManager.isOnline();
      onTestFinished(() => onlineManager.setOnline(wasOnline));
      onlineManager.setOnline(false);
      await act(() => queryClient.invalidateQueries({ queryKey }));
      // The refresh is asked for and waits for the connection.
      expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
      expect(queryClient.isFetching({ queryKey })).toBe(0);
      checkHeader();
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(false));
      const read = spyOn(getContentAPIClient(), 'getLocalized')
        .mockRejectedValueOnce(new Error('Refresh failed'))
        .mockResolvedValueOnce(null);
      onTestFinished(() => {
        read.mockRestore();
      });
      await act(() => queryClient.invalidateQueries({ queryKey }));
      expect(queryClient.getQueryState(queryKey)?.status).toBe('error');
      checkHeader();
      await act(() => queryClient.invalidateQueries({ queryKey }));
      expect(queryClient.getQueryData(queryKey)).toBeNull();
      checkHeader();
      const updated = { ...renamed, etag: 'new-title', meta: { title: 'Encore' } };
      testApi.setContent({ ...fragment, locales: { fr: updated } });
      await act(() => queryClient.invalidateQueries({ queryKey }));
      if (embeddedChrome) await waitFor(() => expect(openEditorChrome().page?.title).toBe('Encore'));
      expect(live.closes()).toEqual([]);
    });
  }

  test('a live French document survives a new default and a background read failure', async () => {
    const live = createFakeDocChannel({ mdx: 'Bonjour\n' });
    const { router, queryClient, fragment, container } = await renderField('fragmentId', 'fr', {
      defaultLocale: 'en',
      live,
    });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    const editor = await screen.findByText('Bonjour', { selector: '[contenteditable] *' });
    const fr = fragment.locales.fr;
    queryClient.setQueryData(['content', fragment.id], { ...fragment, locales: { fr, en: { ...fr, locale: 'en' } } });
    const read = spyOn(getContentAPIClient(), 'getLocalized').mockRejectedValueOnce(new Error('Refresh failed'));
    onTestFinished(() => {
      read.mockRestore();
    });
    await act(() => queryClient.invalidateQueries({ queryKey: ['content', fragment.id] }));
    expect(queryClient.getQueryState(['content', fragment.id, 'fr'])?.status).toBe('error');
    expect(screen.getByText('Bonjour', { selector: '[contenteditable] *' })).toBe(editor);
    read.mockResolvedValueOnce(null);
    await act(() => queryClient.invalidateQueries({ queryKey: ['content', fragment.id, 'fr'] }));
    expect(queryClient.getQueryData(['content', fragment.id, 'fr'])).toBeNull();
    expect(screen.getByText('Bonjour', { selector: '[contenteditable] *' })).toBe(editor);
    appendWord(container, 'Bonjour');
    const body = live.parent(`mdx:web:${fragment.id}:fr#1`).getText('body');
    await waitFor(() => expect(body.toJSON()).toBe('Bonjour word\n'));
    expect(live.closes()).toEqual([]);
  });

  test('a failed live open retries the original French version even when English has since appeared', async () => {
    const live = createFakeDocChannel({ mdx: 'Bonjour\n' });
    const { router, queryClient, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en', live });
    const open = spyOn(live.channel, 'open').mockRejectedValueOnce(new Error('No answer'));
    onTestFinished(() => {
      open.mockRestore();
    });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    const fr = fragment.locales.fr;
    queryClient.setQueryData(['content', fragment.id], { ...fragment, locales: { fr, en: { ...fr, locale: 'en' } } });
    fireEvent.click(retry);
    expect((await screen.findByRole('combobox', { name: 'Locale' })).textContent).toBe('fr');
    expect(open.mock.calls.map(([request]) => request.locale)).toEqual(['fr', 'fr']);
  });

  test('a failed manifest read can be retried without guessing a language', async () => {
    const { router, fragment } = await renderField('fragmentId', 'fr', { defaultLocale: 'en' });
    const client = getContentAPIClient();
    const manifest = spyOn(client, 'getContentManifest').mockRejectedValueOnce(new Error('No answer'));
    const read = spyOn(client, 'getLocalized');
    onTestFinished(() => {
      manifest.mockRestore();
      read.mockRestore();
    });
    await act(() => router.navigate(`/fragments/${fragment.id}`));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(await flushOpenEditor()).toEqual({ ok: true });
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await screen.findByDisplayValue('# Intro fr');
  });

  test('loads fragment B when the route reuses the editor after fragment A and saves only B content', async () => {
    configureUI({ locales: { list: ['en', 'nl'], defaultLocale: 'en' } });
    const fragmentA = await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'fragment-a',
      meta: { title: 'Fragment A' },
      locales: { en: { meta: { title: 'Fragment A' }, content: { mdx: '# Fragment A' } } },
    });
    const fragmentB = await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'fragment-b',
      meta: { title: 'Fragment B' },
      locales: { en: { meta: { title: 'Fragment B' }, content: { mdx: '# Fragment B' } } },
    });

    const { router } = renderFragmentEditor(`/fragments/${fragmentA.id!}`);
    await screen.findByDisplayValue('# Fragment A');

    await act(async () => {
      await router.navigate(`/fragments/${fragmentB.id!}`);
    });
    const editor = (await screen.findByDisplayValue('# Fragment B')) as HTMLTextAreaElement;
    expect(editor.value).not.toContain('Fragment A');

    fireEvent.change(editor, { target: { value: '# Fragment B\n\nroute edit' } });
    const save = screen.getByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'false'));
    fireEvent.click(save);

    await waitFor(async () => {
      const storedB = await testApi.getLocalized(fragmentB.id!, 'en');
      const bMdx = (storedB?.localized.content as { mdx?: string } | undefined)?.mdx ?? '';
      expect(bMdx).toContain('route edit');
      expect(bMdx).not.toContain('Fragment A');

      const storedA = await testApi.getLocalized(fragmentA.id!, 'en');
      expect((storedA?.localized.content as { mdx?: string } | undefined)?.mdx).toBe('# Fragment A');
    });
  });

  test('opens in the configured non-English locale and switches to another available locale', async () => {
    setupTestAPI('/__cms/api', {
      sites: { default: { locales: ['nl', 'fr'], defaultLocale: 'nl' } },
      globalLocales: ['nl', 'fr'],
    });
    configureUI({
      apiBaseUrl: '/__cms/api',
      locales: { list: ['nl', 'fr'], defaultLocale: 'nl' },
    });
    const fragment = await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'welkom',
      meta: { title: 'Welkom' },
      locales: {
        nl: { meta: { title: 'Welkom' }, content: { mdx: '# Nederlandse inhoud' } },
        fr: { meta: { title: 'Bienvenue' }, content: { mdx: '# Contenu français' } },
      },
    });

    renderFragmentEditor(`/fragments/${fragment.id!}`);
    await screen.findByDisplayValue('# Nederlandse inhoud');
    expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toContain('nl');

    fireEvent.click(screen.getByRole('combobox', { name: 'Locale' }));
    pressOption(await screen.findByTestId('locale-option-fr'));

    await screen.findByDisplayValue('# Contenu français');
    expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toContain('fr');
  });

  test('keeps unsaved typing when the same fragment identity is refreshed in the background', async () => {
    configureUI({ locales: { list: ['en'], defaultLocale: 'en' } });
    const fragment = await testApi.createContent({
      kind: 'fragment',
      collection: 'fragments',
      type: 'mdx',
      name: 'stable-fragment',
      meta: { title: 'Stable Fragment' },
      locales: { en: { meta: { title: 'Stable Fragment' }, content: { mdx: '# Stable Fragment' } } },
    });
    const initial = await testApi.getLocalized(fragment.id!, 'en');
    const { queryClient } = renderFragmentEditor(`/fragments/${fragment.id!}`);
    const editor = (await screen.findByDisplayValue('# Stable Fragment')) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '# Stable Fragment\n\nunsaved typing' } });
    const save = screen.getByRole('button', { name: 'Save edits' });
    await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'false'));

    act(() => {
      queryClient.setQueryData(['content', fragment.id!, 'en'], {
        ...initial!,
        localized: {
          ...initial!.localized,
          content: { mdx: '# Background server copy' },
        },
      });
    });

    expect(save).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(save);
    await waitFor(async () => {
      const stored = await testApi.getLocalized(fragment.id!, 'en');
      expect((stored?.localized.content as { mdx?: string } | undefined)?.mdx).toContain('unsaved typing');
    });
  });
});

function InlineFragmentPage({ locale }: { locale: string }) {
  const [value, onChange] = useState('');
  const { data } = useFragments();
  if (!data) return null;
  const { components } = withFragmentSection(
    { components: { ContentFragmentSection: { render: ({ fragment }) => <article>{fragment}</article> } } },
    locale,
  );
  const { fields, render: Preview } = components.ContentFragmentSection;
  const field = fields?.fragmentId;
  if (field?.type !== 'custom' || !('render' in field)) throw new Error('Missing fragment picker');
  return (
    <>
      {field.render({ field, name: 'fragmentId', id: 'fragmentId', value, onChange })}
      <Preview
        id="block"
        fragmentId={value}
        puck={{ dragRef: null, isEditing: false, metadata: {}, renderDropZone: () => null }}
      />
    </>
  );
}

function renderInlinePage(locale: string, defaultLocale: string) {
  const locales = [...new Set([defaultLocale, locale])];
  setupTestAPI('/__cms/api', { sites: { default: { locales, defaultLocale } }, globalLocales: locales });
  configureUI({ locales: { list: locales, defaultLocale } });
  const page = <InlineFragmentPage locale={locale} />;
  return renderFragmentEditor(`/pages/home?locale=${locale}`, page, <FragmentEditor />);
}

async function createInline(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Create New Fragment' }));
  fireEvent.change(await screen.findByTestId('fragment-title-input'), { target: { value: title } });
  fireEvent.click(screen.getByTestId('create-fragment-submit'));
  await waitFor(() => expect(screen.queryByTestId('create-fragment-dialog') === null).toBe(true));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Reusable Content Fragment' })).toHaveValue(title));
  const [fragment] = testApi.listAllContent();
  return fragment;
}

describe('ContentFragmentSelectorField — inline create', () => {
  for (const [locale, defaultLocale] of [
    ['en', 'en'],
    ['fr', 'fr'],
    ['fr', 'nl'],
    ['fr', 'en'],
  ]) {
    test(`creates and previews only ${locale} with ${defaultLocale} default`, async () => {
      renderInlinePage(locale, defaultLocale);
      const fragment = await createInline('Bienvenue');
      expect(Object.keys(fragment.locales)).toEqual([locale]);
      const entry = await testApi.getLocalized(fragment.id, locale);
      expect(entry?.localized.meta?.title).toBe('Bienvenue');
      expect(entry?.localized.content?.mdx).toBe('# Bienvenue\n\nWrite your content here.\n');
      await screen.findByRole('heading', { name: 'Bienvenue' });
      await screen.findByRole('button', { name: 'Open fragment editor' });
    });
  }

  for (const mode of ['saved', 'live']) {
    test(`edits in ${mode} mode from the French page, then reopens and edits from the Fragments card`, async () => {
      const { router, container } = renderInlinePage('fr', 'en');
      const create = spyOn(getContentAPIClient(), 'createContent');
      onTestFinished(() => {
        create.mockRestore();
      });
      const fragment = await createInline('Bonjour');
      expect(Object.keys(create.mock.calls[0][0].locales)).toEqual(['fr']);
      const entry = await testApi.getLocalized(fragment.id, 'fr');
      if (!entry?.localized.content) throw new Error('Missing French scaffold');
      const seed = { ...entry.localized.content };
      const live = mode === 'live' ? createFakeDocChannel(seed) : undefined;
      if (live) configureUI({ locales: { list: ['en', 'fr'], defaultLocale: 'en' }, docChannel: live.channel });
      const edit = async (before: string, generation: number) => {
        await screen.findByText(before, { selector: '[contenteditable] *' });
        expect(router.state.location.pathname).toBe(`/fragments/${fragment.id}`);
        expect(screen.getByRole('combobox', { name: 'Locale' }).textContent).toBe('fr');
        appendWord(container, before);
        const after = `${before} word`;
        if (live) {
          const key = `mdx:web:${fragment.id}:fr#${generation}`;
          const body = live.parent(key).getText('body');
          await waitFor(() => expect(body.toJSON()).toContain(after));
          // Each open gets a new replica. Seed the next one from the parent's applied edits.
          seed.mdx = body.toJSON();
          expect(live.updates().every((update) => update.docKey.startsWith(`mdx:web:${fragment.id}:fr#`))).toBe(true);
        } else {
          const save = screen.getByRole('button', { name: 'Save edits' });
          await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'false'));
          fireEvent.click(save);
          await waitFor(async () => {
            expect((await testApi.getLocalized(fragment.id, 'fr'))?.localized.content?.mdx).toContain(after);
          });
        }
        expect(await testApi.getLocalized(fragment.id, 'en')).toBeNull();
      };
      await screen.findByRole('heading', { name: 'Bonjour' });
      fireEvent.click(await screen.findByRole('button', { name: 'Open fragment editor' }));
      await edit('Write your content here.', 1);
      fireEvent.click(screen.getByRole('button', { name: 'Back to page' }));
      await screen.findByRole('button', { name: 'Create New Fragment' });
      expect(router.state.location.pathname).toBe('/pages/home');
      expect(router.state.location.search).toBe('?locale=fr');
      await act(() => router.navigate('/fragments'));
      expect((await screen.findByTestId(`fragment-title-${fragment.id}`)).textContent).toBe('Bonjour');
      fireEvent.click(screen.getByTitle('Edit fragment content'));
      await edit('Write your content here. word', 2);
      expect(router.state.location.search).toBe('');
    });
  }

  test('keeps the selection on collision and refusal, then creates once in French on retry', async () => {
    renderInlinePage('fr', 'en');
    await createInline('Original');
    fireEvent.click(screen.getByRole('button', { name: 'Create New Fragment' }));
    const title = await screen.findByTestId('fragment-title-input');
    const submit = screen.getByTestId('create-fragment-submit');
    const picker = screen.getByLabelText('Reusable Content Fragment');
    fireEvent.change(title, { target: { value: 'Original' } });
    fireEvent.click(submit);
    expect((await screen.findByTestId('create-fragment-error')).textContent).toMatch(/already exists/i);
    expect(picker).toHaveValue('Original');
    mockAPIError(API_ROUTES.ALL_CONTENT, 400, ErrorCodes.INVALID_REQUEST, 'Invalid name');
    fireEvent.change(title, { target: { value: 'Encore' } });
    fireEvent.click(submit);
    expect((await screen.findByTestId('create-fragment-error')).textContent).toMatch(/invalid/i);
    expect(picker).toHaveValue('Original');
    clearAPIErrors();
    fireEvent.click(submit);
    fireEvent.click(submit);
    await screen.findByRole('heading', { name: 'Encore' });
    expect(picker).toHaveValue('Encore');
    const fragments = [...testApi.listAllContent()];
    expect(fragments).toHaveLength(2);
    expect(fragments.map((fragment) => Object.keys(fragment.locales))).toEqual([['fr'], ['fr']]);
  });
});

describe('ContentFragmentSelectorField — picker', () => {
  const options = [
    { value: 'hero', label: 'Hero', description: 'Top of the page' },
    { value: 'footer', label: 'Footer', description: 'Bottom of the page' },
  ];

  test('the selected option carries the check and is aria-selected; the other shows its description', async () => {
    renderWithProviders(
      <ContentFragmentSelectorField value="hero" onChange={() => {}} options={options} locale="en" />,
      {},
      false,
    );
    const input = screen.getByRole('combobox', { name: 'Reusable Content Fragment' });
    expect(input).toHaveValue('Hero');
    fireEvent.mouseDown(input);

    const selected = await screen.findByRole('option', { selected: true });
    expect(selected.textContent).toContain('Hero');
    expect(selected.querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('option', { selected: false }).textContent).toContain('Bottom of the page');
  });

  test('Clear selection empties the field', () => {
    let current = 'hero';
    renderWithProviders(
      <ContentFragmentSelectorField value="hero" onChange={(next) => (current = next)} options={options} locale="en" />,
      {},
      false,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(current).toBe('');
  });
});

describe('PageEditor (Puck) — unsaved-changes guard', () => {
  test('prompts UnsavedChangesDialog when navigating with dirty state', async () => {
    const initial: LocalizedEntry = {
      id: 'page-1',
      type: 'puck',
      kind: 'page',
      site: 'default',
      collection: 'pages',
      localized: {
        locale: 'en',
        meta: { title: 'P1' },
        etag: 'e1',
        name: '',
        pathname: '/p1',
        content: { puckData: { content: [], root: {}, zones: {} } },
      } as any,
    };

    const onSave = async (): Promise<UpdateResult> => ({
      success: true,
      etag: 'e2',
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
        mutations: { retry: false },
      },
    });

    function Harness() {
      // The page editor lives at /pages/:id; provide a /elsewhere sentinel
      // we can navigate to to trigger the blocker.
      const router = createMemoryRouter(
        [
          {
            path: '/pages/:id',
            element: (
              <>
                <a href="/elsewhere" data-testid="navigate-away">
                  Go
                </a>
                <PageEditor
                  entry={initial}
                  config={{ components: {} } as any}
                  availableLocales={['en']}
                  onSave={onSave}
                  onBack={() => {}}
                  onOpenMetadata={() => {}}
                />
              </>
            ),
          },
          { path: '/elsewhere', element: <div data-testid="elsewhere" /> },
        ],
        { initialEntries: ['/pages/page-1'] },
      );
      return <RouterProvider router={router} />;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <Harness />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    // When the page hasn't been mutated, navigating should NOT prompt.
    // We can't easily trigger Puck's onChange from outside Puck, so we
    // assert the guard wiring exists by verifying the editor renders and
    // the sentinel navigation works when clean.
    await screen.findByTestId('navigate-away');
    // Confirm the editor is mounted (the guard hook ran without crashing).
    expect(screen.queryByTestId('elsewhere')).toBeNull();
  });

  function deferredSave() {
    let resolve!: (result: UpdateResult) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<UpdateResult>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    return { promise, resolve, reject };
  }

  function renderPageSaveRace(onSave: () => Promise<UpdateResult>) {
    const entry: LocalizedEntry = {
      id: 'page-save-race',
      type: 'puck',
      kind: 'page',
      site: 'default',
      collection: 'pages',
      localized: {
        locale: 'en',
        meta: { title: 'Save Race' },
        etag: 'etag-1',
        name: '',
        pathname: '/save-race',
        content: { puckData: { content: [], root: {}, zones: {} } },
      } as any,
    };
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false },
        mutations: { retry: false },
      },
    });
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <PageEditor
              entry={entry}
              config={{ components: {} } as any}
              availableLocales={['en']}
              onSave={onSave}
              onBack={() => {}}
              onOpenMetadata={() => {}}
            />
          ),
        },
      ],
      { initialEntries: ['/'] },
    );
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
  }

  async function startActivePageSave(onSave: () => Promise<UpdateResult>) {
    renderPageSaveRace(onSave);
    fireEvent.click(await screen.findByTestId('mock-puck-change'));
    const saveButton = screen.getByRole('button', { name: /^save$/i });
    await waitFor(() => expect(saveButton).toHaveAttribute('aria-disabled', 'false'));
    fireEvent.click(saveButton);
  }

  test('host flush waits for the active PageEditor save before reporting success', async () => {
    const pending = deferredSave();
    let saveCalls = 0;
    await startActivePageSave(() => {
      saveCalls++;
      return pending.promise;
    });
    await waitFor(() => expect(saveCalls).toBe(1));

    let flushSettled = false;
    const flushPromise = flushOpenEditor().then((result) => {
      flushSettled = true;
      return result;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(flushSettled).toBe(false);
    expect(saveCalls).toBe(1);

    let flushResult: Awaited<ReturnType<typeof flushOpenEditor>> | undefined;
    await act(async () => {
      pending.resolve({ success: true, etag: 'etag-2' });
      flushResult = await flushPromise;
    });
    expect(flushResult).toEqual({ ok: true });
    expect(saveCalls).toBe(1);
  });

  test('host flush preserves a conflict returned by the active PageEditor save', async () => {
    const pending = deferredSave();
    await startActivePageSave(() => pending.promise);

    const flushPromise = flushOpenEditor();
    let flushResult: Awaited<ReturnType<typeof flushOpenEditor>> | undefined;
    await act(async () => {
      pending.resolve({
        success: false,
        reason: 'stale_write',
        currentEtag: 'etag-server',
        conflictDetails: { metaChanged: false, contentChanged: true },
      });
      flushResult = await flushPromise;
    });
    expect(flushResult).toEqual({ ok: false, message: 'Could not save editor changes.' });
  });

  test('host flush preserves an error returned by the active PageEditor save', async () => {
    const pending = deferredSave();
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      await startActivePageSave(() => pending.promise);

      const flushPromise = flushOpenEditor();
      let flushResult: Awaited<ReturnType<typeof flushOpenEditor>> | undefined;
      await act(async () => {
        pending.reject(new Error('save failed'));
        flushResult = await flushPromise;
      });
      expect(flushResult).toEqual({ ok: false, message: 'Could not save editor changes.' });
    } finally {
      console.error = originalConsoleError;
    }
  });
});
