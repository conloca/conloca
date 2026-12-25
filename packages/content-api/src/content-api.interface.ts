import type { Data } from './data.js';
import type { Fragments } from './fragments.js';
import type { Site } from './site.js';
import type {
  AddLocaleInput,
  AddLocaleResult,
  BatchResult,
  ContentEntry,
  ContentManifest,
  CreateContentInput,
  CreateResult,
  DeleteLocaleInput,
  DeleteResult,
  FindOptions,
  GetLocalizedOptions,
  GlobalFilters,
  LocalizedEntry,
  SitesConfig,
  UpdateLocaleInput,
  UpdateResult,
} from './types.js';

/**
 * Content API Interface
 *
 * Provides a unified interface for content operations across different storage backends.
 *
 * ## Indexing and Caching
 *
 * Implementations should index content at startup for performance. However, since content
 * files can be modified externally (via git, text editors, etc.), implementations must:
 *
 * 1. Perform read-repair when files are invalid (e.g., VXJSON with incorrect field order)
 * 2. Handle files that were added after the initial indexing
 * 3. Update the index when files are repaired or discovered
 *
 * ## Read-Repair
 *
 * For file-based implementations, read-repair should:
 * - Fix missing dates (created, modified) of a file that has an id; a file without one is named by its path
 * - Ensure VXJSON files have "content" as the last field
 * - Update the index with repaired content
 * - Write the repaired file back to disk
 */
export interface ContentAPI {
  // Core content operations

  /**
   * Get content with all locales
   * @param id - The content ID
   * @returns The content entry with all locales, or null if not found
   */
  getContent(id: string): Promise<ContentEntry | null>;

  /**
   * Get content for a specific locale
   *
   * For file-based implementations:
   * - Should handle files added after initial indexing
   * - Should perform read-repair if the file is invalid
   * - Should update the index with discovered/repaired content
   *
   * @param id - The content ID
   * @param locale - The locale code
   * @returns The localized content entry, or null if not found
   */
  getLocalized(id: string, locale: string, options?: GetLocalizedOptions): Promise<LocalizedEntry | null>;

  /** The base and the replaced version of a clobbered save, parsed as a write sends them; null once dismissed. */
  getClobbered?(
    id: string,
    locale: string,
    etag: string,
  ): Promise<{ base: UpdateLocaleInput['data']; saved: UpdateLocaleInput['data'] } | null>;
  dismissClobbered?(id: string, locale: string, etag: string): Promise<void>;
  /** Whether this process's write `etag` is still on disk, as written or merged into a later version. */
  verifyOwnWrite?(id: string, locale: string, etag: string): Promise<{ survived: boolean }>;
  createContent(data: CreateContentInput): Promise<CreateResult>;
  updateLocalized(input: UpdateLocaleInput): Promise<UpdateResult>;
  /** Adds a language the entry does not have yet, keeping its id, name and collection; refuses one it has. */
  addLocale(input: AddLocaleInput): Promise<AddLocaleResult>;
  /** Deletes all locales. A `contentEtag` token requires the complete observed locale set to still match. */
  deleteContent(id: string, etag: string): Promise<DeleteResult>;
  deleteLocalized(input: DeleteLocaleInput): Promise<DeleteResult>; // Deletes single locale

  // Site, fragments, and data access (getters without arguments)
  getSite(siteName: string): Site | null; // Returns Site instance or null if not found (not for "fragments")
  readonly fragments: Fragments; // Property for shared content fragments
  readonly data: Data; // Property for structured data collections

  // Global operations
  listAllContent(filters?: GlobalFilters): Generator<ContentManifest>;
  findUntranslatedContent(targetLocale: string, options?: FindOptions): Generator<ContentManifest>;

  // Configuration
  readonly sitesConfig: SitesConfig;

  // Batch operations
  batchUpdate(operations: UpdateLocaleInput[]): Promise<BatchResult>;

  // Efficient streaming operations
  getContentAsBuffer(
    id: string,
    locale: string,
  ): Promise<{
    buffer: Uint8Array;
    etag: string;
    contentType: 'application/json' | 'text/mdx';
  } | null>;
}
