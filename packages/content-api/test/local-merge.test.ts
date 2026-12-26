import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, utimesSync } from 'node:fs';
import { mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { getLocks } from 'proper-lockfile/lib/lockfile.js';
import { FileSystemContentAPI, type FileSystemContentAPIOptions } from '../src/filesystem-content-api.js';
import { VersionLog } from '../src/served-versions.js';
import type { ContentData, JsonValue, LocaleUpdateData, LocalizedEntry, UpdateResult } from '../src/types.js';
import { ClobberStore } from '../src/utils/clobber-store.js';
import { lockPathFor, withFileLock } from '../src/utils/file-lock.js';
import { getCreatedId, must } from './test-helpers.js';
import { testTempDir } from './test-temp-dir.js';

const SITES = { sites: { example: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] };
const BLOCKS = ['a', 'b', 'c', 'd'];

interface Block {
  type: string;
  props: Record<string, JsonValue> & { id: string };
}

let dir: string;
let lockDir: string;
let opts: FileSystemContentAPIOptions;
let dev: FileSystemContentAPI;
let cli: FileSystemContentAPI;
let cliLog: VersionLog;
let id: string;
let pagePath: string;
let mdxId: string;
let mdxPath: string;

function blocksOf(entry: LocalizedEntry | null): Block[] {
  return must(entry).localized.content.puckData.content;
}

/** The request content of `read` with one block prop changed, as an editor sends it. */
function withProp(read: LocalizedEntry | null, block: string, key: string, value: string): ContentData {
  return withProps(read, { [block]: value }, key);
}

function withProps(read: LocalizedEntry | null, byBlock: Record<string, string>, key = 'title'): ContentData {
  const puckData = must(read).localized.content.puckData;
  return {
    puckData: {
      ...puckData,
      content: blocksOf(read).map((b) =>
        b.props.id in byBlock ? { type: b.type, props: { ...b.props, [key]: byBlock[b.props.id] } } : b,
      ),
    },
  };
}

/** A whole page file built on `read`, with one block prop changed: what another process writes. */
function withPropText(read: LocalizedEntry | null, block: string, key: string, value: string): string {
  const file = {
    id,
    type: 'puck',
    created: must(read).localized.created,
    modified: '2026-02-02T00:00:00.000Z',
    meta: must(read).localized.meta,
    content: withProp(read, block, key, value),
  };
  return JSON.stringify(file, null, 2);
}

function titles(entry: LocalizedEntry | null): Record<string, string> {
  return Object.fromEntries(
    blocksOf(entry).flatMap((b) => (typeof b.props.title === 'string' ? [[b.props.id, b.props.title]] : [])),
  );
}

async function instance(extra: Partial<FileSystemContentAPIOptions> = {}): Promise<FileSystemContentAPI> {
  return FileSystemContentAPI.create({ ...opts, versionLog: new VersionLog(), ...extra });
}

beforeEach(async () => {
  dir = testTempDir('local-merge');
  lockDir = join(dir, '..', `${basename(dir)}-locks`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'sites.json'), JSON.stringify(SITES));
  // The MDX page is a document page, which a site publishes only through its document check; this one accepts all.
  opts = { contentRoot: dir, lockDir, lockStaleMs: 2_000, validateDocumentMdx: async () => undefined };
  const setup = await instance();
  id = getCreatedId(
    await setup.createContent({
      kind: 'page',
      site: 'example',
      collection: 'pages',
      type: 'puck',
      locales: {
        en: {
          pathname: '/about',
          meta: { title: 'About' },
          content: {
            puckData: {
              root: { props: {} },
              content: BLOCKS.map((b) => ({ type: 'Text', props: { id: b } })),
              zones: {},
            },
          },
        },
      },
    }),
  );
  mdxId = getCreatedId(
    await setup.createContent({
      kind: 'page',
      site: 'example',
      collection: 'pages',
      type: 'mdx',
      locales: { en: { pathname: '/doc', meta: { title: 'Doc' }, content: { mdx: 'one\n\ntwo\n\nthree\n' } } },
    }),
  );
  pagePath = join(dir, 'example', 'pages', 'about.en.vxjson');
  mdxPath = join(dir, 'example', 'pages', 'doc.en.mdx');
  lockViolations = [];
  missingLock.clear();
  dev = await instance({ testBeforeFinalRename: () => beforeFinalRename('dev') });
  cliLog = new VersionLog();
  cli = await instance({ versionLog: cliLog, testBeforeFinalRename: () => beforeFinalRename('cli') });
});

afterEach(async () => {
  FileSystemContentAPI.clearCaches();
  await rm(dir, { recursive: true, force: true });
  await rm(lockDir, { recursive: true, force: true });
});

