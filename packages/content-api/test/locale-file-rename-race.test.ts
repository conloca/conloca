import { afterEach, describe, expect, test } from 'bun:test';
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createContentWatchHandlers } from '../src/content-watcher.js';
import { FileSystemContentAPI, type FileSystemContentAPIOptions } from '../src/filesystem-content-api.js';
import { createContentAPIRouter } from '../src/middleware.js';
import type { ContentData, CreateContentInput, SitesConfig } from '../src/types.js';
import { getCreatedId, isCreateResult, must } from './test-helpers.js';
import { testTempDir } from './test-temp-dir.js';

/**
 * A language's file renamed outside the editor while the entry's other languages are still being written.
 *
 * The create used to index every language once all were written, under the address it had written them to, so it put
 * back the address of a file that had moved meanwhile: the language could not be read, and the old file's removal then
 * dropped it from the index.
 */
const sitesConfig: SitesConfig = {
  sites: { home: { locales: ['en', 'de', 'fr'], defaultLocale: 'en' } },
  globalLocales: ['en', 'de', 'fr'],
};

const KINDS = {
  fragment: {
    folder: 'fragments/blocks',
    ext: 'mdx',
    entry: { kind: 'fragment', type: 'mdx', collection: 'blocks', name: 'hero' },
    content: (text: string): ContentData => ({ mdx: text }),
  },
  data: {
    folder: 'data/blocks',
    ext: 'json',
    entry: { kind: 'data', type: 'json', collection: 'blocks', name: 'hero' },
    content: (text: string): ContentData => ({ data: { text } }),
  },
  page: {
    folder: 'home/pages',
    ext: 'vxjson',
    entry: { kind: 'page', type: 'puck', site: 'home', collection: 'pages' },
    content: (text: string): ContentData => ({ puckData: { root: { props: { title: text } }, content: [] } }),
  },
} as const;
type Kind = keyof typeof KINDS;
const kinds: Kind[] = ['fragment', 'data', 'page'];

type Event = 'onAdd' | 'onUnlink';

/** A language as each kind of read serves it: the name it is under and its text. */
interface LanguageSeen {
  at?: string;
  text?: string;
  whole?: string;
  raw?: string;
  cached?: string;
}

const roots: string[] = [];

afterEach(async () => {
  FileSystemContentAPI.clearCaches();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(kind: Kind, hooks: Partial<FileSystemContentAPIOptions> = {}) {
  FileSystemContentAPI.clearCaches();
  const root = testTempDir('locale-file-rename-race');
  roots.push(root);
  const contentRoot = join(root, 'content');
  await mkdir(contentRoot, { recursive: true });
  await writeFile(join(contentRoot, 'sites.json'), JSON.stringify(sitesConfig));
  const { folder, ext, entry, content } = KINDS[kind];
  const open = (more = {}) => FileSystemContentAPI.create({ contentRoot, lockDir: join(root, 'locks'), ...more });
  const api = await open(hooks);
  const file = (name: string, locale = 'en') => join(contentRoot, folder, `${name}.${locale}.${ext}`);
  const localeInput = (locale: string) => ({
    meta: { title: `Title ${locale}` },
    content: content(`Hello ${locale}`),
    ...(kind === 'page' && { pathname: '/hero' }),
  });
  const watcher = createContentWatchHandlers(api, { contentRoot }, { send: () => {} });
  return {
    api,
    file,
    localeInput,
    watcher,
    /** Creates the entry through the route the editor calls; answers its id. */
    create: async (...locales: string[]): Promise<string> => {
      const input = {
        ...entry,
        locales: Object.fromEntries(locales.map((locale) => [locale, localeInput(locale)])),
      } satisfies CreateContentInput;
      const response = await createContentAPIRouter(api).fetch(
        new Request('http://localhost/content', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }),
      );
      const body = await response.json();
      if (!isCreateResult(body)) throw new Error('Not an answer to a create');
      return getCreatedId(body);
    },
    /** Moves a language's file as git or another editor does, its text changed but not its id. */
    moveFile: async (from: string, to: string, text = 'Changed en') => {
      await mkdir(dirname(to), { recursive: true });
      await rename(from, to);
      await writeFile(to, (await readFile(to, 'utf8')).replace('Hello en', text));
    },
    /** The watcher reporting the file's new path and its old one, in the order of `events`. */
    report: async (events: Event[], from: string, to: string) => {
      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- one report after another: their order is what the tests vary.
        await watcher[event](event === 'onAdd' ? to : from);
      }
    },
    restart: () => {
      FileSystemContentAPI.clearCaches();
      return open();
    },
    /** The entry as its readers see it, per language and by name. */
    seen: async (reader: FileSystemContentAPI, id: string, ...locales: string[]) => {
      const found = (name: string, locale?: string) => {
        if (kind === 'page') return reader.getSite('home')?.getByPathname(`/${name}`, locale)?.id ?? null;
        const entries = kind === 'fragment' ? reader.fragments : reader.data;
        return entries.getByName('blocks', name, locale)?.id ?? null;
      };
      const whole = await reader.getContent(id);
      const languages = await Promise.all(
        locales.map(async (locale): Promise<[string, LanguageSeen | undefined]> => {
          const localized = (await reader.getLocalized(id, locale))?.localized;
          if (!localized) return [locale, undefined];
          const raw = await reader.getContentAsBuffer(id, locale).catch(() => null);
          return [
            locale,
            {
              at: localized.name ?? localized.pathname?.slice(1),
              text: textIn(localized.content),
              whole: textIn(whole?.locales[locale]?.content),
              raw: textIn(raw && new TextDecoder().decode(raw.buffer)),
              cached: textIn(await reader.readFromCache(id, locale)),
            },
          ];
        }),
      );
      return {
        languages: Object.fromEntries(languages),
        hero: found('hero'),
        renamed: found('renamed', 'en'),
        listed: [...reader.listAllContent()].map((manifest) => manifest.id),
        problems: reader.getIndexProblems().map((problem) => problem.reason),
      };
    },
  };
}

