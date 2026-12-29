import type {
  AddLocaleInput,
  AddLocaleResult,
  APIError,
  AssetEntry,
  AssetMetadataPatch,
  AssetUsage,
  BatchResult,
  ContentEntry,
  ContentListResult,
  ContentManifest,
  CreateContentInput,
  CreateResult,
  DeleteResult,
  ErrorCode,
  FolderListing,
  FolderTreeNode,
  GetLocalizedOptions,
  GitCommitResult,
  GitPullResult,
  GitPushResult,
  GitStatus,
  GlobalFilters,
  LocalizedEntry,
  MoveResult,
  SitesConfig,
  UpdateLocaleInput,
  UpdateResult,
} from '@conloca/content-api';
import { ErrorCodes } from '@conloca/content-api';

/** The current manifest and the selected translation, or a null entry if only other translations remain. */
export interface PageSnapshot {
  manifest: ContentManifest;
  entry: LocalizedEntry | null;
}

export interface ContentAPIClientOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
}

/**
 * Checks only what the editor needs before it uses a complete read: the entry's id and its locale map. Meta is host
 * frontmatter that the filesystem backend passes through unchecked (a missing title, a null description, a string
 * `tags`), so a strict `ContentEntry` check would refuse pages that open fine.
 */
function contentEntryShape(body: string): ContentEntry {
  const value: unknown = JSON.parse(body);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !('locales' in value) ||
    typeof value.locales !== 'object' ||
    value.locales === null
  ) {
    throw new TypeError('Content response is not a content entry with an id and locales');
  }
  // SAFETY: the checks above prove the id and the locales object, the only fields every caller relies on here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  return value as ContentEntry;
}

/** Only the envelope and body are required here; host-defined metadata stays opaque. */
function localizedEntryShape(body: string): LocalizedEntry {
  const value: unknown = JSON.parse(body);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !('localized' in value) ||
    typeof value.localized !== 'object' ||
    value.localized === null ||
    !('content' in value.localized) ||
    typeof value.localized.content !== 'object' ||
    value.localized.content === null ||
    Array.isArray(value.localized.content)
  ) {
    throw new TypeError('Localized content response is not an entry with an id and body');
  }
  // SAFETY: the wire envelope is checked above; the content API supplies the remaining entry fields.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  return value as LocalizedEntry;
}

async function readTransport<T>(pending: Promise<T>): Promise<T> {
  try {
    return await pending;
  } catch (error) {
    throw new APIClientError(error instanceof Error ? error.message : String(error), ErrorCodes.FETCH_ERROR, {
      kind: 'network',
    });
  }
}

/**
 * A write refused by a backend that bounds a page's size (413 naming the page as the limit) or its memory (503 with
 * Retry-After), as the write's failure reason; nothing was written, so the editor keeps the edits.
 */
function writeRefusal(
  response: Response,
  body: Partial<APIError> | null,
): { reason: 'page_too_large' | 'busy'; error: Error } | undefined {
  const error = body?.error;
  const message = typeof error?.message === 'string' ? error.message : response.statusText;
  if (response.status === 413 && error?.details?.limit === 'page') {
    return { reason: 'page_too_large', error: new Error(message) };
  }
  if (response.status === 503 && response.headers.has('Retry-After'))
    return { reason: 'busy', error: new Error(message) };
  return undefined;
}

export class ContentAPIClient {
  private baseUrl: string;
  private fetch: typeof fetch;

  constructor(options: ContentAPIClientOptions = {}) {
    // Bind fetch to maintain its context
    if (options.fetch) {
      this.fetch = options.fetch;
    } else if (typeof globalThis !== 'undefined' && globalThis.fetch) {
      // Use globalThis for better compatibility
      this.fetch = globalThis.fetch.bind(globalThis);
    } else {
      this.fetch = fetch;
    }
    this.baseUrl = options.baseUrl || '/__conloca/api';
  }

  private encodeAssetPath(path: string): string {
    return path
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
  }

