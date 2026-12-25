import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { isRecord } from '../src/component-vocabulary.js';
import { FileSystemContentAPI } from '../src/filesystem-content-api.js';
import { createContentAPIRouter } from '../src/middleware.js';
import { ErrorCodes } from '../src/types.js';
import { FileLockTimeoutError } from '../src/utils/file-lock.js';
import { assertDefined, getCreatedId } from './test-helpers.js';
import { testTempDir } from './test-temp-dir.js';

/** The error Node gives for the temporary file of a write to `path`. */
const nodeError = (code: string) => (path: string) =>
  Object.assign(new Error(`${code}: it failed, open '${path}.tmp.1.2'`), { code });

/**
 * An update the backend refuses for a reason of its own, such as an emptied title or metadata over
 * 4 KB, answers 500 as before, but with the error envelope a refused create has, so the client can
 * read the backend's message. It used to send the refusal's Error object, which serializes to `{}`,
 * and the editor could only say "API error: 500 Internal Server Error".
 */
describe('the update routes saying why an update failed', () => {
  let root: string;
  let api: FileSystemContentAPI;
  let router: ReturnType<typeof createContentAPIRouter>;
  let pageId: string;
  /** While set, writing a file fails with this. */
  let writeError: Error | undefined;

  beforeEach(async () => {
    FileSystemContentAPI.clearCaches();
    root = testTempDir('update-error-body');
    const contentRoot = join(root, 'content');
    await mkdir(contentRoot, { recursive: true });
    await writeFile(
      join(contentRoot, 'sites.json'),
      JSON.stringify({ sites: { shop: { locales: ['en'], defaultLocale: 'en' } }, globalLocales: ['en'] }),
    );
    writeError = undefined;
    api = await FileSystemContentAPI.create({
      contentRoot,
      canvasDir: join(root, 'canvas'),
      testBeforeWrite: async () => {
        if (writeError) throw writeError;
      },
    });
    router = createContentAPIRouter(api);
    pageId = getCreatedId(
      await api.createContent({
        kind: 'page',
        site: 'shop',
        collection: 'pages',
        type: 'puck',
        locales: { en: { pathname: '/about', meta: { title: 'About' }, content: { puckData: { root: {} } } } },
      }),
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function update(method: 'PUT' | 'PATCH', body: string) {
    const current = await api.getLocalized(pageId, 'en');
    assertDefined(current, 'the page should be readable');
    const params = new URLSearchParams({ locale: 'en', etag: current.localized.etag });
    const response = await router.fetch(
      new Request(`http://localhost/content/${pageId}?${params}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body,
      }),
    );
    const responseBody = await response.json();
    if (!isRecord(responseBody)) throw new Error('Expected an update error response object');
    return { status: response.status, body: responseBody };
  }

  for (const method of ['PUT', 'PATCH'] as const) {
    test(`${method} says an emptied title is required`, async () => {
      const { status, body } = await update(method, JSON.stringify({ meta: { title: null } }));

      expect(status).toBe(500);
      expect(body).toMatchObject({
        success: false,
        reason: 'write_error',
        error: { code: ErrorCodes.WRITE_ERROR, message: 'Title is required in metadata' },
      });
      expect((await api.getLocalized(pageId, 'en'))?.localized.meta.title).toBe('About');
    });

    test(`${method} says the metadata is over 4 KB`, async () => {
      const { status, body } = await update(method, JSON.stringify({ meta: { description: 'x'.repeat(5000) } }));

      expect(status).toBe(500);
      expect(body).toMatchObject({ success: false, reason: 'write_error', error: { code: ErrorCodes.WRITE_ERROR } });
      expect((body.error as { message: string }).message).toStartWith('Metadata exceeds 4KB limit');
    });

    test(`${method} says why a body it cannot read failed`, async () => {
      const { status, body } = await update(method, '{not json');

      expect(status).toBe(500);
      expect(body).toMatchObject({ success: false, reason: 'write_error', error: { code: ErrorCodes.WRITE_ERROR } });
      expect((body.error as { message: string }).message).not.toBe('');
    });
  }

  test.each([
    ['a folder it may not write', 'Conloca is not allowed to write FILE.', nodeError('EACCES')],
    ['a full disk', 'The disk is too full to write FILE.', nodeError('ENOSPC')],
    ['another disk error', 'FILE could not be written (EIO).', nodeError('EIO')],
    ['a file in use', 'Another program is writing FILE.', (path: string) => new FileLockTimeoutError(path)],
  ])('names %s in one sentence and logs the full error', async (_, sentence, errorFor) => {
    const file = join(root, 'content', 'shop', 'pages', 'about.en.vxjson');
    writeError = errorFor(file);
    const log = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { status, body } = await update('PUT', JSON.stringify({ meta: { title: 'New' } }));
      expect(status).toBe(500);
      expect(body).toMatchObject({
        reason: 'write_error',
        error: { code: ErrorCodes.WRITE_ERROR, message: sentence.replace('FILE', relative(process.cwd(), file)) },
      });
      expect(log.mock.calls.flat()).toContain(writeError);
    } finally {
      log.mockRestore();
    }
    writeError = undefined;
    expect((await update('PUT', JSON.stringify({ meta: { title: 'New' } }))).status).toBe(200);
  });

  test('answers an error that is not about writing the file as it is', async () => {
    writeError = new Error('Not a page');
    const { body } = await update('PUT', JSON.stringify({ meta: { title: 'New' } }));
    expect(body).toMatchObject({ reason: 'write_error', error: { message: 'Not a page' } });
  });
});