/** The dev server's writer changed `b`, and `c` was changed meanwhile: its answer, and the page it holds. */
async function mergedWrite() {
  const read = await dev.getLocalized(id, 'en');
  const etag = must(read).localized.etag;
  const theirs = { id, locale: 'en', etag, data: { content: withProp(read, 'c', 'title', 'Theirs') } };
  expect((await cli.updateLocalized(theirs)).success).toBe(true);
  const save = (from: string | undefined, byBlock: Record<string, string>) =>
    dev.updateLocalized({ id, locale: 'en', etag: must(from), data: { content: withProps(read, byBlock) } });
  const first = await save(etag, { b: 'First' });
  expect(first).toMatchObject({ success: true, merged: true });
  return { read, etag, first, save };
}

describe('a stale local write', () => {
  it('merges edits to different blocks of one page', async () => {
    const read = await dev.getLocalized(id, 'en'); // logs the served version
    await cli.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'a', 'title', 'CLI') },
    });
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'b', 'title', 'Editor') },
    });
    expect(res.success).toBe(true);
    expect(titles(await dev.getLocalized(id, 'en'))).toEqual({ a: 'CLI', b: 'Editor' });
  });

  describe('that landed merged', () => {
    it('keeps the other change through every next write from its answer, with no read between', async () => {
      const { first, save } = await mergedWrite();
      const second = await save(first.etag, { b: 'Second' });
      expect(second).toMatchObject({ success: true, merged: true });
      expect((await save(second.etag, { b: 'Third' })).success).toBe(true);
      expect(titles(await dev.getLocalized(id, 'en'))).toEqual({ b: 'Third', c: 'Theirs' });
    });

    it('keeps the other change when the write was sent again and changed nothing', async () => {
      const { etag, save } = await mergedWrite();
      const again = await save(etag, { b: 'First' });
      expect(again.success).toBe(true);
      expect((await save(again.etag, { b: 'Second' })).success).toBe(true);
      expect(titles(await dev.getLocalized(id, 'en'))).toEqual({ b: 'Second', c: 'Theirs' });
    });

    it('refuses a next write from its answer that changes the same field', async () => {
      const { first, save } = await mergedWrite();
      expect(await save(first.etag, { b: 'First', c: 'Mine' })).toMatchObject({
        success: false,
        reason: 'stale_write',
        conflictDetails: { conflicts: [{ anchor: 'content[id=c].props.title', ours: 'Mine', theirs: 'Theirs' }] },
      });
      expect(titles(await dev.getLocalized(id, 'en'))).toEqual({ b: 'First', c: 'Theirs' });
    });

    it('is known as its own write, and reported when it is lost, by its answer', async () => {
      const { read, first, save } = await mergedWrite();
      const answered = must(first.etag);
      expect(dev.isOwnWriteFile(pagePath)).toBe(true);
      expect(await dev.verifyOwnWrite(id, 'en', answered)).toEqual({ survived: true });
      const onDisk = must(await dev.getLocalized(id, 'en', { ownWrite: answered }));
      expect(onDisk.lostWrite).toBeUndefined();

      await writeFile(pagePath, withPropText(read, 'a', 'title', 'Thief')); // built without it
      expect(await dev.verifyOwnWrite(id, 'en', answered)).toEqual({ survived: false });
      const lostWrite = { etag: onDisk.localized.etag };
      expect(await save(answered, { b: 'Second' })).toMatchObject({ reason: 'stale_write', lostWrite });
      expect(must(await dev.getLocalized(id, 'en', { ownWrite: answered })).lostWrite).toMatchObject(lostWrite);
      expect(titles(await dev.getLocalized(id, 'en'))).toEqual({ a: 'Thief' });
    });

    it('is reported lost by its answer when another process recorded it as clobbered', async () => {
      const { first } = await mergedWrite();
      const text = await readFile(pagePath, 'utf8');
      const { etag } = must(await dev.getLocalized(id, 'en')).localized;
      const clobbered = { id, locale: 'en', filePath: pagePath, etag, baseText: text, text };
      await new ClobberStore(lockDir, dir).record(clobbered);
      expect(await dev.verifyOwnWrite(id, 'en', must(first.etag))).toEqual({ survived: false });
      expect(must(await dev.getLocalized(id, 'en', { ownWrite: first.etag })).lostWrite).toMatchObject({ etag });
    });
  });

  it('refuses a same-field clash with its anchor and writes nothing', async () => {
    const read = await dev.getLocalized(id, 'en');
    await cli.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'a', 'title', 'CLI') },
    });
    const before = await readFile(pagePath, 'utf8');
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'a', 'title', 'Editor') },
    });
    expect(res).toMatchObject({
      success: false,
      reason: 'stale_write',
      conflictDetails: {
        contentChanged: true,
        conflicts: [{ anchor: 'content[id=a].props.title', ours: 'Editor', theirs: 'CLI' }],
      },
    });
    expect(await readFile(pagePath, 'utf8')).toBe(before);
    expect(titles(await dev.getLocalized(id, 'en')).a).toBe('CLI');
  });

  it('merges two MDX edits in different paragraphs', async () => {
    const read = await dev.getLocalized(mdxId, 'en');
    await cli.updateLocalized({
      id: mdxId,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: { mdx: 'one-CLI\n\ntwo\n\nthree\n' } },
    });
    const res = await dev.updateLocalized({
      id: mdxId,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: { mdx: 'one\n\ntwo\n\nthree-Editor\n' } },
    });
    expect(res.success).toBe(true);
    const body = (await readFile(mdxPath, 'utf8')).split('---').at(-1);
    expect(body).toContain('one-CLI');
    expect(body).toContain('three-Editor');
  });

  it('merges concurrent edits to different meta keys', async () => {
    const read = await dev.getLocalized(id, 'en');
    await cli.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { meta: { title: 'T-cli' } },
    });
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { meta: { description: 'D-editor' } },
    });
    expect(res.success).toBe(true);
    expect(must(await dev.getLocalized(id, 'en')).localized.meta).toMatchObject({
      title: 'T-cli',
      description: 'D-editor',
    });
  });

  it('says when a write landed merged with a change its writer was never shown', async () => {
    const read = must(await dev.getLocalized(id, 'en'));
    const write = (etag: string, data: LocaleUpdateData) => dev.updateLocalized({ id, locale: 'en', etag, data });
    const own = await write(read.localized.etag, { content: withProp(read, 'a', 'title', 'First') });
    expect(own).toMatchObject({ success: true });
    expect(own).not.toHaveProperty('merged');

    const stale = read.localized.etag;
    expect(await write(stale, { content: withProp(read, 'b', 'title', 'Merged') })).toMatchObject({ merged: true });
    // Settings are checked against the page's settings alone, so this one is not refused or merged field by field.
    expect(await write(stale, { meta: { title: 'New title' } })).toMatchObject({ success: true, merged: true });
    expect(await write(stale, { meta: { title: 'New title' } })).toMatchObject({ success: true, merged: true });
  });

  it('answers 412 as today when the base is unknown', async () => {
    const res = await (await instance()).updateLocalized({
      id,
      locale: 'en',
      etag: 'ffff.ffff',
      data: { meta: { title: 'X' } },
    });
    expect(res).toEqual({ success: false, reason: 'stale_write', currentEtag: expect.any(String) });
  });

  it('keeps a stale rename a plain stale_write', async () => {
    const read = await dev.getLocalized(id, 'en');
    await cli.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { meta: { title: 'T-cli' } },
    });
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { pathname: '/new', meta: { description: 'D' } },
    });
    expect(res).toMatchObject({ success: false, reason: 'stale_write' });
    expect(res.conflictDetails).toBeUndefined();
  });

  it("recognises its own write and not another process's", async () => {
    const read = await dev.getLocalized(id, 'en');
    await dev.updateLocalized({ id, locale: 'en', etag: must(read).localized.etag, data: { meta: { title: 'Mine' } } });
    expect(dev.isOwnWriteFile(pagePath)).toBe(true);
    expect(cli.isOwnWriteFile(pagePath)).toBe(false);
    await writeFile(pagePath, withPropText(read, 'a', 'title', 'Other')); // another process, with its own log
    expect(dev.isOwnWriteFile(pagePath)).toBe(false);
    expect(dev.isOwnWriteFile(join(dir, 'missing.en.vxjson'))).toBe(false);
  });

  it('finds the base when the read and the write come from different create() instances', async () => {
    const read = await (await FileSystemContentAPI.create(opts)).getLocalized(id, 'en');
    await writeFile(pagePath, withPropText(read, 'a', 'title', 'CLI'));
    const res = await (await FileSystemContentAPI.create(opts)).updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'b', 'title', 'Editor') },
    });
    expect(res.success).toBe(true);
    expect(titles(await dev.getLocalized(id, 'en'))).toEqual({ a: 'CLI', b: 'Editor' });
  });

  it('answers write_error and writes nothing when the merge throws', async () => {
    const log = new VersionLog();
    const read = await dev.getLocalized(id, 'en');
    log.remember(pagePath, must(read).localized.etag, '{"not": "a page"'); // the base logged for the etag is malformed
    const broken = await instance({ versionLog: log });
    await writeFile(pagePath, withPropText(read, 'a', 'title', 'CLI'));
    const before = await readFile(pagePath, 'utf8');
    const res = await broken.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'b', 'title', 'Editor') },
    });
    expect(res).toMatchObject({ success: false, reason: 'write_error' });
    expect(await readFile(pagePath, 'utf8')).toBe(before);
  });
});

