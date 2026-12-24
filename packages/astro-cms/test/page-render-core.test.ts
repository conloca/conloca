import { describe, expect, spyOn, test } from 'bun:test';
import {
  defineFragmentComponents,
  EMPTY_FRAGMENT_VOCABULARY,
  evaluateMDXToComponent,
  type FragmentVocabulary,
} from '@conloca/mdx/render';
import type { Config } from '@puckeditor/core';
import { type ComponentType, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isFragmentIsland } from '../src/components/FragmentIsland.js';
import {
  buildDataContext,
  createCollectionContentSource,
  fragmentVocabularyOf,
  getDataCollectionEntries,
  getPageEntries,
  getPagesByPrefix,
  loadDocumentPage,
  loadFragmentVocabulary,
  loadMdxComponents,
  type MdxFragmentComponent,
  normalizePathname,
  type PageContentSource,
  pageHasFragmentIslands,
  pageNotFoundResponse,
  pagePlacesFragment,
  resolvePuckData,
} from '../src/handlers/page-render-core.js';
import { resolveRouteConfig } from '../src/lib/routing-config.js';
import { withHydration } from '../src/lib/withHydration.js';
import type { DataContext, ResolvedRoutingConfig } from '../src/types.js';

// The extracted render core is pinned two ways: the
// before/after `astro build` byte-diff of example/website-with-cms proves the
// production render is unchanged, and these unit tests pin the pure logic.

/** A fake {@link PageContentSource} over an in-memory collection map. */
function sourceOf(byCollection: Record<string, Record<string, unknown>[]>): PageContentSource {
  return {
    listEntries: async (collection) => byCollection[collection] ?? [],
  };
}

const routingConfig = (routes: ResolvedRoutingConfig['routes']): ResolvedRoutingConfig =>
  ({ enabled: true, locale: 'en', siteName: 'default', fallback: '404', routes }) as ResolvedRoutingConfig;

describe('document page render', () => {
  const vocabulary = defineFragmentComponents({
    components: { Notice: () => createElement('aside', null, 'Site notice') },
    elements: { h2: () => createElement('h2', null, 'Site heading') },
  });
  test('renders Markdown through the site element and component vocabulary', async () => {
    const { Component } = await loadDocumentPage('## Title\n\n<Notice />', vocabulary);
    const html = renderToStaticMarkup(createElement(Component));
    expect(html).toContain('<h2>Site heading</h2>');
    expect(html).toContain('<aside>Site notice</aside>');
  });
  test('refuses explicit HTML and names missing components before rendering', async () => {
    await expect(loadDocumentPage('<div>Hi</div>', vocabulary)).rejects.toThrow('<div>');
    await expect(loadDocumentPage('<Unknown />', vocabulary)).rejects.toThrow('<Unknown>');
  });
});

describe('normalizePathname', () => {
  // Site nav links carry trailing slashes ('/faq/') while entry pathnames are
  // canonical ('/faq'); the SSR fallback matches by exact string equality, so
  // both sides must normalize through this one helper.
  test('strips a trailing slash', () => {
    expect(normalizePathname('/faq/')).toBe('/faq');
  });

  test('strips repeated trailing slashes', () => {
    expect(normalizePathname('/a/b///')).toBe('/a/b');
  });

  test('keeps the root pathname as /', () => {
    expect(normalizePathname('/')).toBe('/');
  });

  test('leaves canonical pathnames untouched', () => {
    expect(normalizePathname('/about')).toBe('/about');
  });
});

describe('createCollectionContentSource', () => {
  test('projects Astro entries onto their `.data` records', async () => {
    const source = createCollectionContentSource({
      getCollection: async () => [{ data: { id: 'a', locale: 'en' } }, { data: { id: 'b', locale: 'en' } }],
      isDev: false,
    });
    expect(await source.listEntries('pages')).toEqual([
      { id: 'a', locale: 'en' },
      { id: 'b', locale: 'en' },
    ]);
  });

  test('caches per collection in production (one getCollection call for repeated reads)', async () => {
    let calls = 0;
    const source = createCollectionContentSource({
      getCollection: async () => {
        calls += 1;
        return [{ data: { id: 'a' } }];
      },
      isDev: false,
    });
    await source.listEntries('pages');
    await source.listEntries('pages');
    expect(calls).toBe(1);
  });

  test('re-reads on every call in dev (cache bypassed)', async () => {
    let calls = 0;
    const source = createCollectionContentSource({
      getCollection: async () => {
        calls += 1;
        return [];
      },
      isDev: true,
    });
    await source.listEntries('pages');
    await source.listEntries('pages');
    expect(calls).toBe(2);
  });

  test('treats a missing/empty collection as no entries, not an error', async () => {
    const source = createCollectionContentSource({
      getCollection: async (name) => {
        throw new Error(`The collection "${name}" does not exist or is empty`);
      },
      isDev: false,
    });
    expect(await source.listEntries('ghost')).toEqual([]);
  });
});

