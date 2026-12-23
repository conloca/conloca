import { beforeEach, describe, expect, it, mock } from 'bun:test';
import type {
  AddLocaleInput,
  ContentEntry,
  CreateContentInput,
  CreateResult,
  UpdateLocaleInput,
} from '@conloca/content-api';
import { APIClientError, ContentAPIClient, isRetryableReadFailure, StaleWriteError } from '../src/client.js';
import { jsonResponse, mockContentEntry, mockContentManifest, mockLocalizedEntry } from '../src/test-helpers.js';

/** A refusal as the backend answers one, its `details` naming the limit it hit. */
function refusal(status: number, details: { limit: string } | undefined, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ error: { code: 'REFUSED', message: 'refused', details } }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

const SAVE: UpdateLocaleInput = { id: 'test-id', locale: 'en', data: {}, etag: 'e' };

describe('ContentAPIClient', () => {
  let client: ContentAPIClient;
  let fetchMock: ReturnType<typeof mock>;

  beforeEach(() => {
    fetchMock = mock(() => Promise.resolve(new Response()));
    global.fetch = fetchMock as any;
    client = new ContentAPIClient();
  });

  it('returns the manifest without bodies', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(mockContentEntry()));
    expect(await client.getContentManifest('test-id')).toEqual(mockContentManifest());
  });

  it("reads the requested locale of the manifest's id", async () => {
    const body = mockLocalizedEntry();
    fetchMock.mockResolvedValueOnce(jsonResponse(body));
    expect(await client.getLocalizedWithManifest(mockContentManifest(), 'en')).toEqual(body);
    expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content/test-id/en');
  });

  describe('localized reads', () => {
    it.each([401, 403, 409, 503])('preserves HTTP %s without retrying access refusals or conflicts', async (status) => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      const error = await client.getLocalized('test-id', 'en').catch((cause: unknown) => cause);
      expect(error).toMatchObject({ code: 'FETCH_ERROR', details: { status } });
      expect(isRetryableReadFailure(error)).toBe(status === 503);
    });

    it('treats a missing locale as deleted, not a failed read', async () => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
      expect(await client.getLocalized('test-id', 'en')).toBeNull();
    });

    it('recognizes failed transport before or after successful headers', async () => {
      const lost = new TypeError('Connection lost');
      fetchMock.mockRejectedValueOnce(lost);
      fetchMock.mockResolvedValueOnce(
        new Response(new ReadableStream({ start: (controller) => controller.error(lost) })),
      );
      const failures = await Promise.all([
        client.getLocalized('test-id', 'en').catch((cause: unknown) => cause),
        client.getLocalizedWithManifest(mockContentManifest(), 'en').catch((cause: unknown) => cause),
      ]);
      for (const error of failures) {
        expect(error).toMatchObject({ code: 'FETCH_ERROR', details: { kind: 'network' } });
        expect(isRetryableReadFailure(error)).toBe(true);
      }
    });

    it.each(['not json', 'null', '{"id":"test-id","localized":{}}'])(
      'rejects a malformed successful response as terminal: %s',
      async (body) => {
        fetchMock.mockResolvedValueOnce(new Response(body));
        const error = await client.getLocalized('test-id', 'en').catch((cause: unknown) => cause);
        expect(error).toBeInstanceOf(Error);
        expect(isRetryableReadFailure(error)).toBe(false);
      },
    );
  });

  describe('getContent', () => {
    it('should fetch content by ID', async () => {
      const mockContent: ContentEntry = {
        id: 'test-id',
        site: 'test-site',
        collection: 'pages',
        type: 'puck',
        kind: 'page',
        locales: {
          en: {
            locale: 'en',
            etag: 'metaHash.contentHash',
            created: '2024-01-01T00:00:00Z',
            modified: '2024-01-01T00:00:00Z',
            pathname: '/test',
            meta: {
              title: 'Test',
            },
            content: { puckData: {} },
          },
        },
      };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockContent), { status: 200 }));

      const result = await client.getContent('test-id');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content/test-id');
      expect(result?.id).toBe('test-id');
      expect(result?.site).toBe('test-site');
      expect(result?.locales.en?.pathname).toBe('/test');
    });

    it('should return null for 404', async () => {
      fetchMock.mockResolvedValueOnce(new Response('Not found', { status: 404 }));

      const result = await client.getContent('non-existent');

      expect(result).toBeNull();
    });

    it.each([401, 403, 500, 503])(
      'preserves HTTP %s so callers can distinguish access refusals from retries',
      async (status) => {
        fetchMock.mockResolvedValueOnce(new Response('Request failed', { status }));
        const failure = await client.getContent('test-id').catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(APIClientError);
        expect(failure).toMatchObject({
          code: 'FETCH_ERROR',
          details: { status },
          message: expect.stringContaining('Failed to fetch content:'),
        });
      },
    );

    it('marks a rejected fetch as a network failure for cached recovery', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      const result = await client.getContent('test-id').catch((error: unknown) => error);
      expect(result).toBeInstanceOf(APIClientError);
      expect(result).toMatchObject({
        message: 'Failed to fetch',
        code: 'FETCH_ERROR',
        details: { kind: 'network' },
      });
    });

    it('marks a stream lost after successful headers as a network failure for cached recovery', async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.error(new TypeError('Content stream lost'));
        },
      });
      fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
      const failure = await client.getContent('test-id').catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(APIClientError);
      expect(failure).toMatchObject({
        code: 'FETCH_ERROR',
        message: expect.stringContaining('Content stream lost'),
        details: { kind: 'network' },
      });
    });

    it('does not classify malformed JSON as a network failure', async () => {
      fetchMock.mockResolvedValueOnce(new Response('not json', { status: 200 }));
      const failure = await client.getContent('test-id').catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(SyntaxError);
      expect(failure).not.toBeInstanceOf(APIClientError);
    });

    it.each([
      null,
      { id: 'test-id', type: 'puck', kind: 'page', collection: 'pages', locales: null },
      { id: 7, type: 'puck', kind: 'page', collection: 'pages', locales: {} },
    ])('rejects an invalid content response shape without classifying it as a network failure: %j', async (body) => {
      fetchMock.mockResolvedValueOnce(Response.json(body));
      const failure = await client.getContent('test-id').catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(APIClientError);
    });

    it('returns an entry whose frontmatter meta is not the declared ContentMeta shape', async () => {
      const entry = {
        id: 'test-id',
        type: 'mdx',
        kind: 'page',
        collection: 'pages',
        locales: { en: { pathname: '/about', meta: { description: null, tags: 'news', author: { name: 'Jane' } } } },
      };
      fetchMock.mockResolvedValueOnce(Response.json(entry));
      const returned: unknown = await client.getContent('test-id');
      expect(returned).toEqual(entry);
    });

    it.each([
      [{ kind: 'network' }, true],
      [{ status: 503 }, true],
      [{ status: 409 }, false],
      [{ status: 403 }, false],
      [{ status: 401 }, false],
      [undefined, false],
    ] as const)('treats a FETCH_ERROR read with details %j as retryable: %p', (details, retryable) => {
      expect(isRetryableReadFailure(new APIClientError('read failed', 'FETCH_ERROR', details))).toBe(retryable);
    });

    it('does not treat a plain error as a retryable read failure', () => {
      expect(isRetryableReadFailure(new TypeError('Failed to fetch'))).toBe(false);
    });

    it('rejects a malformed base URL before attempting transport', async () => {
      const invalidClient = new ContentAPIClient({ baseUrl: 'http://[' });
      const failure = await invalidClient.getContent('test-id').catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(TypeError);
      expect(failure).not.toBeInstanceOf(APIClientError);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should throw on other errors', async () => {
      fetchMock.mockResolvedValueOnce(new Response('Server error', { status: 500 }));

      await expect(client.getContent('test-id')).rejects.toThrow('Failed to fetch content');
    });
  });

  describe('createContent', () => {
    it('should create content', async () => {
      const createData: CreateContentInput = {
        kind: 'page',
        site: 'test-site',
        collection: 'pages',
        type: 'puck',
        locales: {
          en: {
            pathname: '/new',
            meta: {
              title: 'New Page',
            },
            content: { puckData: {} },
          },
        },
      };

      const mockResult: CreateResult = {
        success: true,
        id: 'new-id',
        etag: 'newMetaHash.newContentHash',
        created: new Date('2024-01-01T00:00:00.000Z'),
      };

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...mockResult,
            created: mockResult.created?.toISOString(),
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const result = await client.createContent(createData);

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content', {
        method: 'POST',
        body: JSON.stringify(createData),
        headers: {
          'Content-Type': 'application/json',
        },
      });
      expect(result.success).toBe(true);
      expect(result.id).toBe('new-id');
      expect(result.etag).toBe('newMetaHash.newContentHash');
      expect(result.created).toBeDefined();
    });

    it.each([
      ['no JSON', () => new Response('Forbidden', { status: 403, statusText: 'Forbidden' })],
      ['JSON of another shape', () => Response.json({}, { status: 403, statusText: 'Forbidden' })],
    ])('throws a plain Error for a refusal with %s, which callers word themselves', async (_body, answer) => {
      fetchMock.mockResolvedValueOnce(answer());
      const input: CreateContentInput = { kind: 'page', site: 's', collection: 'pages', type: 'puck', locales: {} };
      const failure = await client.createContent(input).catch((error: unknown) => error);
      expect(failure).not.toBeInstanceOf(APIClientError);
      expect(failure).toMatchObject({ message: 'API error: 403 Forbidden' });
    });
  });

  describe('updateLocalized', () => {
    it('should update localized content', async () => {
      const updateInput: UpdateLocaleInput = {
        id: 'test-id',
        locale: 'en',
        data: {
          content: { puckData: { updated: true } },
          meta: {
            title: 'Updated Title',
          },
        },
        etag: 'oldMetaHash.oldContentHash',
      };

      const mockResult = {
        success: true,
        etag: 'updatedMetaHash.updatedContentHash',
        modified: new Date('2024-01-01T00:00:00.000Z'),
      };

      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ...mockResult,
            modified: mockResult.modified.toISOString(),
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );

      const result = await client.updateLocalized(updateInput);

      expect(fetchMock).toHaveBeenCalledWith(
        '/__conloca/api/content/test-id?locale=en&etag=oldMetaHash.oldContentHash',
        {
          method: 'PUT',
          body: JSON.stringify(updateInput.data),
          headers: {
            'Content-Type': 'application/json',
          },
        },
      );
      expect(result.success).toBe(true);
      expect(result.etag).toBe('updatedMetaHash.updatedContentHash');
    });

    it('should throw StaleWriteError on 412', async () => {
      const errorData = {
        error: {
          code: 'STALE_WRITE',
          message: 'Content has been modified',
          details: {
            currentEtag: 'currentMetaHash.currentContentHash',
          },
        },
      };

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(errorData), {
          status: 412,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      await expect(
        client.updateLocalized({
          id: 'test-id',
          locale: 'en',
          data: {},
          etag: 'staleMetaHash.staleContentHash',
        }),
      ).rejects.toThrow(StaleWriteError);
    });

    it('updateLocalized maps a 413 whose limit is the page to a page_too_large failure', async () => {
      fetchMock.mockResolvedValueOnce(refusal(413, { limit: 'page' }));
      expect(await client.updateLocalized(SAVE)).toEqual({
        success: false,
        reason: 'page_too_large',
        error: new Error('refused'),
      });
    });

    it('updateLocalized throws a 413 whose limit is one change, as any other refusal', async () => {
      fetchMock.mockResolvedValueOnce(refusal(413, { limit: 'change' }));
      await expect(client.updateLocalized(SAVE)).rejects.toThrow('refused');
    });

    it('updateLocalized maps a 503 with Retry-After to a busy failure, and throws one without it', async () => {
      fetchMock.mockResolvedValueOnce(refusal(503, undefined, { 'Retry-After': '5' }));
      expect(await client.updateLocalized(SAVE)).toEqual({
        success: false,
        reason: 'busy',
        error: new Error('refused'),
      });
      fetchMock.mockResolvedValueOnce(refusal(503, undefined));
      await expect(client.updateLocalized(SAVE)).rejects.toThrow('refused');
    });

    it('createContent and movePage map the same refusals to their failures', async () => {
      fetchMock.mockResolvedValueOnce(refusal(413, { limit: 'page' }));
      expect(
        await client.createContent({ kind: 'page', site: 's', collection: 'pages', type: 'puck', locales: {} }),
      ).toEqual({ success: false, reason: 'page_too_large', error: new Error('refused') });
      fetchMock.mockResolvedValueOnce(refusal(503, undefined, { 'Retry-After': '5' }));
      expect(await client.movePage('s', 'p1', '/new', 'en', 'e')).toEqual({
        moved: false,
        reason: 'busy',
        error: new Error('refused'),
      });
    });
  });

  describe('addLocale', () => {
    const GEORGIAN: AddLocaleInput = {
      id: 'test-id',
      locale: 'ka',
      meta: { title: 'გუნდის ლიდერი' },
      content: { data: { name: 'ანა' } },
    };

    it('posts the new language to the entry and answers what the server answered', async () => {
      fetchMock.mockResolvedValueOnce(Response.json({ success: true, id: 'test-id', etag: 'e2' }, { status: 201 }));

      const result = await client.addLocale(GEORGIAN);

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content/test-id/locales', {
        method: 'POST',
        body: JSON.stringify({ locale: 'ka', meta: GEORGIAN.meta, content: GEORGIAN.content }),
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual({ success: true, id: 'test-id', etag: 'e2' });
    });

    it("sends a page's path beside its metadata", async () => {
      fetchMock.mockResolvedValueOnce(Response.json({ success: true, id: 'page-about' }, { status: 201 }));
      const page = { locale: 'ka', pathname: '/chven', meta: { title: 'ჩვენ' }, content: { puckData: {} } };

      await client.addLocale({ id: 'page-about', ...page });

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content/page-about/locales', {
        method: 'POST',
        body: JSON.stringify(page),
        headers: { 'Content-Type': 'application/json' },
      });
    });

    it('maps a 503 with Retry-After to a busy failure', async () => {
      fetchMock.mockResolvedValueOnce(refusal(503, undefined, { 'Retry-After': '5' }));
      expect(await client.addLocale(GEORGIAN)).toEqual({ success: false, reason: 'busy', error: new Error('refused') });
    });

    it('throws a refusal with its code, such as a language the entry already has', async () => {
      fetchMock.mockResolvedValueOnce(
        Response.json(
          { success: false, reason: 'locale_exists', error: { code: 'ALREADY_EXISTS', message: 'has it' } },
          { status: 409 },
        ),
      );
      const refused = await client.addLocale(GEORGIAN).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(APIClientError);
      expect(refused).toMatchObject({ code: 'ALREADY_EXISTS', message: 'has it' });
    });

    it('maps a 413 whose limit is the page to a page_too_large failure, as createContent does', async () => {
      fetchMock.mockResolvedValueOnce(refusal(413, { limit: 'page' }));
      expect(await client.addLocale(GEORGIAN)).toEqual({
        success: false,
        reason: 'page_too_large',
        error: new Error('refused'),
      });
    });
  });

  describe('deleteContent', () => {
    it('should delete content', async () => {
      const mockResult = { success: true };

      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(mockResult), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      const result = await client.deleteContent('test-id', 'metaHash.contentHash');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content/test-id', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'If-Match': 'metaHash.contentHash',
        },
      });
      expect(result).toEqual(mockResult);
    });
  });

  describe('site operations', () => {
    it('should get site pages', async () => {
      const mockResult = { items: [], total: 0 };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockResult), { status: 200 }));

      const result = await client.getSitePages('test-site', 'en');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/test-site/pages?locale=en', {
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual(mockResult);
    });

    it('should check pathname availability', async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ available: true }), { status: 200 }));

      const result = await client.isPathnameAvailable('test-site', '/new-path', 'exclude-id');

      expect(fetchMock).toHaveBeenCalledWith(
        '/__conloca/api/test-site/pathname-available?pathname=%2Fnew-path&excludeId=exclude-id',
      );
      expect(result).toBe(true);
    });

    it('should check pathname availability in the given locale', async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ available: false }), { status: 200 }));

      const result = await client.isPathnameAvailable('test-site', '/kontakt', undefined, 'de');

      expect(fetchMock).toHaveBeenCalledWith(
        '/__conloca/api/test-site/pathname-available?pathname=%2Fkontakt&locale=de',
      );
      expect(result).toBe(false);
    });
  });

  describe('fragment operations', () => {
    it('should get fragments with filters', async () => {
      const mockResult = { items: [], total: 0 };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockResult), { status: 200 }));

      const result = await client.getFragments('components', 'en');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/fragments?collection=components&locale=en', {
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual(mockResult);
    });
  });

  describe('data operations', () => {
    it.each([
      ['no JSON', 'API error: 403 Forbidden', () => new Response('no', { status: 403, statusText: 'Forbidden' })],
      ['JSON of another shape', 'API error: 401 ', () => Response.json({}, { status: 401 })],
      ['a coded error', 'refused', () => refusal(403, { limit: 'page' })],
    ])('keeps the HTTP status of a list refused with %s', async (_body, message, answer) => {
      const response = answer();
      fetchMock.mockResolvedValueOnce(response);
      const failure = await client.getData().catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(APIClientError);
      expect(failure).toMatchObject({ message, details: { status: response.status } });
    });

    it('should get data with filters', async () => {
      const mockResult = { items: [], total: 0 };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockResult), { status: 200 }));

      const result = await client.getData('authors', 'en');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/data?collection=authors&locale=en', {
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual(mockResult);
    });

    it('should get data without filters', async () => {
      const mockResult = { items: [], total: 0 };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockResult), { status: 200 }));

      const result = await client.getData();

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/data', {
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual(mockResult);
    });

    it('should get data entry by name', async () => {
      const mockEntry = {
        id: 'vx-data123',
        kind: 'data',
        type: 'json',
        collection: 'authors',
        locales: {
          en: {
            locale: 'en',
            etag: 'meta.content',
            name: 'john-doe',
            meta: { title: 'John Doe' },
          },
        },
      };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockEntry), { status: 200 }));

      const result = await client.getDataByName('john-doe', 'authors', 'en');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/data/john-doe?collection=authors&locale=en');
      expect(result?.id).toBe('vx-data123');
    });

    it('should return null for non-existent data entry', async () => {
      fetchMock.mockResolvedValueOnce(new Response('Not found', { status: 404 }));

      const result = await client.getDataByName('non-existent', 'authors');

      expect(result).toBeNull();
    });

    it('should check data name availability', async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ available: true }), { status: 200 }));

      const result = await client.isDataNameAvailable('new-name', 'authors', 'exclude-id');

      expect(fetchMock).toHaveBeenCalledWith(
        '/__conloca/api/data/name-available?name=new-name&collection=authors&excludeId=exclude-id',
      );
      expect(result).toBe(true);
    });

    it('should check data name availability without excludeId', async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ available: false }), { status: 200 }));

      const result = await client.isDataNameAvailable('taken-name', 'authors');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/data/name-available?name=taken-name&collection=authors');
      expect(result).toBe(false);
    });

    it('should get data collections', async () => {
      const mockCollections = { collections: ['authors', 'testimonials', 'settings'] };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockCollections), { status: 200 }));

      const result = await client.getDataCollections();

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/data/collections', {
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual(['authors', 'testimonials', 'settings']);
    });
  });

  describe('global operations', () => {
    it('should list all content with filters', async () => {
      const mockResult = { items: [], total: 0 };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockResult), { status: 200 }));

      const result = await client.listAllContent({
        site: 'test-site',
        type: 'puck',
        published: true,
      });

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content?site=test-site&type=puck&published=true', {
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual(mockResult);
    });

    it('should batch update', async () => {
      const operations: UpdateLocaleInput[] = [
        { id: 'id1', locale: 'en', data: { meta: { title: 'New Title 1' } }, etag: 'meta1.content1' },
        { id: 'id2', locale: 'en', data: { meta: { title: 'New Title 2' } }, etag: 'meta2.content2' },
      ];

      const mockResult = {
        success: true,
        updated: 2,
        failed: 0,
        operations: [
          { id: 'id1', locale: 'en', updated: true },
          { id: 'id2', locale: 'en', updated: true },
        ],
      };

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(mockResult), { status: 200 }));

      const result = await client.batchUpdate(operations);

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/content/batch', {
        method: 'POST',
        body: JSON.stringify({ operations }),
        headers: { 'Content-Type': 'application/json' },
      });
      expect(result).toEqual(mockResult);
    });
  });

  describe('folder operations', () => {
    it('creates a folder the server accepts', async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 201 }));

      await client.createFolder('/blog');

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/assets/folders', {
        method: 'POST',
        body: JSON.stringify({ path: '/blog' }),
        headers: { 'Content-Type': 'application/json' },
      });
    });

    it("rejects with the server's reason when it refuses a folder name", async () => {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'INVALID_REQUEST', message: 'Invalid folder path' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

      await expect(client.createFolder('/..')).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
        message: 'Invalid folder path',
      });
    });
  });

  describe('asset metadata', () => {
    it('sends the values it loaded with an edit', async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ filename: 'team.png' }), { status: 200 }));

      await client.updateAssetMetadata('team.png', { alt: 'The team' }, { alt: 'Team', tags: null });

      expect(fetchMock).toHaveBeenCalledWith('/__conloca/api/assets/meta/team.png', {
        method: 'PATCH',
        body: JSON.stringify({ alt: 'The team', base: { alt: 'Team', tags: null } }),
        headers: { 'Content-Type': 'application/json' },
      });
    });

    it('sends an edit without a base as before', async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ filename: 'team.png' }), { status: 200 }));

      await client.updateAssetMetadata('team.png', { alt: 'The team' });

      expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ body: JSON.stringify({ alt: 'The team' }) });
    });
  });

  describe('custom base URL', () => {
    it('should use custom base URL', async () => {
      const customClient = new ContentAPIClient({ baseUrl: '/custom/api' });

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ available: true }), { status: 200 }));

      await customClient.isPathnameAvailable('site', '/path');

      expect(fetchMock).toHaveBeenCalledWith('/custom/api/site/pathname-available?pathname=%2Fpath');
    });
  });
});
