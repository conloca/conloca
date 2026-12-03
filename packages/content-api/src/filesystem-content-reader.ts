import { mkdir, open, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import matter from 'gray-matter';
import { type ContentIndex, duplicateIdMessage, unknownSiteMessage } from './content-index.js';
import { generateContentId } from './content-operations.js';
import {
  type ContentPathLayout,
  invalidLocaleMessage,
  parseContentPathLayout,
  parseLocaleFilename,
} from './content-path.js';
import { calculateEtagsFromMdxBuffer, findMdxContentStartPosition } from './etag-utils.js';
import { FRONT_MATTER, frontMatterOver, frontMatterText, withFrontMatterEnds } from './front-matter.js';
import type { VersionLog } from './served-versions.js';
import type {
  ContentData,
  ContentIdentity,
  ContentManifest,
  ContentMeta,
  LocaleFileData,
  LocalePathData,
  LocaleVersion,
  VXJSONFile,
} from './types.js';
import { atomicWriteFile } from './utils/atomic-write.js';
import { FileLockLostError, type HeldLock } from './utils/file-lock.js';
import { VXJSON } from './vxjson.js';

/** The owning API keeps the index, current version log and lock-protected writes. */
interface FileReadContext {
  readonly absoluteContentRoot: string;
  readonly absoluteMdxPagesRoot: string | undefined;
  readonly mdxPagesDefaultLocale: string;
  readonly mdxPagesSite: string;
  readonly mdxPagesCollection: string;
  readonly availableLocales: ReadonlySet<string>;
  readonly contentIndex: ContentIndex;
  readonly log: Pick<VersionLog, 'remember'>;
  readonly recordIndexProblem: (path: string, reason: string, message: string) => void;
  readonly moveLocked: (from: string, to: string) => Promise<boolean>;
  readonly writeRepairIfUnchanged: (path: string, readText: string, repaired: string) => Promise<void>;
}

// Type for parsed metadata from files
interface ParsedMetadata {
  id?: string;
  created?: string;
  modified?: string;
  publishAt?: string;
  unpublishAt?: string;
  pathname?: string;
  name?: string;
  previousPathnames?: Record<string, string>;
  meta?: ContentMeta;
  type?: 'puck' | 'mdx' | 'json';
  contentStartPos?: number;
  data?: ContentData['data']; // For data collection entries
}

interface MdxHeaderFields {
  id?: string;
  created?: string;
  modified?: string;
  publishAt?: string;
  unpublishAt?: string;
  meta: ContentMeta;
}

interface HeaderRead {
  filePath: string;
  bytesRead: number;
  relativePath: string;
  parts: string[];
}

interface ParsedHeader {
  read: HeaderRead;
  layout: ContentPathLayout;
  metadata: ParsedMetadata;
}

interface IndexedFileHeader {
  manifest: ContentManifest;
  locale: string;
  localeVersion: LocaleVersion;
  bytesRead: number;
  content?: ContentData;
}

type ReadRepair = {
  content: ContentData;
  etag: string;
  created: string;
  modified: string;
};

// Reusable TextDecoder instance - safe to reuse as it's stateless
export const textDecoder = new TextDecoder();

/**
 * Where the read repair moves a fragment saved straight into fragments/: the
 * folder the editor saves new fragments to, which every conlocaFragments(...)
 * call in a site's content config declares, so the moved fragment still builds.
 */
const REPAIRED_FRAGMENT_COLLECTION = 'fragments';

async function readFilePrefix(filePath: string, buffer: Uint8Array): Promise<number> {
  const handle = await open(filePath, 'r');
  try {
    return (await handle.read(buffer, 0, buffer.byteLength, 0)).bytesRead;
  } finally {
    await handle.close();
  }
}

/** Whether this buffer window is the delimiter, without reading past its bytes. */
function delimiterMatches(buffer: Uint8Array, offset: number, delimiter: Uint8Array): boolean {
  let match = true;
  for (let j = 0; j < delimiter.length; j++) {
    if (buffer[offset + j] !== delimiter[j]) {
      match = false;
      break;
    }
  }
  return match;
}

/** The existing parsed-metadata boundary shared by the MDX header and full-file reads. */
function mdxFrontMatterOf(frontmatter: matter.GrayMatterFile<string>['data']) {
  const { id, created, modified, publishAt, unpublishAt, name: _name, ...metaFields } = frontmatter;

  return {
    id,
    created,
    modified,
    publishAt,
    unpublishAt,
    // SAFETY: gray-matter yields the frontmatter as a plain object; every key left after the special fields is metadata.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
    meta: metaFields as ContentMeta,
  };
}

// Parse 4KB MDX content - extracts frontmatter from buffer
function parse4KBMDX(
  buffer: Uint8Array,
  bytesRead: number,
): MdxHeaderFields & {
  contentStartPos?: number; // Position where content starts (after second ---)
} {
  // Only convert to string what we need
  const partialContent = textDecoder.decode(buffer.subarray(0, bytesRead));
  // FRONT_MATTER keeps dates as written and opts out of gray-matter's memo cache. Same at every matter() call below.
  const { data: frontmatter } = matter(partialContent, FRONT_MATTER);

  // Find where content starts (after second ---)
  const delimiter = new TextEncoder().encode('---');
  let delimiterCount = 0;
  let contentStartPos = -1;

  for (let i = 0; i <= bytesRead - delimiter.length; i++) {
    const match = delimiterMatches(buffer, i, delimiter);
    if (match) {
      delimiterCount++;
      if (delimiterCount === 2) {
        // Skip past --- and newline
        contentStartPos = i + delimiter.length;
        while (contentStartPos < bytesRead && (buffer[contentStartPos] === 0x0a || buffer[contentStartPos] === 0x0d)) {
          contentStartPos++;
        }
        break;
      }
    }
  }

  // Extract special fields and treat the rest as metadata
  const { id, created, modified, publishAt, unpublishAt, meta } = mdxFrontMatterOf(frontmatter);

  return {
    id,
    created,
    modified,
    publishAt,
    unpublishAt,
    meta, // All other fields are metadata
    contentStartPos,
  };
}

/**
 * Why a page file's name gives no locale the content grammar reads: either it
 * names one the grammar refuses ('about.pt-br.vxjson') or it names none.
 */
function unreadablePageLocaleMessage(filename: string): string {
  const written = /^.+\.([^.]+)\.(?:mdx|vxjson)$/.exec(filename)?.[1];
  return written === undefined
    ? `Page file ${filename} has no locale in its name (<name>.<locale>.vxjson), so it is not indexed.`
    : `Page file ${filename} is not indexed. ${invalidLocaleMessage(written)}`;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Filesystem reads and index hydration, with repair writes delegated to the owning API. */
export class FileSystemContentReader {
  constructor(private readonly context: FileReadContext) {}

  /**
   * Hydrate the content index for this FileSystemContentAPI by scanning the
   * content root and running parseFileHeaderWithRepair on each file. This is
   * the legacy hydration path that preserves the filesystem read-repair
   * behavior (file renames, canonical-form rewrites, id/timestamp backfill).
   *
   * ContentIndex.indexAll(backend) is the backend-agnostic replacement for
   * content that is not on disk; this private method exists so FileSystemContentAPI
   * can keep its repair-on-read side effects until they are lifted onto a
   * dedicated FileSystemReaderBackend field.
   */
  async indexAllContent(): Promise<void> {
    // Also drops the previous problems: they describe an index that no longer exists.
    this.context.contentIndex.clear();

    const files = await this.scanContentFiles();
    const OPTIMAL_BATCH_SIZE = 1000;
    console.debug(`Indexing ${files.length} content files...`);

    // Which file claimed each id+locale — same guard ContentIndex.indexAll
    // carries. Without it a duplicated file merges into the first one's
    // locale slot and a page silently stops existing, and this legacy path
    // is the one every local dev server and Astro build hydrates through.
    const claimedBy = new Map<string, string>();

    // One 4KB buffer per file in a batch: the batch is read in parallel, so
    // two files sharing a buffer overwrite each other's bytes mid-parse.
    // parseFileHeaderWithRepair owns the buffer contract (reads up to 4096
    // bytes from offset 0).
    const buffers = Array.from({ length: Math.min(files.length, OPTIMAL_BATCH_SIZE) }, () => new Uint8Array(4096));

    for (let i = 0; i < files.length; i += OPTIMAL_BATCH_SIZE) {
      const batch = files.slice(i, i + OPTIMAL_BATCH_SIZE);
      // oxlint-disable-next-line no-await-in-loop -- finish this batch before the next batch reuses its buffers.
      await Promise.all(
        batch.map(async (filePath, batchIndex) => {
          try {
            const result = await this.parseFileHeaderWithRepair(filePath, buffers[batchIndex]);
            if (result) {
              // Same reason as the shared indexAll loop: a page under a site
              // sites.json does not declare would be filed nowhere and
              // silently vanish from every lookup and build.
              if (
                result.manifest.kind === 'page' &&
                result.manifest.site &&
                !this.context.contentIndex.hasSite(result.manifest.site)
              ) {
                this.context.recordIndexProblem(filePath, 'unknown-site', unknownSiteMessage(result.manifest.site));
                return;
              }
              const claim = `${result.manifest.id}::${result.localeVersion.locale}`;
              const claimant = claimedBy.get(claim);
              if (claimant !== undefined && claimant !== filePath) {
                this.context.recordIndexProblem(
                  filePath,
                  'duplicate-id',
                  duplicateIdMessage(result.manifest.id, result.localeVersion.locale, claimant),
                );
                return;
              }
              claimedBy.set(claim, filePath);
              this.context.contentIndex.addContent(result.manifest, result.localeVersion, result.content);
            }
          } catch (error) {
            console.error(`Failed to index ${filePath}: ${messageOf(error)}`);
            this.context.recordIndexProblem(filePath, 'index-error', messageOf(error));
          }
        }),
      );
    }
  }

  async parseFileHeaderWithRepair(
    originalFilePath: string,
    buffer: Uint8Array,
  ): Promise<{
    manifest: ContentManifest;
    locale: string;
    localeVersion: LocaleVersion;
    bytesRead: number;
    content?: ContentData;
  } | null> {
    let bytesRead = 0;
    const filePath = originalFilePath;

    try {
      bytesRead = await readFilePrefix(filePath, buffer);
    } catch (error) {
      console.error(`Error reading ${filePath}:`, error);
      throw error;
    }

    try {
      // Now parse the buffer content

      // Parse file to extract metadata
      const relativePath = filePath.replace(`${this.context.absoluteContentRoot}/`, '');
      const read: HeaderRead = {
        filePath, // Use a local variable that can be updated if file is renamed
        bytesRead,
        relativePath,
        parts: relativePath.split('/'),
      };

      // Determine site/collection structure
      let header: ParsedHeader | null;

      // Files under the optional mdxPagesRoot are kind:'page' + type:'mdx',
      // independent of the directory tree rooted at absoluteContentRoot. The
      // leading prefix is stripped here; locale lives as a directory segment
      // ({locale}/{slug}.mdx for non-default locales, {slug}.mdx at the root
      // for the default locale).
      if (this.context.absoluteMdxPagesRoot && read.filePath.startsWith(`${this.context.absoluteMdxPagesRoot}/`)) {
        header = this.mdxPageHeader(read, buffer);
      } else if (read.parts[0] === 'fragments') {
        header = await this.fragmentHeader(read, buffer);
      } else if (read.parts[0] === 'data') {
        header = this.dataHeader(read, buffer);
      } else {
        header = this.pageHeader(read, buffer);
      }
      if (!header) return null;
      const parsedData = header.metadata;

      // Check if the file is missing required fields
      const needsRepair = !parsedData.id || !parsedData.created || !parsedData.modified;

      // Extract or generate ID
      const id = parsedData.id || generateContentId();
      const localeVersion = this.localeVersionForHeader(header);
      const manifest = this.manifestForHeader(header, id, localeVersion);

      // Check if we need to repair the file first (missing required fields)
      if (needsRepair) {
        return await this.repairedHeader(header, manifest, localeVersion);
      }
      return await this.completeHeader(header, buffer, manifest, localeVersion);
    } catch (error) {
      console.error(`Error indexing ${originalFilePath}: ${messageOf(error)}`);
      this.context.recordIndexProblem(originalFilePath, 'parse-failed', messageOf(error));
      return null;
    }
  }

  /**
   * Perform read-repair by writing back the file with missing fields
   * This ensures stable IDs and timestamps across restarts
   */
  private async performReadRepair(
    filePath: string,
    manifest: ContentManifest,
  ): Promise<{
    content: ContentData;
    etag: string;
    created: string;
    modified: string;
  } | null> {
    try {
      const now = new Date().toISOString();

      if (manifest.type === 'mdx') {
        return await this.repairMdxFile(filePath, manifest, now);
      }
      return await this.repairVxjsonFile(filePath, manifest, now);
    } catch (error) {
      console.error(`Failed to perform read-repair on ${filePath}:`, error);
      return null;
    }
  }

  async scanContentFiles(): Promise<string[]> {
    const files: string[] = [];
    const contentRoot = this.context.absoluteContentRoot;

    async function scan(dir: string, inDataDir = false) {
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = join(dir, entry.name);
          if (entry.isDirectory()) {
            // Check if we're entering the data/ directory
            const isDataDir = dir === contentRoot && entry.name === 'data';
            // oxlint-disable-next-line no-await-in-loop -- finish the current subtree before the next entry, preserving depth-first discovery.
            await scan(fullPath, inDataDir || isDataDir);
          } else if (entry.isFile()) {
            // Include .vxjson and .mdx files everywhere
            // Include .json files only in the data/ directory
            if (entry.name.endsWith('.vxjson') || entry.name.endsWith('.mdx')) {
              files.push(fullPath);
            } else if (inDataDir && entry.name.endsWith('.json')) {
              files.push(fullPath);
            }
          }
        }
      } catch {
        // Directory doesn't exist yet
      }
    }

    await scan(this.context.absoluteContentRoot);

    // Also scan mdxPagesRoot for .mdx files when the second root is configured.
    // Supports projects that store mdx-type pages outside the main content
    // tree (the rendering pipeline that consumes them is the project's choice).
    //
    // Skip the second scan when mdxPagesRoot is the same as contentRoot OR
    // nested inside it — the first scan already walked those files, and a
    // second pass would push every `.mdx` onto `files` twice. The nested case
    // is the documented Starlight pattern (`contentRoot: './src/content'`,
    // `mdxPagesRoot: './src/content/docs'`), so the prefix check matters in
    // practice.
    if (
      this.context.absoluteMdxPagesRoot &&
      this.context.absoluteMdxPagesRoot !== this.context.absoluteContentRoot &&
      !this.context.absoluteMdxPagesRoot.startsWith(`${this.context.absoluteContentRoot}/`)
    ) {
      async function scanMdxPages(dir: string) {
        try {
          const entries = await readdir(dir, { withFileTypes: true });
          for (const entry of entries) {
            const fullPath = join(dir, entry.name);
            if (entry.isDirectory()) {
              // oxlint-disable-next-line no-await-in-loop -- finish the current subtree before the next entry, preserving depth-first discovery.
              await scanMdxPages(fullPath);
            } else if (entry.isFile() && entry.name.endsWith('.mdx')) {
              files.push(fullPath);
            }
          }
        } catch {
          // Directory doesn't exist yet
        }
      }
      await scanMdxPages(this.context.absoluteMdxPagesRoot);
    }

    return files;
  }

  getFilePath(manifest: ContentIdentity, { locale, name, pathname }: LocalePathData): string {
    if (manifest.kind === 'fragment') {
      const ext = manifest.type === 'mdx' ? 'mdx' : 'vxjson';
      return join(this.context.absoluteContentRoot, 'fragments', manifest.collection, `${name}.${locale}.${ext}`);
    }
    if (manifest.kind === 'data') {
      return join(this.context.absoluteContentRoot, 'data', manifest.collection, `${name}.${locale}.json`);
    }
    if (manifest.kind === 'page' && pathname) {
      const path = this.pageFilePath(manifest, locale, pathname);
      if (path !== null) return path;
    }
    throw new Error(`Invalid manifest: ${JSON.stringify(manifest, null, 2)}`);
  }

  /**
   * Parse a file path back into its components for checking against the path index
   * Returns null if the path doesn't match expected patterns
   */
  parseFilePath(filePath: string): ContentPathLayout | null {
    // Files under mdxPagesRoot are kind:'page' + type:'mdx' regardless of
    // their position relative to absoluteContentRoot. Mirror the parsing
    // performed in parseFileHeaderWithRepair so both code paths agree on
    // the derived (pathname, locale) tuple.
    if (this.context.absoluteMdxPagesRoot && filePath.startsWith(`${this.context.absoluteMdxPagesRoot}/`)) {
      const mdxRelativePath = filePath.replace(`${this.context.absoluteMdxPagesRoot}/`, '');
      const mdxParts = mdxRelativePath.split('/');
      const mdxFilename = mdxParts[mdxParts.length - 1];
      let locale: string;
      let pathname: string;

      const noLocaleMatch = mdxFilename.match(/^(.+)\.mdx$/);
      if (!noLocaleMatch) return null;
      mdxParts[mdxParts.length - 1] = noLocaleMatch[1];

      // Membership-based locale detection — mirrors parseFileHeaderWithRepair
      // so both paths classify the same file identically.
      if (mdxParts.length > 1 && this.context.availableLocales.has(mdxParts[0])) {
        locale = mdxParts[0];
        const slugParts = mdxParts.slice(1);
        pathname =
          slugParts[slugParts.length - 1] === 'index'
            ? `/${slugParts.slice(0, -1).join('/')}`
            : `/${slugParts.join('/')}`;
      } else {
        locale = this.context.mdxPagesDefaultLocale;
        pathname =
          mdxParts[mdxParts.length - 1] === 'index' ? `/${mdxParts.slice(0, -1).join('/')}` : `/${mdxParts.join('/')}`;
      }

      return {
        kind: 'page',
        site: this.context.mdxPagesSite,
        collection: this.context.mdxPagesCollection,
        pathname,
        locale,
      };
    }

    // Everything under the primary content root shares ONE grammar with the
    // header parser and every other reader (content-path.ts) — including the
    // `index` -> parent-pathname rule this method used to skip. Missing it made
    // reindex look up `/index`, never find the entry the indexer had filed under
    // `/`, and leave a deleted index page in the index forever.
    return parseContentPathLayout(filePath.replace(`${this.context.absoluteContentRoot}/`, ''));
  }

  /**
   * Reads and parses one locale file, with its text and bytes. Under the caller's `lock` a file needing repair is
   * repaired on disk; without one (a plain read) the repair is written only if the lock is free at once and the file
   * is still as read, else it is served from memory.
   */
  async readLocaleFile(
    filePath: string,
    locale: string,
    opts: { lock?: HeldLock } = {},
  ): Promise<(LocaleFileData & { text: string; bytes: Uint8Array }) | null> {
    try {
      const buffer = await readFile(filePath);
      const content = textDecoder.decode(buffer);
      let read = this.localeDataOf(filePath, locale, buffer, content);

      if (!read) {
        // File needs repair - parse it and rewrite in correct format
        const data = JSON.parse(content);
        const repairedData: VXJSONFile = {
          id: data.id,
          type: data.type,
          created: data.created,
          modified: data.modified,
          publishAt: data.publishAt,
          unpublishAt: data.unpublishAt,
          previousPathnames: data.previousPathnames,
          meta: data.meta || {},
          content: data.content || {},
        };

        // Rewrite file with correct format
        const repairedJson = VXJSON.serialize(repairedData);
        if (opts.lock) {
          await opts.lock.assertHeld();
          await atomicWriteFile(filePath, repairedJson);
        } else {
          await this.context.writeRepairIfUnchanged(filePath, content, repairedJson);
        }

        read = this.localeDataOf(filePath, locale, Buffer.from(repairedJson, 'utf-8'), repairedJson);
        if (!read) {
          throw new Error(`Failed to repair VXJSON file: ${filePath}`);
        }
        console.log(`Repaired VXJSON file: ${filePath}`);
      }

      // The served version, so a write built on it can later be merged against it.
      this.context.log.remember(filePath, read.etag, read.text);
      return read;
    } catch (error) {
      // A write holding the lock must answer write_error, not read a lost lock as a missing file.
      if (error instanceof FileLockLostError) throw error;
      return null;
    }
  }

  /** Parses one locale file's bytes; null for a page whose `content` is not its last key, which needs a repair. */
  localeDataOf(
    filePath: string,
    locale: string,
    buffer: Uint8Array,
    content: string,
  ): (LocaleFileData & { text: string; bytes: Uint8Array }) | null {
    if (filePath.endsWith('.mdx')) {
      return this.mdxLocaleData(locale, buffer, content);
    }

    // Parse JSON data first to determine type
    const data = JSON.parse(content);

    // Handle JSON data files (type: 'json') separately - they use simple etag
    if (data.type === 'json') {
      const etag = VXJSON.calculateSimpleEtag(buffer);

      const result: LocaleFileData = {
        locale,
        etag,
        created: data.created,
        modified: data.modified,
        meta: data.meta || {},
        content: { data: data.data || {} },
      };

      // Only add optional fields if they exist
      if (data.publishAt !== undefined) {
        result.publishAt = data.publishAt;
      }
      if (data.unpublishAt !== undefined) {
        result.unpublishAt = data.unpublishAt;
      }

      return { ...result, text: content, bytes: buffer };
    }

    // For VXJSON (puck pages), calculate ETags with meta/content split
    const etagResult = VXJSON.calculateETags(buffer);
    if (!etagResult.success) return null;

    const etag = etagResult.contentEtag ? `${etagResult.metaEtag}.${etagResult.contentEtag}` : etagResult.metaEtag;

    const result: LocaleFileData = {
      locale,
      etag,
      created: data.created,
      modified: data.modified,
      meta: data.meta || {},
      content: data.content || {},
    };

    // Only add optional fields if they exist
    if (data.publishAt !== undefined) {
      result.publishAt = data.publishAt;
    }
    if (data.unpublishAt !== undefined) {
      result.unpublishAt = data.unpublishAt;
    }
    if (data.previousPathnames !== undefined) {
      result.previousPathnames = data.previousPathnames;
    }

    return { ...result, text: content, bytes: buffer };
  }

  private mdxLocaleData(
    locale: string,
    buffer: Uint8Array,
    content: string,
  ): LocaleFileData & { text: string; bytes: Uint8Array } {
    const { data: frontmatter, content: rawBody } = matter(content, FRONT_MATTER);
    // gray-matter leaves the blank line after the closing `---` on
    // the body. Strip leading newlines so the round-trip matches the
    // body the author wrote.
    const body = rawBody.replace(/^(?:\r?\n)+/, '');

    // Calculate etags from the file buffer
    const contentPos = findMdxContentStartPosition(buffer);

    const etags = calculateEtagsFromMdxBuffer(buffer, contentPos);
    const etag = `${etags.metaEtag}.${etags.contentEtag}`;

    // Extract special fields from frontmatter, everything else is metadata
    const { created, modified, meta } = mdxFrontMatterOf(frontmatter);

    // Body-only — frontmatter is server-owned and surfaced separately
    // via `meta` / `created` / `modified`. Returning the full file here
    // would let the editor round-trip the YAML block as body text, which
    // duplicates the frontmatter on disk when content is inserted above
    // it (proven on assets.mdx, 2026-05-11).
    const result: LocaleFileData = {
      locale,
      etag,
      created: created,
      modified: modified,
      meta,
      content: { mdx: body },
    };

    // Only add publish dates if they exist
    if (frontmatter.publishAt !== undefined) {
      result.publishAt = frontmatter.publishAt;
    }
    if (frontmatter.unpublishAt !== undefined) {
      result.unpublishAt = frontmatter.unpublishAt;
    }

    return { ...result, text: content, bytes: buffer };
  }

  private pageFilePath(manifest: ContentIdentity, locale: string, pathname: string): string | null {
    // For pages, derive path from pathname
    const basePath = pathname.replace(/^\//, '').replace(/\/$/, '') || 'index';

    // mdx-type pages live under absoluteMdxPagesRoot when configured.
    // The locale appears as a directory segment for non-default locales;
    // the default locale's files live at the root with no locale prefix.
    if (manifest.type === 'mdx' && this.context.absoluteMdxPagesRoot) {
      return locale === this.context.mdxPagesDefaultLocale
        ? join(this.context.absoluteMdxPagesRoot, `${basePath}.mdx`)
        : join(this.context.absoluteMdxPagesRoot, locale, `${basePath}.mdx`);
    }

    // Pages live under contentRoot/{site}/{collection}. When type:'mdx'
    // and no `mdxPages` path is configured for the site, the .mdx files
    // sit here alongside the .vxjson Puck pages — the layout chosen
    // when sites.json doesn't declare a separate `mdxPages` path.
    if (manifest.site) {
      const ext = manifest.type === 'mdx' ? 'mdx' : 'vxjson';
      return join(this.context.absoluteContentRoot, manifest.site, manifest.collection, `${basePath}.${locale}.${ext}`);
    }
    return null;
  }

  private async repairMdxFile(filePath: string, manifest: ContentManifest, now: string): Promise<ReadRepair | null> {
    let needsWrite = false;
    // Read the full MDX file
    const content = await readFile(filePath, 'utf-8');
    const parsed = matter(content, FRONT_MATTER);

    // Check for missing fields
    if (!parsed.data.id) {
      parsed.data.id = manifest.id;
      needsWrite = true;
    }
    if (!parsed.data.created) {
      parsed.data.created = now;
      needsWrite = true;
    }
    if (!parsed.data.modified) {
      parsed.data.modified = now;
      needsWrite = true;
    }

    if (needsWrite) {
      // Write back with updated frontmatter. Pass the parsed file
      // object, not the body string: stringify re-parses string inputs
      // through gray-matter's memo cache, which is a plain object — a
      // body equal to an Object.prototype member name ('toString',
      // 'valueOf', …) reads the prototype function back and crashes.
      // The file's own front matter lines and line ends stay as written; only the added keys are new.
      const fileYaml = frontMatterText(content);
      const updatedContent = withFrontMatterEnds(
        fileYaml,
        matter.stringify(parsed, parsed.data, frontMatterOver(fileYaml)),
      );
      await this.context.writeRepairIfUnchanged(filePath, content, updatedContent);
      console.log(`Repaired MDX file: ${filePath} (added missing fields)`);

      // Calculate ETags for the repaired MDX file
      const repairedBuffer = Buffer.from(updatedContent, 'utf-8');
      const closing = /\r?\n---\r?\n/.exec(updatedContent);
      const contentStartPos = closing === null ? 4 : closing.index + closing[0].length; // Position after frontmatter
      const etags = calculateEtagsFromMdxBuffer(repairedBuffer, contentStartPos);
      const etag = `${etags.metaEtag}.${etags.contentEtag}`;

      // Return the repaired data. Strip leading newlines so the
      // body matches what the author wrote — see `readLocaleFile`.
      return {
        content: { mdx: parsed.content.replace(/^\n+/, '') },
        etag,
        created: parsed.data.created,
        modified: parsed.data.modified || now,
      };
    }

    // For MDX or no repair needed, return null
    return null;
  }

  private async repairVxjsonFile(filePath: string, manifest: ContentManifest, now: string): Promise<ReadRepair | null> {
    let needsWrite = false;
    // Read the full JSON file
    const content = await readFile(filePath, 'utf-8');
    const data: VXJSONFile = JSON.parse(content);

    // Check for missing fields
    if (!data.id) {
      data.id = manifest.id;
      needsWrite = true;
    }
    if (!data.created) {
      data.created = now;
      needsWrite = true;
    }
    if (!data.modified) {
      data.modified = now;
      needsWrite = true;
    }

    // Always rewrite VXJSON files during repair to ensure correct field order
    needsWrite = true;

    if (needsWrite) {
      // Write back with VXJSON format
      const vxjsonData: VXJSONFile = {
        id: data.id,
        type: data.type,
        created: data.created,
        modified: data.modified,
        publishAt: data.publishAt,
        unpublishAt: data.unpublishAt,
        previousPathnames: data.previousPathnames,
        meta: data.meta || {},
        content: data.content || {},
      };
      const repairedJson = VXJSON.serialize(vxjsonData);
      await this.context.writeRepairIfUnchanged(filePath, content, repairedJson);
      console.log(`Repaired VXJSON file: ${filePath} (fixed field order or added missing fields)`);
      // Return the repaired data

      // Calculate ETags from the repaired JSON
      const repairedBuffer = Buffer.from(repairedJson, 'utf-8');
      const etagResult = VXJSON.calculateETags(repairedBuffer);

      if (!etagResult.success) {
        console.error(`Failed to calculate ETags after repair: ${filePath}`);
        return null;
      }

      const etag = etagResult.contentEtag ? `${etagResult.metaEtag}.${etagResult.contentEtag}` : etagResult.metaEtag;

      // Return the complete repaired data
      return {
        content: vxjsonData.content,
        etag,
        created: vxjsonData.created,
        modified: vxjsonData.modified,
      };
    }
    return null;
  }

  private mdxPageHeader(read: HeaderRead, buffer: Uint8Array): ParsedHeader | null {
    let locale = 'en';
    let pathname: string | undefined;
    let parsedData: ParsedMetadata = {};
    const kind = 'page';
    const site = this.context.mdxPagesSite;
    const collection = this.context.mdxPagesCollection;
    const mdxRelativePath = read.filePath.replace(`${this.context.absoluteMdxPagesRoot}/`, '');
    const mdxParts = mdxRelativePath.split('/');
    const mdxFilename = mdxParts[mdxParts.length - 1];

    const noLocaleMatch = mdxFilename.match(/^(.+)\.mdx$/);
    if (!noLocaleMatch) return null;
    mdxParts[mdxParts.length - 1] = noLocaleMatch[1];

    // A leading folder counts as a locale only when it's a configured
    // locale. A two-letter folder like `qa/` or `id/` is therefore
    // left in the slug, not silently classified as a language.
    if (mdxParts.length > 1 && this.context.availableLocales.has(mdxParts[0])) {
      locale = mdxParts[0];
      const slugParts = mdxParts.slice(1);
      pathname =
        slugParts[slugParts.length - 1] === 'index'
          ? `/${slugParts.slice(0, -1).join('/')}`
          : `/${slugParts.join('/')}`;
    } else {
      locale = this.context.mdxPagesDefaultLocale;
      pathname =
        mdxParts[mdxParts.length - 1] === 'index' ? `/${mdxParts.slice(0, -1).join('/')}` : `/${mdxParts.join('/')}`;
    }

    parsedData = parse4KBMDX(buffer, read.bytesRead);
    return { read, layout: { kind, site, collection, locale, pathname }, metadata: parsedData };
  }

  private async placeDirectFragment(read: HeaderRead, buffer: Uint8Array): Promise<string> {
    // Keep the direct layout unless the repair move succeeds.
    let collection = '';
    const filename = read.parts[1];

    // Create the repair folder if it doesn't exist
    const repairDir = join(this.context.absoluteContentRoot, 'fragments', REPAIRED_FRAGMENT_COLLECTION);
    try {
      await mkdir(repairDir, { recursive: true });
    } catch {
      // Directory might already exist, that's fine
    }

    // Move the file to the repair folder
    const newFilePath = join(repairDir, filename);

    try {
      if (await this.context.moveLocked(read.filePath, newFilePath)) {
        console.log(`Repaired: Moved ${filename} to fragments/${REPAIRED_FRAGMENT_COLLECTION}/ collection`);

        // The file now uses the repaired collection layout.
        collection = REPAIRED_FRAGMENT_COLLECTION;
        read.filePath = newFilePath;

        // Update relativePath and parts for the new file path
        read.relativePath = read.filePath.replace(`${this.context.absoluteContentRoot}/`, '');
        read.parts = read.relativePath.split('/');

        read.bytesRead = await readFilePrefix(read.filePath, buffer);
      } else {
        console.warn(
          `Cannot move ${filename} to fragments/${REPAIRED_FRAGMENT_COLLECTION}/: target file already exists`,
        );
      }
    } catch (moveError) {
      console.error(`Failed to move ${filename} to fragments/${REPAIRED_FRAGMENT_COLLECTION}/:`, moveError);
      // Continue processing with original file
      read.bytesRead = await readFilePrefix(read.filePath, buffer);
    }
    return collection;
  }

  private async renameUnlocalizedFragment(
    read: HeaderRead,
    buffer: Uint8Array,
    filename: string,
    matchWithoutLocale: RegExpMatchArray,
  ): Promise<{ name: string; locale: string }> {
    const name = matchWithoutLocale[1];
    // Use default locale from sites config instead of hardcoded 'en'
    const locale = this.context.contentIndex.getDefaultLocale('');

    console.log(`Found file without locale suffix: ${filename}`);
    // Rename file to include locale suffix
    const extension = matchWithoutLocale[2];
    const newFilename = `${name}.${locale}.${extension}`;
    const newFilePath = join(dirname(read.filePath), newFilename);
    console.log(`Will rename to: ${newFilename} at ${newFilePath}`);

    try {
      if (await this.context.moveLocked(read.filePath, newFilePath)) {
        console.log(`Successfully renamed ${filename} to ${newFilename}`);

        // Update filePath to the new path for further processing
        read.filePath = newFilePath;

        // Update relativePath and parts for the new file path
        read.relativePath = read.filePath.replace(`${this.context.absoluteContentRoot}/`, '');
        read.parts = read.relativePath.split('/');

        read.bytesRead = await readFilePrefix(read.filePath, buffer);
      } else {
        // Target file exists, skip renaming to avoid conflict
        console.warn(`Cannot rename ${filename} to ${newFilename}: target file already exists`);
      }
    } catch (renameError) {
      console.error(`Failed to rename ${filename}:`, renameError);
      // Continue processing with original file
      read.bytesRead = await readFilePrefix(read.filePath, buffer);
    }
    return { name, locale };
  }

  private async fragmentHeader(read: HeaderRead, buffer: Uint8Array): Promise<ParsedHeader> {
    let collection: string;
    let locale = 'en';
    let name: string | undefined;
    let parsedData: ParsedMetadata = {};
    const kind = 'fragment';

    // Check if fragment is directly in fragments/ directory (no collection subdirectory)
    if (read.parts.length === 2) {
      collection = await this.placeDirectFragment(read, buffer);
    } else {
      // Fragment is in a collection subdirectory
      collection = read.parts[1];
    }

    const filename = read.parts[read.parts.length - 1];
    // Extract name and locale from filename: hero.en.mdx -> name: hero, locale: en
    // Also handle files without locale: hero.mdx -> name: hero, locale: default from sites.json.
    // The locale grammar is the shared one (content-path.ts): a suffix that is not
    // a locale ('hero.v2.mdx') takes the rename repair below instead of being
    // indexed under a made-up locale.
    const localeSuffix = parseLocaleFilename(filename);
    const matchWithoutLocale = filename.match(/^(.+)\.(mdx|vxjson)$/);

    if (localeSuffix && localeSuffix.extension !== 'json') {
      name = localeSuffix.base;
      locale = localeSuffix.locale;
    } else if (matchWithoutLocale) {
      const renamed = await this.renameUnlocalizedFragment(read, buffer, filename, matchWithoutLocale);
      name = renamed.name;
      locale = renamed.locale;
    }

    // Parse content based on file type
    if (read.filePath.endsWith('.mdx')) {
      parsedData = parse4KBMDX(buffer, read.bytesRead);
    } else {
      parsedData = VXJSON.parse4KB(buffer, read.bytesRead);
    }
    return { read, layout: { kind, collection, locale, name }, metadata: parsedData };
  }

  private dataHeader(read: HeaderRead, buffer: Uint8Array): ParsedHeader | null {
    let locale = 'en';
    let name: string | undefined;
    let parsedData: ParsedMetadata = {};
    // Data collection entry: data/{collection}/{name}.{locale}.json
    const kind = 'data';
    const collection = read.parts[1];

    const filename = read.parts[read.parts.length - 1];
    // Extract name and locale from filename: testimonial.en.json -> name: testimonial, locale: en.
    // The locale grammar is the shared one (content-path.ts).
    const localeSuffix = parseLocaleFilename(filename);
    if (localeSuffix?.extension === 'json') {
      name = localeSuffix.base;
      locale = localeSuffix.locale;
    }

    // Parse JSON to get ID, metadata, and data
    const content = textDecoder.decode(buffer.subarray(0, read.bytesRead));
    try {
      const jsonData = JSON.parse(content);
      parsedData = {
        id: jsonData.id,
        type: 'json',
        created: jsonData.created,
        modified: jsonData.modified,
        publishAt: jsonData.publishAt,
        unpublishAt: jsonData.unpublishAt,
        meta: jsonData.meta || { title: name || 'Untitled' },
        data: jsonData.data,
        name,
      };
    } catch (error) {
      console.error(`Failed to parse JSON data file ${read.filePath}: ${messageOf(error)}`);
      this.context.recordIndexProblem(read.filePath, 'malformed-json', messageOf(error));
      return null;
    }
    return { read, layout: { kind, collection, locale, name }, metadata: parsedData };
  }

  private pageHeader(read: HeaderRead, buffer: Uint8Array): ParsedHeader | null {
    let locale = 'en';
    let parsedData: ParsedMetadata = {};
    const kind = 'page';
    const site = read.parts[0];
    const collection = read.parts[1];

    // Build pathname from file path. Accepts both .vxjson (Puck pages) and
    // .mdx (mdx-type pages) so consumers without a separate `mdxPages`
    // path can colocate .mdx docs alongside Puck pages under
    // `{contentRoot}/{site}/{collection}/...`. When `mdxPages` IS set
    // on a site in sites.json, .mdx files are served from that
    // separate path (handled in the `absoluteMdxPagesRoot` branch
    // above) and won't reach this branch.
    const pathParts = read.parts.slice(2); // Remove site/collection
    const filename = pathParts[pathParts.length - 1];
    // One grammar with the header parser and every other reader (content-path.ts).
    // A page file with no parseable locale suffix is NOT content: indexing it
    // under the fallback locale filed it with no pathname at all, invisible to
    // every pathname lookup while still occupying that locale slot. parseFilePath
    // (the reindex path) has always refused these — now both halves agree.
    const localeSuffix = filename ? parseLocaleFilename(filename) : null;
    if (!localeSuffix || localeSuffix.extension === 'json') {
      const message = unreadablePageLocaleMessage(filename ?? read.relativePath);
      console.warn(`Skipping ${read.filePath}: ${message}`);
      this.context.recordIndexProblem(read.filePath, 'unsupported-locale-path', message);
      return null;
    }
    locale = localeSuffix.locale;
    // Replace filename with basename
    pathParts[pathParts.length - 1] = localeSuffix.base;
    // index files map to parent: /index -> /, /foo/index -> /foo
    const pathname =
      pathParts[pathParts.length - 1] === 'index' ? `/${pathParts.slice(0, -1).join('/')}` : `/${pathParts.join('/')}`;

    // Parse format-appropriately. parse4KBMDX reads frontmatter from the
    // MDX header; VXJSON.parse4KB reads the leading JSON metadata.
    if (read.filePath.endsWith('.mdx')) {
      parsedData = parse4KBMDX(buffer, read.bytesRead);
    } else {
      parsedData = VXJSON.parse4KB(buffer, read.bytesRead);
    }
    return { read, layout: { kind, site, collection, locale, pathname }, metadata: parsedData };
  }

  private localeVersionForHeader(header: ParsedHeader): LocaleVersion {
    const { locale, pathname, name } = header.layout;
    const parsedData = header.metadata;
    const filePath = header.read.filePath;

    // Build LocaleManifest for this specific locale
    return {
      locale,
      etag: '', // Will be filled below
      created: parsedData.created || new Date().toISOString(),
      modified: parsedData.modified || new Date().toISOString(),
      ...(parsedData.publishAt && { publishAt: parsedData.publishAt }),
      ...(parsedData.unpublishAt && { unpublishAt: parsedData.unpublishAt }),
      ...(pathname && { pathname }),
      ...(parsedData.previousPathnames && { previousPathnames: parsedData.previousPathnames }),
      ...(name && { name }),
      meta: parsedData.meta || { title: name || 'Untitled' },
      sourcePath: filePath,
    };
  }

  private manifestForHeader(header: ParsedHeader, id: string, localeVersion: LocaleVersion): ContentManifest {
    const { kind, site, collection, locale } = header.layout;
    const parsedData = header.metadata;
    const filePath = header.read.filePath;

    // Build ContentManifest (without content)
    return {
      id,
      type: parsedData.type || (filePath.endsWith('.mdx') ? 'mdx' : filePath.endsWith('.json') ? 'json' : 'puck'),
      kind,
      site,
      collection,
      locales: {
        [locale]: localeVersion,
      },
    };
  }

  private async repairedHeader(
    header: ParsedHeader,
    manifest: ContentManifest,
    localeVersion: LocaleVersion,
  ): Promise<IndexedFileHeader | null> {
    const { filePath, bytesRead } = header.read;
    const { locale } = header.layout;
    let content: ContentData | undefined;
    // Perform repair and get the repaired content
    const repairedData = await this.performReadRepair(filePath, manifest);
    if (repairedData) {
      content = repairedData.content;
      localeVersion.etag = repairedData.etag;
      localeVersion.created = repairedData.created;
      localeVersion.modified = repairedData.modified;
      return { manifest, locale, localeVersion, bytesRead, content };
    }
    // Repair failed, skip this file
    console.error(`Failed to repair ${filePath}, skipping`);
    this.context.recordIndexProblem(filePath, 'repair-failed', 'Read-repair failed');
    return null;
  }

  private parseBufferedContent(filePath: string, buffer: Uint8Array, bytesRead: number): ContentData {
    let content: ContentData;
    // We have the full content
    if (filePath.endsWith('.mdx')) {
      const fullContent = textDecoder.decode(buffer.subarray(0, bytesRead));
      const { content: mdx } = matter(fullContent, FRONT_MATTER);
      content = { mdx };
    } else if (filePath.endsWith('.json')) {
      // Data collection JSON file
      const fullContent = textDecoder.decode(buffer.subarray(0, bytesRead));
      const jsonData = JSON.parse(fullContent);
      content = { data: jsonData.data };
    } else {
      const fullContent = textDecoder.decode(buffer.subarray(0, bytesRead));
      const data = JSON.parse(fullContent);
      content = data.content || {};
    }
    return content;
  }

  private headerEtag(filePath: string, validBuffer: Uint8Array, parsedData: ParsedMetadata): string | null {
    if (filePath.endsWith('.mdx')) {
      const etags = calculateEtagsFromMdxBuffer(validBuffer, parsedData.contentStartPos || -1);
      return `${etags.metaEtag}.${etags.contentEtag}`;
    }
    if (filePath.endsWith('.json')) {
      // For data files, use simple etag (hash entire buffer)
      // Data files are typically small and don't need separate meta/content etags
      return VXJSON.calculateSimpleEtag(validBuffer);
    }
    const etagResult = VXJSON.calculateETags(validBuffer);

    if (!etagResult.success) {
      return null;
    }
    return etagResult.contentEtag ? `${etagResult.metaEtag}.${etagResult.contentEtag}` : etagResult.metaEtag;
  }

  private async completeHeader(
    header: ParsedHeader,
    buffer: Uint8Array,
    manifest: ContentManifest,
    localeVersion: LocaleVersion,
  ): Promise<IndexedFileHeader | null> {
    const { filePath, bytesRead } = header.read;
    const { locale } = header.layout;
    const parsedData = header.metadata;

    // If we have full content, parse it and compute etags
    let content: ContentData | undefined;

    if (
      bytesRead < 4096 ||
      (filePath.endsWith('.vxjson') && buffer[bytesRead - 1] === 0x7d) ||
      (filePath.endsWith('.json') && buffer[bytesRead - 1] === 0x7d)
    ) {
      content = this.parseBufferedContent(filePath, buffer, bytesRead);

      // Calculate etags from the buffer (only use valid bytes)
      const validBuffer = buffer.subarray(0, bytesRead);
      const etag = this.headerEtag(filePath, validBuffer, parsedData);
      if (etag === null) {
        // Content field is not last or invalid JSON - repair immediately

        // Perform repair and get the repaired content
        const repairedData = await this.performReadRepair(filePath, manifest);
        if (repairedData) {
          content = repairedData.content;
          localeVersion.etag = repairedData.etag;
          localeVersion.created = repairedData.created;
          localeVersion.modified = repairedData.modified;
          return { manifest, locale, localeVersion, bytesRead, content };
        }
        // Repair failed, skip this file
        console.error(`Failed to repair ${filePath}, skipping`);
        this.context.recordIndexProblem(filePath, 'repair-failed', 'Read-repair failed');
        return null;
      }
      localeVersion.etag = etag;
    }

    // Return both for indexing
    return { manifest, locale, localeVersion, bytesRead, content };
  }
}