describe('getPageEntries', () => {
  test('keeps only published entries of the locale that carry a pathname', async () => {
    const source = sourceOf({
      pages: [
        { id: 'home', locale: 'en', pathname: '/' },
        { id: 'de', locale: 'de', pathname: '/de' },
        { id: 'draft', locale: 'en', pathname: '/draft', publishAt: '2999-01-01' },
        { id: 'nopath', locale: 'en' },
      ],
    });
    const entries = await getPageEntries(source, 'pages', 'en');
    expect(entries.map((entry) => entry.id)).toEqual(['home']);
  });

  test('drops a record without a string id instead of typing it into a PageReference', async () => {
    const source = sourceOf({
      pages: [
        { id: 'home', locale: 'en', pathname: '/' },
        { locale: 'en', pathname: '/no-id' },
        { id: 42, locale: 'en', pathname: '/numeric-id' },
      ],
    });
    const entries = await getPageEntries(source, 'pages', 'en');
    expect(entries.map((entry) => entry.id)).toEqual(['home']);
  });
});

describe('getDataCollectionEntries', () => {
  test('shapes published named entries into id/name/data/meta records', async () => {
    const source = sourceOf({
      testimonials: [
        { id: 't1', locale: 'en', name: 'acme', title: 'Acme', data: { quote: 'Great' } },
        { id: 't2', locale: 'en' /* no name → dropped */ },
      ],
    });
    const entries = await getDataCollectionEntries(source, 'testimonials', 'en');
    expect(entries).toEqual([
      { id: 't1', name: 'acme', data: { quote: 'Great' }, meta: { title: 'Acme', description: undefined } },
    ]);
  });
});

describe('getPagesByPrefix', () => {
  const config = routingConfig({ pages: { pattern: '/[...slug]', collection: 'pages' } as never });

  test('filters by prefix (excluding the prefix root), lists the newest publish date first, never by last edit, and limits', async () => {
    // The Astro page schema hands publishAt over as a Date.
    const scheduledFor = new Date('2024-06-01T00:00:00.000Z');
    const source = sourceOf({
      pages: [
        { id: 'edited', locale: 'en', pathname: '/blog/edited', created: '2024-01-01', modified: '2024-12-01' },
        {
          id: 'scheduled',
          locale: 'en',
          pathname: '/blog/scheduled',
          created: '2024-02-01',
          modified: '2024-02-01',
          publishAt: scheduledFor,
        },
        { id: 'new', locale: 'en', pathname: '/blog/new', created: '2024-05-01', modified: '2024-05-01' },
        { id: 'root', locale: 'en', pathname: '/blog/' },
        { id: 'other', locale: 'en', pathname: '/about' },
      ],
    });
    const pages = await getPagesByPrefix(source, '/blog/', 'en', config, { sort: 'date-desc', limit: 2 });
    expect(pages.map((page) => page.pathname)).toEqual(['/blog/scheduled', '/blog/new']);
    expect(pages[0].timestamps?.published).toEqual(scheduledFor);
  });

  test('peels host meta off the flattened entry without dropping author or tags', async () => {
    const source = sourceOf({
      pages: [
        {
          id: 'a',
          locale: 'en',
          pathname: '/blog/a',
          title: 'A',
          author: 'Jane',
          tags: ['cms'],
          excerpt: 'Hello',
          created: '2026-08-01T00:00:00.000Z',
          modified: '2026-08-02T00:00:00.000Z',
          puckData: { content: [] },
        },
      ],
    });
    const pages = await getPagesByPrefix(source, '/blog/', 'en', config);
    expect(pages).toHaveLength(1);
    expect(pages[0].meta).toMatchObject({ title: 'A', author: 'Jane', tags: ['cms'], excerpt: 'Hello' });
    for (const structural of ['id', 'locale', 'pathname', 'created', 'modified', 'puckData']) {
      expect(pages[0].meta).not.toHaveProperty(structural);
    }
  });

  test('excludes unpublished entries and the listing page without its trailing slash', async () => {
    const source = sourceOf({
      pages: [
        { id: 'a', locale: 'en', pathname: '/blog/a' },
        { id: 'listing', locale: 'en', pathname: '/blog' },
        { id: 'future', locale: 'en', pathname: '/blog/future', publishAt: '2999-01-01T00:00:00.000Z' },
      ],
    });
    const pages = await getPagesByPrefix(source, '/blog/', 'en', config);
    expect(pages.map((page) => page.id)).toEqual(['a']);
  });
});