/** Saves `saved` as the MDX text, lets another program put `replaced` in its place, and saves `next`, made from `saved`. */
async function saveAfter(saved: string, replaced: string, next: string) {
  const read = must(await dev.getLocalized(mdxId, 'en'));
  const save = (etag: string, mdx: string) =>
    dev.updateLocalized({ id: mdxId, locale: 'en', etag, data: { content: { mdx } } });
  const first = await save(read.localized.etag, saved);
  expect(first).toMatchObject({ success: true });
  const file = await readFile(mdxPath, 'utf8');
  expect(file).toContain(saved);
  await writeFile(mdxPath, file.replace(saved, replaced));
  const answer = await save(must(first.etag), next);
  return { answer, body: (await readFile(mdxPath, 'utf8')).split('---\n').at(-1)?.trimStart() };
}

describe('lost writes', () => {
  it("reports a write that was silently replaced, only on the writer's own GET", async () => {
    const read = await dev.getLocalized(id, 'en');
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'a', 'title', 'Editor') },
    });
    await writeFile(pagePath, withPropText(read, 'b', 'title', 'Thief')); // built on the pre-write version, without ours
    expect(must(await dev.getLocalized(id, 'en')).lostWrite).toBeUndefined(); // an unrelated read first
    await dev.getContent(id); // a list or index read
    expect(must(await dev.getLocalized(id, 'en', { ownWrite: res.etag })).lostWrite).toEqual({
      etag: must(res.etag),
      baseEtag: must(read).localized.etag,
    });
    expect(must(await dev.getLocalized(id, 'en', { ownWrite: res.etag })).lostWrite).toBeUndefined(); // reported once
  });

  it('does not report a write that a later write merged in', async () => {
    const read = await dev.getLocalized(id, 'en');
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'a', 'title', 'Editor') },
    });
    const ours = await dev.getLocalized(id, 'en');
    await writeFile(pagePath, withPropText(ours, 'b', 'title', 'CLI')); // keeps a=Editor, changes b
    expect(must(await dev.getLocalized(id, 'en', { ownWrite: res.etag })).lostWrite).toBeUndefined();
  });

  it('a stalled holder whose lock was taken over never renames over the new holder, which keeps its write', async () => {
    const read = await dev.getLocalized(id, 'en');
    let bRes: UpdateResult | undefined;
    const b = await instance();
    await b.getLocalized(id, 'en');
    const a = await instance({
      // A stalls past its compare; its lock is taken over and B writes. A must then refuse instead of renaming.
      testAfterLink: async () => {
        await rm(lockPathFor(pagePath, lockDir), { recursive: true });
        bRes = await b.updateLocalized({
          id,
          locale: 'en',
          etag: must(read).localized.etag,
          data: { content: withProp(read, 'b', 'title', 'B') },
        });
      },
    });
    const aRes = await a.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'a', 'title', 'A') },
    });
    expect(bRes).toMatchObject({ success: true });
    expect(aRes).toMatchObject({ success: false, reason: 'write_error' });
    const bEtag = must(bRes).etag;
    const bEntry = await b.getLocalized(id, 'en', { ownWrite: bEtag });
    expect(must(bEntry).lostWrite).toBeUndefined();
    expect(titles(bEntry).b).toBe('B');
  });

  it('refuses the next PUT with lostWrite when a stalled holder landed after the writer read', async () => {
    const read = await dev.getLocalized(id, 'en');
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'b', 'title', 'Editor') },
    });
    await dev.getLocalized(id, 'en', { ownWrite: res.etag }); // the writer's post-PUT GET, still intact
    await writeFile(pagePath, withPropText(read, 'a', 'title', 'Stalled')); // A lands later, built without b=Editor
    const next = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(res.etag),
      data: { content: withProps(read, { b: 'Editor', c: 'More' }) },
    });
    expect(next).toMatchObject({ success: false, reason: 'stale_write', lostWrite: { etag: res.etag } });
    expect(titles(await dev.getLocalized(id, 'en'))).toEqual({ a: 'Stalled' }); // nothing written, nothing reverted
    expect(must(await dev.getLocalized(id, 'en', { ownWrite: res.etag })).lostWrite).toMatchObject({ etag: res.etag });
  });

  describe('a saved MDX text, when another program then changes the paragraph right beside the saved change', () => {
    it.each([
      [
        'a changed one',
        'one\n\ntwo\n\nmine\n',
        'one\n\nCLI\n\nmine\n',
        'one\n\ntwo\n\nmine 2\n',
        'one\n\nCLI\n\nmine 2\n',
      ],
      [
        'an added one',
        'one\n\nmine\n\ntwo\n\nthree\n',
        'CLI\n\nmine\n\ntwo\n\nthree\n',
        'one\n\nmine 2\n\ntwo\n\nthree\n',
        'CLI\n\nmine 2\n\ntwo\n\nthree\n',
      ],
      ['a deleted one', 'one\n\nthree\n', 'CLI\n\nthree\n', 'one\n\nmine\n', 'CLI\n\nmine\n'],
    ])('keeps both and does not take it for lost: %s', async (_, saved, replaced, next, both) => {
      const { answer, body } = await saveAfter(saved, replaced, next);
      expect(answer).toMatchObject({ success: true, merged: true });
      expect(body).toBe(both);
    });

    it.each([
      ['a changed one', 'one\n\ntwo\n\nmine\n', 'one\n\nCLI\n\nthree\n'],
      ['an added one', 'one\n\nmine\n\ntwo\n\nthree\n', 'CLI\n\ntwo\n\nthree\n'],
      ['a deleted one', 'one\n\nthree\n', 'CLI\n\ntwo\n\nthree\n'],
      ['a moved one', 'two\n\none\n\nthree\n', 'one\n\ntwo\n\nCLI\n'],
    ])('still refuses the next save where the saved change is gone: %s', async (_, saved, replaced) => {
      const { answer, body } = await saveAfter(saved, replaced, `${saved}\nnew\n`);
      expect(answer).toMatchObject({ reason: 'stale_write', lostWrite: {} });
      expect(body).toBe(replaced);
    });
  });

  it("reports a lost write recorded only in another process's clobber store", async () => {
    const read = await dev.getLocalized(id, 'en');
    const res = await dev.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, 'a', 'title', 'Editor') },
    });
    const text = await readFile(pagePath, 'utf8');
    // Another process's holder recorded our version as clobbered; the bytes on disk alone would say it survived.
    await new ClobberStore(lockDir, dir).record({
      id,
      locale: 'en',
      filePath: pagePath,
      etag: must(res.etag),
      baseText: text,
      text,
    });
    expect(must(await dev.getLocalized(id, 'en', { ownWrite: res.etag })).lostWrite).toMatchObject({ etag: res.etag });
  });
});

