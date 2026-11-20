import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContentAPI } from '../src/content-api.interface.js';
import { contentEtag, localeEtags } from '../src/content-etag.js';
import { ContentIndex } from '../src/content-index.js';
import { FileSystemContentAPI } from '../src/filesystem-content-api.js';
import { InMemoryContentAPI } from '../src/in-memory-content-api.js';
import type { ContentEntry, SitesConfig } from '../src/types.js';
import { withFileLock } from '../src/utils/file-lock.js';
import { VXJSON } from '../src/vxjson.js';
import { getCreatedId, must } from './test-helpers.js';

const SITES: SitesConfig = {
  sites: { example: { locales: ['en', 'de'], defaultLocale: 'en' } },
  globalLocales: ['en', 'de'],
};
const CONTENT = { puckData: { root: { props: {} }, content: [], zones: {} } };
const noop = () => {};

for (const backend of ['memory', 'filesystem'] as const) {
  describe(`${backend} whole-content deletion`, () => {
    let api: ContentAPI;
    let root: string;
    let addLocale: (entry: ContentEntry) => Promise<void>;

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'conloca-whole-delete-'));
      if (backend === 'memory') {
        const memory = new InMemoryContentAPI(SITES);
        api = memory;
        addLocale = async (entry) => {
          memory.setContent({
            ...entry,
            locales: {
              ...entry.locales,
              de: { ...entry.locales.en, locale: 'de', etag: 'de.new', pathname: '/later' },
            },
          });
        };
      } else {
        await mkdir(root, { recursive: true });
        await writeFile(join(root, 'sites.json'), JSON.stringify(SITES));
        const filesystem = await FileSystemContentAPI.create({ contentRoot: root, lockDir: join(root, '.locks') });
        api = filesystem;
        addLocale = async (entry) => {
          const en = entry.locales.en;
          await writeFile(
            join(root, 'example', 'pages', 'later.de.vxjson'),
            VXJSON.serialize({
              id: entry.id,
              type: 'puck',
              created: en.created,
              modified: en.modified,
              meta: { title: 'Later translation' },
              content: CONTENT,
            }),
          );
          await filesystem.reindex();
        };
      }
    });

    afterEach(async () => {
      await rm(root, { recursive: true, force: true });
    });

    async function page(twoLocales = true): Promise<ContentEntry> {
      const created = await api.createContent({
        kind: 'page',
        site: 'example',
        collection: 'pages',
        type: 'puck',
        locales: {
          en: { pathname: '/before', meta: { title: 'Before' }, content: CONTENT },
          ...(twoLocales ? { de: { pathname: '/vorher', meta: { title: 'Vorher' }, content: CONTENT } } : {}),
        },
      });
      return must(await api.getContent(getCreatedId(created)));
    }

    it('deletes every locale when the complete snapshot is still current', async () => {
      const entry = await page();
      expect(await api.deleteContent(entry.id, contentEtag(localeEtags(entry)))).toEqual({ success: true });
      expect(await api.getContent(entry.id)).toBeNull();
    });

    it('keeps every locale when a non-first locale changed', async () => {
      const entry = await page();
      const snapshot = contentEtag(localeEtags(entry));
      expect(
        (
          await api.updateLocalized({
            id: entry.id,
            locale: 'de',
            etag: entry.locales.de.etag,
            data: { meta: { title: 'Changed translation' } },
          })
        ).success,
      ).toBe(true);
      expect(await api.deleteContent(entry.id, snapshot)).toMatchObject({ success: false, reason: 'stale_write' });
      expect(await api.getLocalized(entry.id, 'en')).not.toBeNull();
      expect(must(await api.getLocalized(entry.id, 'de')).localized.meta.title).toBe('Changed translation');
    });

    it('keeps both locales when a translation was added after the last-locale snapshot', async () => {
      const entry = await page(false);
      const snapshot = contentEtag(localeEtags(entry));
      await addLocale(entry);
      expect(await api.deleteContent(entry.id, snapshot)).toMatchObject({ success: false, reason: 'stale_write' });
      expect(await api.getLocalized(entry.id, 'en')).not.toBeNull();
      expect(await api.getLocalized(entry.id, 'de')).not.toBeNull();
      if (backend === 'filesystem') {
        expect(await readFile(join(root, 'example', 'pages', 'before.en.vxjson'), 'utf8')).toContain(entry.id);
        expect(await readFile(join(root, 'example', 'pages', 'later.de.vxjson'), 'utf8')).toContain(entry.id);
      }
    });

    it('refuses the old complete snapshot after one locale was removed', async () => {
      const entry = await page();
      const snapshot = contentEtag(localeEtags(entry));
      expect((await api.deleteLocalized({ id: entry.id, locale: 'de', etag: entry.locales.de.etag })).success).toBe(
        true,
      );
      expect(await api.deleteContent(entry.id, snapshot)).toMatchObject({ success: false, reason: 'stale_write' });
      expect(await api.getLocalized(entry.id, 'en')).not.toBeNull();
    });

    if (backend === 'filesystem') {
      async function importedLargeTranslation() {
        const contentRoot = join(root, 'imported');
        const pages = join(contentRoot, 'example', 'pages');
        await mkdir(pages, { recursive: true });
        await writeFile(join(contentRoot, 'sites.json'), JSON.stringify(SITES));
        const header = {
          id: 'large-imported-page',
          type: 'puck' as const,
          created: '2026-11-18T00:00:00.000Z',
          modified: '2026-11-18T00:00:00.000Z',
        };
        await writeFile(
          join(pages, 'before.en.vxjson'),
          VXJSON.serialize({ ...header, meta: { title: 'Original' }, content: CONTENT }),
        );
        const path = join(pages, 'vorher.de.vxjson');
        const text = VXJSON.serialize({
          ...header,
          meta: { title: 'Large translation' },
          content: {
            puckData: {
              root: { props: {} },
              content: [{ type: 'Text', props: { id: 'long-text', text: 'Long translation '.repeat(400) } }],
              zones: {},
            },
          },
        });
        expect(Buffer.byteLength(text)).toBeGreaterThan(4096);
        await writeFile(path, text);
        // Import original files into a new API, as an existing site repository is opened. A full reindex of an
        // already-open API intentionally skips known paths and would instead test a stale external-write index.
        const imported = await FileSystemContentAPI.create({ contentRoot, lockDir: join(contentRoot, '.locks') });
        return { api: imported, entry: must(await imported.getContent(header.id)), path, text };
      }

      it('deletes a large imported translation after a fresh complete read', async () => {
        const { api: imported, entry, path } = await importedLargeTranslation();
        expect(await imported.deleteContent(entry.id, contentEtag(localeEtags(entry)))).toEqual({ success: true });
        expect(await imported.getContent(entry.id)).toBeNull();
        await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
      });

      it('keeps a large imported translation when the caller sends the listing snapshot with its deferred validator', async () => {
        const { api: imported, entry, path, text } = await importedLargeTranslation();
        const listed = must(
          Array.from(must(imported.getSite('example')).listContent()).find((manifest) => manifest.id === entry.id),
        );
        const listedEtags = localeEtags(listed);
        expect(listedEtags.de).toBe('');
        expect(await imported.deleteContent(entry.id, contentEtag(listedEtags))).toMatchObject({
          success: false,
          reason: 'stale_write',
        });
        expect(await readFile(path, 'utf8')).toBe(text);
      });

      it.each(['legacy locale', 'incomplete aggregate'] as const)(
        'keeps an unread large translation when the caller provides a %s validator',
        async (kind) => {
          const { api: imported, entry, path, text } = await importedLargeTranslation();
          const etag = kind === 'legacy locale' ? entry.locales.en.etag : contentEtag({ en: entry.locales.en.etag });
          expect(await imported.deleteContent(entry.id, etag)).toMatchObject({ success: false, reason: 'stale_write' });
          expect(await readFile(path, 'utf8')).toBe(text);
          expect(await imported.getLocalized(entry.id, 'en')).not.toBeNull();
        },
      );

      it('keeps a large translation changed on disk after the complete read', async () => {
        const { api: imported, entry, path, text } = await importedLargeTranslation();
        const changed = text.replace('Long translation', 'New translation');
        expect(changed).not.toBe(text);
        await writeFile(path, changed);
        expect(await imported.deleteContent(entry.id, contentEtag(localeEtags(entry)))).toMatchObject({
          success: false,
          reason: 'stale_write',
        });
        expect(await readFile(path, 'utf8')).toBe(changed);
        expect(await imported.getLocalized(entry.id, 'en')).not.toBeNull();
      });

      it('keeps a page whose large translation cannot be parsed when the caller sends no validator', async () => {
        const { api: imported, entry, path, text } = await importedLargeTranslation();
        // Broken after its indexed head: a read can no longer parse it, so its deferred '' validator stays.
        const broken = `${text.slice(0, -1)}<<<<<<< conflict`;
        await writeFile(path, broken);
        // A DELETE without If-Match reaches the API as an empty validator.
        expect(await imported.deleteContent(entry.id, '')).toMatchObject({ success: false, reason: 'stale_write' });
        expect(await readFile(path, 'utf8')).toBe(broken);
        expect(await imported.getLocalized(entry.id, 'en')).not.toBeNull();
      });

      it('refuses a locale added while deletion waits for the original file lock, without deleting either file', async () => {
        const entry = await page(false);
        const snapshot = contentEtag(localeEtags(entry));
        let release = noop;
        let acquired = noop;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        const ready = new Promise<void>((resolve) => {
          acquired = resolve;
        });
        const held = withFileLock(
          join(root, 'example', 'pages', 'before.en.vxjson'),
          async () => {
            acquired();
            await released;
          },
          { lockDir: join(root, '.locks') },
        );
        await ready;
        const deleting = api.deleteContent(entry.id, snapshot);
        try {
          await addLocale(entry);
        } finally {
          release();
          await held;
        }
        expect(await deleting).toMatchObject({ success: false, reason: 'stale_write' });
        expect(await api.getLocalized(entry.id, 'en')).not.toBeNull();
        expect(await api.getLocalized(entry.id, 'de')).not.toBeNull();
      });

      it('refuses a translation indexed while deletion reads its locked files, without deleting either file', async () => {
        const entry = await page(false);
        const snapshot = contentEtag(localeEtags(entry));
        const later = join(root, 'example', 'pages', 'later.de.vxjson');
        const laterText = VXJSON.serialize({
          id: entry.id,
          type: 'puck',
          created: entry.locales.en.created,
          modified: entry.locales.en.modified,
          meta: { title: 'Later translation' },
          content: CONTENT,
        });
        await writeFile(later, laterText);
        const index = await ContentIndex.getCachedOrCreate(root, SITES);
        const readManifest = index.getManifest.bind(index);
        let lookups = 0;
        // The second lookup is the deletion's capture under the locks. The queued index write runs at the first await
        // after it, while the locked files are being read, as a watcher reindex finishing at that moment would.
        const lookup = spyOn(index, 'getManifest').mockImplementation((id) => {
          if (id === entry.id && ++lookups === 2) {
            queueMicrotask(() =>
              index.addContent(entry, {
                ...entry.locales.en,
                locale: 'de',
                pathname: '/later',
                etag: 'indexed.later',
                meta: { title: 'Later translation' },
              }),
            );
          }
          return readManifest(id);
        });
        try {
          // The post-read recheck refuses without an error; the locked-paths refusal before the reads carries one.
          expect(await api.deleteContent(entry.id, snapshot)).toEqual({
            success: false,
            reason: 'stale_write',
            currentEtag: expect.any(String),
          });
        } finally {
          lookup.mockRestore();
        }
        expect(lookups).toBeGreaterThanOrEqual(2);
        expect(await readFile(join(root, 'example', 'pages', 'before.en.vxjson'), 'utf8')).toContain('Before');
        expect(await readFile(later, 'utf8')).toBe(laterText);
        expect(await api.getLocalized(entry.id, 'en')).not.toBeNull();
      });
    }

    it('preserves legacy callers using a current locale etag', async () => {
      const entry = await page();
      expect(await api.deleteContent(entry.id, entry.locales.en.etag)).toEqual({ success: true });
    });
  });
}