describe('buildDataContext', () => {
  const config = routingConfig({ pages: resolveRouteConfig({ pattern: '/[...slug]' }) });
  const rendered = { id: 'p', locale: 'en', pathname: '/blog/p', title: 'P', author: 'Ada' };

  test('tells blocks which page they render, with its settings, on a route that binds nothing', async () => {
    const context = await buildDataContext(sourceOf({}), config.routes.pages, config, rendered);

    expect(context.page).toMatchObject({ id: 'p', pathname: '/blog/p', meta: { title: 'P', author: 'Ada' } });
    expect(context).toMatchObject({ collections: {}, locale: 'en', siteName: 'default' });
    expect(context).not.toHaveProperty('pages');
  });

  test('assembles bound collections and pages-by-prefix into a context', async () => {
    const source = sourceOf({
      testimonials: [{ id: 't1', locale: 'en', name: 'acme', data: { quote: 'Hi' } }],
      pages: [{ id: 'p', locale: 'en', pathname: '/blog/p' }],
    });
    const route = {
      pattern: '/[...slug]',
      collection: 'pages',
      dataBindings: { collections: ['testimonials'], pages: { prefix: '/blog/' } },
    } as never;
    const context = await buildDataContext(source, route, config, rendered);
    expect(context.collections.testimonials[0]?.name).toBe('acme');
    expect(context.pages?.map((page) => page.pathname)).toEqual(['/blog/p']);
    expect(context.siteName).toBe('default');
    expect(context.page.id).toBe('p');
  });
});

describe('resolvePuckData', () => {
  test("hands each block's resolver the data context itself", async () => {
    const config: Config = {
      components: {
        Heading: {
          fields: { title: { type: 'text' } },
          render: ({ title }) => createElement('h1', null, title),
          resolveData: (_data, { metadata }) => ({ props: { title: (metadata as DataContext).page.title } }),
        },
      },
    };
    const context: DataContext = {
      collections: {},
      locale: 'en',
      siteName: 'default',
      page: { id: 'p', pathname: '/blog/p', title: 'From settings', collection: 'pages' },
    };

    const resolved = await resolvePuckData(
      { root: { props: {} }, content: [{ type: 'Heading', props: { id: 'heading-1', title: '' } }] },
      config,
      context,
    );

    expect(resolved.content[0]?.props.title).toBe('From settings');
  });
});

const failing = async () => ({
  Component: null,
  error: new Error('Unknown component <Nope>'),
  outline: [],
  componentOutline: [],
  orderedOutline: [],
  componentNames: [],
});
const brokenSource = () =>
  sourceOf({ __conloca_fragments: [{ id: 'vx-br0ken01', locale: 'de', title: 'Broken', mdx: '<Nope />' }] });