/** graceful-fs, through which proper-lockfile makes, reads and removes the lock directories. */
type LockFs = Record<
  'mkdir' | 'stat' | 'rmdir',
  (path: string, callback: (error: Error | null, ...rest: unknown[]) => void) => void
>;
const lockFs: LockFs = createRequire(import.meta.resolve('proper-lockfile'))('graceful-fs');

/** What a save waits for between its last lock check and its rename, while a slow step is forced. */
let meanwhile: (() => Promise<void>) | null = null;

async function beforeFinalRename(writer: string): Promise<void> {
  await lockExistsBeforeRename(writer);
  await meanwhile?.();
}

interface SlowStep {
  /** The disk call on the lock's files that is slow, counted from 1, or the first removal of the crashed holder's lock. */
  slow: number | 'removal';
  /** Whether the call itself comes late, or only its answer. */
  late: 'call' | 'answer';
  /** What the other save lets happen before its rename: the slow step only, or all the slow save can then do. */
  until: 'step' | 'save';
}

/**
 * Runs both saves at once against the lock of a crashed holder, which both find on their first try, with the disk slow
 * at one step. The slow step lands only when the other save is about to rename, has ended, or keeps finding the lock
 * taken, so no clock decides the order.
 */
async function saveBoth<T>({ slow, late, until }: SlowStep, saves: Array<() => Promise<T>>): Promise<T[]> {
  const lockPath = lockPathFor(pagePath, lockDir);
  const real = { ...lockFs };
  const bothTrying = Promise.withResolvers<void>();
  const go = Promise.withResolvers<void>();
  const landed = Promise.withResolvers<void>();
  const overtaken = Promise.withResolvers<void>();
  let [calls, refusals] = [0, 0];
  let [held, released, waited] = [false, false, false];
  const release = () => {
    released = true;
    go.resolve();
  };
  const refused = () => {
    if (released) overtaken.resolve();
    else if (held && ++refusals === 2) release();
  };
  for (const op of ['mkdir', 'stat', 'rmdir'] as const) {
    lockFs[op] = (path, callback) => {
      if (!path.startsWith(lockPath)) return real[op](path, callback);
      const call = ++calls;
      if (call === 2) {
        const old = new Date(Date.now() - 5_000);
        mkdirSync(lockPath, { recursive: true });
        utimesSync(lockPath, old, old);
        bothTrying.resolve();
      }
      const slowCall = !held && (slow === 'removal' ? op === 'rmdir' : call === slow);
      if (slowCall) held = true;
      void (async () => {
        if (call === 1) await bothTrying.promise;
        if (slowCall && late === 'call') await go.promise;
        real[op](path, async (error, ...rest) => {
          if (slowCall && late === 'answer') await go.promise;
          if (slowCall) landed.resolve();
          if (op === 'mkdir' && error) refused();
          callback(error, ...rest);
        });
      })();
    };
  }
  meanwhile = async () => {
    if (!held || waited) return;
    waited = true;
    release();
    await landed.promise;
    if (until === 'save') await overtaken.promise;
  };
  try {
    return await Promise.all(
      saves.map((save) =>
        save().finally(() => {
          release();
          overtaken.resolve();
        }),
      ),
    );
  } finally {
    meanwhile = null;
    Object.assign(lockFs, { mkdir: real.mkdir, stat: real.stat, rmdir: real.rmdir });
  }
}

