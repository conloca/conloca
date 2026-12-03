import { describe, expect, test } from 'bun:test';
import type { Config, Data, DefaultComponentProps, PuckComponent } from '@puckeditor/core';
import { forwardRef, memo, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPageRendererWithFragments } from '../src/components/RenderWithFragments.js';
import { withHydration } from '../src/lib/withHydration.js';
import type { DataContext } from '../src/types.js';

const context: DataContext = {
  collections: {},
  locale: 'en',
  siteName: 'default',
  page: {
    id: 'vx-post',
    pathname: '/blog/post',
    title: 'Title from page settings',
    collection: 'pages',
    meta: { title: 'Title from page settings' },
  },
};

/** A block that shows the page's own title, read from the context at render time. */
const PageTitle: Config['components'][string] = {
  fields: {},
  render: ({ puck }) => <h1>{(puck.metadata as DataContext).page.title}</h1>,
};

/** A block the page hydrates in the browser, which sends the page down the hydrating renderer. */
const Counter: Config['components'][string] = {
  fields: {},
  render: withHydration(() => <button type="button">0</button>, 'load'),
};

function renderPage(config: Config, data: Data): string {
  const PageRenderer = createPageRendererWithFragments(config, data, [], context);
  return renderToStaticMarkup(<PageRenderer />);
}

describe("the published render hands every block's render the page's data context", () => {
  test('a block reads the page it renders from `puck.metadata`', () => {
    const html = renderPage(
      { components: { PageTitle } },
      { root: { props: {} }, content: [{ type: 'PageTitle', props: { id: 'title-1' } }] },
    );

    expect(html).toContain('<h1>Title from page settings</h1>');
  });

  test('so does a block on a page that hydrates another', () => {
    const html = renderPage(
      { components: { PageTitle, Counter } },
      {
        root: { props: {} },
        content: [
          { type: 'PageTitle', props: { id: 'title-1' } },
          { type: 'Counter', props: { id: 'counter-1' } },
        ],
      },
    );

    expect(html).toContain('data-hydrate="Counter"');
    expect(html).toContain('<h1>Title from page settings</h1>');
  });
});

/** The publish date's year in a render's `puck.metadata`, the way a blog header reads it: only a real Date has one. */
function publishedYear(metadata: unknown): string {
  if (typeof metadata !== 'object' || metadata === null || !('page' in metadata)) return 'no context';
  const { page } = metadata;
  if (typeof page !== 'object' || page === null || !('timestamps' in page)) return 'no page';
  const { timestamps } = page;
  if (typeof timestamps !== 'object' || timestamps === null || !('published' in timestamps)) return 'no date';
  return timestamps.published instanceof Date ? String(timestamps.published.getUTCFullYear()) : 'not a Date';
}

/** Shows the publish year from `puck.metadata`, as a block a site wraps in memo(...) or forwardRef(...) would. */
function ShowYear({ puck }: { puck: { metadata: unknown } }) {
  return <time>{publishedYear(puck.metadata)}</time>;
}
/** What React renders as a component: a function, or a memo(...)/forwardRef(...) object Puck's type does not name. */
function isRenderable(render: unknown): render is PuckComponent<DefaultComponentProps> {
  return typeof render === 'function' || (typeof render === 'object' && render !== null && '$$typeof' in render);
}

function renderableOrThrow(render: unknown): PuckComponent<DefaultComponentProps> {
  if (!isRenderable(render)) throw new TypeError('not a component React can render');
  return render;
}

const memoized = renderableOrThrow(memo(ShowYear));
const forwarded = renderableOrThrow(forwardRef(ShowYear));

describe("the context's dates reach a block as dates, wherever the block sits", () => {
  const published = new Date('2026-12-03T12:58:00.000Z');
  const dated: DataContext = { ...context, page: { ...context.page, timestamps: { published } } };

  const PostDate: Config['components'][string] = {
    fields: {},
    render: ({ puck }) => <time>{publishedYear(puck.metadata)}</time>,
  };
  const Template: Config['components'][string] = {
    fields: { content: { type: 'slot' } },
    render: ({ content: Content }) => <Content />,
  };
  const config: Config = { components: { PostDate, Template } };

  function renderDated(data: Data, pageConfig = config): string {
    const PageRenderer = createPageRendererWithFragments(pageConfig, data, [], dated);
    return renderToStaticMarkup(<PageRenderer />);
  }

  test('a block placed straight on the page', () => {
    const html = renderDated({ root: { props: {} }, content: [{ type: 'PostDate', props: { id: 'date-1' } }] });

    expect(html).toContain('<time>2026</time>');
  });

  test("a block inside another block's slot", () => {
    const html = renderDated({
      root: { props: {} },
      content: [
        { type: 'Template', props: { id: 'template-1', content: [{ type: 'PostDate', props: { id: 'date-1' } }] } },
      ],
    });

    expect(html).toContain('<time>2026</time>');
  });

  test("the page's root", () => {
    const root: Config['root'] = {
      render: ({ puck, children }: { puck: { metadata: unknown }; children?: ReactNode }) => (
        <main data-year={publishedYear(puck.metadata)}>{children}</main>
      ),
    };
    const html = renderDated({ root: { props: {} }, content: [] }, { ...config, root });

    expect(html).toContain('data-year="2026"');
  });

  test('a block on a page that hydrates another', () => {
    const html = renderDated(
      {
        root: { props: {} },
        content: [
          { type: 'PostDate', props: { id: 'date-1' } },
          { type: 'Counter', props: { id: 'counter-1' } },
        ],
      },
      { components: { ...config.components, Counter } },
    );

    expect(html).toContain('data-hydrate="Counter"');
    expect(html).toContain('<time>2026</time>');
  });

  test('a block whose render is memo(...) or forwardRef(...)', () => {
    const html = renderDated(
      {
        root: { props: {} },
        content: [
          { type: 'Memoized', props: { id: 'memo-1' } },
          { type: 'Forwarded', props: { id: 'forward-1' } },
        ],
      },
      { components: { Memoized: { fields: {}, render: memoized }, Forwarded: { fields: {}, render: forwarded } } },
    );

    expect(html).toBe('<time>2026</time><time>2026</time>');
  });
});