describe('loadMdxComponents', () => {
  const okComponent = (() => null) as ComponentType;

  test('evaluates each published fragment via the injected evaluator', async () => {
    const source = sourceOf({
      __conloca_fragments: [{ id: 'welcome', locale: 'en', title: 'Welcome', mdx: '# Hi' }],
    });
    const fragments = await loadMdxComponents(
      source,
      'en',
      async () => ({
        Component: okComponent,
        outline: [],
        componentOutline: [],
        orderedOutline: [],
        componentNames: [],
      }),
      false,
    );
    expect(fragments).toHaveLength(1);
    expect(fragments[0]).toMatchObject({ id: 'welcome', title: 'Welcome', Component: okComponent });
  });

  test('a fragment with no mdx yields a null-render component (never throws)', async () => {
    const source = sourceOf({ __conloca_fragments: [{ id: 'empty', locale: 'en', title: 'Empty' }] });
    const fragments = await loadMdxComponents(source, 'en', (async () => ({ Component: okComponent })) as never, false);
    expect(fragments).toHaveLength(1);
    // The no-mdx fallback is a function component; ComponentType also covers
    // class components, which are not callable — narrow before invoking.
    const fragment = fragments[0];
    expect(fragment).toBeDefined();
    if (!fragment) throw new Error('test fixture invariant: fragment was not returned');
    expect((fragment.Component as () => unknown)()).toBeNull();
  });

  test("hands the evaluator the site's vocabulary", async () => {
    const vocabulary = defineFragmentComponents({ components: { Callout: () => null } });
    const seen: unknown[] = [];
    const source = sourceOf({ __conloca_fragments: [{ id: 'welcome', locale: 'en', title: 'Welcome', mdx: '# Hi' }] });
    await loadMdxComponents(
      source,
      'en',
      async (_mdx: string, v?: FragmentVocabulary) => {
        seen.push(v);
        return { Component: okComponent, outline: [], componentOutline: [], orderedOutline: [], componentNames: [] };
      },
      false,
      vocabulary,
    );
    expect(seen).toEqual([vocabulary]);
  });

  test('logs a failing fragment with its id and locale', async () => {
    const original = console.error;
    const lines: string[] = [];
    console.error = (line: string) => lines.push(line);
    try {
      await loadMdxComponents(brokenSource(), 'de', failing, false);
    } finally {
      console.error = original;
    }
    expect(lines).toEqual(['[Conloca] Fragment vx-br0ken01 (de, "Broken") failed to render: Unknown component <Nope>']);
  });

  test('renders the error card when showErrors is set outside dev (a draft preview)', async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const [shown] = await loadMdxComponents(brokenSource(), 'de', failing, false, EMPTY_FRAGMENT_VOCABULARY, true);
      const [hidden] = await loadMdxComponents(brokenSource(), 'de', failing, false);
      expect(renderToStaticMarkup(createElement(shown?.Component))).toContain('Unknown component');
      expect(renderToStaticMarkup(createElement(hidden?.Component))).toBe('');
    } finally {
      console.error = original;
    }
  });
});

describe('pagePlacesFragment', () => {
  const block = { type: 'Fragment_a', props: { id: 'f' } };

  test('finds a fragment in content, a zone, a slot, a slot inside an array field and a root slot', () => {
    for (const data of [
      { root: {}, content: [block] },
      { root: {}, content: [{ type: 'ContentFragmentSection', props: { id: 's', fragmentId: 'a' } }] },
      { root: {}, content: [], zones: { 'x:y': [block] } },
      { root: {}, content: [{ type: 'Columns', props: { id: 'c', left: [block] } }] },
      { root: {}, content: [{ type: 'Columns', props: { id: 'c', columns: [{ title: 'A', body: [block] }] } }] },
      { root: { props: { footer: [block] } }, content: [] },
    ]) {
      expect(pagePlacesFragment(data)).toBe(true);
    }
  });

  test('finds none on a page without one', () => {
    const props = { id: 't', text: 'Fragment_a', left: [], image: null };
    expect(pagePlacesFragment({ root: {}, content: [{ type: 'Text', props }] })).toBe(false);
  });
});

describe('fragmentVocabularyOf', () => {
  test('a module without fragmentComponents gives the empty vocabulary', () => {
    expect(fragmentVocabularyOf({}, '/site/fragments.ts')).toBe(EMPTY_FRAGMENT_VOCABULARY);
  });

  test('an export that is not a vocabulary throws naming the module', () => {
    expect(() => fragmentVocabularyOf({ fragmentComponents: {} }, '/site/fragments.ts')).toThrow(
      '/site/fragments.ts must export fragmentComponents = defineFragmentComponents(...)',
    );
  });

  test('a structurally valid vocabulary is returned', () => {
    const fragmentComponents = { components: { Callout: () => null }, elements: {} };
    expect(fragmentVocabularyOf({ fragmentComponents }, '/site/fragments.ts')).toBe(fragmentComponents);
  });
});

describe('pageNotFoundResponse', () => {
  test("'passthrough' answers 404 with a null body so Astro reroutes to the site's /404 route", () => {
    const response = pageNotFoundResponse('passthrough');

    expect(response.status).toBe(404);
    expect(response.body).toBeNull();
  });

  test("'404' answers directly with a bare 404 body", async () => {
    const response = pageNotFoundResponse('404');

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Page not found');
  });
});

const brokenRenderModule = () => Promise.reject(new Error('boom'));