/** Both savers built on the same version; each changes its own block. */
async function saveAandC(step: SlowStep) {
  const read = await dev.getLocalized(id, 'en');
  await cli.getLocalized(id, 'en');
  const save = (w: FileSystemContentAPI, block: string, value: string) =>
    w.updateLocalized({
      id,
      locale: 'en',
      etag: must(read).localized.etag,
      data: { content: withProp(read, block, 'title', value) },
    });
  const [a, c] = await saveBoth(step, [() => save(dev, 'a', 'A'), () => save(cli, 'c', 'C')]);
  return { a: a.success, c: c.success, onDisk: titles(await dev.getLocalized(id, 'en')) };
}

describe('two saves of one page that both find a crashed holder', () => {
  it.each(['step', 'save'] as const)(
    "a slow removal of the crashed holder's lock never removes the lock the other save took since (%s)",
    async (until) => {
      expect(await saveAandC({ slow: 'removal', late: 'call', until })).toEqual({
        a: true,
        c: true,
        onDisk: { a: 'A', c: 'C' },
      });
    },
  );

  // More than both saves make together, so every call has its turn.
  const steps = Array.from({ length: 24 }, (_, index) => index + 1);
  it.each(steps)('a confirmed save is on the page and a refused one is not, with disk call %i slow', async (slow) => {
    for (const late of ['call', 'answer'] as const) {
      for (const until of ['step', 'save'] as const) {
        // oxlint-disable-next-line no-await-in-loop -- sequential by design: each run owns the page in turn.
        const { a, c, onDisk } = await saveAandC({ slow, late, until });
        expect({ late, until, onDisk }).toEqual({
          late,
          until,
          onDisk: { ...(a && { a: 'A' }), ...(c && { c: 'C' }) },
        });
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await rawReset();
      }
    }
  });
});