  private async fetchAPI<T>(
    url: string,
    options?: RequestInit,
    refused?: (response: Response, body: Partial<APIError> | null) => T | undefined,
  ): Promise<T> {
    const response = await this.fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
    });

    if (!response.ok) {
      const message = `API error: ${response.status} ${response.statusText}`;
      // A failed read keeps its HTTP status, as `readEntry` does; callers of a write word a plain Error themselves.
      const failure = options
        ? new Error(message)
        : new APIClientError(message, ErrorCodes.FETCH_ERROR, { status: response.status });
      let errorData: any;
      try {
        errorData = await response.json();
      } catch {
        // If JSON parsing fails, throw generic error
        throw failure;
      }

      const answer = refused?.(response, errorData);
      if (answer !== undefined) return answer;

      // Check if it's an APIError format
      if (errorData?.error?.code) {
        const apiError = errorData as APIError;

        // Special handling for stale writes
        if (apiError.error.code === ErrorCodes.STALE_WRITE) {
          throw new StaleWriteError({
            code: apiError.error.code,
            message: apiError.error.message,
            currentEtag: apiError.error.details?.currentEtag,
          });
        }

        // Create a proper error with code and details
        // SAFETY: a code this package does not know stays as the server sent it; callers only compare codes.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
        const error = new APIClientError(apiError.error.message, apiError.error.code as ErrorCode, {
          ...apiError.error.details,
          status: response.status,
        });
        throw error;
      }

      // Fallback for non-standard error responses
      throw failure;
    }

    return (await response.json()) as Promise<T>;
  }

  private async readEntry<T>(url: string, label: string, decode: (body: string) => T): Promise<T | null> {
    // Validate configuration before classifying a rejected fetch. Keep relative URLs unchanged for the browser.
    void new URL(url, 'http://localhost');
    try {
      const response = await readTransport(this.fetch(url));
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        // Preserve the HTTP status so cached recovery cannot hide an access refusal.
        throw new APIClientError(`Failed to fetch ${label}: ${response.statusText}`, ErrorCodes.FETCH_ERROR, {
          status: response.status,
        });
      }
      return decode(await readTransport(response.text()));
    } catch (error) {
      console.error(`Error fetching ${label}:`, error);
      throw error;
    }
  }

  getContent(id: string): Promise<ContentEntry | null> {
    return this.readEntry(`${this.baseUrl}/content/${id}`, 'content', contentEntryShape);
  }

  /** The manifest without bodies; this base derives it from the complete entry. */
  async getContentManifest(id: string): Promise<ContentManifest | null> {
    const entry = await this.getContent(id);
    if (!entry) return null;
    const locales = Object.fromEntries(
      Object.entries(entry.locales).map(([locale, localized]) => {
        const { content: _, ...version } = localized;
        return [locale, version];
      }),
    );
    return { ...entry, locales };
  }

  /** Read the complete manifest together with one body at the same revision, when the transport supports it. */
  getPageSnapshot?(id: string, locale: string): Promise<PageSnapshot | null>;

  /** Read one body for an already known manifest. */
  getLocalizedWithManifest(manifest: ContentManifest, locale: string): Promise<LocalizedEntry | null> {
    return this.getLocalized(manifest.id, locale);
  }

  getLocalized(id: string, locale: string, options: GetLocalizedOptions = {}): Promise<LocalizedEntry | null> {
    const params = new URLSearchParams();
    if (options.ownWrite) params.set('ownWrite', options.ownWrite);
    if (options.editor) params.set('editor', '1');
    const query = params.size > 0 ? `?${params.toString()}` : '';
    return this.readEntry(`${this.baseUrl}/content/${id}/${locale}${query}`, 'localized content', localizedEntryShape);
  }

  /** The base and the replaced version of a clobbered save, for Restore; null once dismissed. */
  async getClobbered(
    id: string,
    locale: string,
    etag: string,
  ): Promise<{ base: UpdateLocaleInput['data']; saved: UpdateLocaleInput['data'] } | null> {
    const response = await this.fetch(`${this.baseUrl}/content/${id}/${locale}/clobbered/${encodeURIComponent(etag)}`);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Failed to fetch clobbered version: ${response.statusText}`);
    // SAFETY: the server's clobbered route answers 200 only with the stored record's base and saved data.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
    return (await response.json()) as { base: UpdateLocaleInput['data']; saved: UpdateLocaleInput['data'] };
  }

  async dismissClobbered(id: string, locale: string, etag: string): Promise<void> {
    const response = await this.fetch(`${this.baseUrl}/content/${id}/${locale}/clobbered/${encodeURIComponent(etag)}`, {
      method: 'DELETE',
    });
    if (!response.ok) throw new Error(`Failed to dismiss clobbered version: ${response.statusText}`);
  }

  async createContent(data: CreateContentInput): Promise<CreateResult> {
    return this.fetchAPI<CreateResult>(
      `${this.baseUrl}/content`,
      { method: 'POST', body: JSON.stringify(data) },
      (response, body) => {
        const refused = writeRefusal(response, body);
        return refused && { success: false, ...refused };
      },
    );
  }

  async updateLocalized(input: UpdateLocaleInput): Promise<UpdateResult> {
    const { id, locale, data, etag } = input;
    const params = new URLSearchParams({ locale, etag });
    return this.fetchAPI<UpdateResult>(
      `${this.baseUrl}/content/${id}?${params.toString()}`,
      { method: 'PUT', body: JSON.stringify(data) },
      (response, body) => {
        const refused = writeRefusal(response, body);
        return refused && { success: false, ...refused };
      },
    );
  }

  /** Adds a language the entry does not have yet, under its id and name; refusals answer as a create's do. */
  async addLocale(input: AddLocaleInput): Promise<AddLocaleResult> {
    const { id, ...body } = input;
    return this.fetchAPI<AddLocaleResult>(
      `${this.baseUrl}/content/${id}/locales`,
      { method: 'POST', body: JSON.stringify(body) },
      (response, refusal) => {
        const refused = writeRefusal(response, refusal);
        return refused && { success: false, ...refused };
      },
    );
  }

  async deleteContent(id: string, etag: string): Promise<DeleteResult> {
    return this.fetchAPI<DeleteResult>(`${this.baseUrl}/content/${id}`, {
      method: 'DELETE',
      headers: {
        'If-Match': etag,
      },
    });
  }

  async deleteLocalized(input: { id: string; locale: string; etag: string }): Promise<DeleteResult> {
    return this.fetchAPI<DeleteResult>(`${this.baseUrl}/content/${input.id}?locale=${input.locale}`, {
      method: 'DELETE',
      headers: {
        'If-Match': input.etag,
      },
    });
  }

  // Site operations
  async getSitePages(site: string, locale?: string): Promise<ContentListResult> {
    const url = locale ? `${this.baseUrl}/${site}/pages?locale=${locale}` : `${this.baseUrl}/${site}/pages`;
    return this.fetchAPI<ContentListResult>(url);
  }

  async getPageByPathname(site: string, pathname: string, locale?: string): Promise<ContentManifest | null> {
    try {
      const url = locale
        ? `${this.baseUrl}/sites/${site}/pathname${pathname}?locale=${locale}`
        : `${this.baseUrl}/sites/${site}/pathname${pathname}`;
      const response = await this.fetch(url);
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch page: ${response.statusText}`);
      }
      return (await response.json()) as ContentManifest;
    } catch (error) {
      console.error('Error fetching page by pathname:', error);
      throw error;
    }
  }

  async isPathnameAvailable(site: string, pathname: string, excludeId?: string, locale?: string): Promise<boolean> {
    const params = new URLSearchParams({
      pathname,
      ...(excludeId && { excludeId }),
      ...(locale && { locale }),
    });

    const response = await this.fetch(`${this.baseUrl}/${site}/pathname-available?${params}`);
    if (!response.ok) {
      throw new Error(`Failed to check pathname availability: ${response.statusText}`);
    }

    const data = (await response.json()) as { available: boolean };
    return data.available;
  }

  async movePage(site: string, id: string, pathname: string, locale: string, etag: string): Promise<MoveResult> {
    return this.fetchAPI<MoveResult>(
      `${this.baseUrl}/${site}/move`,
      { method: 'POST', body: JSON.stringify({ id, pathname, locale, etag }) },
      (response, body) => {
        const refused = writeRefusal(response, body);
        return refused && { moved: false, ...refused };
      },
    );
  }

  // Fragment operations
  async getFragments(collection?: string, locale?: string): Promise<ContentListResult> {
    const params = new URLSearchParams();
    if (collection) params.set('collection', collection);
    if (locale) params.set('locale', locale);

    const url = `${this.baseUrl}/fragments${params.toString() ? `?${params}` : ''}`;
    return this.fetchAPI<ContentListResult>(url);
  }

  async getFragmentByName(name: string, collection?: string, locale?: string): Promise<ContentManifest | null> {
    try {
      const params = new URLSearchParams();
      if (collection) params.set('collection', collection);
      if (locale) params.set('locale', locale);

      const url = `${this.baseUrl}/fragments/${name}${params.toString() ? `?${params}` : ''}`;
      const response = await this.fetch(url);
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch fragment: ${response.statusText}`);
      }
      return (await response.json()) as ContentManifest;
    } catch (error) {
      console.error('Error fetching fragment by name:', error);
      throw error;
    }
  }

  /** The pages and fragments that place the fragment `id`, in every language; fails when one cannot be read. */
  async getFragmentUsage(id: string): Promise<AssetUsage[]> {
    const response = await this.fetchAPI<{ usage: AssetUsage[] }>(
      `${this.baseUrl}/fragments/usage/${encodeURIComponent(id)}`,
    );
    return response.usage;
  }

  // Data operations
  async getData(collection?: string, locale?: string): Promise<ContentListResult> {
    const params = new URLSearchParams();
    if (collection) params.set('collection', collection);
    if (locale) params.set('locale', locale);

    const url = `${this.baseUrl}/data${params.toString() ? `?${params}` : ''}`;
    return this.fetchAPI<ContentListResult>(url);
  }

  async getDataByName(name: string, collection: string, locale?: string): Promise<ContentManifest | null> {
    try {
      const params = new URLSearchParams();
      params.set('collection', collection);
      if (locale) params.set('locale', locale);

      const url = `${this.baseUrl}/data/${name}?${params}`;
      const response = await this.fetch(url);
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch data entry: ${response.statusText}`);
      }
      return (await response.json()) as ContentManifest;
    } catch (error) {
      console.error('Error fetching data entry by name:', error);
      throw error;
    }
  }

  async isDataNameAvailable(name: string, collection: string, excludeId?: string): Promise<boolean> {
    const params = new URLSearchParams({
      name,
      collection,
      ...(excludeId && { excludeId }),
    });

    const response = await this.fetch(`${this.baseUrl}/data/name-available?${params}`);
    if (!response.ok) {
      throw new Error(`Failed to check data name availability: ${response.statusText}`);
    }

    const data = (await response.json()) as { available: boolean };
    return data.available;
  }

  async getDataCollections(): Promise<string[]> {
    const response = await this.fetchAPI<{ collections: string[] }>(`${this.baseUrl}/data/collections`);
    return response.collections;
  }

  // Global operations
  async listAllContent(filters?: GlobalFilters): Promise<ContentListResult> {
    const params = new URLSearchParams();
    if (filters?.site) params.set('site', filters.site);
    if (filters?.collection) params.set('collection', filters.collection);
    if (filters?.locales?.length) params.set('locales', filters.locales.join(','));
    if (filters?.type) params.set('type', filters.type);
    if (filters?.published !== undefined) params.set('published', String(filters.published));
    if (filters?.kind) params.set('kind', filters.kind);
    if (filters?.localization) params.set('localization', filters.localization);
    if (filters?.missingLocales?.length) params.set('missingLocales', filters.missingLocales.join(','));

    const url = `${this.baseUrl}/content${params.toString() ? `?${params}` : ''}`;
    return this.fetchAPI<ContentListResult>(url);
  }

  async findUntranslatedContent(
    targetLocale: string,
    excludeSites?: string[],
    includeUnpublished?: boolean,
  ): Promise<ContentListResult> {
    const params = new URLSearchParams();
    if (excludeSites?.length) params.set('excludeSites', excludeSites.join(','));
    if (includeUnpublished) params.set('includeUnpublished', 'true');

    const url = `${this.baseUrl}/untranslated/${targetLocale}${params.toString() ? `?${params}` : ''}`;
    return this.fetchAPI<ContentListResult>(url);
  }

  async getSitesConfig(): Promise<SitesConfig> {
    return this.fetchAPI<SitesConfig>(`${this.baseUrl}/sites`);
  }

  // Batch operations
  async batchUpdate(operations: UpdateLocaleInput[]): Promise<BatchResult> {
    return this.fetchAPI<BatchResult>(`${this.baseUrl}/content/batch`, {
      method: 'POST',
      body: JSON.stringify({ operations }),
    });
  }

  // Git operations
  async getGitStatus(): Promise<GitStatus> {
    return this.fetchAPI<GitStatus>(`${this.baseUrl}/git/status`);
  }

  async commitChanges(message?: string): Promise<GitCommitResult> {
    return this.fetchAPI<GitCommitResult>(`${this.baseUrl}/git/commit`, {
      method: 'POST',
      body: JSON.stringify(message ? { message } : {}),
    });
  }

  async pushChanges(): Promise<GitPushResult> {
    return this.fetchAPI<GitPushResult>(`${this.baseUrl}/git/push`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async pullChanges(): Promise<GitPullResult> {
    return this.fetchAPI<GitPullResult>(`${this.baseUrl}/git/pull`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  // Asset operations
  async listAssets(): Promise<{ assets: AssetEntry[] }> {
    return this.fetchAPI<{ assets: AssetEntry[] }>(`${this.baseUrl}/assets`);
  }

  /** An asset by its path from the assets root: `trip/beach.png`, or `beach.png` for one at the top. */
  async getAsset(path: string): Promise<AssetEntry | null> {
    try {
      const response = await this.fetch(`${this.baseUrl}/assets/meta/${this.encodeAssetPath(path)}`);
      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch asset: ${response.statusText}`);
      }
      return (await response.json()) as AssetEntry;
    } catch (error) {
      console.error('Error fetching asset:', error);
      throw error;
    }
  }

  async uploadAsset(formData: FormData): Promise<AssetEntry> {
    const response = await this.fetch(`${this.baseUrl}/assets/upload`, {
      method: 'POST',
      body: formData,
      // No Content-Type header — browser sets multipart boundary automatically
    });

    if (!response.ok) {
      let errorData: { error?: { message?: string } } | undefined;
      try {
        errorData = (await response.json()) as { error?: { message?: string } };
      } catch {
        // ignore
      }
      throw new Error(errorData?.error?.message || `Upload failed: ${response.status} ${response.statusText}`);
    }

    return (await response.json()) as AssetEntry;
  }

  async importAssetUrl(url: string, alt?: string, folder?: string): Promise<AssetEntry> {
    return this.fetchAPI<AssetEntry>(`${this.baseUrl}/assets/import-url`, {
      method: 'POST',
      body: JSON.stringify({ url, alt, folder }),
    });
  }

  /** Delete the asset at a path from the assets root, as `getAsset` takes it. */
  async deleteAsset(path: string): Promise<{ success: boolean }> {
    return this.fetchAPI<{ success: boolean }>(`${this.baseUrl}/assets/meta/${this.encodeAssetPath(path)}`, {
      method: 'DELETE',
    });
  }

  // Folder operations
  async listFolder(path = '/'): Promise<FolderListing> {
    const params = new URLSearchParams({ path });
    return this.fetchAPI<FolderListing>(`${this.baseUrl}/assets/folders?${params}`);
  }

  async createFolder(path: string): Promise<void> {
    await this.fetchAPI<{ success: true }>(`${this.baseUrl}/assets/folders`, {
      method: 'POST',
      body: JSON.stringify({ path }),
    });
  }

  // Asset metadata operations
  /**
   * Merge alt text and tags onto the asset at a path from the assets root, as `getAsset` takes it. `base`, the values
   * the editor loaded, lets a server refuse a changed field someone else changed meanwhile: a write error whose
   * details carry the asset as it stands (`current`).
   */
  async updateAssetMetadata(
    path: string,
    updates: AssetMetadataPatch,
    base?: { alt: string | null; tags: string[] | null },
  ): Promise<AssetEntry> {
    return this.fetchAPI<AssetEntry>(`${this.baseUrl}/assets/meta/${this.encodeAssetPath(path)}`, {
      method: 'PATCH',
      body: JSON.stringify(base === undefined ? updates : { ...updates, base }),
    });
  }

  /** The content that links to the asset at a path from the assets root, as `getAsset` takes it. */
  async getAssetUsage(path: string): Promise<AssetUsage[]> {
    const response = await this.fetchAPI<{ usage: AssetUsage[] }>(
      `${this.baseUrl}/assets/usage/${this.encodeAssetPath(path)}`,
    );
    return response.usage;
  }

  // Move assets between folders
  async moveAssets(
    filenames: string[],
    sourceFolder: string,
    targetFolder: string,
  ): Promise<{ success: boolean; moved?: number; error?: string }> {
    return this.fetchAPI<{ success: boolean; moved?: number; error?: string }>(`${this.baseUrl}/assets/move`, {
      method: 'POST',
      body: JSON.stringify({ filenames, sourceFolder, targetFolder }),
    });
  }

  // Get folder tree structure
  async getFolderTree(): Promise<{ tree: FolderTreeNode[] }> {
    return this.fetchAPI<{ tree: FolderTreeNode[] }>(`${this.baseUrl}/assets/folder-tree`);
  }

  // Auth operations
  async getCurrentUser(): Promise<{ authenticated: boolean; user?: { email: string; sub: string } }> {
    const response = await this.fetch(`${this.baseUrl}/auth/user`);
    if (!response.ok) {
      return { authenticated: false };
    }
    return response.json() as Promise<{ authenticated: boolean; user?: { email: string; sub: string } }>;
  }
}

// Custom error for API responses
export class APIClientError extends Error {
  constructor(
    message: string,
    public code: ErrorCode,
    public details?: any,
  ) {
    super(message);
    this.name = 'APIClientError';
  }
}

/**
 * Transport and service failures can be retried while keeping a cached copy.
 * Access refusals, malformed responses and conflicts stay terminal.
 */
export function isRetryableReadFailure(error: unknown): error is APIClientError {
  if (!(error instanceof APIClientError) || error.code !== ErrorCodes.FETCH_ERROR) return false;
  const details: unknown = error.details;
  if (!details || typeof details !== 'object') return false;
  if ('kind' in details && details.kind === 'network') return true;
  return 'status' in details && typeof details.status === 'number' && details.status >= 500 && details.status < 600;
}

// Custom error for stale writes
export class StaleWriteError extends APIClientError {
  constructor(public data: { code: ErrorCode; message: string; currentEtag?: string }) {
    super(data.message, data.code, { currentEtag: data.currentEtag });
    this.name = 'StaleWriteError';
  }

  get currentEtag(): string | undefined {
    return this.details?.currentEtag;
  }
}