describe('loadFragmentVocabulary', () => {
  test('a module with the wrong export is named by its resolved path', async () => {
    const error = await loadFragmentVocabulary(
      () => Promise.resolve({ fragmentComponents: {} }),
      true,
      '/abs/fc.tsx',
      {},
    ).then(
      () => undefined,
      (thrown: Error) => thrown,
    );
    expect(error?.message).toMatch(/^\/abs\/fc\.tsx must export/);
  });

  test('a broken render module throws when failing hard, naming fragmentComponentsPath', async () => {
    const error = await loadFragmentVocabulary(brokenRenderModule, true, undefined, {}).then(
      () => undefined,
      (thrown: Error) => thrown,
    );
    expect(error?.message).toContain('fragmentComponentsPath failed to load: Error: boom');
  });

  test('on demand it renders without fragments, loading and logging once per instance', async () => {
    let loads = 0;
    const load = () => {
      loads++;
      return Promise.reject(new Error('boom'));
    };
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await loadFragmentVocabulary(load, false, undefined, {})).toBeUndefined();
      expect(await loadFragmentVocabulary(load, false, undefined, {})).toBeUndefined();
      expect(loads).toBe(1);
      expect(log).toHaveBeenCalledTimes(1);
      expect(String(log.mock.calls[0])).toContain('fragmentComponentsPath');
    } finally {
      log.mockRestore();
    }
  });
});

// Fresh functions: withHydration mutates the function it wraps.
const Counter = withHydration(() => null, 'load');
const Callout = () => null;
const islandModule = () =>
  Promise.resolve({ fragmentComponents: defineFragmentComponents({ components: { Counter, Callout } }) });
const fragmentWithIslands = (id: string, islands: boolean): MdxFragmentComponent => ({
  id,
  title: id,
  Component: Callout,
  outline: [],
  componentOutline: [],
  orderedOutline: [],
  islands,
});

/** A Puck block of `type`, with a fragment id or a `left` slot. */
interface TestItem {
  type: string;
  props: { id: string; fragmentId?: string; left?: TestItem[] };
}
const item = (type: string, props: Omit<TestItem['props'], 'id'> = {}): TestItem => ({
  type,
  props: { id: type, ...props },
});

/** The message `loadFragmentVocabulary` rejects with when failing hard, or undefined. */
const messageOf = (load: typeof islandModule) =>
  loadFragmentVocabulary(load, true, undefined, {}).then(
    () => undefined,
    (thrown: Error) => thrown.message,
  );