/** Lets another writer take the page's lock from its holder. */
function removeLock(): Promise<void> {
  return rm(lockPathFor(pagePath, lockDir), { recursive: true });
}

describe.each([
  ['another process', false],
  ['the same process', true],
])('a save overtaken while it holds the lock, by %s', (_, sameLog) => {
  /** Saves `a` as A and `b` as B, both built on a page whose `d` was saved before; `run` decides their order. */
  async function overtake(
    run: (saveB: (b: FileSystemContentAPI) => Promise<UpdateResult>) => Promise<{
      hooks: Partial<FileSystemContentAPIOptions>;
      saved: () => Promise<UpdateResult | undefined>;
    }>,
  ): Promise<void> {
    const start = await dev.getLocalized(id, 'en');
    const save = (w: FileSystemContentAPI, read: LocalizedEntry | null, block: string, value: string) =>
      w.updateLocalized({
        id,
        locale: 'en',
        etag: must(read).localized.etag,
        data: { content: withProp(read, block, 'title', value) },
      });
    const before = await save(dev, start, 'd', 'D');
    const read = await dev.getLocalized(id, 'en');
    const { hooks, saved } = await run((b) => save(b, read, 'b', 'B'));
    const a = await save(await instance({ ...(sameLog && { versionLog: cliLog }), ...hooks }), read, 'a', 'A');
    const b = must(await saved());
    const onDisk = titles(await dev.getLocalized(id, 'en'));
    // Told saved: on the page. Told refused: not on it.
    expect({ a: a.success, onPage: onDisk.a === 'A' }).toEqual({ a: a.success, onPage: a.success });
    const bLost = must(await cli.getLocalized(id, 'en', { ownWrite: b.etag })).lostWrite !== undefined;
    expect({ b: b.success, bLost, onPage: onDisk.b === 'B' }).toEqual({
      b: b.success,
      bLost,
      onPage: b.success && !bLost,
    });
    // The save both built on is still there, so its writer hears of no loss.
    expect(onDisk.d).toBe('D');
    expect(must(await dev.getLocalized(id, 'en', { ownWrite: before.etag })).lostWrite).toBeUndefined();
  }

  it.each([
    'testBeforeWrite',
    'testBeforeRename',
    'testAfterLink',
    'testBeforeFinalLink',
    'testBeforeFinalRename',
  ] as const)('is told the truth when the other save is done at its %s', async (hook) => {
    let b: UpdateResult | undefined;
    await overtake(async (saveB) => {
      await cli.getLocalized(id, 'en');
      return {
        hooks: {
          [hook]: async () => {
            await removeLock();
            b = await saveB(cli);
          },
        },
        saved: async () => b,
      };
    });
  });

  it.each([
    'testBeforeWrite',
    'testBeforeRename',
    'testAfterLink',
    'testBeforeFinalLink',
    'testBeforeFinalRename',
  ] as const)('is told the truth when it lands while the other save is at its %s', async (hook) => {
    const reached = Promise.withResolvers<void>();
    const landed = Promise.withResolvers<void>();
    let b: Promise<UpdateResult> | undefined;
    await overtake(async (saveB) => {
      const other = await instance({
        versionLog: cliLog,
        [hook]: async () => {
          reached.resolve();
          await landed.promise;
        },
      });
      await other.getLocalized(id, 'en');
      return {
        hooks: {
          testBeforeFinalRename: async () => {
            await removeLock();
            b = saveB(other);
            await reached.promise;
          },
          testAfterReplacedRead: async () => landed.resolve(),
        },
        saved: async () => b,
      };
    });
  });
});