function textIn(value: ContentData | string | null | undefined): string | undefined {
  return /(?:Hello|Changed|Copied) [a-z]{2}/.exec(JSON.stringify(value) ?? '')?.[0];
}

const at = (name: string, text: string): LanguageSeen => ({ at: name, text, whole: text, raw: text, cached: text });

/** Runs `then` before the write numbered `write`. */
function beforeWrite(write: number, then: () => Promise<void>): Partial<FileSystemContentAPIOptions> {
  let writes = 0;
  return {
    testBeforeWrite: async () => {
      if (++writes === write) await then();
    },
  };
}

const ORDERS: [during: Event[], after: Event[]][] = [
  [['onAdd', 'onUnlink'], []],
  [['onUnlink', 'onAdd'], []],
  [['onAdd'], ['onUnlink']],
  [['onUnlink'], ['onAdd']],
  [[], ['onAdd', 'onUnlink']],
  [[], ['onUnlink', 'onAdd']],
];

describe.each(kinds)('a %s language renamed before the next one is written', (kind) => {
  for (const text of ['Changed en', 'Hello en']) {
    for (const [during, after] of ORDERS) {
      const order = `${during.join(' and ') || 'nothing'} reported during the create, ${after.join(' and ') || 'nothing'} after`;
      test(`stays readable where it is now: ${text === 'Hello en' ? 'same' : 'changed'} text, ${order}`, async () => {
        const p = await project(
          kind,
          beforeWrite(2, async () => {
            await p.moveFile(p.file('hero'), p.file('renamed'), text);
            await p.report(during, p.file('hero'), p.file('renamed'));
          }),
        );

        const id = await p.create('en', 'de');
        await p.report(after, p.file('hero'), p.file('renamed'));

        const expected = {
          languages: { en: at('renamed', text), de: at('hero', 'Hello de') },
          hero: id,
          renamed: id,
          listed: [id],
          problems: [],
        };
        expect(await p.seen(p.api, id, 'en', 'de')).toEqual(expected);
        expect(await p.seen(await p.restart(), id, 'en', 'de')).toEqual(expected);
        expect(new Set(await readdir(dirname(p.file('hero'))))).toEqual(
          new Set([basename(p.file('hero', 'de')), basename(p.file('renamed'))]),
        );
      });
    }
  }

  test('is not listed once its file is gone', async () => {
    const p = await project(
      kind,
      beforeWrite(2, async () => {
        await rm(p.file('hero'));
        await p.watcher.onUnlink(p.file('hero'));
      }),
    );

    const id = await p.create('en', 'de');

    expect(await p.api.getLocalized(id, 'en')).toBeNull();
    expect(Object.values(must([...p.api.listAllContent()][0]).locales).map((lv) => lv?.locale)).toEqual(['de']);
  });
});

describe.each(kinds)('a %s language renamed before its own write has finished', (kind) => {
  test.each(['create', 'add a language'] as const)('stays readable where it is now: %s', async (how) => {
    const moved = how === 'create' ? 'en' : 'de';
    const p = await project(kind, {
      testLink: async (from, to) => {
        await link(from, to);
        if (to !== p.file('hero', moved)) return;
        await rename(to, p.file('renamed', moved));
        const text = await readFile(p.file('renamed', moved), 'utf8');
        await writeFile(p.file('renamed', moved), text.replace('Hello', 'Changed'));
        await p.watcher.onAdd(p.file('renamed', moved));
      },
    });

    const id = await p.create('en');
    if (moved === 'de') {
      expect(await p.api.addLocale({ id, locale: 'de', ...p.localeInput('de') })).toMatchObject({ success: true });
    }
    await p.watcher.onUnlink(p.file('hero', moved));

    expect(await p.seen(p.api, id, moved)).toMatchObject({ languages: { [moved]: at('renamed', `Changed ${moved}`) } });
  });
});