describe('fragment islands', () => {
  test('loadFragmentVocabulary turns a discovered hydrated component into an island', async () => {
    const vocabulary = await loadFragmentVocabulary(islandModule, true, undefined, { Counter: async () => Counter });
    expect(isFragmentIsland(vocabulary?.components.Counter)).toBe(true);
    expect(vocabulary?.components.Callout).toBe(Callout);
  });

  test('loadFragmentVocabulary rejects an unmapped hydrated component and a hydrated element override when failing hard', async () => {
    const H2 = withHydration(() => null, 'load');
    const elementModule = () =>
      Promise.resolve({ fragmentComponents: defineFragmentComponents({ components: {}, elements: { h2: H2 } }) });
    expect(await messageOf(() => islandModule())).toBe(
      'Fragment component <Counter> is wrapped in withHydration(), but the build found no module for it. Import it into the render module by name from the file that calls withHydration().',
    );
    expect(await messageOf(elementModule)).toBe(
      'Element override <h2> is wrapped in withHydration(); only fragment components can hydrate.',
    );
  });

  test('on demand, an unmapped hydrated component renders without hydration and every fragment still renders', async () => {
    const Lone = withHydration(() => createElement('b', null, 'lone'), 'load');
    const H2 = withHydration(() => null, 'load');
    const load = () =>
      Promise.resolve({ fragmentComponents: defineFragmentComponents({ components: { Counter, Lone, Callout } }) });
    const elementLoad = () =>
      Promise.resolve({ fragmentComponents: defineFragmentComponents({ components: {}, elements: { h2: H2 } }) });
    const loaders = { Counter: async () => Counter };
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const vocabulary = await loadFragmentVocabulary(load, false, undefined, loaders);
      await loadFragmentVocabulary(load, false, undefined, loaders);
      if (!vocabulary) throw new Error('on demand the fragments must still render');
      expect(vocabulary.components.Lone).toBe(Lone);
      expect((await loadFragmentVocabulary(elementLoad, false, undefined, loaders))?.elements.h2).toBe(H2);
      expect(isFragmentIsland(vocabulary.components.Counter)).toBe(true);
      const { Component } = await evaluateMDXToComponent('<Lone />\n\n<Counter />', vocabulary);
      if (!Component) throw new Error('the fragment must evaluate');
      const html = renderToStaticMarkup(createElement(Component));
      expect(html).toContain('<b>lone</b>');
      expect(html.match(/<conloca-island /g)).toHaveLength(1);
      expect(html).toContain('data-conloca-component="Counter"');
      expect(log).toHaveBeenCalledTimes(2);
      expect(String(log.mock.calls[0])).toContain(
        '<Lone> is wrapped in withHydration(), but the build found no module',
      );
      // Prerendering, dev and previews still fail on the same module.
      const thrown = await loadFragmentVocabulary(load, true, undefined, loaders).then(
        () => undefined,
        (error: Error) => error.message,
      );
      expect(thrown).toContain('<Lone> is wrapped in withHydration(), but the build found no module for it');
    } finally {
      log.mockRestore();
    }
  });

  test('loadMdxComponents marks the fragments that render an island', async () => {
    const vocabulary = await loadFragmentVocabulary(() => islandModule(), true, undefined, {
      Counter: async () => Counter,
    });
    const source = sourceOf({
      __conloca_fragments: [
        { id: 'a', locale: 'en', title: 'A', mdx: '<Counter />' },
        { id: 'b', locale: 'en', title: 'B', mdx: '<Callout />' },
        { id: 'c', locale: 'en', title: 'C', mdx: '<Nope />' },
      ],
    });
    const names = new Map([
      ['<Counter />', ['Counter']],
      ['<Callout />', ['Callout']],
    ]);
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fragments = await loadMdxComponents(
        source,
        'en',
        async (mdx: string) => {
          const componentNames = names.get(mdx);
          return componentNames
            ? { Component: Callout, outline: [], componentOutline: [], orderedOutline: [], componentNames }
            : await failing();
        },
        false,
        vocabulary,
      );
      expect(fragments.map((f) => [f.id, f.islands])).toEqual([
        ['a', true],
        ['b', false],
        ['c', false],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  test('loadDocumentPage reports whether a document page renders an island', async () => {
    const vocabulary = await loadFragmentVocabulary(() => islandModule(), true, undefined, {
      Counter: async () => Counter,
    });
    expect((await loadDocumentPage('# Title\n\n<Counter />', vocabulary)).islands).toBe(true);
    expect((await loadDocumentPage('# Title\n\n<Callout />', vocabulary)).islands).toBe(false);
  });

  describe('pageHasFragmentIslands', () => {
    const fragments = [fragmentWithIslands('a', true), fragmentWithIslands('b', false)];

    test('sees an island fragment placed anywhere', () => {
      expect(pageHasFragmentIslands({ root: { props: {} }, content: [item('Fragment_a')] }, fragments)).toBe(true);
      expect(
        pageHasFragmentIslands({ root: { props: {} }, content: [], zones: { 'x:y': [item('Fragment_a')] } }, fragments),
      ).toBe(true);
      expect(
        pageHasFragmentIslands(
          { root: { props: {} }, content: [item('Columns', { left: [item('Fragment_a')] })] },
          fragments,
        ),
      ).toBe(true);
      expect(
        pageHasFragmentIslands(
          { root: { props: {} }, content: [item('ContentFragmentSection', { fragmentId: 'a' })] },
          fragments,
        ),
      ).toBe(true);
    });

    test('ignores static fragments and island fragments the page does not place', () => {
      expect(pageHasFragmentIslands({ root: { props: {} }, content: [item('Fragment_b')] }, fragments)).toBe(false);
      expect(pageHasFragmentIslands({ root: { props: {} }, content: [item('Hero')] }, fragments)).toBe(false);
      expect(pageHasFragmentIslands({ root: { props: {} }, content: [] }, fragments)).toBe(false);
    });

    test('tolerates partial page data: no content, null props', () => {
      // Stored page JSON is not guaranteed to match Puck's types; JSON.parse models that input.
      expect(pageHasFragmentIslands(JSON.parse('{"root":{}}'), fragments)).toBe(false);
      const partial = '{"root":{},"content":[{"type":"Hero","props":null}],"zones":{"x:y":[{"type":"Fragment_a"}]}}';
      expect(pageHasFragmentIslands(JSON.parse(partial), fragments)).toBe(true);
    });
  });
});