/** Puts the page back to blocks without titles, for the next run on it. */
async function rawReset(): Promise<void> {
  const file = JSON.parse(await readFile(pagePath, 'utf8'));
  for (const b of file.content.puckData.content) delete b.props.title;
  await writeFile(pagePath, JSON.stringify(file, null, 2));
}

/** A small seeded PRNG, so a failing run is reproducible from its printed seed. */
function rng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

/**
 * Seeds up to this one also draw the crash and stall actions. Each takeover waits one lock heartbeat (1 s), so the
 * default lane keeps them to 30 seeds; `nx run content-api:test-local-merge-wide` sets it to all 200, run in chunks
 * (`LOCAL_MERGE_SEEDS=first-last`) so each chunk fits the test's own time limit.
 */
const TAKEOVER_SEEDS = Number(process.env.LOCAL_MERGE_TAKEOVER_SEEDS ?? 30);
const SEED_RANGE = /^(\d+)-(\d+)$/.exec(process.env.LOCAL_MERGE_SEEDS ?? '1-200');
const [FIRST_SEED, LAST_SEED] = [Number(SEED_RANGE?.[1]), Number(SEED_RANGE?.[2])];
// A malformed value would run no seed at all and pass without testing anything.
if (!Number.isInteger(TAKEOVER_SEEDS) || TAKEOVER_SEEDS < 0) {
  throw new Error(
    `LOCAL_MERGE_TAKEOVER_SEEDS must be a whole number of seeds, not ${process.env.LOCAL_MERGE_TAKEOVER_SEEDS}`,
  );
}
if (!SEED_RANGE || FIRST_SEED < 1 || FIRST_SEED > LAST_SEED) {
  throw new Error(`LOCAL_MERGE_SEEDS must be first-last with 1 <= first <= last, not ${process.env.LOCAL_MERGE_SEEDS}`);
}

describe('the safety rule, at random', () => {
  // Real disk and real locks; a stalled holder needs whole seconds and has its own tests above and in file-lock.test.ts.
  it.each([
    ['', false],
    [', with a slow lock takeover in every pair of saves', true],
  ])(
    'never loses a confirmed or foreign field and never writes on a refusal%s',
    async (_, slowTakeover) => {
      for (let seed = FIRST_SEED; seed <= LAST_SEED; seed++) {
        // oxlint-disable-next-line no-await-in-loop -- sequential by design: each seeded run owns the page in turn.
        const failure = await randomRun(seed, slowTakeover).catch((error: Error) => error.message);
        if (failure) throw new Error(`seed ${seed}: ${failure}`);
      }
    },
    600_000,
  );
});

let lockViolations: string[] = [];
/** The writers whose lock was missing just before their last rename. */
const missingLock = new Set<string>();

/**
 * Run by every API write right before its rename; a write that then lands without owning the lock is a violation: the
 * lock directory must be on disk with this process's current record's mtime, that record not released, and an owner
 * token beside it. Looked at once more after 5 ms, as `assertHeld` does, for a refresh caught between its two steps.
 */
async function lockExistsBeforeRename(writer: string): Promise<void> {
  const lockPath = lockPathFor(pagePath, lockDir);
  const owned = async () => {
    const record = getLocks()[resolve(pagePath)];
    if (!record || record.released) return false;
    const [dirStat] = await Promise.all([stat(lockPath), stat(`${lockPath}.owner`)]);
    return dirStat.mtime.getTime() === record.mtime.getTime();
  };
  const ok = await owned()
    .catch(() => false)
    .then(async (first) => first || (await Bun.sleep(5), await owned().catch(() => false)));
  if (!ok) missingLock.add(writer);
}

/** Another process's in-place write of one block's title, under the file's lock. */
async function rawWrite(field: string, value: string): Promise<void> {
  await withFileLock(
    pagePath,
    async () => {
      const file = JSON.parse(await readFile(pagePath, 'utf8'));
      for (const b of file.content.puckData.content) if (b.props.id === field) b.props.title = value;
      await writeFile(pagePath, JSON.stringify(file, null, 2));
    },
    { lockDir, staleMs: 2_000 },
  );
}