describe.each(kinds)('a %s language whose file is moved to two new names at once', (kind) => {
  const orders = [
    ['renamed', 'copy'],
    ['copy', 'renamed'],
  ];
  for (const [first, second] of orders) {
    for (const unlink of ['before', 'after'] as const) {
      test(`goes to one of them, ${first} reported first and the old file's removal ${unlink}`, async () => {
        const p = await project(kind);
        const id = await p.create('en');
        const original = await readFile(p.file('hero'), 'utf8');
        await writeFile(p.file('copy'), original.replace('Hello en', 'Copied en'));
        await p.moveFile(p.file('hero'), p.file('renamed'));
        const files = {
          renamed: await readFile(p.file('renamed'), 'utf8'),
          copy: await readFile(p.file('copy'), 'utf8'),
        };

        if (unlink === 'before') await p.watcher.onUnlink(p.file('hero'));
        const results = await Promise.all([p.api.reindex([p.file(first)]), p.api.reindex([p.file(second)])]);
        if (unlink === 'after') await p.watcher.onUnlink(p.file('hero'));

        const acknowledged = results.flatMap((result) => result.updated);
        expect(acknowledged).toHaveLength(1);
        const winner = must(acknowledged[0].localized.name ?? acknowledged[0].localized.pathname?.slice(1));
        const seen = await p.seen(p.api, id, 'en');
        expect(seen).toEqual({
          languages: { en: at(winner, winner === 'copy' ? 'Copied en' : 'Changed en') },
          hero: null,
          renamed: winner === 'renamed' ? id : null,
          listed: [id],
          problems: ['duplicate-id'],
        });
        const restarted = await p.seen(await p.restart(), id, 'en');
        expect(restarted).toMatchObject({ hero: null, listed: [id], problems: ['duplicate-id'] });
        expect(await readFile(p.file('renamed'), 'utf8')).toBe(files.renamed);
        expect(await readFile(p.file('copy'), 'utf8')).toBe(files.copy);
      });
    }
  }
});

test.each(kinds)('two languages added to a %s while its first is renamed all stay readable', async (kind) => {
  const p = await project(
    kind,
    beforeWrite(2, async () => {
      await p.moveFile(p.file('hero'), p.file('renamed'));
      await p.watcher.onAdd(p.file('renamed'));
      await p.watcher.onUnlink(p.file('hero'));
    }),
  );
  const id = await p.create('en');

  const added = await Promise.all(
    ['de', 'fr'].map((locale) => p.api.addLocale({ id, locale, ...p.localeInput(locale) })),
  );

  expect(added).toMatchObject([{ success: true }, { success: true }]);
  const expected = {
    languages: { en: at('renamed', 'Changed en'), de: at('hero', 'Hello de'), fr: at('hero', 'Hello fr') },
    listed: [id],
    problems: [],
  };
  expect(await p.seen(p.api, id, 'en', 'de', 'fr')).toMatchObject(expected);
  expect(await p.seen(await p.restart(), id, 'en', 'de', 'fr')).toMatchObject(expected);
});

describe.each(['fragment', 'data'] as const)(
  'a %s language moved to another collection before the next one',
  (kind) => {
    for (const text of ['Changed en', 'Hello en']) {
      test.each(ORDERS)(`stays readable, ${text}: %j reported during the create, %j after`, async (during, after) => {
        const p = await project(
          kind,
          beforeWrite(2, async () => {
            await p.moveFile(p.file('hero'), moved, text);
            await p.report(during, p.file('hero'), moved);
          }),
        );
        const moved = p.file('hero').replace('/blocks/', '/other/');

        const id = await p.create('en', 'de');
        await p.report(after, p.file('hero'), moved);

        const expected = { languages: { en: at('hero', text) }, listed: [id], problems: [] };
        expect(await p.seen(p.api, id, 'en')).toMatchObject(expected);
        expect(await p.seen(await p.restart(), id, 'en')).toMatchObject(expected);
      });
    }
  },
);

test('a page whose file is renamed is still found by its old address', async () => {
  const p = await project('page');
  const id = await p.create('en');

  await p.moveFile(p.file('hero'), p.file('renamed'));
  await p.watcher.onAdd(p.file('renamed'));
  await p.watcher.onUnlink(p.file('hero'));

  expect(await p.seen(p.api, id, 'en')).toMatchObject({
    languages: { en: at('renamed', 'Changed en') },
    hero: null,
    renamed: id,
  });
  expect(p.api.getSite('home')?.getByPreviousPathname('/hero', 'en')?.id).toBe(id);
});
