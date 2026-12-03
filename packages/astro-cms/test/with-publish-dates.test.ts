import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Loader, LoaderContext } from 'astro/loaders';
// with-publish-dates reads the default content root from collections.ts, which imports astro:content.
import './astro-content-stub.js';

const { withPublishDates } = await import('../src/with-publish-dates.js');

type Store = LoaderContext['store'];
type StoredEntry = Parameters<Store['set']>[0];

const DATED = "created: '2024-01-01T00:00:00.000Z'\nmodified: '2024-01-01T00:00:00.000Z'";

/** The entry a docs loader stores for a file in the site's mdxPages folder. */
const entry = (name: string, ext = 'mdx'): StoredEntry => ({
  id: name,
  data: {},
  filePath: `src/content/docs/${name}.${ext}`,
  digest: name,
});

/** A loader named like the one it stands in for, that hands its store to `load`. */
const inner = (load: (store: Store) => void): Loader => ({
  name: 'fake-docs',
  load: async (context) => load(context.store),
});

describe('withPublishDates', () => {
  let root: string;
  let map: Map<string, StoredEntry>;
  let store: Store;

  /** An MDX page in the site's mdxPages folder, with extra front matter lines; `de/page` translates `page`. */
  function writePage(name: string, extra = '', ext = 'mdx'): void {
    writeFileSync(
      join(root, 'src/content/docs', `${name}.${ext}`),
      `---\ntitle: ${name}\nid: vx-${basename(name)}\n${DATED}\n${extra}---\n\n# ${name}\n`,
    );
  }

  function writeSites(locales: string[]): void {
    writeFileSync(
      join(root, 'content/sites.json'),
      JSON.stringify({
        sites: { default: { locales, defaultLocale: 'en', mdxPages: join(root, 'src/content/docs') } },
        globalLocales: locales,
      }),
    );
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'conloca-publish-dates-'));
    mkdirSync(join(root, 'content'), { recursive: true });
    mkdirSync(join(root, 'src/content/docs'), { recursive: true });
    writeSites(['en']);
    writePage('live');
    writePage('soon', "publishAt: '2999-01-01T00:00:00.000Z'\n");
    writePage('gone', "unpublishAt: '2000-01-01T00:00:00.000Z'\n");

    map = new Map();
    store = {
      // Nothing here reads an entry back by id, and a typed get would need a cast.
      get: () => undefined,
      has: (id: string) => map.has(id),
      keys: () => [...map.keys()],
      values: () => [...map.values()],
      entries: () => [...map.entries()],
      set: (stored: StoredEntry) => {
        map.set(stored.id, stored);
        return true;
      },
      delete: (id: string) => {
        map.delete(id);
      },
      clear: () => map.clear(),
      addModuleImport: () => undefined,
    };
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const wrap = (loader: Loader) => withPublishDates(loader, { contentRoot: join(root, 'content') });

  const run = (loader: Loader) => {
    // SAFETY: withPublishDates reads only config.root and store, and the fake inner loaders read only store.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
    const context = { collection: 'docs', store, config: { root: pathToFileURL(`${root}/`) } } as LoaderContext;
    return wrap(loader).load(context);
  };

  it('leaves the MDX pages its publish dates hide out of the collection', async () => {
    await run(
      inner((s) => {
        for (const name of ['live', 'soon', 'gone']) s.set(entry(name));
      }),
    );

    expect([...map.keys()]).toEqual(['live']);
  });

  it('drops a hidden page the inner loader kept from the last build without setting it again', async () => {
    map.set('gone', entry('gone'));

    await run(inner((s) => s.set(entry('live'))));

    expect([...map.keys()]).toEqual(['live']);
  });

  it('keeps a hidden page out when the inner loader sets it after loading, as its file watcher does', async () => {
    let late: Store | undefined;
    await run(
      inner((s) => {
        late = s;
      }),
    );

    expect(late?.set(entry('soon'))).toBe(false);
    expect(map.has('soon')).toBe(false);
  });

  it("leaves out a translation its own dates hide, and keeps the default language's page", async () => {
    writeSites(['en', 'de']);
    mkdirSync(join(root, 'src/content/docs/de'));
    writePage('page');
    writePage('de/page', "publishAt: '2999-01-01T00:00:00.000Z'\n");

    await run(
      inner((s) => {
        for (const name of ['page', 'de/page']) s.set(entry(name));
      }),
    );

    expect([...map.keys()]).toEqual(['page']);
  });

  it("keeps entries that are not MDX pages, and the inner loader's name", async () => {
    // A plain .md file is not a page the CMS manages, so its front matter dates are not read.
    writePage('notes', "publishAt: '2999-01-01T00:00:00.000Z'\n", 'md');
    const loader = inner((s) => {
      s.set(entry('notes', 'md'));
      s.set({ id: 'inline', data: {} });
    });

    await run(loader);

    expect([...map.keys()]).toEqual(['notes', 'inline']);
    expect(wrap(loader).name).toBe('fake-docs');
  });
});