// oxlint-disable no-await-in-loop -- sequential by design: each step acts on the file the step before left.
async function randomRun(seed: number, slowTakeover: boolean): Promise<string | null> {
  const next = rng(seed);
  const pick = <T>(items: T[]): T => items[Math.floor(next() * items.length)];
  const writers = [dev, cli];
  const reads = new Map<FileSystemContentAPI, LocalizedEntry | null>();
  for (const w of writers) reads.set(w, await w.getLocalized(id, 'en'));
  // The value each field must hold: the last confirmed or foreign write to it.
  const expected = new Map(Object.entries(titles(must(reads.get(dev)))));
  let lastOwner: FileSystemContentAPI | null = null;
  let counter = 0;

  const check = async (step: string): Promise<string | null> => {
    if (lockViolations.length > 0) return `${step}: ${lockViolations[0]}`;
    const onDisk = titles(await dev.getLocalized(id, 'en'));
    for (const [field, value] of expected) {
      if (onDisk[field] !== value) return `${step}: ${field} is ${onDisk[field]}, expected ${value}`;
    }
    if (lastOwner) {
      for (const w of writers) {
        if (w.isOwnWriteFile(pagePath) !== (w === lastOwner)) return `${step}: isOwnWriteFile wrong`;
      }
    }
    return null;
  };

  const apiWrite = async (w: FileSystemContentAPI, field: string, value: string) => {
    const read = must(reads.get(w));
    const writer = w === dev ? 'dev' : 'cli';
    missingLock.delete(writer);
    const res = await w.updateLocalized({
      id,
      locale: 'en',
      etag: read.localized.etag,
      data: { content: withProp(read, field, 'title', value) },
    });
    if (res.success && missingLock.has(writer)) lockViolations.push(`${writer} wrote without the lock`);
    return res;
  };

  for (let step = 0; step < 12; step++) {
    const actions = ['read', 'write', 'write', 'raw', 'pair', 'repair'];
    // With a slow takeover every pair of saves meets a crashed holder already.
    const action = pick(seed <= TAKEOVER_SEEDS && !slowTakeover ? [...actions, 'crash', 'stall'] : actions);
    const value = `v${seed}-${counter++}`;
    const label = `step ${step} ${action}`;
    if (action === 'read') {
      const w = pick(writers);
      reads.set(w, await w.getLocalized(id, 'en'));
    } else if (action === 'write') {
      const w = pick(writers);
      const field = pick(BLOCKS);
      const before = await readFile(pagePath, 'utf8');
      const res = await apiWrite(w, field, value);
      if (res.success) {
        expected.set(field, value);
        lastOwner = w;
      } else if ((await readFile(pagePath, 'utf8')) !== before) {
        return `${label}: a refused write changed the file`;
      }
    } else if (action === 'raw') {
      const field = pick(BLOCKS);
      await rawWrite(field, value);
      expected.set(field, value);
      lastOwner = null;
    } else if (action === 'stall') {
      // A holder stalls past staleMs after its compare (a laptop sleep); another writer takes the lock over and
      // writes. The stalled holder must then refuse, never rename over that write.
      const field = pick(BLOCKS);
      const other = pick([dev, cli, null]);
      let otherWrote = false;
      const stalled = await instance({
        testAfterLink: async () => {
          // Its refresh stopped (a laptop sleep): the lock looks older than staleMs to everyone else.
          const old = new Date(Date.now() - 5_000);
          await utimes(lockPathFor(pagePath, lockDir), old, old);
          if (other) otherWrote = (await apiWrite(other, field, `${value}o`)).success;
          else {
            await rawWrite(field, `${value}o`);
            otherWrote = true;
          }
        },
      });
      const read = await stalled.getLocalized(id, 'en');
      const res = await stalled.updateLocalized({
        id,
        locale: 'en',
        etag: must(read).localized.etag,
        data: { content: withProp(read, pick(BLOCKS), 'title', value) },
      });
      if (res.success) return `${label}: a stalled holder renamed after losing its lock`;
      if (otherWrote) {
        expected.set(field, `${value}o`);
        lastOwner = other;
      }
    } else if (action === 'pair') {
      const [f1, f2] = [pick(BLOCKS.slice(0, 2)), pick(BLOCKS.slice(2))];
      const saves = [() => apiWrite(dev, f1, value), () => apiWrite(cli, f2, `${value}x`)];
      const [r1, r2] = slowTakeover
        ? await saveBoth({ slow: 'removal', late: 'call', until: step % 2 ? 'step' : 'save' }, saves)
        : await Promise.all(saves.map((save) => save()));
      if (r1.success) expected.set(f1, value);
      if (r2.success) expected.set(f2, `${value}x`);
      lastOwner = null; // which landed last is a race
    } else if (action === 'crash') {
      const lockPath = lockPathFor(pagePath, lockDir);
      await mkdir(lockPath, { recursive: true }); // a crashed holder's lock, older than stale
      const old = new Date(Date.now() - 5_000);
      await utimes(lockPath, old, old);
    } else {
      // A legacy-form file needs a repair on its next read; the repair keeps every field.
      const file = JSON.parse(await readFile(pagePath, 'utf8'));
      const { content, ...rest } = file;
      await withFileLock(pagePath, () => writeFile(pagePath, JSON.stringify({ content, ...rest }, null, 2)), {
        lockDir,
        staleMs: 2_000,
      });
      lastOwner = null;
      reads.set(dev, await dev.getLocalized(id, 'en'));
    }
    const failed = await check(label);
    if (failed) return failed;
  }
  return null;
}
// oxlint-enable no-await-in-loop
